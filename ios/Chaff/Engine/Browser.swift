import Foundation

/// What the engine needs from a platform browser. iOS implements it with a WKWebView (see
/// Platform/WebViewBrowser.swift); tests use a scripted fake. The browser must be separate from the
/// user's own browser and must not alter its identity (no user-agent or automation-signal changes).
@MainActor
protocol NoiseBrowser: AnyObject {
    /// Navigates and waits for the main document to finish (or fail / time out).
    func load(_ url: String, referrer: String?) async -> LoadResult

    /// Calls `window.__chaff[fn](arg)` from page.js in the current page and returns its result as
    /// JSON text, or nil when the page could not run it.
    func call(_ fn: String, _ arg: String) async -> String?

    /// Every request URL the page made since the last call (main document, scripts, pixels, XHR...).
    func takeRequests() -> [String]

    /// Request URLs since the last call that never reached a server: refused, unresolvable or
    /// timed-out connections (a DNS ad blocker, a firewall). Each also appears in `takeRequests`.
    func takeFailedRequests() -> [String]

    /// Reports posted by scripts injected into every frame (validation counter, ad reader), since
    /// the last call.
    func takeFrameReports() -> [FrameReport]

    func close() async
}

extension NoiseBrowser {
    func load(_ url: String) async -> LoadResult { await load(url, referrer: nil) }
    func call(_ fn: String) async -> String? { await call(fn, "") }

    /// Requests since the last call that reached a server, and the ones that did not.
    func takeReach() -> Reach {
        let all = takeRequests()
        var failed: [String: Int] = [:]
        for u in takeFailedRequests() { failed[u, default: 0] += 1 }
        var reached: [String] = []
        var unreachable: [String] = []
        for u in all {
            let n = failed[u] ?? 0
            if n > 0 { failed[u] = n - 1; unreachable.append(u) } else { reached.append(u) }
        }
        return Reach(reached: reached, unreachable: unreachable)
    }
}

/// What a frame script reported: `kind` "resources" (counter.js) or "ads" (ad links), from frame `page`.
struct FrameReport: Equatable {
    var kind: String
    var page: String
    var urls: [String]
    /// counter.js only: per URL, true when the entry shows a response, nil when it cannot tell.
    var answered: [Bool?] = []
}

struct LoadResult: Equatable {
    var ok: Bool
    var url: String
    var error: String? = nil
}

struct SearchHit: Equatable {
    var href: String
    var ad: Bool
}

/// Requests since the last call that reached a server, and the ones that did not.
struct Reach: Equatable {
    var reached: [String]
    var unreachable: [String]
}

enum SearchResults {
    /// Big platforms that a persona should not "discover" or land on from a search.
    static let excludedDomains = [
        "duckduckgo.com", "google.com", "bing.com", "yahoo.com", "facebook.com", "instagram.com", "twitter.com",
        "x.com", "youtube.com", "reddit.com", "tiktok.com", "pinterest.com", "linkedin.com", "amazon.com", "wikipedia.org",
        "msn.com", "microsoft.com",
    ]

    /// Turns a result link into the real destination (search engines wrap results in click redirects).
    static func unwrap(_ href: String) -> String? {
        let abs = href.hasPrefix("//") ? "https:" + href : href
        guard let u = Urls.parse(abs) else { return nil }
        if Urls.hostMatches(u.host, "duckduckgo.com") && u.path.hasPrefix("/l/") {
            return Urls.queryParam(abs, "uddg").flatMap { Urls.parse($0)?.string }
        }
        if Urls.hostMatches(u.host, "bing.com") && u.path.hasPrefix("/ck/a") {
            guard let enc = Urls.queryParam(abs, "u") else { return nil }
            var b64 = enc.hasPrefix("a1") ? String(enc.dropFirst(2)) : enc
            b64 = b64.replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
            while b64.count % 4 != 0 { b64.append("=") }
            guard let data = Data(base64Encoded: b64), let text = String(data: data, encoding: .utf8) else { return nil }
            return Urls.parse(text)?.string
        }
        return u.string
    }

    /// Organic results only: no ads, no search engines or social networks, no tracker domains.
    static func organic(_ hits: [SearchHit], _ trackers: TrackerList, limit: Int = 8) -> [String] {
        var out: [String] = []
        for hit in hits.prefix(15) where !hit.ad {
            guard let url = unwrap(hit.href), let host = Urls.parse(url)?.host else { continue }
            if excludedDomains.contains(where: { Urls.hostMatches(host, $0) }) || trackers.isTrackerHost(host) { continue }
            if out.contains(url) { continue }
            out.append(url)
            if out.count >= limit { break }
        }
        return out
    }

    /// Discovery: a result whose site is not already used by any persona.
    static func pickNewSite(_ hits: [SearchHit], _ trackers: TrackerList, _ knownSites: Set<String>, _ rng: Rng) -> String? {
        let fresh = organic(hits, trackers, limit: 15).filter { !knownSites.contains(Urls.siteOf(Urls.parse($0)!.host)) }
        if fresh.isEmpty { return nil }
        let pick = Urls.parse(fresh[rng.nextInt(fresh.count)])!
        return pick.origin + "/"
    }
}
