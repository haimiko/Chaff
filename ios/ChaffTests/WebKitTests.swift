import WebKit
import XCTest
@testable import Chaff

/// Tests that drive the real WKWebView browser against the fixture server inside the test.
/// Nothing leaves the simulator: every page and tracker is served on loopback.
@MainActor
class FixtureTestCase: XCTestCase {
    private var running: FixtureServer?
    var fixtureRoot: URL { Bundle(for: FixtureTestCase.self).url(forResource: "Fixture", withExtension: nil)! }

    /// The fixture server for this test, started on first use and stopped when the test ends.
    var server: FixtureServer {
        if let s = running { return s }
        let s = try! FixtureServer(root: fixtureRoot)
        running = s
        addTeardownBlock { s.close() }
        return s
    }

    func fixtureText(_ p: String) throws -> String { try String(contentsOf: fixtureRoot.appendingPathComponent(p), encoding: .utf8) }

    func pause(_ ms: Int) async { try? await Task.sleep(nanoseconds: UInt64(ms) * 1_000_000) }

    /// Results go to the console and, for the build script to collect, to the app's Documents folder.
    func writeReport(_ name: String, _ obj: [String: Any]) {
        let data = (try? JSONSerialization.data(withJSONObject: obj, options: [.prettyPrinted, .sortedKeys])) ?? Data()
        let text = String(decoding: data, as: UTF8.self)
        print("REPORT \(name)\n\(text)")
        let dir = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0].appendingPathComponent("validation")
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        try? data.write(to: dir.appendingPathComponent(name))
    }
}

final class Level1Tests: FixtureTestCase {
    /// Validation level 1: the real engine and the real web view browse the shared fixture site
    /// with the test-only tracker list. iOS has no request hook, so the in-app counter
    /// (main-frame navigations plus counter.js reports from every frame) is checked against the
    /// manifest and against the fixture server's own request log, an independent count.
    func testFixtureSessionMatchesTheManifest() async throws {
        let manifest = try XCTUnwrap(JSON.object(try fixtureText("site/manifest.json")))
        let expected = try XCTUnwrap(manifest["expected"] as? [String: Any])
        let trackers = try TrackerList.parse(try fixtureText("fixture-trackers.json"))
        let base = server.base
        let persona = Persona(id: "fixture", name: "Fixture Baker", sites: ["\(base)/index.html", "\(base)/broken", "\(base)/challenge"], defaultOn: true)
        let pacing = Pacing(dwellMinMs: 2_500, dwellMaxMs: 2_500, gapMinMs: 0, gapMaxMs: 0, scrollEveryMinMs: 800, scrollEveryMaxMs: 800, maxHops: 2)
        let engine = ChaffEngine(catalog: Catalog([persona]), trackers: trackers, platform: MemoryPlatform(), rng: Rng(seed: 7), pacing: pacing)
        let profile = "chaff-level1-test"
        _ = await ChaffStores.delete(profile)
        var browsers: [WebViewBrowser] = []
        let factory: BrowserFactory = { _ in
            let b = WebViewBrowser.create(BrowserOptions(store: .named(profile), mapRequestUrl: Validation.unwrapPathScheme, keepHistory: true))
            browsers.append(b)
            return b
        }

        let summary = await engine.runForValidation("fixture", factory)
        let history = browsers.flatMap { $0.history }
        let reports = browsers.flatMap { $0.reportHistory }.filter { $0.kind == "resources" }
        let app = Validation.tally(history.map { $0.url }, trackers)
        let serverUrls = server.requests.filter { $0.host != FixtureServer.SITE_HOST }.map { "http://\($0.host)\($0.path)" }
        let independent = Validation.tally(serverUrls, trackers)
        let syncs = Validation.syncPairs(history.map { Validation.Req(url: $0.url, from: $0.referer) }, trackers)
        let st = engine.state

        let byKey = (expected["byKey"] as? [String: Int]) ?? [:]
        let byCategory = (expected["byCategory"] as? [String: Int]) ?? [:]
        let total = (expected["trackerRequests"] as? Int) ?? -1
        let fedMap: [String: Int] = (expected["trackersFedPerPage"] as? [String: Int]) ?? [:]
        let fed: Int = fedMap.values.reduce(0, +)
        let never = (manifest["neverRequested"] as? [String]) ?? []
        let requests = server.requests
        var checks: [(String, Bool)] = []
        checks.append(("app counter trackerRequests", app.total == total))
        checks.append(("app counter byKey", app.byKey == byKey))
        checks.append(("app counter byCategory", app.byCategory == byCategory))
        checks.append(("server log trackerRequests", independent.total == total))
        checks.append(("server log byKey", independent.byKey == byKey))
        checks.append(("app counter agrees with server log", app == independent))
        var flags = 0
        var flagged = 0
        for rep in reports { flags += rep.answered.count; flagged += rep.urls.count }
        checks.append(("counter sends answered flags", flags == flagged))
        let expSyncs: Int = (expected["syncCalls"] as? Int) ?? -1
        let expPages: Int = (expected["pagesVisited"] as? Int) ?? -1
        checks.append(("syncCalls", syncs.count == expSyncs))
        checks.append(("pagesVisited", summary.pages == expPages))
        checks.append(("trackersFed", summary.trackers == fed))
        func requested(_ host: String, _ path: String) -> Bool {
            requests.contains { (r: FixtureServer.Hit) -> Bool in
                let p: String = r.path.components(separatedBy: "?")[0]
                return r.host == host && p == path
            }
        }
        checks.append(("safe links followed", requested(FixtureServer.SITE_HOST, "/page2.html") && requested(FixtureServer.SITE_HOST, "/page3.html")))
        var neverOk = true
        for bad in never {
            let hit: Bool = bad.hasPrefix("/") ? requested(FixtureServer.SITE_HOST, bad) : requests.contains { $0.host == bad }
            if hit { neverOk = false }
        }
        checks.append(("never requested", neverOk))
        checks.append(("no POST", requests.allSatisfy { $0.method == "GET" }))
        checks.append(("500 page struck", st.persona("fixture").failures["\(base)/broken"] == 1))
        checks.append(("challenge struck", st.persona("fixture").failures["\(base)/challenge"] == 1))

        // Two more sessions: the broken and challenge pages reach three strikes and leave rotation.
        for _ in 0..<2 { _ = await engine.runForValidation("fixture", factory) }
        let live = Ledger.liveSites(persona, engine.state.persona("fixture"))
        checks.append(("removed after 3 strikes", live == ["\(base)/index.html"]))
        checks.append(("challenge never solved", !server.requests.contains { $0.path.hasPrefix("/challenge/solve") }))
        _ = await ChaffStores.delete(profile)

        let pass = checks.allSatisfy { $0.1 }
        writeReport("level1-ios.json", [
            "level": 1, "platform": "ios", "date": IOSPlatform.dayString(Date()),
            "counter": "main-frame navigations plus counter.js Resource Timing reports from every frame",
            "appCounter": ["total": app.total, "byKey": app.byKey] as [String: Any],
            "serverLog": ["total": independent.total, "byKey": independent.byKey] as [String: Any],
            "syncCalls": syncs.count, "pagesVisited": summary.pages, "trackersFed": summary.trackers,
            "checks": Dictionary(uniqueKeysWithValues: checks.map { ($0.0, $0.1) }),
            "pass": pass,
        ])
        if !pass {
            print("server: " + requests.map { "\($0.method) \($0.host)\($0.path)" }.joined(separator: ", "))
            print("app: " + history.map { $0.url }.joined(separator: ", "))
        }
        XCTAssertTrue(pass, "failed: \(checks.filter { !$0.1 }.map { $0.0 })")
    }

    /// What WebKit's Resource Timing shows for a refused request and for an iframe. The result is
    /// recorded, not required: it decides what FEATURES.md says about counting on iOS. The
    /// connected tracker must be counted either way.
    func testWhatResourceTimingShowsForRefusedRequestsAndFrames() async throws {
        let b = WebViewBrowser.create(BrowserOptions(store: .ephemeral, mapRequestUrl: Validation.unwrapPathScheme))
        defer { Task { await b.close() } }
        let r = await b.load("\(server.base)/reach.html")
        XCTAssertTrue(r.ok, "\(r)")
        await pause(2_000)
        let reach = b.takeReach()
        let refusedCounted = reach.reached.contains { $0.contains("refused.gif") }
        XCTAssertTrue(reach.reached.contains { $0.contains("tracker-a.test/ok.gif") }, "\(reach)")
        _ = b.takeFrameReports()
        let f = await b.load("\(server.base)/frames.html")
        XCTAssertTrue(f.ok)
        await pause(2_000)
        let frameReports = b.takeFrameReports()
        let parentListsFrame = frameReports.contains { rep in !rep.page.contains("ads.tracker-a.test") && rep.urls.contains { $0.contains("frame.html?p=frames") } }
        let frameScriptRan = frameReports.contains { $0.page.contains("ads.tracker-a.test/frame.html") }
        writeReport("webkit-timing-ios.json", [
            "refusedRequestCounted": refusedCounted, "parentListsIframeDocument": parentListsFrame,
            "counterRunsInCrossOriginFrames": frameScriptRan, "reach": ["reached": reach.reached, "unreachable": reach.unreachable] as [String: Any],
        ])
        XCTAssertTrue(frameScriptRan, "counter.js must run inside cross-origin frames: \(frameReports)")
    }
}

final class BrowserTests: FixtureTestCase {
    func testPageScriptReadsAndScrolls() async throws {
        let b = WebViewBrowser.create(BrowserOptions(store: .ephemeral, mapRequestUrl: Validation.unwrapPathScheme))
        defer { Task { await b.close() } }
        let r = await b.load("\(server.base)/index.html")
        XCTAssertTrue(r.ok)
        let infoRaw = await b.call("info", "")
        let info = try XCTUnwrap(JSON.object(infoRaw))
        XCTAssertEqual("Fixture Bakery: home", info["title"] as? String)
        let linksRaw = await b.call("links", "")
        let links = try XCTUnwrap(JSON.array(linksRaw))
        XCTAssertTrue(links.count >= 5)
        let scrolledRaw = await b.call("scroll", "0.5")
        let scrolled = try XCTUnwrap(JSON.object(scrolledRaw))
        XCTAssertNotNil(scrolled["max"])
        // The lazy tracker fires on the first scroll, so the page saw a real scroll event.
        await pause(1_000)
        XCTAssertTrue(server.requests.contains { $0.path.contains("via=lazy") }, "\(server.requests)")
        // The page's own scripts cannot see Chaff's (they run in a separate script world).
        let visible = try await b.webView.evaluateJavaScript("typeof window.__chaff + '/' + typeof window.__chaffCounterInstalled") as? String
        XCTAssertEqual("undefined/undefined", visible)
    }

    func testHttpErrorsAndUnreachablePagesFailTheLoad() async {
        let b = WebViewBrowser.create(BrowserOptions(store: .ephemeral))
        defer { Task { await b.close() } }
        let r = await b.load("\(server.base)/broken")
        XCTAssertFalse(r.ok)
        XCTAssertEqual("HTTP 500", r.error)
        let refused = await b.load("http://127.0.0.1:\(server.refusedPort)/")
        XCTAssertFalse(refused.ok)
        let mail = await b.load("mailto:someone@example.com")
        XCTAssertFalse(mail.ok)
    }

    func testAdReaderFindsAdLinksInFramesWithoutOpeningThem() async throws {
        let b = WebViewBrowser.create(BrowserOptions(store: .ephemeral, frameScripts: [ChaffAssets.shared.adScanJs], mapRequestUrl: Validation.unwrapPathScheme))
        defer { Task { await b.close() } }
        let r = await b.load("\(server.base)/probe/page.html")
        XCTAssertTrue(r.ok)
        await pause(5_500)
        let links = Array(Set(b.takeFrameReports().filter { $0.kind == "ads" }.flatMap { $0.urls }))
        let domains = Set(links.compactMap { Validation.landingDomain($0, ChaffAssets.shared.trackers) })
        XCTAssertTrue(domains.contains("woodcraft.com"), "\(links)")
        XCTAssertTrue(domains.contains("direct-advertiser.test"), "\(links)")
        XCTAssertFalse(links.contains { $0.hasSuffix("/story.html") }, "story link is not an ad: \(links)")
        XCTAssertFalse(server.requests.contains { $0.path.hasPrefix("/aclk") }, "ad click URLs are never requested")
    }

    func testPersonaStoresAreSeparateAndStable() async {
        XCTAssertEqual(ChaffStores.identifier("chaff-birder"), ChaffStores.identifier("chaff-birder"))
        XCTAssertNotEqual(ChaffStores.identifier("chaff-birder"), ChaffStores.identifier("chaff-home-baker"))
        XCTAssertNotEqual(ChaffStores.identifier(Profiles.LINKED), ChaffStores.identifier(Profiles.CONTROL))
        let a = ChaffStores.store(.named("chaff-store-test-a")).httpCookieStore
        let cookie = HTTPCookie(properties: [.domain: "cookie.example", .path: "/", .name: "uid", .value: "abc12345", .secure: "TRUE",
                                             .expires: Date(timeIntervalSinceNow: 3600)])!
        await a.setCookie(cookie)
        let inA = await ChaffStores.cookieNames(.named("chaff-store-test-a"), "https://cookie.example/")
        let inB = await ChaffStores.cookieNames(.named("chaff-store-test-b"), "https://cookie.example/")
        XCTAssertEqual(["uid"], inA)
        XCTAssertEqual([], inB)
        _ = await ChaffStores.delete("chaff-store-test-a")
        _ = await ChaffStores.delete("chaff-store-test-b")
    }
}

final class LinkedGuardTests: FixtureTestCase {
    func browser() async throws -> WebViewBrowser {
        let rules = try await Profiles.linkedRules()
        return WebViewBrowser.create(Profiles.linkedOptions([.TIKTOK], rules: rules, store: .ephemeral))
    }

    func testContentRulesCompile() async throws {
        let rules = try await Profiles.linkedRules()
        XCTAssertNotNil(rules)
        XCTAssertTrue(LinkedRules.contentRules().count > 100)
    }

    func testFormPostsNeverLeave() async throws {
        let b = try await browser()
        defer { Task { await b.close() } }
        _ = await b.load("\(server.base)/linked/form.html")
        await pause(2_000)
        XCTAssertTrue(server.requests.contains { $0.path == "/linked/form.html" }, "the form page itself loads")
        XCTAssertFalse(server.requests.contains { $0.method != "GET" }, "no POST reached the server: \(server.requests)")
    }

    func testAccountAndAdClickNavigationsAreBlocked() async throws {
        let b = try await browser()
        defer { Task { await b.close() } }
        _ = await b.load("\(server.base)/linked/nav.html")
        await pause(1_500)
        _ = await b.load("\(server.base)/linked/adclick.html")
        await pause(1_500)
        XCTAssertFalse(server.requests.contains { $0.path.hasPrefix("/account") }, "\(server.requests)")
        XCTAssertFalse(server.requests.contains { $0.path.hasPrefix("/pagead") }, "\(server.requests)")
        XCTAssertTrue(b.blocked.contains { $0.contains("/account/settings") }, "\(b.blocked)")
        XCTAssertTrue(b.blocked.contains { $0.contains("/pagead/aclk") }, "\(b.blocked)")
    }

    func testLinkedSessionFollowsOnlySafeLinksAndTypesNothing() async throws {
        let persona = Persona(id: "linked-fixture", name: "Linked fixture", sites: ["\(server.base)/linked/home.html"], defaultOn: true)
        let engine = ChaffEngine(catalog: Catalog([persona]), trackers: try TrackerList.parse(#"{"categories":{},"domains":{}}"#), platform: MemoryPlatform(),
                                 rng: Rng(seed: 1), pacing: Pacing(dwellMinMs: 800, dwellMaxMs: 800, gapMinMs: 0, gapMaxMs: 0, scrollEveryMinMs: 400, scrollEveryMaxMs: 400, maxHops: 2))
        let r = await engine.runForValidation("linked-fixture") { _ in try await self.browser() }
        let paths = server.requests.map { $0.path }
        XCTAssertEqual(2, r.pages, "home and the article: \(paths)")
        for bad in ["/logout", "/cart", "/settings/profile", "/account/delete"] { XCTAssertFalse(paths.contains(bad), bad) }
        XCTAssertFalse(server.requests.contains { $0.method != "GET" })
    }
}
