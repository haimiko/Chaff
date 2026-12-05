import Foundation

enum Intensity: String, Codable, CaseIterable {
    case LOW, MEDIUM, HIGH
    var runsPerDay: Int {
        switch self {
        case .LOW: return 2
        case .MEDIUM: return 5
        case .HIGH: return 10
        }
    }
    var label: String { String(rawValue.prefix(1)) + rawValue.dropFirst().lowercased() }
}

enum PersonaWeight: String, Codable, CaseIterable {
    case OFF, LOW, NORMAL, HIGH
    var value: Double {
        switch self {
        case .OFF: return 0
        case .LOW: return 1
        case .NORMAL: return 2
        case .HIGH: return 4
        }
    }
    var label: String { String(rawValue.prefix(1)) + rawValue.dropFirst().lowercased() }
}

enum SearchEngine: String, Codable, CaseIterable {
    case DUCKDUCKGO, BING
    var label: String { self == .DUCKDUCKGO ? "DuckDuckGo" : "Bing" }
    func searchUrl(_ query: String) -> String {
        switch self {
        case .DUCKDUCKGO: return "https://html.duckduckgo.com/html/?q=" + Urls.encode(query)
        case .BING: return "https://www.bing.com/search?q=" + Urls.encode(query)
        }
    }
}

struct Settings: Codable, Equatable {
    var backgroundEnabled = false
    var intensity: Intensity = .MEDIUM
    var activeHoursEnabled = false
    var activeStartHour = 8
    var activeEndHour = 22
    var wifiOnly = true
    var chargingOnly = false
    /// Android's "only when the phone is not in use". iOS cannot run sessions with the screen off
    /// (except in the opt-in charging window), so the iOS app never sets this; kept for file parity.
    var onlyWhenIdle = false
    var searchEngine: SearchEngine = .DUCKDUCKGO
    /// Off by default: lets a persona add one new site per session found by a search.
    var discoveryEnabled = false
    var startOnBoot = false
    var personaWeights: [String: PersonaWeight] = [:]
    /// Validation level 3: seed and probe twice a day. Off by default.
    var probeEnabled = false
    /// iOS: keep the screen awake while a session runs in the foreground.
    var keepScreenOn = true
    /// iOS: let the system run sessions in the background while the phone charges (BGProcessingTask).
    var chargingWindowEnabled = false

    init() {}

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        let d = Settings()
        backgroundEnabled = c.value(.backgroundEnabled, d.backgroundEnabled)
        intensity = c.value(.intensity, d.intensity)
        activeHoursEnabled = c.value(.activeHoursEnabled, d.activeHoursEnabled)
        activeStartHour = c.value(.activeStartHour, d.activeStartHour)
        activeEndHour = c.value(.activeEndHour, d.activeEndHour)
        wifiOnly = c.value(.wifiOnly, d.wifiOnly)
        chargingOnly = c.value(.chargingOnly, d.chargingOnly)
        onlyWhenIdle = c.value(.onlyWhenIdle, d.onlyWhenIdle)
        searchEngine = c.value(.searchEngine, d.searchEngine)
        discoveryEnabled = c.value(.discoveryEnabled, d.discoveryEnabled)
        startOnBoot = c.value(.startOnBoot, d.startOnBoot)
        personaWeights = c.value(.personaWeights, d.personaWeights)
        probeEnabled = c.value(.probeEnabled, d.probeEnabled)
        keepScreenOn = c.value(.keepScreenOn, d.keepScreenOn)
        chargingWindowEnabled = c.value(.chargingWindowEnabled, d.chargingWindowEnabled)
    }

    /// The user's choice, else the default: Normal for defaultOn personas, Off for the rest.
    /// Sensitive personas are never on by default.
    func weightOf(_ p: Persona) -> PersonaWeight { personaWeights[p.id] ?? (p.defaultOn && !p.sensitive ? .NORMAL : .OFF) }

    /// On means any weight but Off.
    func isOn(_ p: Persona) -> Bool { weightOf(p) != .OFF }
}

struct PersonaData: Codable, Equatable {
    var added: [String] = []
    var removed: [String] = []
    var failures: [String: Int] = [:]
    var removedSinceAdd = 0
    var runs = 0
    var pages = 0
    var trackers = 0
    var lastRunAt = 0

    init(added: [String] = [], removed: [String] = [], failures: [String: Int] = [:], removedSinceAdd: Int = 0,
         runs: Int = 0, pages: Int = 0, trackers: Int = 0, lastRunAt: Int = 0) {
        self.added = added; self.removed = removed; self.failures = failures; self.removedSinceAdd = removedSinceAdd
        self.runs = runs; self.pages = pages; self.trackers = trackers; self.lastRunAt = lastRunAt
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        added = c.value(.added, [])
        removed = c.value(.removed, [])
        failures = c.value(.failures, [:])
        removedSinceAdd = c.value(.removedSinceAdd, 0)
        runs = c.value(.runs, 0)
        pages = c.value(.pages, 0)
        trackers = c.value(.trackers, 0)
        lastRunAt = c.value(.lastRunAt, 0)
    }
}

struct DayCount: Codable, Equatable {
    var day = ""
    var count = 0
    init(day: String = "", count: Int = 0) { self.day = day; self.count = count }
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        day = c.value(.day, ""); count = c.value(.count, 0)
    }
    func on(_ today: String) -> DayCount { day == today ? self : DayCount(day: today, count: 0) }
}

struct DayStats: Codable, Equatable {
    var day = ""
    var sessions = 0
    var pages = 0
    var trackers = 0
    init(day: String = "", sessions: Int = 0, pages: Int = 0, trackers: Int = 0) {
        self.day = day; self.sessions = sessions; self.pages = pages; self.trackers = trackers
    }
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        day = c.value(.day, ""); sessions = c.value(.sessions, 0); pages = c.value(.pages, 0); trackers = c.value(.trackers, 0)
    }
    func on(_ today: String) -> DayStats { day == today ? self : DayStats(day: today) }
}

struct Stats: Codable, Equatable {
    var sessions = 0
    var pages = 0
    var trackers = 0
    var today = DayStats()
    /// Local dates (YYYY-MM-DD) on which at least one page was visited.
    var activityDates: [String] = []
    /// Tracker domain -> number of pages on which it was contacted.
    var trackerDomains: [String: Int] = [:]
    var trackerCategories: [String: Int] = [:]
    /// Price checks (profile comparisons) completed.
    var priceChecks = 0

    init(sessions: Int = 0, pages: Int = 0, trackers: Int = 0, today: DayStats = DayStats(), activityDates: [String] = [],
         trackerDomains: [String: Int] = [:], trackerCategories: [String: Int] = [:], priceChecks: Int = 0) {
        self.sessions = sessions; self.pages = pages; self.trackers = trackers; self.today = today
        self.activityDates = activityDates; self.trackerDomains = trackerDomains
        self.trackerCategories = trackerCategories; self.priceChecks = priceChecks
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        sessions = c.value(.sessions, 0); pages = c.value(.pages, 0); trackers = c.value(.trackers, 0)
        today = c.value(.today, DayStats()); activityDates = c.value(.activityDates, [])
        trackerDomains = c.value(.trackerDomains, [:]); trackerCategories = c.value(.trackerCategories, [:])
        priceChecks = c.value(.priceChecks, 0)
    }
}

/// How much of the tracker traffic actually reaches trackers from this device and network. A page
/// "tries" a tracker when it requests it; the tracker is "unreachable" on that page when every
/// request to it failed to connect (typically a DNS ad blocker answering 0.0.0.0).
struct TrackerReach: Codable, Equatable {
    var tried = 0
    var unreachable = 0
    /// Unreachable tracker domains with counts (top 30 kept).
    var blocked: [String: Int] = [:]
    var since = 0

    init(tried: Int = 0, unreachable: Int = 0, blocked: [String: Int] = [:], since: Int = 0) {
        self.tried = tried; self.unreachable = unreachable; self.blocked = blocked; self.since = since
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        tried = c.value(.tried, 0); unreachable = c.value(.unreachable, 0)
        blocked = c.value(.blocked, [:]); since = c.value(.since, 0)
    }

    var unreachableShare: Double { tried == 0 ? 0 : Double(unreachable) / Double(tried) }

    func add(tried t: [String], unreachable u: [String], now: Int) -> TrackerReach {
        var b = blocked
        for d in u { b[d, default: 0] += 1 }
        let top = b.sorted { $0.value != $1.value ? $0.value > $1.value : $0.key < $1.key }.prefix(30)
        return TrackerReach(tried: tried + t.count, unreachable: unreachable + u.count,
                            blocked: Dictionary(uniqueKeysWithValues: top.map { ($0.key, $0.value) }),
                            since: since == 0 ? now : since)
    }

    /// Plain-language status, or nil before anything was measured.
    func summary() -> String? {
        if tried < 10 { return nil }
        let pct = Int(unreachableShare * 100)
        if pct >= 50 {
            return "Your network blocks most trackers: \(pct)% of tracker contacts never connected (likely a DNS ad blocker or filter). Chaff can only add noise for trackers that get through, so its tracker counts here are low; your network is already protecting you."
        }
        if pct >= 10 {
            return "Some trackers are blocked on this network: \(pct)% of tracker contacts never connected. Only trackers that connect are counted."
        }
        return "Trackers are reachable from this network (\(pct)% of tracker contacts failed to connect)."
    }
}

struct LogEntry: Codable, Equatable, Hashable {
    var at: Int
    var text: String
}

struct ChaffState: Codable, Equatable {
    /// Saved-state format; older files are upgraded by `Migration` when loaded.
    var version = Migration.CURRENT
    var settings = Settings()
    var personas: [String: PersonaData] = [:]
    var stats = Stats()
    var manualToday = DayCount()
    var backgroundToday = DayCount()
    var log: [LogEntry] = []
    var nextSessionAt = 0
    /// Recent price checks, newest last (at most 100).
    var priceChecks: [PriceCheckRecord] = []
    /// Domains a price check flagged, with the first reason.
    var flaggedDomains: [String: String] = [:]
    var linked = LinkedState()
    var probe = ProbeState()
    var reach = TrackerReach()

    init() {}

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        version = c.value(.version, Migration.CURRENT)
        settings = c.value(.settings, Settings())
        personas = c.value(.personas, [:])
        stats = c.value(.stats, Stats())
        manualToday = c.value(.manualToday, DayCount())
        backgroundToday = c.value(.backgroundToday, DayCount())
        log = c.value(.log, [])
        nextSessionAt = c.value(.nextSessionAt, 0)
        priceChecks = c.value(.priceChecks, [])
        flaggedDomains = c.value(.flaggedDomains, [:])
        linked = c.value(.linked, LinkedState())
        probe = c.value(.probe, ProbeState())
        reach = c.value(.reach, TrackerReach())
    }

    /// When the last anonymous session ended (approximately: the latest persona run).
    var lastAnonymousRunAt: Int { personas.values.map { $0.lastRunAt }.max() ?? 0 }

    func persona(_ id: String) -> PersonaData { personas[id] ?? PersonaData() }

    func withPersona(_ id: String, _ f: (PersonaData) -> PersonaData) -> ChaffState {
        var s = self
        s.personas[id] = f(persona(id))
        return s
    }

    func with(_ f: (inout ChaffState) -> Void) -> ChaffState { var s = self; f(&s); return s }

    func toJson() -> String {
        let e = JSONEncoder()
        e.outputFormatting = [.sortedKeys]
        return (try? e.encode(self)).map { String(decoding: $0, as: UTF8.self) } ?? "{}"
    }

    /// Tolerates a missing or corrupt file by starting fresh; upgrades older formats.
    static func fromJson(_ text: String?) -> ChaffState {
        guard let text = text, !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return ChaffState() }
        guard let s = try? JSONDecoder().decode(ChaffState.self, from: Data(text.utf8)) else { return ChaffState() }
        return Migration.upgrade(s)
    }
}
