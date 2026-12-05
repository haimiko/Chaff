import XCTest
@testable import Chaff

/// Saved state from version 1 (points, unlocks, old persona ids) upgrades without losing choices.
final class MigrationTests: XCTestCase {
    private func p(_ id: String, _ defaultOn: Bool = false, sensitive: Bool = false) -> Persona {
        Persona(id: id, name: id, sites: ["https://\(id).example/"], sensitive: sensitive, defaultOn: defaultOn)
    }

    // The shared catalogue's ids that matter here, with its defaults.
    private lazy var catalog = Catalog([
        p("sourdough-baker", true), p("suburban-homeowner", true), p("chess-regular", true), p("plant-parent", true),
        p("fly-fisher", true), p("stargazer", true), p("birder"), p("beekeeper"), p("woodworker"), p("synth-collector"),
        p("parent-to-be", sensitive: true), p("day-trader", sensitive: true), p("gut-health", sensitive: true), p("van-lifer"),
    ])

    /// A version 1 file, with stray point and rank fields as an older build might have left.
    private let v1 = """
        {"version":1,"points":4321,"rank":"Static",
         "settings":{"backgroundEnabled":true,"personaWeights":{"home-baker":"HIGH","birder":"OFF","expecting":"LOW","woodworker":"LOW"}},
         "personas":{"home-baker":{"runs":4,"pages":20,"trackers":90},"chess-climber":{"runs":1,"pages":5},"plant-collector":{"added":["https://x.example/"]}},
         "stats":{"sessions":5,"pages":120,"trackers":300,"points":4321,"rankTitle":"Static","activityDates":["2026-12-03","2026-12-04"]},
         "priceChecks":[{"at":1,"url":"https://s.example/","personaId":"synth-tinkerer","noise":{},"fresh":{}}],
         "probe":{"seededPersonas":["home-baker","fly-fisher"]},
         "linked":{"log":[{"at":2,"personaId":"crypto","providers":[],"domains":[],"pages":1}]}}
        """

    func testVersionOneFileUpgrades() throws {
        let s = ChaffState.fromJson(v1)
        XCTAssertEqual(Migration.CURRENT, s.version)
        XCTAssertTrue(s.settings.backgroundEnabled)
        // Stats and per-persona data survive, under the new ids.
        XCTAssertEqual(120, s.stats.pages)
        XCTAssertEqual(300, s.stats.trackers)
        XCTAssertEqual(2, s.stats.activityDates.count)
        XCTAssertEqual(4, s.persona("sourdough-baker").runs)
        XCTAssertEqual(1, s.persona("chess-regular").runs)
        XCTAssertEqual(["https://x.example/"], s.persona("plant-parent").added)
        XCTAssertNil(s.personas["home-baker"])
        XCTAssertEqual(["synth-collector"], s.priceChecks.map { $0.personaId })
        XCTAssertEqual(["sourdough-baker", "fly-fisher"], s.probe.seededPersonas)
        XCTAssertEqual(["day-trader"], s.linked.log.map { $0.personaId })

        let w = s.settings
        func on(_ id: String) -> Bool { w.isOn(catalog[id]!) }
        // Explicit choices are kept, under the new ids.
        XCTAssertEqual(.HIGH, w.weightOf(catalog["sourdough-baker"]!))
        XCTAssertFalse(on("birder"))
        XCTAssertEqual(.LOW, w.weightOf(catalog["parent-to-be"]!))
        // 120 pages, 300 trackers = 1500 version 1 points: personas unlocked by then ran at Normal and stay on.
        XCTAssertTrue(on("chess-regular") && on("suburban-homeowner") && on("stargazer"))
        XCTAssertTrue(on("beekeeper")) // unlocked at 600, not defaultOn: kept on
        XCTAssertTrue(on("plant-parent")) // unlocked at 1500
        XCTAssertTrue(on("synth-collector")) // unlocked at 1000
        // Woodworker was still locked (5000) but the user had chosen Low for it: the choice is kept.
        XCTAssertEqual(.LOW, w.weightOf(catalog["woodworker"]!))
        // Sensitive personas stay off unless the user chose them.
        XCTAssertFalse(on("day-trader"))
        XCTAssertFalse(on("gut-health"))
        // New to this install: off unless defaultOn.
        XCTAssertFalse(on("van-lifer"))
    }

    func testLockedVersionOnePersonasFollowTheNewDefaults() {
        // 0 points: only version 1's free personas had run.
        let w = ChaffState.fromJson(#"{"version":1,"settings":{}}"#).settings
        func on(_ id: String) -> Bool { w.isOn(catalog[id]!) }
        XCTAssertTrue(on("birder")) // free in version 1, not defaultOn now: stays on for this user
        XCTAssertTrue(on("sourdough-baker") && on("chess-regular"))
        XCTAssertTrue(on("fly-fisher")) // was locked; defaultOn now
        XCTAssertFalse(on("beekeeper") || on("woodworker") || on("synth-collector")) // were locked, not defaultOn
        XCTAssertFalse(on("parent-to-be") || on("day-trader") || on("gut-health"))
    }

    func testFreshAndCurrentStateAreNotMigrated() {
        let fresh = ChaffState.fromJson(nil)
        XCTAssertEqual(Migration.CURRENT, fresh.version)
        XCTAssertTrue(fresh.settings.personaWeights.isEmpty)
        XCTAssertFalse(fresh.settings.isOn(catalog["birder"]!))
        XCTAssertEqual(["sourdough-baker", "suburban-homeowner", "chess-regular", "plant-parent", "fly-fisher", "stargazer"],
                       Planner.eligible(catalog, fresh).map { $0.id })
        // A current file is loaded as is; a second load does not re-run the migration.
        let once = ChaffState.fromJson(v1)
        XCTAssertEqual(once, ChaffState.fromJson(once.toJson()))
        let current = ChaffState.fromJson(#"{"version":2,"settings":{"personaWeights":{"birder":"OFF"}}}"#)
        XCTAssertEqual(["birder": .OFF], current.settings.personaWeights)
    }

    func testOldAndNewIdTogetherKeepTheNewOne() {
        let s = ChaffState.fromJson(#"{"version":1,"personas":{"home-baker":{"runs":1},"sourdough-baker":{"runs":7}},"settings":{"personaWeights":{"crypto":"HIGH","day-trader":"LOW"}}}"#)
        XCTAssertEqual(7, s.persona("sourdough-baker").runs)
        XCTAssertEqual(.LOW, s.settings.personaWeights["day-trader"])
        XCTAssertNil(s.settings.personaWeights["crypto"])
    }

    func testEveryRenamedIdExistsInTheCatalogue() {
        for id in Migration.RENAMED.values { XCTAssertNotNil(catalog[id], id) }
        XCTAssertEqual("sourdough-baker", Migration.newId("home-baker"))
        XCTAssertEqual("birder", Migration.newId("birder"))
    }
}
