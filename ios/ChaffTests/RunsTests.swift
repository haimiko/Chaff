import XCTest
@testable import Chaff

/// Price check, linked-account sessions and the validation probe, run by the engine against fake browsers.
@MainActor
final class RunsTests: XCTestCase {
    let trackers = trackerList("""
        {"categories":{},"domains":{"dynamicyield.com":["Dynamic Yield","pricing"],"doubleclick.net":["Google","advertising"],
         "facebook.com/tr":["Meta","social"]}}
        """)
    let persona = testPersona.with { $0.id = "woodworker"; $0.searches = []; $0.sites = ["https://a.example/", "https://b.example/"] }
    let sensitive = testPersona.with { $0.id = "gut"; $0.name = "Gut"; $0.sensitive = true; $0.searches = []; $0.sites = ["https://g.example/"] }

    func engine(_ p: MemoryPlatform = MemoryPlatform()) -> ChaffEngine {
        ChaffEngine(catalog: Catalog([persona, sensitive]), trackers: trackers, platform: p, rng: Rng(seed: 3), pacing: .instant)
    }

    func testPriceCheckComparesNoiseAndFreshProfiles() async {
        let e = engine()
        let url = "https://shop.example/p/walnut-table"
        func page(_ price: Double) -> FakePage {
            FakePage(title: "Walnut Table", requests: ["https://cdn.dynamicyield.com/a.js"],
                     prices: #"{"title":"Walnut Table","structured":[{"name":"Walnut Table","price":\#(price)}],"hydration":[],"rendered":[\#(price)],"text":"x"}"#)
        }
        let noise = FakeBrowser([url: page(110.0)])
        let fresh = FakeBrowser([url: page(100.0)])
        let out = await e.runPriceCheck("woodworker", [url], { _ in noise }, { fresh })
        XCTAssertEqual(1, out.count)
        let r = out[0]
        XCTAssertEqual([110.0], r.noise.prices)
        XCTAssertEqual([100.0], r.fresh.prices)
        XCTAssertEqual([PriceCheck.SIGNAL_PRICING_TRACKER, PriceCheck.SIGNAL_PRICE_GAP], r.signals)
        XCTAssertTrue(noise.closed && fresh.closed)
        XCTAssertEqual(["shop.example": "pricing_tracker, price_gap"], e.state.flaggedDomains)
        XCTAssertEqual(1, e.state.stats.priceChecks)
        // Price checks credit no persona pages.
        XCTAssertEqual(0, e.state.stats.pages)
        XCTAssertFalse(e.isRunning)
    }

    func testPriceCheckSurvivesAFailedSide() async {
        let e = engine()
        let url = "https://shop.example/p/1"
        let out = await e.runPriceCheck("woodworker", [url], { _ in FakeBrowser([url: FakePage(fails: true, error: "HTTP 403")]) }, { FakeBrowser() })
        XCTAssertEqual("HTTP 403", out.first?.noise.error)
        XCTAssertEqual([], out.first?.signals)
    }

    func linkedState(_ e: ChaffEngine) {
        e.update { st in
            st.with {
                $0.linked = $0.linked.with(.TIKTOK) { var p = $0; p.consented = true; p.enabled = true; return p }
                    .with(.X) { var p = $0; p.consented = true; p.enabled = true; return p }
            }
        }
    }

    func testLinkedSessionUsesNonSensitivePersonaAndLogs() async {
        let e = engine()
        e.update { $0.with { $0.settings.personaWeights = ["gut": .HIGH] } }
        linkedState(e)
        let b = FakeBrowser([:], FakePage(requests: ["https://www.facebook.com/tr?id=1"]))
        let r = await e.runLinked({ p in XCTAssertFalse(p.sensitive); return b }, { set in Dictionary(uniqueKeysWithValues: set.map { ($0, true) }) }, localHour: 12)
        XCTAssertEqual(.LINKED, r.kind)
        XCTAssertEqual(["woodworker"], r.personaIds)
        XCTAssertTrue(r.pages > 0)
        let l = e.state.linked
        XCTAssertEqual(1, l.today.count)
        XCTAssertEqual(["TIKTOK", "X"], l.log.first?.providers)
        XCTAssertEqual(Set([Provider.TIKTOK, .X]), l.activeProviders())
        // Within 45 minutes another linked session is refused.
        let again = await e.runLinked({ _ in b }, { set in Dictionary(uniqueKeysWithValues: set.map { ($0, true) }) }, localHour: 12)
        XCTAssertNotNil(again.error)
    }

    func testLinkedSessionPausesOnSignOutAndChallenge() async {
        let e = engine()
        linkedState(e)
        let pages = ["https://a.example/": FakePage(links: ["https://a.example/next"]), "https://a.example/next": FakePage(title: "Just a moment...")]
        var calls = 0
        let r = await e.runLinked({ _ in FakeBrowser(pages) }, { set in
            calls += 1
            return Dictionary(uniqueKeysWithValues: set.map { ($0, calls == 1 || $0 != .TIKTOK) })
        }, localHour: 12)
        XCTAssertNil(r.error)
        let l = e.state.linked
        XCTAssertEqual("signed out unexpectedly", l.provider(.TIKTOK).pausedReason)
        XCTAssertEqual(Set([Provider.X]), l.activeProviders())
    }

    func testLinkedSessionNeedsSignedInProviders() async {
        let e = engine()
        linkedState(e)
        let r = await e.runLinked({ _ in FakeBrowser() }, { set in Dictionary(uniqueKeysWithValues: set.map { ($0, false) }) }, localHour: 12)
        XCTAssertEqual("No linked account is signed in", r.error)
        XCTAssertTrue(e.state.linked.activeProviders().isEmpty)
    }

    func testProbeSeedsAndCountsAdsPerProfile() async {
        let e = engine()
        let cfg = ProbeConfig(
            seeds: ["woodworker": ["https://tools.example/p/chisel"]],
            probes: ["https://news.example/"],
            advertisers: ["woodcraft.com": "woodworking"],
            personaInterest: ["woodworker": "woodworking"])
        let seeded = await e.runProbeSeed(cfg, ["woodworker"]) { _ in FakeBrowser() }
        XCTAssertEqual(1, seeded)
        XCTAssertEqual("2026-12-04", e.state.probe.lastSeedDay)
        let ad = "https://googleads.g.doubleclick.net/aclk?adurl=https%3A%2F%2Fwww.woodcraft.com%2Fx"
        let noise = FakeBrowser(["https://news.example/": FakePage(adLinks: [ad, "https://insurer.example/q"])])
        let control = FakeBrowser(["https://news.example/": FakePage(adLinks: ["https://insurer.example/q"])])
        let cycle = await e.runProbeCycle(cfg, ["woodworker"], { _ in noise }, { control })
        XCTAssertEqual([AdSeen(domain: "woodcraft.com", interest: "woodworking"), AdSeen(domain: "insurer.example", interest: nil)], cycle?.noise)
        XCTAssertEqual([AdSeen(domain: "insurer.example", interest: nil)], cycle?.control)
        // The ad click URL was never loaded.
        XCTAssertTrue(noise.loads.allSatisfy { !$0.url.contains("aclk") })
        XCTAssertEqual(1, e.state.probe.cycles.count)
        XCTAssertTrue(e.state.probe.lastCycleAt > 0)
        // Probe pages do not count as noise pages (only the seed page did).
        XCTAssertEqual(1, e.state.stats.pages)
    }
}
