import XCTest
@testable import Chaff

/// The iOS platform pieces that need no network: report parsing, the state file, the clock,
/// scheduling around the app's lifecycle.
@MainActor
final class PlatformTests: XCTestCase {
    func testCounterAndAdReportsParse() {
        let counter: [String: Any] = ["page": "http://localhost:1/t/ads.tracker-a.test/frame.html?p=x",
                                      "urls": ["http://localhost:1/t/sync.broker-c.test/match?id=1", "https://x.example/a.js"],
                                      "answered": [NSNull(), true]]
        let r = WebViewBrowser.parseReport(counter, fallback: "https://fallback.example/", map: Validation.unwrapPathScheme)
        XCTAssertEqual("resources", r?.kind)
        XCTAssertEqual("http://ads.tracker-a.test/frame.html?p=x", r?.page)
        XCTAssertEqual(["http://sync.broker-c.test/match?id=1", "https://x.example/a.js"], r?.urls)
        XCTAssertEqual([nil, true], r?.answered)
        let ads = WebViewBrowser.parseReport(["kind": "ads", "urls": ["https://a.example/aclk?adurl=x"]], fallback: "https://f.example/")
        XCTAssertEqual("ads", ads?.kind)
        XCTAssertEqual("https://f.example/", ads?.page)
        XCTAssertNil(WebViewBrowser.parseReport(["page": "x"], fallback: ""))
    }

    func testStateFileRoundTripsAtomically() throws {
        let f = FileManager.default.temporaryDirectory.appendingPathComponent("chaff-state-test-\(UUID().uuidString).json")
        defer { try? FileManager.default.removeItem(at: f) }
        let p = IOSPlatform(file: f)
        XCTAssertNil(p.readState())
        p.writeState("{\"a\":1}")
        p.writeState("{\"a\":2}")
        XCTAssertEqual("{\"a\":2}", p.readState())
        XCTAssertEqual(10, p.today().count)
        XCTAssertTrue(abs(p.now() - Int(Date().timeIntervalSince1970 * 1000)) < 5_000)
        let engine = ChaffEngine(catalog: Catalog([testPersona]), trackers: trackerList(#"{"categories":{},"domains":{}}"#), platform: p, rng: Rng(seed: 1), pacing: .instant)
        engine.log("hello")
        let again = ChaffEngine(catalog: Catalog([testPersona]), trackers: trackerList(#"{"categories":{},"domains":{}}"#), platform: p, rng: Rng(seed: 1), pacing: .instant)
        XCTAssertEqual("hello", again.state.log.last?.text)
    }

    func testDayStringIsLocalCalendarDate() {
        var c = DateComponents()
        c.year = 2026; c.month = 3; c.day = 7; c.hour = 12
        let d = Calendar.current.date(from: c)!
        XCTAssertEqual("2026-03-07", IOSPlatform.dayString(d))
    }

    func testBundledDataLoads() {
        let a = ChaffAssets.shared
        XCTAssertEqual(30, a.catalog.personas.count)
        XCTAssertTrue(a.trackers.size > 150)
        XCTAssertFalse(a.probeConfig.probes.isEmpty)
        XCTAssertTrue(a.pageJs.contains("__chaff"))
    }

    func testBackgroundModeSchedulesWithoutStartingWhileInBackground() {
        let f = FileManager.default.temporaryDirectory.appendingPathComponent("chaff-model-test-\(UUID().uuidString).json")
        defer { try? FileManager.default.removeItem(at: f) }
        let engine = ChaffEngine(catalog: ChaffAssets.shared.catalog, trackers: ChaffAssets.shared.trackers, platform: IOSPlatform(file: f), rng: Rng(seed: 2), pacing: .instant)
        let model = AppModel(engine: engine)
        model.didEnterBackground()
        model.setBackground(true)
        XCTAssertTrue(engine.state.settings.backgroundEnabled)
        XCTAssertTrue(engine.state.nextSessionAt > engine.now(), "the next session is planned in the future")
        XCTAssertFalse(engine.isRunning)
        XCTAssertEqual("Paused while Chaff is in the background", model.schedulerStatus)
        model.setBackground(false)
        XCTAssertEqual(0, engine.state.nextSessionAt)
        XCTAssertEqual("", model.schedulerStatus)
    }

    func testNoAdClickOrProviderPagesInLinkedContentRules() throws {
        // Every rule blocks; the JSON WebKit compiles is the same list.
        let rules = LinkedRules.contentRules()
        XCTAssertTrue(rules.allSatisfy { (($0["action"] as? [String: Any])?["type"] as? String) == "block" })
        let parsed = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(LinkedRules.contentRulesJSON().utf8)) as? [Any])
        XCTAssertEqual(rules.count, parsed.count)
    }

    func testGapsReadAsPlainWords() {
        XCTAssertEqual("45 minutes", Fmt.gap(45))
        XCTAssertEqual("1 minute", Fmt.gap(1.2))
        XCTAssertEqual("1.5 hours", Fmt.gap(96))
        XCTAssertEqual("3 hours", Fmt.gap(192))
        XCTAssertEqual("8 hours", Fmt.gap(480))
    }

    func testIssueLinkIsThePublicTracker() {
        XCTAssertEqual("https", AppModel.ISSUES_URL.scheme)
        XCTAssertEqual("github.com", AppModel.ISSUES_URL.host)
        XCTAssertTrue(AppModel.ISSUES_URL.path.hasSuffix("/issues"))
    }
}
