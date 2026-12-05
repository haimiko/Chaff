import XCTest
@testable import Chaff

@MainActor
final class EngineTests: XCTestCase {
    let trackers = trackerList("""
        {"categories":{"advertising":{"label":"Advertising","description":"ads"}},
         "domains":{"doubleclick.net":["Google","advertising"],"criteo.com":["Criteo","advertising"],"facebook.com/tr":["Meta","social"]}}
        """)
    let persona = testPersona.with { $0.sites = ["https://a.example/", "https://b.example/", "https://c.example/", "https://d.example/", "https://e.example/"] }
    var catalog: Catalog {
        Catalog([persona, persona.with { $0.id = "p2"; $0.name = "Second"; $0.sites = ["https://z.example/"] },
                 persona.with { $0.id = "dormant"; $0.defaultOn = false }])
    }

    func engine(_ platform: MemoryPlatform = MemoryPlatform(), seed: UInt64 = 1) -> ChaffEngine {
        ChaffEngine(catalog: catalog, trackers: trackers, platform: platform, rng: Rng(seed: seed), pacing: .instant)
    }

    let trackerReqs = ["https://stats.g.doubleclick.net/pixel", "https://static.criteo.com/js", "https://www.facebook.com/tr?id=1", "https://cdn.a.example/app.js"]

    func testManualSessionVisitsPagesAndCountsTrackers() async {
        let p = MemoryPlatform()
        let e = engine(p)
        var pages: [String: FakePage] = [:]
        for site in persona.sites {
            pages[site] = FakePage(links: [site + "article-1", site + "cart", "https://elsewhere.example/x"], requests: trackerReqs)
        }
        pages["https://html.duckduckgo.com/"] = FakePage(hits: [
            SearchHit(href: "https://ads.example/promo", ad: true),
            SearchHit(href: "//duckduckgo.com/l/?uddg=https%3A%2F%2Fresult.example%2Fpage", ad: false),
        ])
        let b = FakeBrowser(pages)
        let r = await e.runManual("p1") { _ in b }
        XCTAssertNil(r.error)
        XCTAssertFalse(r.cancelled)
        XCTAssertTrue(b.closed)
        XCTAssertTrue(r.pages >= 5, "pages \(r.pages)")
        let s = e.state
        XCTAssertEqual(r.pages, s.stats.pages)
        XCTAssertEqual(1, s.stats.sessions)
        XCTAssertEqual(1, s.persona("p1").runs)
        XCTAssertEqual(1, s.manualToday.count)
        // Every landing page and hop contacted 3 distinct tracker domains.
        XCTAssertTrue(Set(s.stats.trackerDomains.keys).isSuperset(of: ["doubleclick.net", "criteo.com", "facebook.com/tr"]))
        // Unsafe links (cart, other host) are never followed; searches never click ads.
        XCTAssertTrue(b.loads.allSatisfy { !$0.url.hasSuffix("/cart") && !$0.url.hasPrefix("https://elsewhere") && !$0.url.hasPrefix("https://ads.") })
        // Hops carry the real previous page as referrer.
        for l in b.loads where l.url.hasSuffix("article-1") { XCTAssertNotNil(l.referrer) }
        XCTAssertTrue(b.scrolls > 0)
        XCTAssertFalse(e.live.running)
        // State was persisted and reloads identically.
        XCTAssertEqual(s, ChaffState.fromJson(p.stored))
    }

    func testSearchOpensAnOrganicResult() async {
        let serp = FakePage(hits: [
            SearchHit(href: "https://ad.example/", ad: true),
            SearchHit(href: "https://www.youtube.com/watch?v=1", ad: false),
            SearchHit(href: "//duckduckgo.com/l/?uddg=https%3A%2F%2Fresult.example%2Fpage&rut=x", ad: false),
        ])
        let onlySearch = persona.with { $0.sites = [] }
        let e = ChaffEngine(catalog: Catalog([onlySearch]), trackers: trackers, platform: MemoryPlatform(), rng: Rng(seed: 2), pacing: .instant)
        let b = FakeBrowser(["https://html.duckduckgo.com/": serp])
        _ = await e.runManual("p1") { _ in b }
        let result = b.loads.first { $0.url == "https://result.example/page" }
        XCTAssertNotNil(result, "\(b.loads)")
        XCTAssertTrue(result?.referrer?.hasPrefix("https://html.duckduckgo.com/html/?q=") == true)
        XCTAssertTrue(b.loads.allSatisfy { !$0.url.contains("youtube") && !$0.url.contains("ad.example") })
    }

    func testFailingAndChallengedSitesTakeStrikesAndAreRemoved() async {
        // No searches: five sites and five to eight steps, so every session visits all five sites.
        let e = ChaffEngine(catalog: Catalog([persona.with { $0.searches = [] }]), trackers: trackers, platform: MemoryPlatform(), rng: Rng(seed: 4), pacing: .instant)
        let pages = [
            "https://a.example/": FakePage(fails: true),
            "https://b.example/": FakePage(title: "Just a moment...", text: "Checking your browser"),
        ]
        for _ in 0..<3 {
            e.update { $0.with { $0.manualToday = DayCount() } }
            _ = await e.runManual("p1") { _ in FakeBrowser(pages) }
        }
        let live = e.liveSites("p1")
        XCTAssertFalse(live.contains("https://a.example/"))
        XCTAssertFalse(live.contains("https://b.example/"))
        XCTAssertEqual(2, e.state.persona("p1").removedSinceAdd)
        XCTAssertTrue(e.state.log.contains { $0.text.contains("taken out of rotation") })
        // A challenged page is never counted as visited.
        XCTAssertEqual(0, e.state.stats.trackerDomains.count)
    }

    func testManualRunsAreLimitedAndNeedThePersonaOn() async {
        let e = engine()
        XCTAssertNotNil(e.manualBlocker("dormant")) // switched off
        XCTAssertNotNil(e.manualBlocker("nope"))
        e.update { $0.with { $0.manualToday = DayCount(day: "2026-12-04", count: Ledger.MANUAL_SESSIONS_PER_DAY) } }
        let r = await e.runManual("p1") { _ in XCTFail("must not open a browser"); return FakeBrowser() }
        XCTAssertNotNil(r.error)
        XCTAssertEqual(0, e.state.stats.sessions)
    }

    func testCancelStopsAfterCurrentPage() async {
        let e = engine()
        let b = FakeBrowser()
        var loads = 0
        b.onLoad = { _ in loads += 1; if loads == 1 { e.cancel() } }
        let r = await e.runManual("p1") { _ in b }
        XCTAssertTrue(r.cancelled)
        XCTAssertEqual(1, b.loads.count, "\(b.loads)")
        XCTAssertTrue(b.closed)
        XCTAssertFalse(e.live.running)
    }

    func testOnlyOneSessionAtATime() async {
        let e = engine()
        let b = FakeBrowser()
        var second: SessionSummary? = nil
        b.onLoad = { _ in
            if second == nil { second = await e.runBackground { _ in XCTFail("no second browser"); return FakeBrowser() } }
        }
        _ = await e.runManual("p1") { _ in b }
        XCTAssertEqual("A session is already running", second?.error)
    }

    func testBackgroundRunsChargeTheBackgroundBudget() async {
        let e = engine()
        let r = await e.runBackground { _ in FakeBrowser() }
        XCTAssertNil(r.error)
        XCTAssertEqual(1, e.state.backgroundToday.count)
        XCTAssertEqual(0, e.state.manualToday.count)
        XCTAssertEqual(1, r.personaIds.count)
        XCTAssertTrue(["p1", "p2"].contains(r.personaIds.first ?? ""))
    }

    func testScrambleUsesPersonasThatAreOnAndCostsOneSessionPerPersona() async {
        let e = engine()
        XCTAssertNil(e.scrambleBlocker()) // available from the start
        let pagesBefore = e.state.stats.pages
        var opened: [String] = []
        let r = await e.runScramble { p in opened.append(p.id); return FakeBrowser() }
        XCTAssertNil(r.error)
        XCTAssertEqual(Set(["p1", "p2"]), Set(r.personaIds)) // the switched-off persona is not used
        XCTAssertEqual(2, e.state.manualToday.count)
        XCTAssertEqual(3, r.pages) // two p1 sites + p2's only site, no hops (no links)
        XCTAssertEqual(pagesBefore + 3, e.state.stats.pages)
        XCTAssertTrue(opened.count >= 2)
    }

    func testNothingStartsWhenEveryPersonaIsOff() async {
        let e = engine()
        e.update { $0.with { $0.settings.personaWeights = ["p1": .OFF, "p2": .OFF] } }
        XCTAssertEqual(Scheduler.NO_PERSONAS, e.scrambleBlocker())
        let bg = await e.runBackground { _ in XCTFail("must not open a browser"); return FakeBrowser() }
        XCTAssertEqual(Scheduler.NO_PERSONAS, bg.error)
        let now = await e.runAnyNow { _ in XCTFail("must not open a browser"); return FakeBrowser() }
        XCTAssertEqual(Scheduler.NO_PERSONAS, now.error)
        let manual = await e.runManual("p1") { _ in XCTFail("must not open a browser"); return FakeBrowser() }
        XCTAssertEqual("Tester is switched off", manual.error)
        XCTAssertEqual(0, e.state.backgroundToday.count)
        XCTAssertEqual(0, e.state.manualToday.count)
    }

    func testSwitchingPersonasAndTheSensitiveNote() {
        let gut = persona.with { $0.id = "gut"; $0.sensitive = true; $0.defaultOn = true }
        let e = ChaffEngine(catalog: Catalog([persona, gut]), trackers: trackers, platform: MemoryPlatform(), rng: Rng(seed: 1), pacing: .instant)
        XCTAssertFalse(e.state.settings.isOn(gut)) // sensitive: never on by default
        XCTAssertTrue(e.needsSensitiveNote(gut, .NORMAL))
        XCTAssertFalse(e.needsSensitiveNote(gut, .OFF))
        XCTAssertFalse(e.needsSensitiveNote(persona, .NORMAL))
        e.setWeight("gut", .LOW)
        XCTAssertTrue(e.state.settings.isOn(gut))
        XCTAssertFalse(e.needsSensitiveNote(gut, .HIGH)) // already on: changing how often needs no note
        e.setWeight("p1", .OFF)
        XCTAssertFalse(e.state.settings.isOn(persona))
        XCTAssertEqual(["gut"], Planner.eligible(e.catalog, e.state).map { $0.id })
    }

    func testDiscoveryAddsANewSiteWhenEnabled() async {
        let e = engine()
        e.update { $0.with { $0.settings.discoveryEnabled = true } }
        let serp = FakePage(hits: [
            SearchHit(href: "//duckduckgo.com/l/?uddg=https%3A%2F%2Fwww.a.example%2Fother", ad: false), // already known site
            SearchHit(href: "//duckduckgo.com/l/?uddg=https%3A%2F%2Fdoubleclick.net%2F", ad: false), // tracker
            SearchHit(href: "//duckduckgo.com/l/?uddg=https%3A%2F%2Fnewbirds.example%2Fdeep%2Fpage", ad: false),
        ])
        let r = await e.runManual("p1") { _ in FakeBrowser(["https://html.duckduckgo.com/": serp]) }
        XCTAssertEqual("https://newbirds.example/", r.discovered)
        XCTAssertTrue(e.liveSites("p1").contains("https://newbirds.example/"))
    }

    func testDiscoveryIsOffByDefault() async {
        let e = engine()
        let b = FakeBrowser()
        let r = await e.runManual("p1") { _ in b }
        XCTAssertNil(r.discovered)
        XCTAssertTrue(b.loads.allSatisfy { !$0.url.contains("alternatives") })
    }

    func testLiveStatusReportsProgress() async {
        let e = engine()
        var seen: [LiveStatus] = []
        let b = FakeBrowser()
        b.onLoad = { _ in seen.append(e.live); await Task.yield() }
        _ = await e.runManual("p1") { _ in b }
        XCTAssertFalse(seen.isEmpty)
        XCTAssertTrue(seen.allSatisfy { $0.running && $0.personaId == "p1" && $0.kind == .MANUAL })
        XCTAssertTrue(zip(seen, seen.dropFirst()).allSatisfy { $1.step >= $0.step })
    }

    func testAFailingBrowserFactoryEndsTheSessionCleanly() async {
        struct Boom: Error {}
        let e = engine()
        let r = await e.runManual("p1") { _ in throw Boom() }
        XCTAssertNotNil(r.error)
        XCTAssertFalse(e.live.running)
        // The lock was released: the next run works.
        let r2 = await e.runManual("p1") { _ in FakeBrowser() }
        XCTAssertNil(r2.error)
    }
}

@MainActor
final class ReachTests: XCTestCase {
    let trackers = trackerList("""
        {"categories":{"advertising":{"label":"Advertising","description":"ads"}},
         "domains":{"doubleclick.net":["Google","advertising"],"criteo.com":["Criteo","advertising"],"facebook.com/tr":["Meta","social"]}}
        """)

    func testTakeReachSplitsDuplicatesOneForOne() async {
        let b = FakeBrowser(["https://a.example/": FakePage(
            requests: ["https://x.doubleclick.net/p", "https://x.doubleclick.net/p", "https://static.criteo.com/js"],
            failedRequests: ["https://x.doubleclick.net/p"])])
        _ = await b.load("https://a.example/")
        let r = b.takeReach()
        XCTAssertEqual(["https://x.doubleclick.net/p"], r.unreachable)
        XCTAssertEqual(["https://a.example/", "https://x.doubleclick.net/p", "https://static.criteo.com/js"], r.reached)
        XCTAssertEqual(Reach(reached: [], unreachable: []), b.takeReach())
    }

    func testBlockedTrackersAreNotCreditedButTallied() async {
        let persona = testPersona.with { $0.sites = ["https://a.example/"] }
        var pacing = Pacing.instant
        pacing.maxHops = 0
        let e = ChaffEngine(catalog: Catalog([persona]), trackers: trackers, platform: MemoryPlatform(), rng: Rng(seed: 3), pacing: pacing)
        let page = FakePage(
            requests: ["https://stats.g.doubleclick.net/pixel", "https://static.criteo.com/js", "https://static.criteo.com/js2", "https://www.facebook.com/tr?id=1"],
            // doubleclick never connects; criteo fails once but its other request gets through.
            failedRequests: ["https://stats.g.doubleclick.net/pixel", "https://static.criteo.com/js"])
        let r = await e.runForValidation(persona.id) { _ in FakeBrowser([:], page) }
        XCTAssertNil(r.error)
        let s = e.state
        XCTAssertEqual(Set(["criteo.com", "facebook.com/tr"]), Set(r.trackerDomains))
        XCTAssertEqual(r.pages * 2, s.stats.trackers)
        XCTAssertEqual(r.pages * 3, s.reach.tried)
        XCTAssertEqual(r.pages, s.reach.unreachable)
        XCTAssertEqual(["doubleclick.net": r.pages], s.reach.blocked)
        XCTAssertEqual(0, Ledger.resetStats(s).reach.tried)
    }

    func testSummaryWordsFollowTheShare() {
        XCTAssertNil(TrackerReach(tried: 5, unreachable: 5).summary())
        XCTAssertTrue(TrackerReach(tried: 100, unreachable: 80).summary()!.hasPrefix("Your network blocks most trackers: 80%"))
        XCTAssertTrue(TrackerReach(tried: 100, unreachable: 20).summary()!.hasPrefix("Some trackers are blocked"))
        XCTAssertTrue(TrackerReach(tried: 100, unreachable: 2).summary()!.hasPrefix("Trackers are reachable"))
        let t = TrackerReach().add(tried: ["a", "b"], unreachable: ["b"], now: 50).add(tried: ["b"], unreachable: ["b"], now: 60)
        XCTAssertEqual(TrackerReach(tried: 3, unreachable: 2, blocked: ["b": 2], since: 50), t)
    }
}
