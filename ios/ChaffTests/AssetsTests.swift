import XCTest
@testable import Chaff

/// Checks the shipped data files parse, are usable by the engine, and are identical (line endings
/// aside) to the shared sources they were copied from: the repository's shared/ folder for the
/// persona catalogue, tracker list and counter, android/shared/assets for the rest.
final class AssetsTests: XCTestCase {
    func asset(_ name: String) throws -> String { try XCTUnwrap(ChaffData.text(name), name) }

    func testPersonasAreWellFormed() throws {
        let c = try Catalog.parse(try asset("personas.json"))
        XCTAssertEqual(30, c.personas.count)
        // Sensitive themes ship, but off by default and labelled.
        XCTAssertEqual(Set(["gut-health", "parent-to-be", "day-trader"]), Set(c.personas.filter { $0.sensitive }.map { $0.id }))
        XCTAssertTrue(c.personas.filter { $0.sensitive }.allSatisfy { Settings().weightOf($0) == .OFF && !$0.defaultOn })
        XCTAssertEqual(c.personas.count, Set(c.personas.map { $0.id }).count)
        // A fresh install runs exactly the six defaultOn personas.
        let fresh = Planner.eligible(c, ChaffState()).map { $0.id }
        XCTAssertEqual(Set(["sourdough-baker", "suburban-homeowner", "plant-parent", "fly-fisher", "stargazer", "chess-regular"]), Set(fresh))
        // Every id an older version used maps to a persona in this catalogue.
        for id in Migration.RENAMED.values { XCTAssertNotNil(c[id], id) }
        // The shared catalogue lets related personas share a page (each browses it in its own
        // profile), but a persona lists each page once.
        for p in c.personas { XCTAssertEqual(p.sites.count, Set(p.sites).count, "\(p.id) lists a page twice") }
        let trackers = try TrackerList.parse(try asset("trackers.json"))
        for p in c.personas {
            XCTAssertTrue(p.sites.count >= 8, p.id)
            XCTAssertTrue(p.searches.count >= 4, p.id)
            XCTAssertTrue(!p.name.isEmpty && !p.emoji.isEmpty && !p.blurb.isEmpty, p.id)
            for s in p.sites {
                let u = try XCTUnwrap(Urls.parse(s), s)
                XCTAssertEqual("https", u.scheme, s)
                XCTAssertFalse(trackers.isTrackerHost(u.host), "\(s) is a tracker domain")
            }
        }
    }

    func testTrackerListClassifies() throws {
        let t = try TrackerList.parse(try asset("trackers.json"))
        XCTAssertTrue(t.size > 150, "size \(t.size)")
        XCTAssertEqual("doubleclick.net", t.classify("https://stats.g.doubleclick.net/r/collect")?.domain)
        XCTAssertEqual("advertising", t.classify("https://securepubads.g.doubleclick.net/x")?.category)
        XCTAssertEqual("facebook.com/tr", t.classify("https://www.facebook.com/tr?id=1&ev=PageView")?.domain)
        XCTAssertNil(t.classify("https://www.facebook.com/somepage"))
        XCTAssertNil(t.classify("https://www.kingarthurbaking.com/recipes"))
        XCTAssertNotNil(t.categories["data_broker"])
        XCTAssertTrue(t.categories.values.allSatisfy { !$0.label.isEmpty })
    }

    func testPageScriptDefinesEveryFunctionTheEngineCalls() throws {
        let js = try asset("page.js")
        for fn in ["info", "links", "scroll", "searchHits", "prices"] {
            XCTAssertNotNil(js.range(of: "\\b\(fn)\\s*:\\s*function", options: .regularExpression), fn)
        }
        // Read and scroll only: nothing that types, clicks or submits.
        for forbidden in [".click(", ".submit(", ".value =", ".value=", "dispatchEvent", "execCommand", "KeyboardEvent"] {
            XCTAssertFalse(js.contains(forbidden), "page.js contains \(forbidden)")
        }
    }

    func testValidationAssetsAreConsistent() throws {
        let c = try Catalog.parse(try asset("personas.json"))
        let cfg = try ProbeConfig.parse(try asset("validation/probes.json"))
        let trackers = try TrackerList.parse(try asset("trackers.json"))
        XCTAssertTrue(cfg.probes.count >= 3)
        for (id, urls) in cfg.seeds {
            let p = try XCTUnwrap(c[id], id)
            XCTAssertFalse(p.sensitive, "sensitive personas are not seeded: \(id)")
            XCTAssertTrue(!urls.isEmpty && urls.allSatisfy { Urls.parse($0)?.scheme == "https" }, id)
            XCTAssertNotNil(cfg.personaInterest[id], id)
        }
        for u in cfg.probes { XCTAssertFalse(trackers.isTrackerHost(Urls.parse(u)!.host), u) }
        let counter = try asset("validation/counter.js")
        XCTAssertTrue(counter.contains("webkit.messageHandlers.chaff") && counter.contains("PerformanceObserver"))
        XCTAssertTrue(counter.contains("answered"), "counter.js reports answered flags")
        XCTAssertTrue(try asset("validation/adscan.js").contains("ChaffBridge"))
    }

    /// The bytes with CRLF line endings turned into LF, so a checkout's line-ending setting does not matter.
    static func lf(_ d: Data) -> Data {
        var out = Data(capacity: d.count)
        var prevCR = false
        for b in d {
            if prevCR && b != 0x0A { out.append(0x0D) }
            prevCR = b == 0x0D
            if !prevCR { out.append(b) }
        }
        if prevCR { out.append(0x0D) }
        return out
    }

    func testLineEndingNormalisation() {
        XCTAssertEqual(Data("a\nb\n\rc\r".utf8), Self.lf(Data("a\r\nb\r\n\rc\r".utf8)))
    }

    /// The data files are copies of the shared sources (CRLF and LF count as the same). The
    /// repository root is passed in as CHAFF_REPO (xcodebuild: TEST_RUNNER_CHAFF_REPO=<repo>);
    /// scripts/vm-build.sh sets it, and scripts/check-shared.sh makes the same check without Xcode.
    func testDataFilesMatchTheSharedSources() throws {
        guard let repo = ProcessInfo.processInfo.environment["CHAFF_REPO"], !repo.isEmpty else {
            throw XCTSkip("CHAFF_REPO not set: run through ios/scripts/vm-build.sh to compare with the shared sources")
        }
        let root = URL(fileURLWithPath: repo)
        let pairs: [(String, String)] = [
            ("personas.json", "shared/personas.json"),
            ("trackers.json", "shared/trackers.json"),
            ("validation/counter.js", "shared/counter.js"),
            ("page.js", "android/shared/assets/page.js"),
            ("validation/adscan.js", "android/shared/assets/validation/adscan.js"),
            ("validation/probes.json", "android/shared/assets/validation/probes.json"),
        ]
        for (mine, source) in pairs {
            let a = try XCTUnwrap(ChaffData.data(mine), mine)
            let b = try Data(contentsOf: root.appendingPathComponent(source))
            XCTAssertEqual(Self.lf(a), Self.lf(b), "\(mine) differs from \(source)")
        }
        // The level 1 fixture in the test bundle is the shared one.
        let bundle = Bundle(for: AssetsTests.self)
        let fixture = try XCTUnwrap(bundle.url(forResource: "Fixture", withExtension: nil))
        for name in ["index.html", "page2.html", "page3.html", "frame.html", "challenge.html", "manifest.json"] {
            XCTAssertEqual(try Data(contentsOf: fixture.appendingPathComponent("site/" + name)),
                           try Data(contentsOf: root.appendingPathComponent("desktop/validation/shared/fixture-site/" + name)), name)
        }
        XCTAssertEqual(try Data(contentsOf: fixture.appendingPathComponent("fixture-trackers.json")),
                       try Data(contentsOf: root.appendingPathComponent("desktop/validation/shared/fixture-trackers.json")))
    }

    /// The engine stays plain Swift: no UI or WebKit imports, so it is testable and portable.
    func testEngineSourcesImportNoUiOrWebKit() throws {
        guard let repo = ProcessInfo.processInfo.environment["CHAFF_REPO"], !repo.isEmpty else {
            throw XCTSkip("CHAFF_REPO not set")
        }
        let dir = URL(fileURLWithPath: repo).appendingPathComponent("ios/Chaff/Engine")
        let files = try FileManager.default.contentsOfDirectory(at: dir, includingPropertiesForKeys: nil).filter { $0.pathExtension == "swift" }
        XCTAssertTrue(files.count >= 10)
        for f in files {
            let text = try String(contentsOf: f, encoding: .utf8)
            for bad in ["import UIKit", "import SwiftUI", "import WebKit", "import BackgroundTasks"] {
                XCTAssertFalse(text.contains(bad), "\(f.lastPathComponent): \(bad)")
            }
        }
    }
}
