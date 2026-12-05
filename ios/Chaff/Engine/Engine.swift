import Combine
import Foundation

/// Clock, local calendar and storage, supplied by the platform.
protocol Platform: AnyObject {
    /// Milliseconds since 1970.
    func now() -> Int
    /// Today's local date, YYYY-MM-DD.
    func today() -> String
    func readState() -> String?
    func writeState(_ text: String)
}

enum RunKind: String, Equatable {
    case MANUAL, BACKGROUND, SCRAMBLE, PRICE_CHECK, LINKED, PROBE
}

struct LiveStatus: Equatable {
    var running = false
    var kind: RunKind? = nil
    var personaId: String? = nil
    var step = 0
    var steps = 0
    var pages = 0
    var trackers = 0
    var currentUrl: String? = nil
    var activity = ""
    var startedAt = 0
    var stopping = false
}

struct SessionSummary: Equatable {
    var kind: RunKind
    var personaIds: [String]
    var pages: Int
    var trackers: Int
    var cancelled: Bool
    var removedSites: [String] = []
    var discovered: String? = nil
    var error: String? = nil
    /// Distinct tracker keys contacted in the session (validation compares these).
    var trackerDomains: [String] = []
}

typealias BrowserFactory = @MainActor (Persona) async throws -> NoiseBrowser

/// The noise engine: owns the persisted `ChaffState`, runs one session at a time and reports live
/// progress. Platform code supplies browsers, the clock and storage, and decides *when* to run.
/// A line-for-line port of the Android engine (android/shared/.../Engine.kt).
@MainActor
final class ChaffEngine: ObservableObject {
    let catalog: Catalog
    let trackers: TrackerList
    private let platform: Platform
    let rng: Rng
    /// Session timing; debug builds can switch to a faster pace for testing.
    var pacing: Pacing

    @Published private(set) var state: ChaffState
    @Published private(set) var live = LiveStatus()

    private var locked = false
    private(set) var cancelRequested = false

    init(catalog: Catalog, trackers: TrackerList, platform: Platform, rng: Rng = .system(), pacing: Pacing = .human) {
        self.catalog = catalog
        self.trackers = trackers
        self.platform = platform
        self.rng = rng
        self.pacing = pacing
        self.state = ChaffState.fromJson(platform.readState())
    }

    func update(_ f: (ChaffState) -> ChaffState) {
        state = f(state)
        platform.writeState(state.toJson())
    }

    func log(_ text: String) { update { Ledger.log($0, platform.now(), text) } }

    func today() -> String { platform.today() }
    func now() -> Int { platform.now() }
    func liveSites(_ personaId: String) -> [String] {
        guard let p = catalog[personaId] else { return [] }
        return Ledger.liveSites(p, state.persona(personaId))
    }

    var isRunning: Bool { live.running }

    /// True when the run should stop: the user asked, or the task running it was cancelled
    /// (for example when iOS ends a background task).
    var stopping: Bool { cancelRequested || Task.isCancelled }

    /// Asks the running session to stop after the current page.
    func cancel() {
        if !live.running { return }
        cancelRequested = true
        live.stopping = true
        live.activity = "Stopping after this page..."
    }

    /// Why a manual run of `personaId` cannot start, or nil when it can.
    func manualBlocker(_ personaId: String) -> String? {
        guard let p = catalog[personaId] else { return "Unknown persona" }
        let s = state
        if isRunning { return "A session is already running" }
        if !s.settings.isOn(p) { return "\(p.name) is switched off" }
        if Ledger.manualRemaining(s, today()) <= 0 {
            return "Daily limit (\(Ledger.MANUAL_SESSIONS_PER_DAY) manual sessions) reached; try again tomorrow"
        }
        return nil
    }

    func scrambleBlocker() -> String? {
        let s = state
        if isRunning { return "A session is already running" }
        if Ledger.manualRemaining(s, today()) <= 0 { return "No manual sessions left today" }
        if Planner.eligible(catalog, s).isEmpty { return Scheduler.NO_PERSONAS }
        return nil
    }

    /// Sets a persona's weight; Off switches it off, any other weight switches it on.
    func setWeight(_ personaId: String, _ w: PersonaWeight) {
        update { $0.with { $0.settings.personaWeights[personaId] = w } }
    }

    /// True when this change would switch on a sensitive persona that is off: the UI shows a short note first.
    func needsSensitiveNote(_ p: Persona, _ w: PersonaWeight) -> Bool {
        p.sensitive && w != .OFF && !state.settings.isOn(p)
    }

    /// Adds a site to a persona; nil on success, else why not.
    @discardableResult
    func addSite(_ personaId: String, _ url: String) -> String? {
        guard let p = catalog[personaId] else { return "Unknown persona" }
        switch Ledger.addSite(state, p, url) {
        case .rejected(let reason):
            return reason
        case .added(let next, _):
            update { _ in next }
            log("\(p.name): added \(Urls.bareHost(url) ?? url)")
            return nil
        }
    }

    // MARK: - runs

    /// "Run this persona" from the UI. Charges one of the daily manual sessions.
    func runManual(_ personaId: String, _ factory: BrowserFactory) async -> SessionSummary {
        if let why = manualBlocker(personaId) {
            return SessionSummary(kind: .MANUAL, personaIds: [personaId], pages: 0, trackers: 0, cancelled: false, error: why)
        }
        let p = catalog[personaId]!
        update { Ledger.chargeManual($0, today()) }
        return await runSolo(p, .MANUAL, factory)
    }

    /// A scheduled session: a weighted-random persona that is switched on. Counts against the daily background budget.
    func runBackground(_ factory: BrowserFactory) async -> SessionSummary {
        if isRunning || locked {
            return SessionSummary(kind: .BACKGROUND, personaIds: [], pages: 0, trackers: 0, cancelled: false, error: "A session is already running")
        }
        guard let p = Planner.pickPersona(catalog, state, rng) else {
            return SessionSummary(kind: .BACKGROUND, personaIds: [], pages: 0, trackers: 0, cancelled: false, error: Scheduler.NO_PERSONAS)
        }
        update { Ledger.chargeBackground($0, today()) }
        return await runSolo(p, .BACKGROUND, factory)
    }

    /// "Run now": a background-style pick, charged as a manual session.
    func runAnyNow(_ factory: BrowserFactory) async -> SessionSummary {
        guard let p = Planner.pickPersona(catalog, state, rng) else {
            return SessionSummary(kind: .MANUAL, personaIds: [], pages: 0, trackers: 0, cancelled: false, error: Scheduler.NO_PERSONAS)
        }
        return await runManual(p.id, factory)
    }

    func tryLock() -> Bool {
        if locked { return false }
        locked = true
        return true
    }

    func unlock() { locked = false }

    func runSolo(_ p: Persona, _ kind: RunKind, _ factory: BrowserFactory, onDone: (RunTally) -> Void = { _ in }) async -> SessionSummary {
        if !tryLock() {
            return SessionSummary(kind: kind, personaIds: [p.id], pages: 0, trackers: 0, cancelled: false, error: "A session is already running")
        }
        defer { end(); unlock() }
        let run = RunTally()
        let s = state
        let steps = Planner.plan(p, Ledger.liveSites(p, s.persona(p.id)), s.persona(p.id), rng)
        begin(kind, p.id, steps.count)
        log("\(p.name): session started (\(kindLabel(kind)), \(steps.count) steps)")
        let browser: NoiseBrowser
        do {
            browser = try await factory(p)
        } catch {
            log("\(p.name): session failed: \(error.localizedDescription)")
            return SessionSummary(kind: kind, personaIds: [p.id], pages: 0, trackers: 0, cancelled: false, error: error.localizedDescription)
        }
        for (i, step) in steps.enumerated() {
            if stopping { run.cancelled = true; break }
            live.step = i + 1
            switch step {
            case .visit(let url): _ = await visit(p, browser, url, nil, tracked: true, run)
            case .search(let q): await search(p, browser, q, run)
            }
            if i < steps.count - 1 && !stopping { await pause(pacing.gapMinMs, pacing.gapMaxMs, "Taking a break") }
        }
        if stopping { run.cancelled = true }
        if !run.cancelled && state.settings.discoveryEnabled { await discover(p, browser, run) }
        await browser.close()
        update { Ledger.recordRun($0, p.id, run.pages, platform.now(), today()) }
        log("\(p.name): \(run.cancelled ? "stopped" : "done"), \(run.pages) pages, \(run.trackers) tracker contacts")
        onDone(run)
        return SessionSummary(kind: kind, personaIds: [p.id], pages: run.pages, trackers: run.trackers, cancelled: run.cancelled,
                              removedSites: run.removed, discovered: run.discovered, trackerDomains: run.trackerDomains)
    }

    /// Scramble: two sites from every persona that is switched on, shuffled into one run, each page in its
    /// persona's own browser profile. Each persona touched costs one of the daily manual sessions.
    func runScramble(_ factory: BrowserFactory) async -> SessionSummary {
        if let why = scrambleBlocker() {
            return SessionSummary(kind: .SCRAMBLE, personaIds: [], pages: 0, trackers: 0, cancelled: false, error: why)
        }
        if !tryLock() {
            return SessionSummary(kind: .SCRAMBLE, personaIds: [], pages: 0, trackers: 0, cancelled: false, error: "A session is already running")
        }
        let run = RunTally()
        var touchedOrder: [String] = []
        var touched: [String: Int] = [:]
        var browser: NoiseBrowser? = nil
        var browserFor: String? = nil
        defer { end(); unlock() }
        let s = state
        var queue: [(Persona, String)] = []
        for p in Planner.eligible(catalog, s) {
            for url in rng.shuffled(Ledger.liveSites(p, s.persona(p.id))).prefix(2) { queue.append((p, url)) }
        }
        queue = rng.shuffled(queue)
        begin(.SCRAMBLE, nil, queue.count)
        log("Scramble: \(queue.count) pages from \(Set(queue.map { $0.0.id }).count) personas")
        for (i, entry) in queue.enumerated() {
            let (p, url) = entry
            if stopping { run.cancelled = true; break }
            if touched[p.id] == nil {
                if Ledger.manualRemaining(state, today()) <= 0 {
                    log("Scramble: daily session limit reached, stopping")
                    break
                }
                update { Ledger.chargeManual($0, today()) }
                touched[p.id] = 0
                touchedOrder.append(p.id)
            }
            if browserFor != p.id {
                if let b = browser { await b.close() }
                browser = nil
                do { browser = try await factory(p) } catch {
                    log("Scramble: could not open \(p.name)'s browser: \(error.localizedDescription)")
                    browserFor = nil
                    continue
                }
                browserFor = p.id
            }
            live.step = i + 1
            live.personaId = p.id
            let before = run.pages
            _ = await visit(p, browser!, url, nil, tracked: true, run)
            touched[p.id, default: 0] += run.pages - before
            if i < queue.count - 1 && !stopping { await pause(pacing.gapMinMs, pacing.gapMaxMs, "Switching persona") }
        }
        if let b = browser { await b.close() }
        if stopping { run.cancelled = true }
        for id in touchedOrder { update { Ledger.recordRun($0, id, touched[id] ?? 0, platform.now(), today()) } }
        log("Scramble: \(run.cancelled ? "stopped" : "done"), \(run.pages) pages across \(touched.count) personas")
        return SessionSummary(kind: .SCRAMBLE, personaIds: touchedOrder, pages: run.pages, trackers: run.trackers,
                              cancelled: run.cancelled, removedSites: run.removed)
    }

    // MARK: - steps

    final class RunTally {
        var pages = 0
        var trackers = 0
        var cancelled = false
        var removed: [String] = []
        var discovered: String? = nil
        /// Hosts that showed a bot check, and hosts that answered HTTP 429 (linked-account pause triggers).
        var challengedHosts: [String] = []
        var rateLimitedHosts: [String] = []
        /// Tracker domains that a page tried but never reached (network-blocked).
        var unreachableTrackers: [String] = []
        var trackerDomains: [String] = []
        var pageHosts: [String] = []

        func addUnique(_ value: String, to list: inout [String]) { if !list.contains(value) { list.append(value) } }
    }

    /// Opens `url`, reads it, scrolls and dwells, then follows up to `Pacing.maxHops` safe same-site
    /// links. `tracked` visits are the persona's own sites and count towards URL health.
    @discardableResult
    func visit(_ p: Persona, _ browser: NoiseBrowser, _ url: String, _ referrer: String?, tracked: Bool, _ run: RunTally) async -> Bool {
        _ = browser.takeRequests()
        activity(url, "Opening \(Urls.bareHost(url) ?? url)")
        let r = await browser.load(url, referrer: referrer)
        if !r.ok {
            if r.error == "HTTP 429", let h = Urls.parse(url)?.host { run.rateLimitedHosts.append(h) }
            if tracked { strike(p, url, r.error ?? "did not load", run) } else { log("\(p.name): \(Urls.bareHost(url) ?? url) did not load (\(r.error ?? "error"))") }
            return false
        }
        if await isChallenged(browser) {
            if let h = Urls.parse(r.url)?.host { run.challengedHosts.append(h) }
            if tracked { strike(p, url, "bot check", run) } else { log("\(p.name): bot check at \(Urls.bareHost(url) ?? url), skipped") }
            return false
        }
        if let h = Urls.parse(r.url)?.host { run.addUnique(h, to: &run.pageHosts) }
        if tracked { update { Ledger.recordSiteSuccess($0, p.id, url) } }
        await dwell(browser)
        countPage(p, browser, run)
        var current = r.url
        if pacing.maxHops > 0 {
            for _ in 1...pacing.maxHops {
                if stopping { break }
                var links: [String] = []
                for (href, rel) in await readLinks(browser) where LinkRules.isSafeInternalLink(current, href, rel: rel) && !links.contains(href) {
                    links.append(href)
                }
                if links.isEmpty { break }
                let next = links[rng.nextInt(links.count)]
                activity(next, "Following a link on \(Urls.bareHost(current) ?? current)")
                let hr = await browser.load(next, referrer: current)
                if !hr.ok {
                    if hr.error == "HTTP 429", let h = Urls.parse(next)?.host { run.rateLimitedHosts.append(h) }
                    _ = browser.takeRequests()
                    break
                }
                if await isChallenged(browser) {
                    if let h = Urls.parse(hr.url)?.host { run.challengedHosts.append(h) }
                    _ = browser.takeRequests()
                    break
                }
                await dwell(browser)
                countPage(p, browser, run)
                current = hr.url
            }
        }
        return true
    }

    private func search(_ p: Persona, _ browser: NoiseBrowser, _ query: String, _ run: RunTally) async {
        let engine = state.settings.searchEngine
        _ = browser.takeRequests()
        let serp = engine.searchUrl(query)
        activity(serp, "Searching \(engine.label): \"\(query)\"")
        let r = await browser.load(serp)
        if !r.ok { log("\(p.name): \(engine.label) search did not load (\(r.error ?? "error"))"); return }
        if await isChallenged(browser) { log("\(p.name): \(engine.label) showed a bot check, search skipped"); return }
        await pause(pacing.scrollEveryMinMs, pacing.scrollEveryMaxMs, "Reading results")
        countPage(p, browser, run)
        let results = SearchResults.organic(await readHits(browser, engine), trackers, limit: 4)
        if results.isEmpty { log("\(p.name): no usable results for \"\(query)\""); return }
        // Mostly the first result or two, like a person would.
        let pick = results[min(results.count - 1, Int(rng.nextDouble() * rng.nextDouble() * Double(results.count)))]
        await visit(p, browser, pick, r.url, tracked: false, run)
    }

    /// Opt-in: search "<site> alternatives" and add one result no persona uses yet.
    private func discover(_ p: Persona, _ browser: NoiseBrowser, _ run: RunTally) async {
        let live = liveSites(p.id)
        if live.isEmpty { return }
        guard let seed = Urls.bareHost(live[rng.nextInt(live.count)]) else { return }
        let engine = state.settings.searchEngine
        activity(nil, "Looking for a site like \(seed)")
        let r = await browser.load(engine.searchUrl("\(seed) alternatives"))
        if !r.ok { return }
        if await isChallenged(browser) { return }
        _ = browser.takeRequests()
        var known = Set<String>()
        for persona in catalog.personas {
            for site in Ledger.liveSites(persona, state.persona(persona.id)) {
                if let h = Urls.parse(site)?.host { known.insert(Urls.siteOf(h)) }
            }
        }
        guard let found = SearchResults.pickNewSite(await readHits(browser, engine), trackers, known, rng) else {
            log("\(p.name): discovery found nothing new")
            return
        }
        if addSite(p.id, found) == nil { run.discovered = found }
    }

    private func strike(_ p: Persona, _ url: String, _ why: String, _ run: RunTally) {
        let (next, removed) = Ledger.recordSiteFailure(state, p.id, url)
        update { _ in next }
        let host = Urls.bareHost(url) ?? url
        if removed {
            run.removed.append(url)
            log("\(p.name): \(host) failed \(Ledger.STRIKES_TO_REMOVE) times in a row (\(why)) and was taken out of rotation")
        } else {
            log("\(p.name): \(host) failed (\(why))")
        }
    }

    func countPage(_ p: Persona, _ browser: NoiseBrowser, _ run: RunTally) {
        // Only trackers that a request actually reached are credited; a tracker whose every
        // request failed to connect on this page is counted as unreachable instead.
        let reach = browser.takeReach()
        var seen = Set<String>()
        let hits = reach.reached.compactMap { trackers.classify($0) }.filter { seen.insert($0.domain).inserted }
        let reachedDomains = hits.map { $0.domain }
        var missed: [String] = []
        for u in reach.unreachable {
            if let d = trackers.classify(u)?.domain, !seen.contains(d), !missed.contains(d) { missed.append(d) }
        }
        let now = platform.now()
        update { st in
            var next = Ledger.recordPage(st, p.id, hits, today())
            next.reach = st.reach.add(tried: reachedDomains + missed, unreachable: missed, now: now)
            return next
        }
        for d in missed { run.addUnique(d, to: &run.unreachableTrackers) }
        run.pages += 1
        run.trackers += hits.count
        for h in hits { run.addUnique(h.domain, to: &run.trackerDomains) }
        live.pages = run.pages
        live.trackers = run.trackers
    }

    func isChallenged(_ browser: NoiseBrowser) async -> Bool {
        let info = JSON.object(await browser.call("info"))
        return Challenge.isChallenge(info?["title"] as? String, info?["text"] as? String)
    }

    private func readLinks(_ browser: NoiseBrowser) async -> [(String, String)] {
        guard let arr = JSON.array(await browser.call("links")) else { return [] }
        return arr.compactMap { el in
            guard let o = el as? [String: Any], let href = o["href"] as? String else { return nil }
            return (href, (o["rel"] as? String) ?? "")
        }
    }

    private func readHits(_ browser: NoiseBrowser, _ engine: SearchEngine) async -> [SearchHit] {
        guard let arr = JSON.array(await browser.call("searchHits", engine.rawValue)) else { return [] }
        return arr.compactMap { el in
            guard let o = el as? [String: Any], let href = o["href"] as? String else { return nil }
            return SearchHit(href: href, ad: (o["ad"] as? Bool) ?? false)
        }
    }

    /// Reads for a while, scrolling now and then (mostly down, sometimes back up).
    func dwell(_ browser: NoiseBrowser) async {
        var left = between(pacing.dwellMinMs, pacing.dwellMaxMs)
        var first = true
        repeat {
            if stopping { return }
            let wait = min(left, between(pacing.scrollEveryMinMs, pacing.scrollEveryMaxMs))
            await sleep(ms: wait)
            left -= wait
            // The first scroll on a page always goes down (a reader starts at the top).
            let fraction = (!first && rng.nextDouble() < 0.15) ? -0.3 : 0.3 + rng.nextDouble() * 0.6
            first = false
            _ = await browser.call("scroll", String(String(fraction).prefix(5)))
        } while left > 0
    }

    func pause(_ minMs: Int, _ maxMs: Int, _ what: String) async {
        var left = between(minMs, maxMs)
        if left <= 0 { return }
        live.activity = what
        while left > 0 && !stopping {
            let d = min(left, 1_000)
            await sleep(ms: d)
            left -= d
        }
    }

    func sleep(ms: Int) async {
        if ms > 0 { try? await Task.sleep(nanoseconds: UInt64(ms) * 1_000_000) }
    }

    private func between(_ minV: Int, _ maxV: Int) -> Int { maxV <= minV ? minV : minV + Int(rng.nextDouble() * Double(maxV - minV)) }

    func activity(_ url: String?, _ text: String) {
        var l = live
        l.currentUrl = url ?? l.currentUrl
        if !l.stopping { l.activity = text }
        live = l
    }

    func setLive(_ f: (inout LiveStatus) -> Void) { var l = live; f(&l); live = l }

    func begin(_ kind: RunKind, _ personaId: String?, _ steps: Int) {
        cancelRequested = false
        live = LiveStatus(running: true, kind: kind, personaId: personaId, step: 0, steps: steps, activity: "Starting", startedAt: platform.now())
    }

    func end() {
        cancelRequested = false
        live = LiveStatus()
    }

    func kindLabel(_ k: RunKind) -> String {
        switch k {
        case .MANUAL: return "manual"
        case .BACKGROUND: return "scheduled"
        case .SCRAMBLE: return "scramble"
        case .PRICE_CHECK: return "price check"
        case .LINKED: return "linked accounts"
        case .PROBE: return "validation"
        }
    }
}

/// Small helpers for the JSON text page.js returns.
enum JSON {
    static func parse(_ text: String?) -> Any? {
        guard let text = text, let data = text.data(using: .utf8) else { return nil }
        return try? JSONSerialization.jsonObject(with: data, options: [.fragmentsAllowed])
    }
    static func object(_ text: String?) -> [String: Any]? { parse(text) as? [String: Any] }
    static func array(_ text: String?) -> [Any]? { parse(text) as? [Any] }

    /// A JavaScript string literal for `s` (JSON encoding).
    static func quote(_ s: String) -> String {
        guard let d = try? JSONSerialization.data(withJSONObject: [s], options: []),
              let t = String(data: d, encoding: .utf8) else { return "\"\"" }
        return String(t.dropFirst().dropLast())
    }
}
