import Foundation

enum Step: Equatable, Hashable {
    /// Open one of the persona's sites directly (as if from a bookmark).
    case visit(String)
    /// Type a persona query into the search engine, then open one organic result.
    case search(String)

    var isSearch: Bool { if case .search = self { return true } else { return false } }
}

/// Timing of a session. `Pacing.human` for real runs; tests use `Pacing.instant`.
struct Pacing: Equatable {
    var dwellMinMs = 4_000
    var dwellMaxMs = 12_000
    var gapMinMs = 10_000
    var gapMaxMs = 30_000
    var scrollEveryMinMs = 1_200
    var scrollEveryMaxMs = 3_200
    var maxHops = 2
    /// Price check: how long to keep looking for prices, how often, and the pause between the two profiles.
    var pricePollForMs = 15_000
    var pricePollEveryMs = 1_500
    var priceSideGapMs = 3_000

    static let human = Pacing()
    static let instant = Pacing(dwellMinMs: 0, dwellMaxMs: 0, gapMinMs: 0, gapMaxMs: 0, scrollEveryMinMs: 0, scrollEveryMaxMs: 0,
                                maxHops: 2, pricePollForMs: 0, pricePollEveryMs: 0, priceSideGapMs: 0)
    /// Debug builds only: short dwells and gaps so a whole session can be checked in about a minute.
    static let fast = Pacing(dwellMinMs: 1_500, dwellMaxMs: 3_000, gapMinMs: 1_000, gapMaxMs: 2_000, scrollEveryMinMs: 700, scrollEveryMaxMs: 1_200)
}

enum Planner {
    static let MIN_STEPS = 5
    static let MAX_STEPS = 8

    /// Personas the user has switched on (any weight but Off).
    static func eligible(_ catalog: Catalog, _ s: ChaffState) -> [Persona] {
        catalog.personas.filter { s.settings.isOn($0) }
    }

    /// Weighted random persona: the user's per-persona weight, nudged towards personas that have
    /// run less (so the profile stays mixed rather than dominated by one interest).
    static func pickPersona(_ catalog: Catalog, _ s: ChaffState, _ rng: Rng) -> Persona? {
        let list = eligible(catalog, s)
        if list.isEmpty { return nil }
        let maxRuns = list.map { s.persona($0.id).runs }.max() ?? 0
        return Weighted.pick(list, { p in
            let base = s.settings.weightOf(p).value
            let behind = min(5, max(0, maxRuns - s.persona(p.id).runs))
            return base * (1.0 + Double(behind) * 0.2)
        }, rng)
    }

    /// 5 to 8 steps: mostly site visits, plus one or two searches when the persona has queries.
    /// Sites that are close to removal (have strikes) are tried less often.
    static func plan(_ persona: Persona, _ liveSites: [String], _ data: PersonaData, _ rng: Rng) -> [Step] {
        let total = MIN_STEPS + rng.nextInt(MAX_STEPS - MIN_STEPS + 1)
        let searches: Int
        if persona.searches.isEmpty {
            searches = 0
        } else if liveSites.isEmpty {
            searches = min(total, persona.searches.count)
        } else {
            searches = 1 + rng.nextInt(2)
        }
        let visits = min(total - searches, liveSites.count)
        let sites = Weighted.shuffle(liveSites, { 1.0 / Double(1 + (data.failures[$0] ?? 0)) }, rng).prefix(visits)
        let queries = rng.shuffled(persona.searches).prefix(searches)
        return rng.shuffled(sites.map { Step.visit($0) } + queries.map { Step.search($0) })
    }
}

/// Device conditions the platform reports when the scheduler asks whether it may run now.
struct Conditions: Equatable {
    var localHour: Int
    var onWifi: Bool
    var charging: Bool
    var idle: Bool
    var online: Bool = true
}

enum Scheduler {
    static let NO_PERSONAS = "No personas are switched on. Turn on at least one persona."

    /// Why a background session may not start now, or nil when it may. With `catalog`, also needs a persona switched on.
    static func blockedReason(_ s: ChaffState, _ c: Conditions, _ catalog: Catalog? = nil) -> String? {
        let st = s.settings
        if !st.backgroundEnabled { return "Background mode is off" }
        if let cat = catalog, Planner.eligible(cat, s).isEmpty { return NO_PERSONAS }
        if !c.online { return "Waiting for a connection" }
        if st.wifiOnly && !c.onWifi { return "Waiting for Wi-Fi" }
        if st.chargingOnly && !c.charging { return "Waiting for the charger" }
        if st.activeHoursEnabled && !inActiveHours(c.localHour, st.activeStartHour, st.activeEndHour) {
            return "Outside active hours (\(st.activeStartHour):00-\(st.activeEndHour):00)"
        }
        if st.onlyWhenIdle && !c.idle { return "Waiting until the phone is not in use" }
        return nil
    }

    /// Active hours may wrap past midnight (e.g. 22 to 6). start == end means all day.
    static func inActiveHours(_ hour: Int, _ start: Int, _ end: Int) -> Bool {
        if start == end { return true }
        if start < end { return hour >= start && hour < end }
        return hour >= start || hour < end
    }

    private static func activeHoursPerDay(_ st: Settings) -> Int {
        if !st.activeHoursEnabled || st.activeStartHour == st.activeEndHour { return 16 } // assume a waking day
        if st.activeStartHour < st.activeEndHour { return st.activeEndHour - st.activeStartHour }
        return 24 - st.activeStartHour + st.activeEndHour
    }

    /// The average wait between background sessions, in minutes: the active day divided by the
    /// intensity's pace. Pacing only; there is no daily ceiling.
    static func averageGapMinutes(_ st: Settings) -> Double {
        Double(activeHoursPerDay(st)) * 60.0 / Double(st.intensity.pace)
    }

    /// Random wait before the next background session: the average gap with +/-50% jitter,
    /// never under 5 minutes.
    static func nextDelayMs(_ st: Settings, _ rng: Rng) -> Int {
        let minutes = max(5.0, averageGapMinutes(st) * (0.5 + rng.nextDouble()))
        return Int(minutes * 60_000)
    }

    /// How long to wait before re-checking when blocked (conditions such as Wi-Fi can change any time).
    static let RECHECK_MS = 5 * 60_000
}
