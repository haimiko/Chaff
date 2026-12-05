import XCTest
@testable import Chaff

final class LedgerTests: XCTestCase {
    func testThreeStrikesRemoveASite() {
        var s = ChaffState()
        let url = testPersona.sites[0]
        for _ in 0..<2 {
            let (n, removed) = Ledger.recordSiteFailure(s, "p1", url)
            XCTAssertFalse(removed); s = n
        }
        XCTAssertEqual(2, s.persona("p1").failures[url])
        let (n, removed) = Ledger.recordSiteFailure(s, "p1", url)
        XCTAssertTrue(removed)
        s = n
        XCTAssertFalse(Ledger.liveSites(testPersona, s.persona("p1")).contains(url))
        XCTAssertEqual(1, s.persona("p1").removedSinceAdd)
        XCTAssertNil(s.persona("p1").failures[url])
    }

    func testSuccessClearsStrikes() {
        var s = Ledger.recordSiteFailure(ChaffState(), "p1", testPersona.sites[1]).0
        s = Ledger.recordSiteSuccess(s, "p1", testPersona.sites[1])
        XCTAssertTrue(s.persona("p1").failures.isEmpty)
    }

    func testAddSiteValidatesAndResetsCounter() {
        var s = ChaffState().withPersona("p1") { var d = $0; d.removedSinceAdd = 2; return d }
        if case .added = Ledger.addSite(s, testPersona, "not a url") { XCTFail("accepted a non-URL") }
        if case .added = Ledger.addSite(s, testPersona, testPersona.sites[0]) { XCTFail("accepted a duplicate") }
        guard case .added(let next, _) = Ledger.addSite(s, testPersona, "https://new.example/x") else { return XCTFail() }
        s = next
        XCTAssertEqual(0, s.persona("p1").removedSinceAdd)
        XCTAssertEqual("https://new.example/x", Ledger.liveSites(testPersona, s.persona("p1")).last)
    }

    func testAddSiteEvictsOldestBeyondFifty() {
        var s = ChaffState()
        for i in 1...50 {
            guard case .added(let n, _) = Ledger.addSite(s, testPersona, "https://add\(i).example/") else { return XCTFail() }
            s = n
        }
        let live = Ledger.liveSites(testPersona, s.persona("p1"))
        XCTAssertEqual(Ledger.MAX_SITES, live.count)
        // 6 shipped + 50 added = 56: the 6 shipped (oldest) were evicted first.
        XCTAssertTrue(testPersona.sites.allSatisfy { !live.contains($0) })
        XCTAssertEqual(Set(testPersona.sites), Set(s.persona("p1").removed))
        guard case .added(let r, let evicted) = Ledger.addSite(s, testPersona, "https://add51.example/") else { return XCTFail() }
        XCTAssertEqual(["https://add1.example/"], evicted)
        XCTAssertFalse(r.persona("p1").added.contains("https://add1.example/"))
    }

    func testRecordPageCountsDistinctTrackers() {
        let hits = [TrackerHit(domain: "doubleclick.net", company: "Google", category: "advertising"),
                    TrackerHit(domain: "doubleclick.net", company: "Google", category: "advertising"),
                    TrackerHit(domain: "hotjar.com", company: "Hotjar", category: "session_replay")]
        var s = Ledger.recordPage(ChaffState(), "p1", hits, "2026-12-04")
        s = Ledger.recordPage(s, "p1", [], "2026-12-04")
        XCTAssertEqual(2, s.stats.pages)
        XCTAssertEqual(2, s.stats.trackers)
        XCTAssertEqual(1, s.stats.trackerDomains["doubleclick.net"])
        XCTAssertEqual(1, s.stats.trackerCategories["session_replay"])
        XCTAssertEqual(["2026-12-04"], s.stats.activityDates)
        XCTAssertEqual(DayStats(day: "2026-12-04", sessions: 0, pages: 2, trackers: 2), s.stats.today)
        XCTAssertEqual(2, s.persona("p1").pages)
        // A new day resets today's numbers only.
        s = Ledger.recordPage(s, "p1", [], "2026-12-05")
        XCTAssertEqual(DayStats(day: "2026-12-05", sessions: 0, pages: 1, trackers: 0), s.stats.today)
        XCTAssertEqual(3, s.stats.pages)
    }

    func testRunsOnlyCountWithPages() {
        var s = Ledger.recordRun(ChaffState(), "p1", 0, 1, "2026-12-04")
        XCTAssertEqual(0, s.stats.sessions)
        s = Ledger.recordRun(s, "p1", 3, 5, "2026-12-04")
        XCTAssertEqual(1, s.stats.sessions)
        XCTAssertEqual(1, s.persona("p1").runs)
        XCTAssertEqual(5, s.persona("p1").lastRunAt)
    }

    func testManualBudgetResetsDaily() {
        var s = ChaffState()
        for _ in 0..<10 { s = Ledger.chargeManual(s, "2026-12-04") }
        XCTAssertEqual(0, Ledger.manualRemaining(s, "2026-12-04"))
        XCTAssertEqual(10, Ledger.manualRemaining(s, "2026-12-05"))
    }

    func testLogIsBounded() {
        var s = ChaffState()
        for i in 0..<(Ledger.LOG_LIMIT + 20) { s = Ledger.log(s, i, "line \(i)") }
        XCTAssertEqual(Ledger.LOG_LIMIT, s.log.count)
        XCTAssertEqual("line \(Ledger.LOG_LIMIT + 19)", s.log.last?.text)
    }

    func testStateRoundTripsAndToleratesGarbage() {
        var start = ChaffState()
        start.settings.intensity = .HIGH
        let s = Ledger.recordPage(start, "p1", [], "2026-12-04")
        XCTAssertEqual(s, ChaffState.fromJson(s.toJson()))
        XCTAssertEqual(ChaffState(), ChaffState.fromJson("{not json"))
        XCTAssertEqual(ChaffState(), ChaffState.fromJson(nil))
    }
}

final class ProgressTests: XCTestCase {
    func testDatesRoundTrip() {
        XCTAssertEqual(0, Dates.toEpochDay("1970-01-01"))
        for d in ["2024-02-29", "2026-12-04", "2000-03-01", "1999-12-31"] { XCTAssertEqual(d, Dates.fromEpochDay(Dates.toEpochDay(d)!)) }
        XCTAssertEqual("2025-01-01", Dates.fromEpochDay(Dates.toEpochDay("2024-12-31")! + 1))
        XCTAssertNil(Dates.toEpochDay("2026-13-01"))
    }

    func testStreaks() {
        XCTAssertEqual(0, Progress.streak([], "2026-12-04"))
        XCTAssertEqual(3, Progress.streak(["2026-12-02", "2026-12-03", "2026-12-04"], "2026-12-04"))
        // Today not yet active: the streak through yesterday still counts.
        XCTAssertEqual(2, Progress.streak(["2026-12-02", "2026-12-03"], "2026-12-04"))
        XCTAssertEqual(0, Progress.streak(["2026-12-01"], "2026-12-04"))
        XCTAssertEqual(2, Progress.streak(["2026-12-31", "2027-01-01"], "2027-01-01"))
    }
}

final class PlannerTests: XCTestCase {
    let catalog = Catalog([testPersona, testPersona.with { $0.id = "dormant"; $0.defaultOn = false }, testPersona.with { $0.id = "p3" }])

    func testPlanHasFiveToEightStepsWithSearches() {
        let rng = Rng(seed: 11)
        for _ in 0..<200 {
            let steps = Planner.plan(testPersona, testPersona.sites, PersonaData(), rng)
            XCTAssertTrue((5...8).contains(steps.count), "size \(steps.count)")
            let searches = steps.filter { $0.isSearch }.count
            XCTAssertTrue((1...2).contains(searches))
            XCTAssertEqual(steps.count, Set(steps).count)
        }
    }

    func testPlanWithNoSitesUsesSearches() {
        let steps = Planner.plan(testPersona, [], PersonaData(), Rng(seed: 1))
        XCTAssertFalse(steps.isEmpty)
        XCTAssertTrue(steps.allSatisfy { $0.isSearch })
    }

    func testPickUsesOnlyPersonasThatAreOn() {
        // "dormant" is not defaultOn, so it is off until the user turns it on.
        var s = ChaffState()
        s.settings.personaWeights = ["p3": .OFF]
        let rng = Rng(seed: 5)
        for _ in 0..<100 { XCTAssertEqual("p1", Planner.pickPersona(catalog, s, rng)!.id) }
        var none = ChaffState()
        none.settings.personaWeights = ["p1": .OFF, "p3": .OFF]
        XCTAssertNil(Planner.pickPersona(catalog, none, rng))
        XCTAssertTrue(Planner.eligible(catalog, none).isEmpty)
        // Any weight but Off counts as on.
        let dormantLow = none.with { $0.settings.personaWeights["dormant"] = .LOW }
        XCTAssertEqual("dormant", Planner.pickPersona(catalog, dormantLow, rng)!.id)
    }

    func testSchedulerGates() {
        let ok = Conditions(localHour: 12, onWifi: true, charging: false, idle: false)
        var on = ChaffState()
        on.settings.backgroundEnabled = true
        XCTAssertEqual("Background mode is off", Scheduler.blockedReason(ChaffState(), ok, "d"))
        XCTAssertNil(Scheduler.blockedReason(on, ok, "d"))
        var noWifi = ok; noWifi.onWifi = false
        XCTAssertEqual("Waiting for Wi-Fi", Scheduler.blockedReason(on, noWifi, "d"))
        XCTAssertNil(Scheduler.blockedReason(on.with { $0.settings.wifiOnly = false }, noWifi, "d"))
        XCTAssertEqual("Waiting for the charger", Scheduler.blockedReason(on.with { $0.settings.chargingOnly = true }, ok, "d"))
        XCTAssertNotNil(Scheduler.blockedReason(on.with { $0.settings.onlyWhenIdle = true }, ok, "d"))
        let hours = on.with { $0.settings.activeHoursEnabled = true; $0.settings.activeStartHour = 9; $0.settings.activeEndHour = 17 }
        var evening = ok; evening.localHour = 20
        XCTAssertNotNil(Scheduler.blockedReason(hours, evening, "d"))
        let full = on.with { $0.backgroundToday = DayCount(day: "d", count: 5) }
        XCTAssertEqual("Done for today (5 sessions)", Scheduler.blockedReason(full, ok, "d"))
        XCTAssertNil(Scheduler.blockedReason(full, ok, "next-day"))
        var offline = ok; offline.online = false
        XCTAssertEqual("Waiting for a connection", Scheduler.blockedReason(on, offline, "d"))
        // With the catalogue: at least one persona must be on.
        XCTAssertNil(Scheduler.blockedReason(on, ok, "d", catalog))
        let allOff = on.with { $0.settings.personaWeights = ["p1": .OFF, "p3": .OFF] }
        XCTAssertEqual(Scheduler.NO_PERSONAS, Scheduler.blockedReason(allOff, ok, "d", catalog))
    }

    func testActiveHoursWrap() {
        XCTAssertTrue(Scheduler.inActiveHours(23, 22, 6))
        XCTAssertTrue(Scheduler.inActiveHours(3, 22, 6))
        XCTAssertFalse(Scheduler.inActiveHours(12, 22, 6))
        XCTAssertTrue(Scheduler.inActiveHours(12, 7, 7))
        XCTAssertFalse(Scheduler.inActiveHours(17, 9, 17))
    }

    func testDelaysSpreadSessionsOverTheDay() {
        let rng = Rng(seed: 9)
        var st = Settings()
        st.intensity = .MEDIUM // 16h / 5 = 192 min, jitter 96..288
        for _ in 0..<200 {
            let m = Double(Scheduler.nextDelayMs(st, rng)) / 60_000.0
            XCTAssertTrue((96.0...288.0).contains(m), "\(m)")
        }
        var high = Settings()
        high.intensity = .HIGH; high.activeHoursEnabled = true; high.activeStartHour = 9; high.activeEndHour = 10
        for _ in 0..<50 { XCTAssertTrue(Scheduler.nextDelayMs(high, rng) >= 5 * 60_000) }
    }
}
