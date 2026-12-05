import SwiftUI

struct ToolsView: View {
    var body: some View {
        NavigationStack {
            Screen {
                Text("Tools").font(.title.bold())
                NavigationLink { PriceCheckView() } label: {
                    ToolRow(title: "Price check", sub: "Does a persona's profile see different prices than a fresh one?")
                }
                NavigationLink { ValidationView() } label: {
                    ToolRow(title: "Validation", sub: "Check that Chaff's noise reaches trackers, and whether ads follow it.")
                }
                NavigationLink { LinkedView() } label: {
                    ToolRow(title: "Linked accounts", sub: "Optional: attach noise to your own ad accounts. Off by default.")
                }
            }
            .toolbar(.hidden, for: .navigationBar)
        }
    }
}

private struct ToolRow: View {
    let title: String
    let sub: String
    var body: some View {
        Card {
            Text(title).font(.headline).foregroundStyle(Palette.ink)
            Hint(sub).multilineTextAlignment(.leading)
        }
    }
}

// MARK: - price check

struct PriceCheckView: View {
    @EnvironmentObject var model: AppModel
    @EnvironmentObject var engine: ChaffEngine
    @State private var personaId = ""
    @State private var urls = ""

    var body: some View {
        let s = engine.state
        let live = engine.live
        let eligible = Planner.eligible(engine.catalog, s)
        let choices = eligible.isEmpty ? engine.catalog.personas.filter { !$0.sensitive } : eligible
        let clean = PriceCheck.cleanUrls(urls)
        Screen {
            Hint("Opens each product page twice, seconds apart on the same network: in a persona's aged profile and in a brand-new empty profile (in memory only, gone afterwards). Different prices, a dynamic-pricing tracker, or a page whose data and text disagree are flagged. Your own browser and accounts are never used; no screenshots or cookies are saved.")
            Card("Compare") {
                Picker("Profile", selection: $personaId) {
                    ForEach(choices) { p in Text("\(p.emoji) \(p.name)").tag(p.id) }
                }
                TextField("Product page URLs, one per line (up to \(PriceCheck.MAX_URLS))", text: $urls, axis: .vertical)
                    .lineLimit(3...8)
                    .textInputAutocapitalization(.never).autocorrectionDisabled().keyboardType(.URL)
                    .textFieldStyle(.roundedBorder)
                Button(live.running ? "Busy…" : "Check \(Fmt.plural(clean.count, "page"))") { model.priceCheck(personaId, clean) }
                    .buttonStyle(.borderedProminent)
                    .disabled(clean.isEmpty || personaId.isEmpty || live.running || model.busy)
                if live.running && live.kind == .PRICE_CHECK { Hint("\(live.activity) (\(live.step) of \(live.steps))") }
            }
            let trends = PriceCheck.trends(s.priceChecks).filter { $0.readings >= 2 }
            if !trends.isEmpty {
                Card("Across checks") {
                    ForEach(Array(trends.prefix(10)), id: \.url) { t in
                        Text(String(t.url.prefix(60))).font(.footnote)
                        Hint("\(t.readings) checks · latest gap \(t.latestGap.map { String(format: "%+.2f", $0) } ?? "n/a")\(t.persistent ? " · persistent, persona \(t.noiseHigher ? "pays more" : "pays less")" : "")")
                    }
                }
            }
            if !s.flaggedDomains.isEmpty {
                Card("Flagged sites") {
                    ForEach(s.flaggedDomains.sorted { $0.key < $1.key }, id: \.key) { d, why in Text("\(d): \(why)").font(.footnote) }
                }
            }
            Card("Recent checks") {
                if s.priceChecks.isEmpty { Hint("None yet.") }
                ForEach(Array(s.priceChecks.suffix(15).reversed().enumerated()), id: \.offset) { _, r in
                    Text("\(Fmt.dateTime(r.at)) · \(String(r.url.prefix(60)))").font(.footnote.weight(.semibold))
                    Hint(side(engine.catalog[r.personaId]?.name ?? r.personaId, r.noise))
                    Hint(side("Fresh", r.fresh))
                    if !r.signals.isEmpty { Text("Signals: \(r.signals.joined(separator: ", "))").font(.footnote).foregroundStyle(Palette.accent) }
                }
            }
        }
        .navigationTitle("Price check")
        .onAppear { if personaId.isEmpty { personaId = choices.first?.id ?? "" } }
    }

    private func side(_ label: String, _ x: PriceSide) -> String {
        let what: String
        if let e = x.error { what = "failed (\(e))" } else if x.blocked { what = "bot check" } else if x.prices.isEmpty { what = "no price found" } else {
            what = x.prices.map(Fmt.money).joined(separator: " / ") + " (\(x.source))"
        }
        return "\(label): \(what) · \(x.trackers.count) trackers"
    }
}

// MARK: - validation

struct ValidationView: View {
    @EnvironmentObject var model: AppModel
    @EnvironmentObject var engine: ChaffEngine
    @State private var l2Report: URL?

    var body: some View {
        let s = engine.state
        let live = engine.live
        let cfg = model.assets.probeConfig
        Screen {
            Hint("Four levels, the same on every Chaff platform. Results stay on this phone unless you share a report.")
            NetworkReachCard(reach: s.reach, always: true)
            Card("1 · Counting (automated test)") {
                Hint("A unit test serves a made-up site with known tracker requests from inside the test and checks that Chaff's counter sees exactly those, that only safe links are followed, and that broken and bot-check pages are struck and skipped. It runs with the app's tests in Xcode.")
            }
            Card("2 · Live run with an independent capture") {
                Hint("Three persona sessions, then the profile's tracker ID cookies (values hashed), a next visit, and the cookies again. For the independent capture, run a proxy on your network while this runs and compare its log with the report.")
                #if DEBUG
                Button("Run live validation") {
                    model.start("live validation") { l2Report = await LiveValidation.run(model.engine) }
                }
                .buttonStyle(.borderedProminent).disabled(live.running || model.busy)
                #else
                Hint("Available in debug builds.")
                #endif
                if live.running && live.kind == .PROBE { Hint(live.activity) }
                if let f = l2Report ?? LiveValidation.latest() {
                    Text("Last report: \(f.lastPathComponent) · \(LiveValidation.passed(f) ? "pass" : "not all checks passed")").font(.footnote)
                    ShareLink("Export / share", item: f)
                }
            }
            Card("3 · Do ads follow the noise? (retargeting probe)") {
                Hint("Once a day, seeded personas visit retailer pages; up to twice a day, their profiles and a control profile that never runs noise load the same news and recipe pages, and the advertisers behind the ads are counted. Ad links are read, never opened. After 3 to 7 days, seeded interests should show up in the noise profiles significantly more often than in control.")
                ToggleRow(title: "Run the probe twice a day",
                          sub: "Off by default. Uses data and battery. On iOS it runs while Chaff is open (at most every 12 hours), or in the charging window if you allow that in Settings.",
                          isOn: s.settings.probeEnabled) { on in
                    engine.update { $0.with { $0.settings.probeEnabled = on } }
                    model.reschedule()
                }
                let ids = ProbeRun.personas(engine)
                Hint("Seeded personas: \(ids.isEmpty ? "none switched on" : ids.map { engine.catalog[$0]?.name ?? $0 }.joined(separator: ", "))")
                Button("Seed and probe once now") { model.probeNow() }.buttonStyle(.bordered).disabled(live.running || model.busy || ids.isEmpty)
                let interests = Set(ids.compactMap { cfg.personaInterest[$0] })
                let v = Validation.verdict(s.probe, interests)
                StatRow(("\(s.probe.cycles.count)", "probe runs"), ("\(v.days)", "days"), ("\(s.probe.seedVisits)", "seed pages"))
                Text("Noise profiles: \(v.noiseMatched) of \(v.noiseAds) ads matched a seeded interest").font(.footnote)
                Text("Control: \(v.controlMatched) of \(v.controlAds)").font(.footnote)
                ForEach(v.perInterest.sorted { $0.key < $1.key }, id: \.key) { i, c in
                    Hint("\(i): \(c.first ?? 0) noise / \(c.count > 1 ? c[1] : 0) control")
                }
                Text(v.pass == nil ? "Result: needs at least \(Validation.MIN_DAYS) days (z = \(v.z))"
                     : v.pass == true ? "Result: PASS (z = \(v.z) ≥ \(Validation.Z_PASS))"
                     : "Result: no significant effect yet (z = \(v.z))").font(.subheadline.weight(.semibold))
            }
            Card("4 · Does noise reach your real profile? (manual)") {
                Hint("Chaff never reads your own browser. To check by hand: for one week with Chaff off, then one week with it on, open these pages in your usual browser on the same Wi-Fi once a day and tally the ads you see by interest (the personas' themes vs anything else). Noise reaches your own profile only where trackers link devices by network or household, so expect a small effect, if any.")
                ForEach(cfg.probes, id: \.self) { Text($0).font(.footnote) }
                Hint("Tally sheet: one row per day; columns: date, Chaff on/off, ads seen, ads matching a persona theme.")
            }
        }
        .navigationTitle("Validation")
    }
}

// MARK: - linked accounts

/// Providers whose sign-in has been confirmed by hand to work in an iOS app web view. None yet:
/// until someone checks, they are offered only in debug builds, marked unverified.
let VERIFIED_IN_WEBVIEW: Set<Provider> = []

var linkedOfferedInThisBuild: Bool {
    #if DEBUG
    return true
    #else
    return false
    #endif
}

struct LinkedView: View {
    @EnvironmentObject var model: AppModel
    @EnvironmentObject var engine: ChaffEngine
    @State private var consentFor: Provider?
    @State private var signingIn: Provider?
    @State private var signedIn: [Provider: Bool] = [:]
    @State private var confirmWipeAll = false

    var body: some View {
        let s = engine.state
        let live = engine.live
        Screen {
            Hint("Optional and off by default. You sign in to your own ad-platform accounts, by hand, in Chaff's separate linked browser; persona noise browsed there then reaches those accounts through their tracking pixels on other sites. Chaff never types, reads or stores your password, never opens the platforms' own sites, never clicks, posts, follows or buys, and pauses a provider at once if it signs out, shows a challenge or rate-limits. Sensitive personas never run here.")
            if let p = consentFor {
                ConsentCard(provider: p, onCancel: { consentFor = nil }) {
                    engine.update { $0.with { $0.linked = $0.linked.with(p) { var x = $0; x.consented = true; return x } } }
                    consentFor = nil
                    signingIn = p
                }
            } else {
                ForEach(Provider.allCases) { p in providerCard(p, s) }
                Card("Sessions") {
                    let active = s.linked.activeProviders()
                    Hint("Up to \(s.linked.sessionsPerDay) a day, \(LinkedRules.START_HOUR):00–\(LinkedRules.END_HOUR):00, at least 45 minutes apart. With Background mode on, some scheduled sessions become linked ones.")
                    let blocker = LinkedRules.blocker(s.linked, engine.now(), IOSPlatform.localHour(), engine.today(), s.lastAnonymousRunAt)
                    Button("Run a linked session now") { model.linkedRun() }
                        .buttonStyle(.borderedProminent).disabled(live.running || model.busy || active.isEmpty || blocker != nil)
                    if let b = blocker { Hint(b) }
                    Button("Wipe all linked accounts", role: .destructive) { confirmWipeAll = true }.buttonStyle(.bordered)
                }
                Card("Activity under your accounts") {
                    if s.linked.log.isEmpty { Hint("Nothing yet.") }
                    ForEach(Array(s.linked.log.suffix(20).reversed().enumerated()), id: \.offset) { _, e in
                        Text("\(Fmt.dateTime(e.at)) · \(engine.catalog[e.personaId]?.name ?? e.personaId) · \(e.pages) pages").font(.footnote)
                        Hint("\(e.providers.joined(separator: ", ")) · \(e.domains.prefix(6).joined(separator: ", "))\(e.note.isEmpty ? "" : " · \(e.note)")")
                    }
                }
            }
        }
        .navigationTitle("Linked accounts")
        .task(id: "\(s.linked.providers.count)-\(live.running)-\(signingIn == nil)") { signedIn = await Profiles.signedIn(Set(Provider.allCases)) }
        .sheet(item: $signingIn) { p in LinkedSignInView(provider: p) }
        .confirmationDialog("Wipe all linked accounts?", isPresented: $confirmWipeAll, titleVisibility: .visible) {
            Button("Wipe", role: .destructive) {
                Task {
                    _ = await ChaffStores.delete(Profiles.LINKED)
                    engine.update { $0.with { $0.linked.providers = [:] } }
                    engine.log("Linked accounts: all signed out and the linked profile deleted")
                    signedIn = [:]
                }
            }
        } message: { Text("Signs out of every linked account by deleting Chaff's linked browser profile.") }
    }

    @ViewBuilder private func providerCard(_ p: Provider, _ s: ChaffState) -> some View {
        let st = s.linked.provider(p)
        let inNow = signedIn[p] == true
        Card(p.label) {
            Hint(p.value)
            if !p.worksOnPhones {
                Text("Not available on phones: \(p.risk)").font(.footnote).foregroundStyle(Palette.muted)
            } else {
                Text(st.pausedReason.map { "Paused: \($0)" } ?? (st.enabled && inNow ? "Linked and active" : inNow ? "Signed in, not active" : "Not linked"))
                    .font(.footnote).foregroundStyle(st.pausedReason != nil ? Palette.accent : Palette.muted)
                HStack {
                    if !inNow {
                        let verified = VERIFIED_IN_WEBVIEW.contains(p)
                        Button(verified ? "Link…" : "Link (unverified)…") { consentFor = p }
                            .buttonStyle(.bordered).disabled(!(verified || linkedOfferedInThisBuild))
                    } else {
                        Button(st.enabled && st.pausedReason == nil ? "Pause" : "Activate") {
                            engine.update { $0.with { $0.linked = $0.linked.with(p) { var x = $0; x.enabled = !x.enabled || x.pausedReason != nil; x.pausedReason = nil; return x } } }
                        }
                        .buttonStyle(.bordered)
                        Button("Sign out & wipe") {
                            Task {
                                await Profiles.wipe(p)
                                engine.update { $0.with { $0.linked = $0.linked.with(p) { var x = $0; x.enabled = false; x.pausedReason = nil; return x } } }
                                engine.log("Linked accounts: signed out of \(p.label) and wiped its cookies")
                                signedIn = await Profiles.signedIn(Set(Provider.allCases))
                            }
                        }
                        .buttonStyle(.bordered)
                    }
                }
                if !VERIFIED_IN_WEBVIEW.contains(p) {
                    Hint("Sign-in inside an app web view has not been confirmed for \(p.label) yet, so it is only offered in debug builds for that check.")
                }
            }
        }
    }
}

struct ConsentCard: View {
    let provider: Provider
    let onCancel: () -> Void
    let onAgree: () -> Void
    @State private var ticked = false

    var body: some View {
        let p = provider
        Card("Link \(p.label)?") {
            Text("Why: \(p.value)").font(.subheadline)
            Text("Risk: \(p.risk)").font(.subheadline).foregroundStyle(p.extraWarning ? Palette.accent : Palette.ink)
            if p.extraWarning {
                Text("Strongly recommended: use a secondary account, not your main one.").font(.subheadline.weight(.semibold)).foregroundStyle(Palette.accent)
            }
            Hint("Terms of service: automated activity on a signed-in account may break the provider's terms; the provider can challenge, restrict or close the account. You accept that risk.")
            Hint("What Chaff will do: browse persona sites in the linked profile, so \(p.label)'s pixels on those sites see your signed-in account. What it will not do: open \(p.label)'s own pages, type, submit forms, click buttons or ads, post, follow, like, message, buy, or touch account settings.")
            Hint("To check the effect, look at \(p.adPreferencesUrl) in your own browser before linking and again after a week or two.")
            Toggle("I understand and want to link my \(p.label) account", isOn: $ticked).tint(Palette.accent)
            HStack {
                Button("Link", action: onAgree).buttonStyle(.borderedProminent).disabled(!ticked)
                Button("Cancel", action: onCancel)
            }
        }
    }
}
