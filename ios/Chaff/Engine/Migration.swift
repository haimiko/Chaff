import Foundation

/// Upgrades saved state from older app versions so nobody's choices or counts are lost.
///
/// Version 1 had points and persona unlocks, and its own persona ids. Version 2 uses the shared
/// persona catalogue: some ids were merged with the desktop app's, every persona has an on/off
/// switch, and only the catalogue's defaultOn personas are on after a fresh install. Points were
/// never stored (they were computed), so there is nothing to delete; old files with stray point
/// or rank fields still load because unknown fields are ignored.
enum Migration {
    static let CURRENT = 2

    /// Version 1 persona id -> shared catalogue id.
    static let RENAMED: [String: String] = [
        "home-baker": "sourdough-baker",
        "homeowner": "suburban-homeowner",
        "chess-climber": "chess-regular",
        "expecting": "parent-to-be",
        "crypto": "day-trader",
        "plant-collector": "plant-parent",
        "synth-tinkerer": "synth-collector",
    ]

    /// Version 1's non-sensitive personas and the points each needed. A version 1 persona with no
    /// explicit weight ran at Normal once unlocked, so it stays on; one still locked had never run
    /// and now follows the catalogue default. Sensitive personas were off unless chosen, as now.
    private static let V1_UNLOCK_POINTS: [(String, Int)] = [
        ("birder", 0), ("home-baker", 0), ("stargazer", 0), ("chess-climber", 0), ("homeowner", 0),
        ("fly-fisher", 300), ("beekeeper", 600), ("synth-tinkerer", 1000), ("plant-collector", 1500),
        ("ham-radio", 2200), ("quilter", 3000), ("bike-tourer", 4000), ("woodworker", 5000),
    ]

    /// Version 1's point formula, used only to tell which personas were unlocked.
    private static func v1Points(_ s: ChaffState) -> Int {
        s.stats.pages * 10 + s.stats.trackers + s.stats.priceChecks * 10 + s.flaggedDomains.count * 250
    }

    static func newId(_ id: String) -> String { RENAMED[id] ?? id }

    static func upgrade(_ s: ChaffState) -> ChaffState { s.version >= CURRENT ? s : fromV1(s) }

    /// Renames keys; when an old and a new id both appear, the new id's entry wins.
    private static func renameKeys<V>(_ m: [String: V]) -> [String: V] {
        var out: [String: V] = [:]
        for (k, v) in m where RENAMED[k] != nil { out[newId(k)] = v }
        for (k, v) in m where RENAMED[k] == nil { out[k] = v }
        return out
    }

    private static func fromV1(_ s: ChaffState) -> ChaffState {
        let points = v1Points(s)
        var weights = renameKeys(s.settings.personaWeights)
        for (old, need) in V1_UNLOCK_POINTS {
            let id = newId(old)
            if points >= need && weights[id] == nil { weights[id] = .NORMAL }
        }
        var next = s
        next.version = CURRENT
        next.settings.personaWeights = weights
        next.personas = renameKeys(s.personas)
        next.priceChecks = s.priceChecks.map { r in var n = r; n.personaId = newId(r.personaId); return n }
        next.probe.seededPersonas = Ledger.distinct(s.probe.seededPersonas.map(newId))
        next.linked.log = s.linked.log.map { e in var n = e; n.personaId = newId(e.personaId); return n }
        return next
    }
}
