import CryptoKit
import Foundation

/// Validation level 2 on iOS (debug builds): three live persona sessions, then the persona
/// profile's third-party tracker ID cookies, a next visit, and the cookies again.
///
/// iOS has no request hook, so there is one in-app counter (counter.js's Resource Timing reports
/// from every frame, plus main-frame navigations); the cross-check is an independent capture with
/// a proxy outside the app, matched by each session's UTC start and end and its tracker domains.
///
/// Writes Documents/validation/level2-ios-<date>.json. Cookie values are sha256-hashed
/// (12 hex characters) at once; no values, IP addresses or device identifiers are stored.
@MainActor
enum LiveValidation {
    static let SESSIONS = 3

    static func reportDir() -> URL {
        let d = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0].appendingPathComponent("validation")
        try? FileManager.default.createDirectory(at: d, withIntermediateDirectories: true)
        return d
    }

    static func latest() -> URL? {
        let files = (try? FileManager.default.contentsOfDirectory(at: reportDir(), includingPropertiesForKeys: [.contentModificationDateKey])) ?? []
        return files.filter { $0.lastPathComponent.hasPrefix("level2-ios-") }.max { a, b in
            let da = (try? a.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate) ?? .distantPast
            let db = (try? b.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate) ?? .distantPast
            return da < db
        }
    }

    static func passed(_ f: URL) -> Bool {
        guard let d = try? Data(contentsOf: f), let o = try? JSONSerialization.jsonObject(with: d) as? [String: Any] else { return false }
        return (o["pass"] as? Bool) == true
    }

    static func hash(_ v: String) -> String { SHA256.hash(data: Data(v.utf8)).map { String(format: "%02x", $0) }.joined().prefix(12).description }

    static func iso(_ d: Date) -> String { ISO8601DateFormatter().string(from: d) }

    struct IdCookie: Equatable { let name: String; let host: String; let tracker: String; let hash: String; var key: String { "\(host)|\(name)" } }

    static func run(_ engine: ChaffEngine) async -> URL? {
        let started = Date()
        let s0 = engine.state
        let personas = Array(Planner.eligible(engine.catalog, s0).filter { !$0.sensitive }.prefix(SESSIONS))
        var sessions: [[String: Any]] = []
        var cookieChecks: [[String: Any]] = []
        var totalSyncs = 0
        var pairs: [String: Int] = [:]
        var idCookies = 0
        var keptTotal = 0
        for p in personas {
            var browsers: [WebViewBrowser] = []
            let factory: BrowserFactory = { persona in
                let b = WebViewBrowser.create(BrowserOptions(store: .named(Profiles.persona(persona.id)), keepHistory: true))
                browsers.append(b)
                return b
            }
            let t0 = Date()
            let summary = await engine.runForValidation(p.id, factory)
            let t1 = Date()
            let history = browsers.flatMap { $0.history }
            let domains = Set(history.compactMap { engine.trackers.classify($0.url)?.domain })
            let reqs = history.map { Validation.Req(url: $0.url, from: $0.referer) }
            let syncs = Validation.syncPairs(reqs, engine.trackers)
            for x in syncs { pairs[x, default: 0] += 1 }
            totalSyncs += syncs.count
            var sess: [String: Any] = [
                "persona": p.id, "startedUtc": iso(t0), "finishedUtc": iso(t1), "seconds": Int(t1.timeIntervalSince(t0)),
                "pagesVisited": summary.pages,
                "app": [
                    "counter": "main-frame navigations plus counter.js Resource Timing reports from every frame",
                    "uniqueTrackerDomains": domains.count, "trackerDomainsFed": summary.trackers,
                    "trackerRequests": history.filter { engine.trackers.classify($0.url) != nil }.count,
                    "domains": domains.sorted(),
                ] as [String: Any],
                "syncCalls": syncs.count,
                "pass": summary.pages > 0 && !domains.isEmpty,
            ]
            if let e = summary.error { sess["error"] = e }
            sessions.append(sess)

            // Cookies after the run, a next visit in the same profile, then cookies again.
            let sites = Set(Ledger.liveSites(p, engine.state.persona(p.id)).compactMap { Urls.parse($0).map { Urls.siteOf($0.host) } })
            let hosts = Array(Set(history.compactMap { Urls.parse($0.url)?.host }.filter { engine.trackers.isTrackerHost($0) })).sorted()
            let store = BrowserStore.named(Profiles.persona(p.id))
            let before = await trackerCookies(engine, store, hosts, sites)
            let nextUrl = Ledger.liveSites(p, engine.state.persona(p.id)).first
            var nextOk = false
            if let u = nextUrl { nextOk = await engine.visitOnce(p.id, u, Profiles.noiseFactory()) }
            let after = Dictionary(uniqueKeysWithValues: (await trackerCookies(engine, store, hosts, sites)).map { ($0.key, $0) })
            let kept = before.filter { after[$0.key]?.hash == $0.hash }
            idCookies += before.count
            keptTotal += kept.count
            cookieChecks.append([
                "persona": p.id,
                "nextRun": ["site": nextUrl.flatMap { Urls.bareHost($0) } ?? "", "ok": nextOk] as [String: Any],
                "idCookiesAfterRun": before.count, "idCookiesAfterNextRun": after.count, "persistedSameValue": kept.count,
                "persistRate": before.isEmpty ? 0.0 : Validation.pct(Double(kept.count) / Double(before.count)),
                "cookies": before.map { c in ["name": c.name, "domain": c.host, "tracker": c.tracker, "valueSha256_12": c.hash, "sameAfterNextRun": kept.contains(c)] as [String: Any] },
            ])
        }
        let countingPass = !sessions.isEmpty && sessions.allSatisfy { ($0["pass"] as? Bool) == true }
        let persistPass = idCookies >= Validation.MIN_ID_COOKIES && Double(keptTotal) / Double(max(1, idCookies)) >= Validation.PERSIST_MIN
        let report: [String: Any] = [
            "level": 2, "platform": "ios",
            "app": "Chaff \((Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String) ?? "")",
            "date": engine.today(), "startedUtc": iso(started), "finishedUtc": iso(Date()),
            "browser": "WKWebView, persona data stores",
            "trackerList": ["domains": engine.trackers.size] as [String: Any],
            "sessions": sessions, "cookies": cookieChecks,
            "checks": [
                "trackerCounting": ["rule": "every session loaded pages and counted at least one tracker domain", "pass": countingPass] as [String: Any],
                "independentCapture": ["rule": "app vs a proxy capture within 10%, compared outside the app", "status": "not run in the app"] as [String: Any],
                "cookiePersistence": ["rule": "at least \(Validation.MIN_ID_COOKIES) third-party tracker ID cookies, at least 80% kept with the same value into the next run",
                                      "idCookies": idCookies, "keptSameValue": keptTotal, "pass": persistPass] as [String: Any],
                "syncCalls": ["rule": "at least one ID-sync call between two classified trackers", "count": totalSyncs,
                              "topPairs": pairs.sorted { $0.value > $1.value }.prefix(15).map { ["pair": $0.key, "count": $0.value] as [String: Any] }, "pass": totalSyncs > 0] as [String: Any],
            ] as [String: Any],
            "pass": countingPass && persistPass && totalSyncs > 0,
            "note": "Cookie values are sha256-hashed (first 12 hex characters). No IP addresses, cookie values or device identifiers are stored. The linked-accounts profile is never used here. Without cross-website tracking allowed for Chaff, WebKit limits third-party cookies, which lowers the cookie counts.",
        ]
        let out = reportDir().appendingPathComponent("level2-ios-\(engine.today()).json")
        guard let data = try? JSONSerialization.data(withJSONObject: report, options: [.prettyPrinted, .sortedKeys]) else { return nil }
        try? data.write(to: out, options: .atomic)
        engine.log("Live validation: report written (\((report["pass"] as? Bool) == true ? "pass" : "not all checks passed"))")
        return out
    }

    /// Third-party tracker cookies with ID-like values, hashed at once. Cookies of the persona's own sites are skipped.
    static func trackerCookies(_ engine: ChaffEngine, _ store: BrowserStore, _ hosts: [String], _ personaSites: Set<String>) async -> [IdCookie] {
        var out: [String: IdCookie] = [:]
        for h in hosts {
            let site = Urls.siteOf(h)
            if personaSites.contains(site) { continue }
            guard let tracker = engine.trackers.classify("https://\(h)/")?.domain else { continue }
            for c in await ChaffStores.cookies(store, "https://\(h)/") where Validation.isIdLike(c.value) {
                let x = IdCookie(name: c.name, host: site, tracker: tracker, hash: hash(c.value))
                if out[x.key] == nil { out[x.key] = x }
            }
        }
        return out.values.sorted { $0.key < $1.key }
    }
}
