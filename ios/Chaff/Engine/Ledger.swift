import Foundation

/// Pure state transitions: URL health (three strikes), user-added sites, stats, the activity log
/// and daily counters. Everything returns a new `ChaffState`; the engine persists it.
enum Ledger {
    static let STRIKES_TO_REMOVE = 3
    static let MAX_SITES = 50
    static let MANUAL_SESSIONS_PER_DAY = 10
    static let LOG_LIMIT = 300
    static let REMOVED_BEFORE_ADD_PROMPT = 2

    /// The persona's effective site list: shipped sites minus removed ones, plus user/discovered additions.
    static func liveSites(_ persona: Persona, _ data: PersonaData) -> [String] {
        let removed = Set(data.removed)
        var out = persona.sites.filter { !removed.contains($0) }
        for a in data.added where !out.contains(a) { out.append(a) }
        return out
    }

    static func recordSiteSuccess(_ s: ChaffState, _ personaId: String, _ url: String) -> ChaffState {
        if s.persona(personaId).failures[url] == nil { return s }
        return s.withPersona(personaId) { var d = $0; d.failures[url] = nil; return d }
    }

    /// Adds a strike. Returns the new state and whether this strike removed the site from rotation.
    static func recordSiteFailure(_ s: ChaffState, _ personaId: String, _ url: String) -> (ChaffState, Bool) {
        let n = (s.persona(personaId).failures[url] ?? 0) + 1
        if n < STRIKES_TO_REMOVE {
            return (s.withPersona(personaId) { var d = $0; d.failures[url] = n; return d }, false)
        }
        let next = s.withPersona(personaId) { old in
            var d = old
            if d.added.contains(url) {
                d.added.removeAll { $0 == url }
            } else {
                d.removed = distinct(d.removed + [url])
            }
            d.failures[url] = nil
            d.removedSinceAdd = old.removedSinceAdd + 1
            return d
        }
        return (next, true)
    }

    enum AddResult {
        case added(ChaffState, evicted: [String])
        case rejected(String)
    }

    /// Adds a site (by the user, or by discovery). Keeps at most `MAX_SITES`, evicting the oldest first.
    static func addSite(_ s: ChaffState, _ persona: Persona, _ rawUrl: String) -> AddResult {
        guard let parsed = Urls.parse(rawUrl.trimmingCharacters(in: .whitespacesAndNewlines)) else {
            return .rejected("Enter a full http:// or https:// address.")
        }
        let url = parsed.string
        let d = s.persona(persona.id)
        let live = liveSites(persona, d)
        if live.contains(url) { return .rejected("That site is already in this persona's list.") }
        var added = d.added + [url]
        var removed = d.removed.filter { $0 != url }
        var list = live + [url]
        var evicted: [String] = []
        while list.count > MAX_SITES {
            let e = list.removeFirst()
            evicted.append(e)
            if added.contains(e) { added.removeAll { $0 == e } } else { removed.append(e) }
        }
        let next = s.withPersona(persona.id) { old in
            var n = old
            n.added = added
            n.removed = distinct(removed)
            n.removedSinceAdd = 0
            n.failures[url] = nil
            return n
        }
        return .added(next, evicted: evicted)
    }

    /// One page fed to trackers: `trackers` are the tracker hits it contacted (deduplicated here).
    static func recordPage(_ s: ChaffState, _ personaId: String, _ trackers: [TrackerHit], _ today: String) -> ChaffState {
        var seen = Set<String>()
        let unique = trackers.filter { seen.insert($0.domain).inserted }
        var st = s.stats
        for t in unique {
            st.trackerDomains[t.domain, default: 0] += 1
            st.trackerCategories[t.category, default: 0] += 1
        }
        var day = st.today.on(today)
        day.pages += 1
        day.trackers += unique.count
        st.pages += 1
        st.trackers += unique.count
        st.today = day
        if !st.activityDates.contains(today) { st.activityDates = Array((st.activityDates + [today]).suffix(400)) }
        var next = s
        next.stats = st
        return next.withPersona(personaId) { var d = $0; d.pages += 1; d.trackers += unique.count; return d }
    }

    /// Called once per persona per session. Only sessions that visited something count as a run.
    static func recordRun(_ s: ChaffState, _ personaId: String, _ pagesVisited: Int, _ now: Int, _ today: String) -> ChaffState {
        if pagesVisited <= 0 { return s }
        var next = s
        var day = s.stats.today.on(today)
        day.sessions += 1
        next.stats.sessions += 1
        next.stats.today = day
        return next.withPersona(personaId) { var d = $0; d.runs += 1; d.lastRunAt = now; return d }
    }

    static func log(_ s: ChaffState, _ now: Int, _ text: String) -> ChaffState {
        var next = s
        next.log = Array((s.log + [LogEntry(at: now, text: text)]).suffix(LOG_LIMIT))
        return next
    }

    static func manualRemaining(_ s: ChaffState, _ today: String) -> Int {
        max(0, MANUAL_SESSIONS_PER_DAY - s.manualToday.on(today).count)
    }

    static func chargeManual(_ s: ChaffState, _ today: String) -> ChaffState {
        var next = s
        var d = s.manualToday.on(today)
        d.count += 1
        next.manualToday = d
        return next
    }

    static func chargeBackground(_ s: ChaffState, _ today: String) -> ChaffState {
        var next = s
        var d = s.backgroundToday.on(today)
        d.count += 1
        next.backgroundToday = d
        return next
    }

    static func resetStats(_ s: ChaffState) -> ChaffState {
        var next = s
        next.stats = Stats()
        next.personas = s.personas.mapValues { d in
            var n = d
            n.runs = 0; n.pages = 0; n.trackers = 0; n.lastRunAt = 0
            return n
        }
        next.manualToday = DayCount()
        next.backgroundToday = DayCount()
        next.log = []
        next.priceChecks = []
        next.flaggedDomains = [:]
        next.reach = TrackerReach()
        return next
    }

    static func distinct(_ items: [String]) -> [String] {
        var seen = Set<String>()
        return items.filter { seen.insert($0).inserted }
    }
}

/// The activity streak.
enum Progress {
    /// Consecutive days with activity ending today, or ending yesterday when today has none yet.
    /// Dates are local calendar dates (YYYY-MM-DD) throughout.
    static func streak(_ activityDates: [String], _ today: String) -> Int {
        let set = Set(activityDates.compactMap { Dates.toEpochDay($0) })
        guard var cursor = Dates.toEpochDay(today) else { return 0 }
        if !set.contains(cursor) { cursor -= 1 }
        var n = 0
        while set.contains(cursor) { n += 1; cursor -= 1 }
        return n
    }
}

/// Civil-date arithmetic without platform date libraries (proleptic Gregorian).
enum Dates {
    static func toEpochDay(_ date: String) -> Int? {
        let p = date.split(separator: "-", omittingEmptySubsequences: false)
        guard p.count == 3, let y0 = Int(p[0]), let m = Int(p[1]), let d = Int(p[2]) else { return nil }
        guard (1...12).contains(m), (1...31).contains(d) else { return nil }
        let y = m <= 2 ? y0 - 1 : y0
        let era = (y >= 0 ? y : y - 399) / 400
        let yoe = y - era * 400
        let doy = (153 * (m > 2 ? m - 3 : m + 9) + 2) / 5 + d - 1
        let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy
        return era * 146_097 + doe - 719_468
    }

    static func fromEpochDay(_ day: Int) -> String {
        let z = day + 719_468
        let era = (z >= 0 ? z : z - 146_096) / 146_097
        let doe = z - era * 146_097
        let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146_096) / 365
        let doy = doe - (365 * yoe + yoe / 4 - yoe / 100)
        let mp = (5 * doy + 2) / 153
        let d = doy - (153 * mp + 2) / 5 + 1
        let m = mp < 10 ? mp + 3 : mp - 9
        let y = yoe + era * 400 + (m <= 2 ? 1 : 0)
        return String(format: "%04d-%02d-%02d", y, m, d)
    }
}
