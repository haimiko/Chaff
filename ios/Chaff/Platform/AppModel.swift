import BackgroundTasks
import Combine
import Foundation
import Network
import UIKit
import WebKit

/// The data files shipped in the app (ChaffData folder): copies of the shared Android/desktop files.
enum ChaffData {
    static var folder: URL? { Bundle(for: BundleToken.self).url(forResource: "ChaffData", withExtension: nil) }
    static func data(_ name: String) -> Data? { folder.flatMap { try? Data(contentsOf: $0.appendingPathComponent(name)) } }
    static func text(_ name: String) -> String? { data(name).flatMap { String(data: $0, encoding: .utf8) } }
}
private final class BundleToken {}

/// Parsed data files, loaded once.
final class ChaffAssets {
    static let shared = ChaffAssets()
    let pageJs: String
    let counterJs: String
    let adScanJs: String
    let probeConfig: ProbeConfig
    let catalog: Catalog
    let trackers: TrackerList

    private init() {
        func need(_ n: String) -> String {
            guard let t = ChaffData.text(n) else { fatalError("missing data file \(n)") }
            return t
        }
        pageJs = need("page.js")
        counterJs = need("validation/counter.js")
        adScanJs = need("validation/adscan.js")
        probeConfig = (try? ProbeConfig.parse(need("validation/probes.json"))) ?? ProbeConfig()
        catalog = (try? Catalog.parse(need("personas.json"))) ?? Catalog([])
        trackers = (try? TrackerList.parse(need("trackers.json"))) ?? TrackerList(hostRules: [:], pathRules: [], categories: [:])
    }
}

/// Local clock and calendar, and the state file in Application Support (written atomically).
final class IOSPlatform: Platform {
    let file: URL
    init(file: URL) { self.file = file }

    static func defaultFile() -> URL {
        let dir = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        return dir.appendingPathComponent("chaff-state.json")
    }

    func now() -> Int { Int(Date().timeIntervalSince1970 * 1000) }
    func today() -> String { Self.dayString(Date()) }
    func readState() -> String? { try? String(contentsOf: file, encoding: .utf8) }
    func writeState(_ text: String) { try? Data(text.utf8).write(to: file, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication]) }

    static func dayString(_ d: Date) -> String {
        let c = Calendar(identifier: .gregorian).dateComponents(in: .current, from: d)
        return String(format: "%04d-%02d-%02d", c.year ?? 1970, c.month ?? 1, c.day ?? 1)
    }

    static func localHour() -> Int { Calendar.current.component(.hour, from: Date()) }
}

/// Network and power state for the scheduler.
@MainActor
final class Device {
    static let shared = Device()
    private let monitor = NWPathMonitor()
    private(set) var path: NWPath?

    private init() {
        UIDevice.current.isBatteryMonitoringEnabled = true
        monitor.pathUpdateHandler = { p in Task { @MainActor in Device.shared.path = p } }
        monitor.start(queue: DispatchQueue(label: "chaff.path"))
    }

    var charging: Bool { [.charging, .full].contains(UIDevice.current.batteryState) }

    func conditions() -> Conditions {
        let p = path
        let online = p?.status == .satisfied
        // "Wi-Fi" means Wi-Fi or wired, and not a hotspot or Low Data Mode network.
        let wifi = online && (p?.usesInterfaceType(.wifi) == true || p?.usesInterfaceType(.wiredEthernet) == true) &&
            p?.isExpensive == false && p?.isConstrained == false
        // iOS sessions run in the foreground (or in the system's charging window), never with
        // the phone in someone's hand unnoticed, so "idle" does not apply.
        return Conditions(localHour: IOSPlatform.localHour(), onWifi: wifi, charging: charging, idle: true, online: p == nil ? true : online)
    }
}

/// Browser profiles and factories for every kind of run. Noise sessions use one data store per
/// persona; the price check's fresh side an in-memory store; validation level 3 a control store
/// that never runs noise; linked accounts their own store, which nothing else ever uses.
@MainActor
enum Profiles {
    static let CONTROL = "chaff-control"
    static let LINKED = "chaff-linked"

    static func persona(_ id: String) -> String { "chaff-\(id)" }

    /// Plain noise sessions: counter.js (to see requests) and page.js only, nothing blocked.
    static func noiseFactory() -> BrowserFactory { { p in WebViewBrowser.create(BrowserOptions(store: .named(persona(p.id)))) } }

    /// The price check's fresh side: a new, empty, in-memory profile.
    static func freshFactory() -> @MainActor () async throws -> NoiseBrowser { { WebViewBrowser.create(BrowserOptions(store: .ephemeral)) } }

    /// Level 3 probes: persona or control profile, with the ad reader in every frame.
    static func probeFactory() -> BrowserFactory {
        { p in WebViewBrowser.create(BrowserOptions(store: .named(persona(p.id)), frameScripts: [ChaffAssets.shared.adScanJs])) }
    }

    static func controlFactory() -> @MainActor () async throws -> NoiseBrowser {
        { WebViewBrowser.create(BrowserOptions(store: .named(CONTROL), frameScripts: [ChaffAssets.shared.adScanJs])) }
    }

    /// Linked sessions: the linked profile; navigations checked by LinkedRules.check, subresources
    /// by the compiled content rules.
    static func linkedFactory(_ engine: ChaffEngine) -> BrowserFactory {
        { _ in
            let rules = try await linkedRules()
            return WebViewBrowser.create(linkedOptions(engine.state.linked.activeProviders(), rules: rules))
        }
    }

    static func linkedOptions(_ active: Set<Provider>, rules: WKContentRuleList?, store: BrowserStore = .named(LINKED)) -> BrowserOptions {
        BrowserOptions(store: store, guardRule: { url, method, main in LinkedRules.check(url, method, main, active) == .ALLOW }, contentRules: rules)
    }

    private static var compiled: WKContentRuleList?

    /// The linked profile's content blocker, compiled once and kept by WebKit.
    static func linkedRules() async throws -> WKContentRuleList {
        if let c = compiled { return c }
        let store: WKContentRuleListStore = WKContentRuleListStore.default()
        let json = LinkedRules.contentRulesJSON()
        let list: WKContentRuleList = try await withCheckedThrowingContinuation { cont in
            store.compileContentRuleList(forIdentifier: "chaff-linked-guard", encodedContentRuleList: json) { list, error in
                if let list { cont.resume(returning: list) } else {
                    cont.resume(throwing: error ?? NSError(domain: "Chaff", code: 2, userInfo: [NSLocalizedDescriptionKey: "content rules did not compile"]))
                }
            }
        }
        compiled = list
        return list
    }

    /// Signed-in state per provider from login-cookie names in the linked profile (values never read).
    static func signedIn(_ providers: Set<Provider>) async -> [Provider: Bool] {
        var out: [Provider: Bool] = [:]
        for p in providers { out[p] = LinkedRules.signedIn(p, await ChaffStores.cookieNames(.named(LINKED), p.cookieUrl)) }
        return out
    }

    /// "Sign out & wipe": deletes every cookie of the provider's domains in the linked profile.
    static func wipe(_ p: Provider) async {
        let store = ChaffStores.store(.named(LINKED)).httpCookieStore
        for c in await store.allCookies() {
            let d = c.domain.lowercased().trimmingCharacters(in: CharacterSet(charactersIn: "."))
            if p.domains.contains(where: { d == $0 || d.hasSuffix("." + $0) }) { await store.deleteCookie(c) }
        }
    }

    /// Deletes every persona's store ("clear the noise profiles"). The linked store is never touched.
    static func clearAll(_ personaIds: [String]) async -> Int {
        var n = 0
        for id in personaIds where await ChaffStores.delete(persona(id)) { n += 1 }
        return n
    }
}

/// Runs sessions and other engine jobs one at a time, schedules Background mode while the app is
/// open, and asks iOS for background time while charging (when the user allows that).
@MainActor
final class AppModel: ObservableObject {
    static let shared = AppModel()
    static let ISSUES_URL = URL(string: "https://github.com/haimiko/Chaff/issues")!
    static let BG_SESSION_TASK = "app.chaff.ios.session"

    let engine: ChaffEngine
    let assets = ChaffAssets.shared
    private(set) var switches: PersonaSwitches!
    @Published private(set) var schedulerStatus = ""
    @Published private(set) var busy = false
    private var job: Task<Void, Never>?
    private var timer: Task<Void, Never>?
    private var bag = Set<AnyCancellable>()
    private var bgTaskId: UIBackgroundTaskIdentifier = .invalid
    private(set) var isForeground = true

    init(engine: ChaffEngine? = nil) {
        let a = ChaffAssets.shared
        self.engine = engine ?? ChaffEngine(catalog: a.catalog, trackers: a.trackers, platform: IOSPlatform(file: IOSPlatform.defaultFile()))
        self.switches = PersonaSwitches(self.engine) { [weak self] in self?.reschedule() }
        #if DEBUG
        if UserDefaults.standard.bool(forKey: "fastPacing") { self.engine.pacing = .fast }
        #endif
        // Keep the screen awake while a session runs, if the user wants that.
        self.engine.$live.combineLatest(self.engine.$state.map { $0.settings.keepScreenOn }.removeDuplicates())
            .map { live, keep in live.running && keep }
            .removeDuplicates()
            .sink { on in UIApplication.shared.isIdleTimerDisabled = on }
            .store(in: &bag)
    }

    // MARK: jobs

    /// Starts one engine job unless something is already running.
    func start(_ what: String, _ block: @escaping @MainActor () async -> Void) {
        if engine.isRunning || job != nil { return }
        busy = true
        job = Task { @MainActor in
            await block()
            self.job = nil
            self.busy = false
            self.reschedule()
        }
    }

    func runPersona(_ id: String) { start("persona") { let r = await self.engine.runManual(id, Profiles.noiseFactory()); self.report(r) } }
    func runNow() { start("now") { let r = await self.engine.runAnyNow(Profiles.noiseFactory()); self.report(r) } }
    func scramble() { start("scramble") { let r = await self.engine.runScramble(Profiles.noiseFactory()); self.report(r) } }
    func stop() { engine.cancel(); job?.cancel() }

    func priceCheck(_ personaId: String, _ urls: [String]) {
        start("price") { _ = await self.engine.runPriceCheck(personaId, urls, Profiles.noiseFactory(), Profiles.freshFactory()) }
    }

    func linkedRun() {
        start("linked") {
            let r = await self.engine.runLinked(Profiles.linkedFactory(self.engine), { await Profiles.signedIn($0) }, localHour: IOSPlatform.localHour())
            self.report(r)
        }
    }

    func probeNow() { start("probe") { _ = await ProbeRun.once(self.engine, forceSeed: true) } }

    private func report(_ r: SessionSummary) { if let e = r.error { engine.log("Not started: \(e)") } }

    // MARK: Background mode (while the app is open)

    func setBackground(_ on: Bool) {
        engine.update { $0.with { $0.settings.backgroundEnabled = on; $0.nextSessionAt = 0 } }
        engine.log(on ? "Background mode on" : "Background mode off")
        reschedule()
    }

    func settingsChanged() {
        engine.update { $0.with { $0.nextSessionAt = 0 } }
        reschedule()
    }

    /// Decides what happens next: start a due session, wait, or do nothing (Background mode off).
    func reschedule() {
        timer?.cancel()
        timer = nil
        let st = engine.state
        if !st.settings.backgroundEnabled {
            schedulerStatus = ""
            if st.nextSessionAt != 0 { engine.update { $0.with { $0.nextSessionAt = 0 } } }
            submitBackgroundRequest()
            return
        }
        submitBackgroundRequest()
        if engine.isRunning || job != nil { return }
        let now = engine.now()
        var next = st.nextSessionAt
        if next == 0 {
            next = now + Scheduler.nextDelayMs(st.settings, .system())
            engine.update { $0.with { $0.nextSessionAt = next } }
        }
        if !isForeground {
            schedulerStatus = "Paused while Chaff is in the background"
            return
        }
        if now >= next {
            if let blocked = Scheduler.blockedReason(engine.state, Device.shared.conditions(), engine.today(), engine.catalog) {
                schedulerStatus = blocked
                arm(now + Scheduler.RECHECK_MS)
                return
            }
            engine.update { $0.with { $0.nextSessionAt = 0 } }
            schedulerStatus = "Starting a session"
            startScheduled()
        } else {
            let f = DateFormatter()
            f.timeStyle = .short
            f.dateStyle = .none
            let s = engine.state
            schedulerStatus = "Next session around \(f.string(from: Date(timeIntervalSince1970: Double(next) / 1000))) (\(s.backgroundToday.on(engine.today()).count) of \(s.settings.intensity.runsPerDay) today)"
            arm(next)
        }
        if engine.state.settings.probeEnabled { probeIfDue() }
    }

    /// A scheduled session: now and then a linked one when linked accounts are active and allowed.
    private func startScheduled() {
        let s = engine.state
        let linkedOk = LinkedRules.blocker(s.linked, engine.now(), IOSPlatform.localHour(), engine.today(), s.lastAnonymousRunAt) == nil
        if linkedOk && Double.random(in: 0..<1) < 0.5 { linkedRun() } else {
            start("background") { let r = await self.engine.runBackground(Profiles.noiseFactory()); self.report(r) }
        }
    }

    private func arm(_ at: Int) {
        timer = Task { @MainActor [weak self] in
            let wait = max(1_000, at - Int(Date().timeIntervalSince1970 * 1000))
            try? await Task.sleep(nanoseconds: UInt64(wait) * 1_000_000)
            if Task.isCancelled { return }
            self?.reschedule()
        }
    }

    /// Validation level 3 while the app is open: at most one probe run every 12 hours.
    private func probeIfDue() {
        let last = engine.state.probe.lastCycleAt
        if engine.now() - last < 12 * 3_600_000 || engine.isRunning || job != nil { return }
        if Device.shared.conditions().onWifi == false { return }
        start("probe") { _ = await ProbeRun.once(self.engine) }
    }

    // MARK: app lifecycle

    func didBecomeActive() {
        isForeground = true
        endBackgroundTime()
        reschedule()
    }

    /// iOS suspends apps soon after they leave the screen, and their web pages with them. A
    /// running session gets the short grace period iOS gives; when that ends, it is stopped.
    func didEnterBackground() {
        isForeground = false
        timer?.cancel()
        if engine.isRunning, bgTaskId == .invalid {
            bgTaskId = UIApplication.shared.beginBackgroundTask(withName: "chaff-session") { [weak self] in
                Task { @MainActor in
                    guard let self else { return }
                    if self.engine.isRunning {
                        self.engine.log("iOS paused Chaff in the background, so the session stopped")
                        self.stop()
                    }
                    self.endBackgroundTime()
                }
            }
        }
        submitBackgroundRequest()
    }

    private func endBackgroundTime() {
        if bgTaskId != .invalid { UIApplication.shared.endBackgroundTask(bgTaskId); bgTaskId = .invalid }
    }

    // MARK: charging window (BGProcessingTask)

    static func registerBackgroundTasks() {
        BGTaskScheduler.shared.register(forTaskWithIdentifier: BG_SESSION_TASK, using: nil) { task in
            guard let t = task as? BGProcessingTask else { task.setTaskCompleted(success: false); return }
            Task { @MainActor in AppModel.shared.handleBackground(t) }
        }
    }

    /// Asks iOS for a background run while charging, when the user allowed it; iOS picks the time.
    func submitBackgroundRequest() {
        let s = engine.state.settings
        BGTaskScheduler.shared.cancel(taskRequestWithIdentifier: Self.BG_SESSION_TASK)
        guard s.chargingWindowEnabled && (s.backgroundEnabled || s.probeEnabled) else { return }
        let req = BGProcessingTaskRequest(identifier: Self.BG_SESSION_TASK)
        req.requiresExternalPower = true
        req.requiresNetworkConnectivity = true
        let next = engine.state.nextSessionAt
        req.earliestBeginDate = next > 0 ? Date(timeIntervalSince1970: Double(next) / 1000) : Date(timeIntervalSinceNow: 15 * 60)
        try? BGTaskScheduler.shared.submit(req)
    }

    private func handleBackground(_ task: BGProcessingTask) {
        task.expirationHandler = { Task { @MainActor in AppModel.shared.stop() } }
        if engine.isRunning || job != nil { task.setTaskCompleted(success: false); return }
        let s = engine.state
        let conditions = Device.shared.conditions()
        let sessionDue = s.settings.backgroundEnabled && Scheduler.blockedReason(s, conditions, engine.today(), engine.catalog) == nil &&
            (s.nextSessionAt == 0 || engine.now() >= s.nextSessionAt)
        let probeDue = s.settings.probeEnabled && engine.now() - s.probe.lastCycleAt >= 12 * 3_600_000
        guard sessionDue || probeDue else { submitBackgroundRequest(); task.setTaskCompleted(success: true); return }
        start("charging window") {
            if sessionDue {
                self.engine.update { $0.with { $0.nextSessionAt = 0 } }
                let r = await self.engine.runBackground(Profiles.noiseFactory())
                self.report(r)
            }
            if probeDue && !self.engine.stopping { _ = await ProbeRun.once(self.engine) }
            task.setTaskCompleted(success: true)
        }
    }
}

/// One validation probe run: seed (if not done today), then one probe cycle.
@MainActor
enum ProbeRun {
    /// Up to two seeded personas that are switched on.
    static func personas(_ engine: ChaffEngine) -> [String] {
        let cfg = ChaffAssets.shared.probeConfig
        let eligible = Set(Planner.eligible(engine.catalog, engine.state).map { $0.id })
        return Array(cfg.seeds.keys.sorted().filter { eligible.contains($0) }.prefix(2))
    }

    static func once(_ engine: ChaffEngine, forceSeed: Bool = false) async -> ProbeCycle? {
        let cfg = ChaffAssets.shared.probeConfig
        let ids = personas(engine)
        if ids.isEmpty { engine.log("Validation probe: no seeded persona is switched on"); return nil }
        if forceSeed || engine.state.probe.lastSeedDay != engine.today() {
            _ = await engine.runProbeSeed(cfg, ids, Profiles.noiseFactory())
        }
        return await engine.runProbeCycle(cfg, ids, Profiles.probeFactory(), Profiles.controlFactory())
    }
}
