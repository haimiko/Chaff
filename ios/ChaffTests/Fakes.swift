import XCTest
@testable import Chaff

/// A scripted page for `FakeBrowser`.
struct FakePage {
    var title = "A page"
    var text = "Plenty of ordinary text about the topic."
    var links: [String] = []
    var requests: [String] = []
    var fails = false
    var hits: [SearchHit] = []
    /// JSON returned by page.js prices(), for price-check tests.
    var prices: String? = nil
    /// Ad links that the frame script would report on this page (validation probe tests).
    var adLinks: [String] = []
    /// Load error to report instead of the default when `fails`.
    var error = "net error: cannot find host"
    /// Requests (also in `requests`) that fail to connect, as behind a DNS ad blocker.
    var failedRequests: [String] = []
}

@MainActor
final class FakeBrowser: NoiseBrowser {
    private let pages: [String: FakePage]
    private let fallback: FakePage?
    var loads: [(url: String, referrer: String?)] = []
    var closed = false
    var scrolls = 0
    private var current: FakePage? = nil
    private var pending: [String] = []
    private var failed: [String] = []
    private var frames: [FrameReport] = []
    var onLoad: (@MainActor (String) async -> Void)? = nil

    init(_ pages: [String: FakePage] = [:], _ fallback: FakePage? = FakePage()) {
        self.pages = pages
        self.fallback = fallback
    }

    func load(_ url: String, referrer: String?) async -> LoadResult {
        loads.append((url, referrer))
        if let f = onLoad { await f(url) }
        let page = pages[url] ?? pages.keys.sorted().first(where: { url.hasPrefix($0) }).flatMap { pages[$0] } ?? fallback
        guard let p = page, !p.fails else {
            current = nil
            return LoadResult(ok: false, url: url, error: page?.error ?? "net error: cannot find host")
        }
        current = p
        pending.append(url)
        pending += p.requests
        failed += p.failedRequests
        if !p.adLinks.isEmpty { frames.append(FrameReport(kind: "ads", page: url, urls: p.adLinks)) }
        return LoadResult(ok: true, url: url)
    }

    func call(_ fn: String, _ arg: String) async -> String? {
        guard let p = current else { return nil }
        func q(_ s: String) -> String { JSON.quote(s) }
        switch fn {
        case "info": return "{\"title\":\(q(p.title)),\"text\":\(q(p.text))}"
        case "links": return "[" + p.links.map { "{\"href\":\(q($0)),\"rel\":\"\"}" }.joined(separator: ",") + "]"
        case "scroll": scrolls += 1; return "{\"y\":100,\"max\":1000}"
        case "searchHits": return "[" + p.hits.map { "{\"href\":\(q($0.href)),\"ad\":\($0.ad)}" }.joined(separator: ",") + "]"
        case "prices": return p.prices
        default: return nil
        }
    }

    func takeRequests() -> [String] { defer { pending = [] }; return pending }
    func takeFailedRequests() -> [String] { defer { failed = [] }; return failed }
    func takeFrameReports() -> [FrameReport] { defer { frames = [] }; return frames }
    func close() async { closed = true }
}

final class MemoryPlatform: Platform {
    var day: String
    var stored: String? = nil
    var clock = 1_000
    init(day: String = "2026-12-04") { self.day = day }
    func now() -> Int { clock += 1; return clock - 1 }
    func today() -> String { day }
    func readState() -> String? { stored }
    func writeState(_ text: String) { stored = text }
}

let testPersona = Persona(
    id: "p1", name: "Tester",
    sites: (1...6).map { "https://site\($0).example/" },
    searches: ["query one", "query two", "query three"],
    defaultOn: true
)

func trackerList(_ json: String) -> TrackerList { try! TrackerList.parse(json) }
