import Foundation

/*
 * Runs beyond noise sessions: price checks, linked-account sessions and the validation probe.
 * They share the engine's one-run-at-a-time lock, live status and cancel flag.
 */
extension ChaffEngine {
    /// Price check: each URL in `persona`'s aged noise profile, then (3 s later) in a fresh empty
    /// profile from `freshFactory`. Nothing is clicked; no screenshots, HARs or cookies are saved.
    func runPriceCheck(_ personaId: String, _ urls: [String], _ factory: BrowserFactory,
                       _ freshFactory: @MainActor () async throws -> NoiseBrowser) async -> [PriceCheckRecord] {
        guard let p = catalog[personaId] else { return [] }
        let targets = Array(urls.prefix(PriceCheck.MAX_URLS))
        if targets.isEmpty || !tryLock() { return [] }
        defer { end(); unlock() }
        var out: [PriceCheckRecord] = []
        begin(.PRICE_CHECK, p.id, targets.count)
        log("Price check: \(targets.count) pages, \(p.name)'s profile vs a fresh one")
        let noise: NoiseBrowser
        let fresh: NoiseBrowser
        do {
            noise = try await factory(p)
        } catch {
            log("Price check failed: \(error.localizedDescription)")
            return []
        }
        do {
            fresh = try await freshFactory()
        } catch {
            await noise.close()
            log("Price check failed: \(error.localizedDescription)")
            return []
        }
        for (i, url) in targets.enumerated() {
            if stopping { break }
            setLive { $0.step = i + 1 }
            let host = Urls.bareHost(url) ?? url
            activity(url, "Reading \(host) as \(p.name)")
            let a = await readPrices(noise, url)
            await pause(pacing.priceSideGapMs, pacing.priceSideGapMs, "Waiting before the fresh profile")
            activity(url, "Reading \(host) in a fresh profile")
            let b = await readPrices(fresh, url)
            let rec = PriceCheckRecord(at: now(), url: url, personaId: p.id, noise: a, fresh: b, signals: PriceCheck.signals(a, b))
            update { PriceCheck.record($0, rec) }
            out.append(rec)
            log("Price check \(host): \(rec.signals.isEmpty ? "no signals" : rec.signals.joined(separator: ", "))")
        }
        await noise.close()
        await fresh.close()
        return out
    }

    private func readPrices(_ b: NoiseBrowser, _ url: String) async -> PriceSide {
        _ = b.takeRequests()
        let r = await b.load(url)
        if !r.ok { return PriceCheck.side(nil, b.takeReach().reached, trackers, error: r.error) }
        var raw = PriceCheck.parseRaw(await b.call("prices"))
        var waited = 0
        while waited < pacing.pricePollForMs && !stopping {
            if let raw = raw, !PriceCheck.pickPrices(raw).prices.isEmpty || Challenge.isChallenge(raw.title, raw.text) { break }
            await sleep(ms: pacing.pricePollEveryMs)
            waited += max(1, pacing.pricePollEveryMs)
            raw = PriceCheck.parseRaw(await b.call("prices"))
        }
        return PriceCheck.side(raw, b.takeReach().reached, trackers)
    }

    /// A linked-account session: an ordinary persona session (never a sensitive persona) in the
    /// linked profile, whose browser applies `LinkedRules` to every navigation and the content
    /// blocker to subresources. `signedIn` reads login-cookie presence per provider (names only).
    /// Providers that sign out, show a challenge or answer 429 are paused and must be re-enabled by hand.
    func runLinked(_ factory: BrowserFactory, _ signedIn: @MainActor (Set<Provider>) async -> [Provider: Bool],
                   localHour: Int) async -> SessionSummary {
        let s = state
        if let why = LinkedRules.blocker(s.linked, now(), localHour, today(), s.lastAnonymousRunAt) {
            return SessionSummary(kind: .LINKED, personaIds: [], pages: 0, trackers: 0, cancelled: false, error: why)
        }
        let active = s.linked.activeProviders()
        let before = await signedIn(active)
        let notIn = Provider.allCases.filter { active.contains($0) && before[$0] != true }
        if !notIn.isEmpty {
            let t = now()
            update { st in
                var l = st.linked
                for p in notIn { l = l.with(p) { var x = $0; x.pausedReason = "not signed in"; x.pausedAt = t; return x } }
                var n = st; n.linked = l; return n
            }
            log("Linked accounts: \(notIn.map { $0.label }.joined(separator: ", ")) not signed in; paused")
        }
        let running = active.subtracting(notIn)
        if running.isEmpty {
            return SessionSummary(kind: .LINKED, personaIds: [], pages: 0, trackers: 0, cancelled: false, error: "No linked account is signed in")
        }
        let candidates = Planner.eligible(catalog, s).filter { LinkedRules.personaAllowed($0) }
        guard let p = Weighted.pick(candidates, { s.settings.weightOf($0).value }, rng) else {
            return SessionSummary(kind: .LINKED, personaIds: [], pages: 0, trackers: 0, cancelled: false, error: "No non-sensitive persona is switched on")
        }
        var tally: RunTally? = nil
        let summary = await runSolo(p, .LINKED, factory) { tally = $0 }
        let after = await signedIn(running)
        let pauses = LinkedRules.pauseTriggers(running, after, challengedHosts: tally?.challengedHosts ?? [],
                                               rateLimitedHosts: tally?.rateLimitedHosts ?? [])
        let t = now()
        let ordered = Provider.allCases.filter { running.contains($0) }
        var domains: [String] = []
        for h in tally?.pageHosts ?? [] { let d = Urls.siteOf(h); if !domains.contains(d) { domains.append(d) } }
        let note = pauses.isEmpty ? "" : "paused: " + Provider.allCases.compactMap { p in pauses[p].map { "\(p.label) \($0.text)" } }.joined(separator: ", ")
        update { st in
            var l = LinkedRules.recordSession(st.linked, t, today(),
                                              LinkedLogEntry(at: t, personaId: p.id, providers: ordered.map { $0.rawValue },
                                                             domains: domains, pages: summary.pages, note: note))
            for (prov, why) in pauses { l = l.with(prov) { var x = $0; x.pausedReason = why.text; x.pausedAt = t; return x } }
            var n = st; n.linked = l; return n
        }
        for prov in Provider.allCases { if let why = pauses[prov] { log("Linked accounts: \(prov.label) paused, \(why.text)") } }
        return summary
    }

    /// Validation level 3, seeding: each seeded persona visits its configured retailer product pages
    /// (once a day). Pages count like any persona page. Never adds to cart or clicks anything.
    func runProbeSeed(_ cfg: ProbeConfig, _ personaIds: [String], _ factory: BrowserFactory) async -> Int {
        if !tryLock() { return 0 }
        defer { end(); unlock() }
        let run = RunTally()
        let jobs: [(Persona, [String])] = personaIds.compactMap { id in
            guard let p = catalog[id], let urls = cfg.seeds[id], !urls.isEmpty else { return nil }
            return (p, urls)
        }
        begin(.PROBE, nil, jobs.reduce(0) { $0 + $1.1.count })
        var step = 0
        for (p, urls) in jobs {
            if stopping { break }
            guard let b = try? await factory(p) else { continue }
            for u in urls {
                if stopping { break }
                step += 1
                let st = step
                setLive { $0.step = st; $0.personaId = p.id }
                await visit(p, b, u, nil, tracked: false, run)
                await pause(pacing.gapMinMs, pacing.gapMaxMs, "Taking a break")
            }
            await b.close()
        }
        let t = now()
        let day = today()
        update { st in
            var n = st
            n.probe.startedAt = st.probe.startedAt > 0 ? st.probe.startedAt : t
            n.probe.seededPersonas = personaIds
            n.probe.seedVisits = st.probe.seedVisits + run.pages
            n.probe.lastSeedDay = day
            return n
        }
        log("Validation probe: seeded \(run.pages) pages")
        return run.pages
    }

    /// Validation level 3, probing: the noise profiles of `personaIds` and the control profile load
    /// the same probe pages; the ad links found in every frame are reduced to advertiser domains
    /// (read from the link, never requested) and labelled with an interest.
    func runProbeCycle(_ cfg: ProbeConfig, _ personaIds: [String], _ factory: BrowserFactory,
                       _ controlFactory: @MainActor () async throws -> NoiseBrowser) async -> ProbeCycle? {
        if !tryLock() { return nil }
        defer { end(); unlock() }
        let personas = personaIds.compactMap { catalog[$0] }
        begin(.PROBE, nil, cfg.probes.count * (personas.count + 1))
        var noise: [AdSeen] = []
        var control: [AdSeen] = []
        var pages = 0
        var step = 0
        func probeIn(_ b: NoiseBrowser, _ who: String) async -> [AdSeen] {
            var into: [AdSeen] = []
            for u in cfg.probes {
                if stopping { break }
                step += 1
                let st = step
                setLive { $0.step = st }
                activity(u, "Probe (\(who)): \(Urls.bareHost(u) ?? u)")
                _ = b.takeFrameReports()
                let r = await b.load(u)
                if !r.ok { _ = b.takeRequests(); continue }
                if await isChallenged(b) { _ = b.takeRequests(); continue }
                await dwell(b)
                pages += 1
                _ = b.takeRequests() // probe pages are not counted as noise
                var links: [String] = []
                for rep in b.takeFrameReports() where rep.kind == "ads" { for l in rep.urls where !links.contains(l) { links.append(l) } }
                var seen: [String] = []
                for l in links {
                    if let d = Validation.advertiserOf(l, u, trackers), !seen.contains(d) {
                        seen.append(d)
                        into.append(AdSeen(domain: d, interest: Validation.interestOf(d, cfg)))
                    }
                }
            }
            return into
        }
        for p in personas {
            if stopping { break }
            guard let b = try? await factory(p) else { continue }
            noise += await probeIn(b, p.name)
            await b.close()
        }
        if !stopping, let c = try? await controlFactory() {
            control += await probeIn(c, "control")
            await c.close()
        }
        let cycle = ProbeCycle(at: now(), noise: noise, control: control, pages: pages)
        let t = now()
        update { st in
            var n = st
            n.probe = Validation.addCycle(st.probe, cycle)
            n.probe.lastCycleAt = t
            return n
        }
        log("Validation probe: \(noise.count) ads in noise profiles, \(control.count) in control")
        return cycle
    }

    /// A persona session for validation (level 1 and 2): a normal session, not charged to any daily budget.
    func runForValidation(_ personaId: String, _ factory: BrowserFactory) async -> SessionSummary {
        guard let p = catalog[personaId] else {
            return SessionSummary(kind: .PROBE, personaIds: [personaId], pages: 0, trackers: 0, cancelled: false, error: "Unknown persona")
        }
        return await runSolo(p, .PROBE, factory)
    }

    /// One page in `personaId`'s profile (level 2's "next run" for cookie persistence). Pages count as usual.
    func visitOnce(_ personaId: String, _ url: String, _ factory: BrowserFactory) async -> Bool {
        guard let p = catalog[personaId], tryLock() else { return false }
        defer { end(); unlock() }
        begin(.PROBE, p.id, 1)
        guard let b = try? await factory(p) else { return false }
        let ok = await visit(p, b, url, nil, tracked: false, RunTally())
        await b.close()
        return ok
    }
}
