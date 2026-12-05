import XCTest
@testable import Chaff

/// Settings persistence and defaults.
final class StateTests: XCTestCase {
    func testEverythingRoundTripsThroughJson() {
        var s = ChaffState()
        s.settings.backgroundEnabled = true; s.settings.intensity = .HIGH; s.settings.activeHoursEnabled = true
        s.settings.activeStartHour = 9; s.settings.activeEndHour = 21; s.settings.wifiOnly = false; s.settings.chargingOnly = true
        s.settings.onlyWhenIdle = true; s.settings.searchEngine = .BING; s.settings.discoveryEnabled = true; s.settings.startOnBoot = true
        s.settings.personaWeights = ["birder": .HIGH, "gut": .LOW]; s.settings.probeEnabled = true
        s.settings.keepScreenOn = false; s.settings.chargingWindowEnabled = true
        s.personas = ["birder": PersonaData(added: ["https://x.example/"], failures: ["https://y.example/": 2], runs: 3)]
        s.nextSessionAt = 42
        s.priceChecks = [PriceCheckRecord(at: 1, url: "https://s.example/", personaId: "birder", noise: PriceSide(prices: [1.0]), fresh: PriceSide(), signals: ["price_gap"])]
        s.flaggedDomains = ["s.example": "price_gap"]
        s.linked = LinkedState().with(.TIKTOK) { _ in ProviderState(consented: true, enabled: true, pausedReason: "x") }
        s.probe = ProbeState(startedAt: 5, cycles: [ProbeCycle(at: 6, noise: [AdSeen(domain: "a.example", interest: "w")])])
        XCTAssertEqual(s, ChaffState.fromJson(s.toJson()))
    }

    func testOldOrBrokenFilesLoad() {
        XCTAssertEqual(ChaffState(), ChaffState.fromJson(nil))
        XCTAssertEqual(ChaffState(), ChaffState.fromJson("{not json"))
        // A file from before price checks, linked accounts and the probe existed.
        let old = ChaffState.fromJson(#"{"version":1,"settings":{"backgroundEnabled":true},"nextSessionAt":7,"unknownField":3}"#)
        XCTAssertTrue(old.settings.backgroundEnabled)
        XCTAssertEqual(7, old.nextSessionAt)
        XCTAssertEqual(LinkedState(), old.linked)
        XCTAssertTrue(old.settings.keepScreenOn)
    }

    func testOldDailyCountersAndCapsLoadAndAreDropped() throws {
        // Files from builds with daily caps carry per-day counters; they load and are not written back.
        let old = #"{"version":2,"manualToday":{"day":"2026-12-04","count":10},"backgroundToday":{"day":"2026-12-04","count":5},"#
            + #""stats":{"sessions":7,"pages":40,"trackers":90,"today":{"day":"2026-12-04","sessions":3,"pages":12,"trackers":20},"activityDates":["2026-12-04"]},"#
            + #""settings":{"backgroundEnabled":true,"intensity":"LOW"}}"#
        let s = ChaffState.fromJson(old)
        XCTAssertEqual(7, s.stats.sessions)
        XCTAssertEqual(40, s.stats.pages)
        XCTAssertEqual(90, s.stats.trackers)
        XCTAssertEqual(["2026-12-04"], s.stats.activityDates)
        XCTAssertEqual(.LOW, s.settings.intensity)
        XCTAssertTrue(s.settings.backgroundEnabled)
        let saved = s.toJson()
        let top = try XCTUnwrap(try JSONSerialization.jsonObject(with: Data(saved.utf8)) as? [String: Any])
        XCTAssertNil(top["manualToday"])
        XCTAssertNil(top["backgroundToday"])
        XCTAssertNil((top["stats"] as? [String: Any])?["today"])
        XCTAssertEqual(s, ChaffState.fromJson(saved))
    }

    func testAndroidStateFilesLoad() {
        // The same JSON shape as the Android app's state file (enum names, string-keyed maps).
        let android = #"{"version":1,"settings":{"intensity":"HIGH","searchEngine":"BING","personaWeights":{"birder":"LOW"}},"#
            + #""personas":{"birder":{"runs":2,"failures":{"https://a.example/":1}}},"linked":{"providers":{"TIKTOK":{"consented":true}}}}"#
        let s = ChaffState.fromJson(android)
        XCTAssertEqual(.HIGH, s.settings.intensity)
        XCTAssertEqual(.BING, s.settings.searchEngine)
        XCTAssertEqual(.LOW, s.settings.personaWeights["birder"])
        XCTAssertEqual(2, s.persona("birder").runs)
        XCTAssertTrue(s.linked.provider(.TIKTOK).consented)
    }

    func testOnlyDefaultOnPersonasStartOnAndSensitiveNeverDo() {
        // Sensitive personas are never on by default, even if a catalogue marked one defaultOn.
        let sensitive = testPersona.with { $0.id = "gut"; $0.sensitive = true; $0.defaultOn = true }
        let plain = testPersona.with { $0.id = "plain"; $0.defaultOn = false }
        XCTAssertEqual(.OFF, Settings().weightOf(sensitive))
        XCTAssertEqual(.NORMAL, Settings().weightOf(testPersona))
        XCTAssertEqual(.OFF, Settings().weightOf(plain))
        var lowPlain = Settings()
        lowPlain.personaWeights = ["plain": .LOW]
        XCTAssertTrue(lowPlain.isOn(plain))
        var st = Settings()
        st.personaWeights = ["gut": .LOW]
        XCTAssertEqual(.LOW, st.weightOf(sensitive))
        XCTAssertEqual([testPersona], Planner.eligible(Catalog([testPersona, sensitive, plain]), ChaffState()))
    }

    func testResetStatsClearsScansToo() {
        var s = ChaffState()
        s.flaggedDomains = ["a": "b"]
        s.stats = Stats(pages: 3, priceChecks: 2)
        let r = Ledger.resetStats(s)
        XCTAssertEqual(Stats(), r.stats)
        XCTAssertTrue(r.flaggedDomains.isEmpty)
    }
}

final class LinkedTests: XCTestCase {
    let none = Set<Provider>()

    func testOrdinaryPagesAndPixelsAreAllowed() {
        XCTAssertEqual(.ALLOW, LinkedRules.check("https://www.birdwatchingdaily.com/news/warblers/", "GET", true, none))
        XCTAssertEqual(.ALLOW, LinkedRules.check("https://www.facebook.com/tr?id=1&ev=PageView", "GET", false, [.META]))
        XCTAssertEqual(.ALLOW, LinkedRules.check("https://connect.facebook.net/en_US/fbevents.js", "GET", false, none))
        XCTAssertEqual(.ALLOW, LinkedRules.check("https://bat.bing.com/action/0?ti=1", "POST", false, none)) // a pixel beacon, not a navigation
    }

    func testNonGetNavigationsAreBlocked() {
        XCTAssertEqual(.BLOCK_METHOD, LinkedRules.check("https://shop.example/search", "POST", true, none))
    }

    func testAdClicksAreBlockedEverywhere() {
        XCTAssertEqual(.BLOCK_AD_CLICK, LinkedRules.check("https://googleads.g.doubleclick.net/aclk?sa=l&adurl=x", "GET", true, none))
        XCTAssertEqual(.BLOCK_AD_CLICK, LinkedRules.check("https://www.googleadservices.com/pagead/aclk?x=1", "GET", false, none))
        XCTAssertEqual(.BLOCK_AD_CLICK, LinkedRules.check("https://www.google.com/pagead/aclk?x=1", "GET", false, none))
    }

    func testAccountPathsAreBlocked() {
        for path in ["/account/settings", "/checkout", "/cart", "/logout", "/messages/new", "/compose/tweet", "/follow/abc", "/settings/delete"] {
            XCTAssertEqual(.BLOCK_PATH, LinkedRules.check("https://shop.example\(path)", "GET", true, none), path)
        }
        // On a provider's own domain even subresource requests to such paths are blocked.
        XCTAssertEqual(.BLOCK_PATH, LinkedRules.check("https://www.tiktok.com/api/follow/user", "GET", false, [.TIKTOK]))
        // Third-party subresources with such words are not navigations and are left alone.
        XCTAssertEqual(.ALLOW, LinkedRules.check("https://cdn.example/share/buttons.js", "GET", false, none))
    }

    func testProvidersOwnSitesAreNeverBrowsed() {
        XCTAssertEqual(.BLOCK_PROVIDER_SITE, LinkedRules.check("https://www.facebook.com/somepage", "GET", true, [.META]))
        XCTAssertEqual(.BLOCK_PROVIDER_SITE, LinkedRules.check("https://www.linkedin.com/feed/", "GET", true, [.LINKEDIN]))
        XCTAssertEqual(.BLOCK_PROVIDER_SITE, LinkedRules.check("https://www.amazon.com/dp/B000123", "GET", true, none))
        XCTAssertEqual(.ALLOW, LinkedRules.check("https://www.amazon.com/dp/B000123", "GET", true, [.AMAZON]))
        XCTAssertEqual(.BLOCK_PROVIDER_SITE, LinkedRules.check("https://www.amazon.com/s?k=chisels", "GET", true, [.AMAZON]))
        XCTAssertEqual(.BLOCK_PATH, LinkedRules.check("https://www.amazon.com/gp/cart/view.html", "GET", true, [.AMAZON]))
    }

    func testSignedInFromCookieNamesOnly() {
        XCTAssertTrue(LinkedRules.signedIn(.TIKTOK, ["tt_csrf_token", "sessionid"]))
        XCTAssertFalse(LinkedRules.signedIn(.TIKTOK, ["tt_csrf_token"]))
    }

    func testGoogleIsNotAvailableOnPhones() {
        let s = LinkedState().with(.GOOGLE) { _ in ProviderState(consented: true, enabled: true) }
        XCTAssertTrue(s.activeProviders().isEmpty)
        XCTAssertFalse(Provider.GOOGLE.worksOnPhones)
    }

    let active = LinkedState().with(.TIKTOK) { _ in ProviderState(consented: true, enabled: true) }

    func testRateLimiter() {
        let hour = 3_600_000
        let now = 100 * hour
        XCTAssertNotNil(LinkedRules.blocker(LinkedState(), now, 12, "d", 0)) // nothing linked
        XCTAssertNil(LinkedRules.blocker(active, now, 12, "d", 0))
        XCTAssertNotNil(LinkedRules.blocker(active, now, 7, "d", 0))
        XCTAssertNotNil(LinkedRules.blocker(active, now, 23, "d", 0))
        var recent = active; recent.lastSessionAt = now - 30 * 60_000
        XCTAssertNotNil(LinkedRules.blocker(recent, now, 12, "d", 0))
        var older = active; older.lastSessionAt = now - 46 * 60_000
        XCTAssertNil(LinkedRules.blocker(older, now, 12, "d", 0))
        XCTAssertNotNil(LinkedRules.blocker(active, now, 12, "d", now - 5 * 60_000))
        var s = active
        for i in 0..<4 { s = LinkedRules.recordSession(s, now - 10 * hour + i, "d", LinkedLogEntry(at: 0, personaId: "p", providers: ["TIKTOK"], domains: [], pages: 1)) }
        XCTAssertEqual("Today's 4 linked sessions are done", LinkedRules.blocker(s, now, 12, "d", 0))
        XCTAssertNil(LinkedRules.blocker(s, now, 12, "next-day", 0))
        // A setting above the maximum is capped at 8 a day.
        var s8 = active; s8.sessionsPerDay = 50
        for i in 0..<8 { s8 = LinkedRules.recordSession(s8, now - 10 * hour + i, "d", LinkedLogEntry(at: 0, personaId: "p", providers: ["TIKTOK"], domains: [], pages: 1)) }
        XCTAssertNotNil(LinkedRules.blocker(s8, now, 12, "d", 0))
        XCTAssertEqual(4, s.log.count)
    }

    func testPausedOrUnconsentedProvidersAreInactive() {
        XCTAssertTrue(active.with(.TIKTOK) { var p = $0; p.pausedReason = "x"; return p }.activeProviders().isEmpty)
        XCTAssertTrue(LinkedState().with(.TIKTOK) { _ in ProviderState(enabled: true) }.activeProviders().isEmpty)
    }

    func testPauseTriggers() {
        let set: Set<Provider> = [.TIKTOK, .X, .LINKEDIN, .PINTEREST]
        let out = LinkedRules.pauseTriggers(set, [.TIKTOK: false, .X: true, .LINKEDIN: true, .PINTEREST: true],
                                            challengedHosts: ["x.com"], rateLimitedHosts: ["www.linkedin.com", "unrelated.example"])
        XCTAssertEqual([.TIKTOK: .SIGNED_OUT, .X: .CHALLENGE, .LINKEDIN: .RATE_LIMITED], out)
    }

    func testSensitivePersonasNeverRunLinked() {
        XCTAssertFalse(LinkedRules.personaAllowed(testPersona.with { $0.sensitive = true }))
        XCTAssertTrue(LinkedRules.personaAllowed(testPersona))
    }

    /// The iOS content blocker: the subresource half of `check`, as WebKit rules.
    func testContentRulesCoverAdClicksAndProviderActionPaths() throws {
        let json = LinkedRules.contentRulesJSON()
        let rules = try XCTUnwrap(try JSONSerialization.jsonObject(with: Data(json.utf8)) as? [[String: Any]])
        XCTAssertTrue(rules.count > 100)
        let filters = rules.compactMap { ($0["trigger"] as? [String: Any])?["url-filter"] as? String }
        XCTAssertEqual(rules.count, filters.count)
        XCTAssertTrue(rules.allSatisfy { ($0["action"] as? [String: Any])?["type"] as? String == "block" })
        // WebKit URL filters do not support alternation.
        XCTAssertTrue(filters.allSatisfy { !$0.contains("|") })
        func blocked(_ url: String) -> Bool {
            filters.contains { f in
                let re = try! NSRegularExpression(pattern: f, options: [.caseInsensitive])
                return re.firstMatch(in: url, range: NSRange(url.startIndex..., in: url)) != nil
            }
        }
        XCTAssertTrue(blocked("https://googleads.g.doubleclick.net/aclk?sa=l"))
        XCTAssertTrue(blocked("http://127.0.0.1:8123/pagead/aclk?sa=l&adurl=x"))
        XCTAssertTrue(blocked("https://www.googleadservices.com/pagead/conversion/123"))
        XCTAssertTrue(blocked("https://www.tiktok.com/api/follow/user"))
        XCTAssertTrue(blocked("https://www.facebook.com/settings"))
        XCTAssertFalse(blocked("https://www.facebook.com/tr?id=1&ev=PageView"))
        XCTAssertFalse(blocked("https://connect.facebook.net/en_US/fbevents.js"))
        XCTAssertFalse(blocked("https://cdn.example/share/buttons.js"))
        XCTAssertFalse(blocked("https://www.birds.example/clicker-training"))
        // Agrees with check() for subresources on a sample of URLs.
        for u in ["https://www.tiktok.com/api/follow/user", "https://x.com/i/api/like", "https://ads.linkedin.com/collect/?pid=1",
                  "https://www.facebook.com/tr/", "https://cdn.example/aclk/x", "https://shop.example/account/x"] {
            XCTAssertEqual(LinkedRules.check(u, "GET", false, []) != .ALLOW, blocked(u), u)
        }
    }
}

final class PriceCheckTests: XCTestCase {
    let trackers = trackerList("""
        {"categories":{"pricing":{"label":"Pricing","description":""}},
         "domains":{"dynamicyield.com":["Dynamic Yield","pricing"],"doubleclick.net":["Google","advertising"]}}
        """)

    func raw(title: String = "Walnut Shaker Table", structured: String = "[]", hydration: String = "[]", rendered: String = "[]", text: String = "") -> PriceCheck.Raw {
        PriceCheck.parseRaw(#"{"title":"\#(title)","structured":\#(structured),"hydration":\#(hydration),"rendered":\#(rendered),"text":"\#(text)"}"#)!
    }

    func testStructuredPricesMustMatchTheTitle() {
        let r = raw(structured: #"[{"name":"Walnut table","price":499.0},{"name":"Gift card","price":25}]"#)
        XCTAssertEqual("structured", PriceCheck.pickPrices(r).source)
        XCTAssertEqual([499.0], PriceCheck.pickPrices(r).prices)
        // Named items that share no word with the title: this tier yields nothing, next tier is used.
        let r2 = raw(structured: #"[{"name":"Gift card","price":25}]"#, rendered: "[19.99]")
        XCTAssertEqual("text", PriceCheck.pickPrices(r2).source)
        XCTAssertEqual([19.99], PriceCheck.pickPrices(r2).prices)
    }

    func testTiersFallBackInOrder() {
        let h = PriceCheck.pickPrices(raw(hydration: #"[{"name":"","price":12.5}]"#, rendered: "[3]"))
        XCTAssertEqual("hydration", h.source); XCTAssertEqual([12.5], h.prices)
        let t = PriceCheck.pickPrices(raw(rendered: "[3, 4, 3]"))
        XCTAssertEqual("text", t.source); XCTAssertEqual([3.0, 4.0], t.prices)
        let n = PriceCheck.pickPrices(raw())
        XCTAssertEqual("", n.source); XCTAssertEqual([], n.prices)
    }

    func testSideClassifiesTrackersAndDetectsBlocks() {
        let reqs = ["https://cdn.dynamicyield.com/api/x.js", "https://ad.doubleclick.net/p", "https://shop.example/a.js"]
        let s = PriceCheck.side(raw(structured: #"[{"name":"Walnut Shaker Table","price":499}]"#), reqs, trackers)
        XCTAssertEqual(["dynamicyield.com", "doubleclick.net"], s.trackers)
        XCTAssertEqual(["dynamicyield.com"], s.pricingTrackers)
        let blocked = PriceCheck.side(raw(title: "Just a moment...", rendered: "[10]"), [], trackers)
        XCTAssertTrue(blocked.blocked)
        XCTAssertTrue(blocked.prices.isEmpty)
        let failed = PriceCheck.side(nil, [], trackers, error: "HTTP 403")
        XCTAssertEqual("HTTP 403", failed.error)
    }

    func testSignals() {
        let a = PriceSide(source: "structured", prices: [100.0, 120.0], rendered: [100.0])
        XCTAssertTrue(PriceCheck.signals(a, a).isEmpty)
        var dearer = a; dearer.prices = [102.0, 120.0]; dearer.rendered = [102.0]
        XCTAssertEqual([PriceCheck.SIGNAL_PRICE_GAP], PriceCheck.signals(dearer, a))
        // Different number of prices: no gap judgement.
        var one = a; one.prices = [150.0]; one.rendered = [150.0]
        XCTAssertTrue(PriceCheck.signals(one, a).isEmpty)
        var tracked = a; tracked.pricingTrackers = ["dynamicyield.com"]
        XCTAssertEqual([PriceCheck.SIGNAL_PRICING_TRACKER], PriceCheck.signals(tracked, a))
        // Structured says 100, the page shows 90: mismatch.
        var mism = a; mism.rendered = [90.0]
        XCTAssertNotNil(PriceCheck.mismatch(mism))
        XCTAssertEqual([PriceCheck.SIGNAL_MISMATCH], PriceCheck.signals(mism, a))
        var close = a; close.rendered = [100.004]
        XCTAssertNil(PriceCheck.mismatch(close))
    }

    func testRecordFlagsDomainsOnceAndCounts() {
        let rec = PriceCheckRecord(at: 1, url: "https://www.shop.example/p/1", personaId: "birder", noise: PriceSide(), fresh: PriceSide(), signals: [PriceCheck.SIGNAL_PRICE_GAP])
        var s = PriceCheck.record(ChaffState(), rec)
        var other = rec; other.signals = [PriceCheck.SIGNAL_MISMATCH]
        s = PriceCheck.record(s, other)
        XCTAssertEqual(["shop.example": PriceCheck.SIGNAL_PRICE_GAP], s.flaggedDomains)
        XCTAssertEqual(2, s.stats.priceChecks)
        var quiet = rec; quiet.signals = []
        for _ in 0..<120 { s = PriceCheck.record(s, quiet) }
        XCTAssertEqual(100, s.priceChecks.count)
    }

    func testPersistentGapNeedsRepeatedSameDirectionGaps() {
        func r(_ noise: Double, _ fresh: Double) -> PriceCheckRecord {
            PriceCheckRecord(at: 1, url: "https://s.example/x", personaId: "p", noise: PriceSide(prices: [noise]), fresh: PriceSide(prices: [fresh]))
        }
        let t1 = PriceCheck.trends([r(105, 100), r(106, 100), r(100, 100)])
        XCTAssertEqual(1, t1.count)
        XCTAssertTrue(t1[0].persistent)
        XCTAssertTrue(t1[0].noiseHigher)
        XCTAssertEqual(0.0, t1[0].latestGap)
        XCTAssertFalse(PriceCheck.trends([r(105, 100)])[0].persistent)
        XCTAssertFalse(PriceCheck.trends([r(105, 100), r(95, 100), r(100, 100)])[0].persistent)
    }

    func testCleanUrls() {
        let urls = PriceCheck.cleanUrls("https://a.example/1\nnot a url  https://a.example/1 ftp://x.example/ http://b.example/2")
        XCTAssertEqual(["https://a.example/1", "http://b.example/2"], urls)
    }
}

final class ValidationTests: XCTestCase {
    /// Same shape as the shared level 1 fixture list (a host key and a host + path key).
    let trackers = trackerList("""
        {"categories":{},"domains":{
         "tracker-a.test":["Tracker A","advertising"],"px.tracker-b.test/collect":["Tracker B","analytics"],
         "broker-c.test":["Broker C","data_broker"],"doubleclick.net":["Google","advertising"],"googleadservices.com":["Google","advertising"]}}
        """)

    func testPathSchemeUnwraps() {
        XCTAssertEqual("http://px.tracker-b.test/collect?p=index&via=js", Validation.unwrapPathScheme("http://127.0.0.1:8123/t/px.tracker-b.test/collect?p=index&via=js"))
        XCTAssertEqual("http://cdn.tracker-a.test/", Validation.unwrapPathScheme("http://127.0.0.1:8123/t/cdn.tracker-a.test"))
        XCTAssertEqual("http://127.0.0.1:8123/page2.html", Validation.unwrapPathScheme("http://127.0.0.1:8123/page2.html"))
        XCTAssertEqual("http://127.0.0.1:1/t/example.com/x", Validation.unwrapPathScheme("http://127.0.0.1:1/t/example.com/x"))
    }

    func testTallyCountsEveryRequestByKeyAndCategory() {
        let t = Validation.tally([
            "http://cdn.tracker-a.test/tag.js", "http://ads.tracker-a.test/pixel.gif", "http://px.tracker-b.test/collect?x",
            "http://px.tracker-b.test/static/logo.gif", "http://site.fixture.test/local.gif",
        ], trackers)
        XCTAssertEqual(3, t.total)
        XCTAssertEqual(["tracker-a.test": 2, "px.tracker-b.test/collect": 1], t.byKey)
        XCTAssertEqual(["advertising": 2, "analytics": 1], t.byCategory)
    }

    func testSyncCallsNeedTwoTrackersAndAnId() {
        let reqs = [
            Validation.Req(url: "http://sync.broker-c.test/match?id=fixture-uid-123&partner=tracker-a", from: "http://ads.tracker-a.test/frame.html?p=page2"),
            Validation.Req(url: "http://sync.broker-c.test/match?id=12", from: "http://ads.tracker-a.test/frame.html"),
            Validation.Req(url: "http://sync.broker-c.test/match?uid=abcdefgh", from: "http://site.fixture.test/"),
            Validation.Req(url: "http://ads.tracker-a.test/x?uid=abcdefgh", from: "http://cdn.tracker-a.test/tag.js"),
            Validation.Req(url: "http://sync.broker-c.test/match?id=abcdefgh", from: nil),
        ]
        XCTAssertEqual(["tracker-a.test -> broker-c.test"], Validation.syncPairs(reqs, trackers))
    }

    func testAgreementAndIdLikeValues() {
        XCTAssertEqual(1.0, Validation.agreement(0, 0))
        XCTAssertEqual(0.9, Validation.agreement(9, 10), accuracy: 1e-9)
        XCTAssertEqual(90.0, Validation.pct(0.9))
        XCTAssertTrue(Validation.isIdLike("a1b2c3d4e5"))
        XCTAssertFalse(Validation.isIdLike("true"))
        XCTAssertFalse(Validation.isIdLike("1700000000"))
        XCTAssertFalse(Validation.isIdLike("short"))
    }

    func testReconcileDropsOneUnsureReportPerFailedUrl() {
        let reports = [
            FrameReport(kind: "resources", page: "https://a.example/", urls: ["https://t.example/p", "https://t.example/p", "https://u.example/q", "https://v.example/r"], answered: [nil, nil, true, nil]),
            FrameReport(kind: "resources", page: "https://a.example/f", urls: ["https://u.example/q"]),
        ]
        let failed = ["https://t.example/p", "https://u.example/q", "https://w.example/never-reported"]
        XCTAssertEqual(["https://t.example/p", "https://u.example/q", "https://v.example/r"], Validation.reconcile(reports, failed))
        XCTAssertEqual(reports.flatMap { $0.urls }, Validation.reconcile(reports, []))
        XCTAssertEqual(["b", "a"], Validation.connected(["a", "b", "a"], ["a"]))
    }

    func testFirstPartyTrackerIdsAreRecognisedAndMatchedInRequests() {
        XCTAssertEqual("Google Analytics", Validation.firstPartyIdOwner("_ga_ABC123"))
        XCTAssertEqual("Meta", Validation.firstPartyIdOwner("_fbp"))
        XCTAssertNil(Validation.firstPartyIdOwner("session"))
        let ga = Validation.idForms("_ga", "GA1.1.1234567890.1733300000")
        XCTAssertTrue(ga.contains("1234567890.1733300000"))
        XCTAssertTrue(Validation.carriesId("https://region1.google-analytics.com/g/collect?v=2&cid=1234567890.1733300000&tid=G-X", ga))
        let fbp = Validation.idForms("_fbp", "fb.1.1733300000000.987654321")
        XCTAssertTrue(Validation.carriesId("https://www.facebook.com/tr/?id=1&fbp=fb.1.1733300000000.987654321", fbp))
        XCTAssertTrue(Validation.carriesId("https://x.example/p?u=fb%2E1%2E1733300000000%2E987654321", fbp))
        XCTAssertFalse(Validation.carriesId("https://www.facebook.com/tr/?id=1", fbp))
        XCTAssertTrue(Validation.idForms("_gid", "true").isEmpty)
    }

    func testPublisherPromosAndAdIntermediariesAreNotAdvertisers() {
        let page = "https://www.recipes.example/today"
        XCTAssertNil(Validation.advertiserOf("https://www.recipes.example/newsletter", page, trackers))
        XCTAssertNil(Validation.advertiserOf("https://googleads.g.doubleclick.net/aclk?adurl=https%3A%2F%2Fshop.recipes.example%2F", page, trackers))
        XCTAssertNil(Validation.advertiserOf("https://adssettings.google.com/whythisad?x=1", page, trackers))
        XCTAssertNil(Validation.advertiserOf("https://www.google.com/url?q=1", page, trackers))
        XCTAssertNil(Validation.advertiserOf("https://popular.tblcontent.com/article/1", page, trackers))
        XCTAssertEqual("woodcraft.com", Validation.advertiserOf("https://googleads.g.doubleclick.net/aclk?adurl=https%3A%2F%2Fwww.woodcraft.com%2Fp", page, trackers))
    }

    func testLandingDomainIsReadFromTheLinkNeverFetched() {
        XCTAssertEqual("woodcraft.com", Validation.landingDomain("https://googleads.g.doubleclick.net/aclk?sa=l&adurl=https%3A%2F%2Fwww.woodcraft.com%2Fp%2F1", trackers))
        XCTAssertEqual("woodcraft.com", Validation.landingDomain("https://www.googleadservices.com/pagead/aclk?adurl=https://shop.woodcraft.com/x", trackers))
        XCTAssertEqual("example-shop.com", Validation.landingDomain("https://www.example-shop.com/sale", trackers))
        XCTAssertNil(Validation.landingDomain("https://ad.doubleclick.net/ddm/clk/123", trackers))
    }

    let cfg = ProbeConfig(advertisers: ["woodcraft.com": "woodworking"], keywords: ["beekeeping": ["bee", "hive"]],
                          personaInterest: ["woodworker": "woodworking", "beekeeper": "beekeeping"])

    func testInterestsFromTableThenKeywords() {
        XCTAssertEqual("woodworking", Validation.interestOf("woodcraft.com", cfg))
        XCTAssertEqual("beekeeping", Validation.interestOf("betterhives.com", cfg))
        XCTAssertNil(Validation.interestOf("carinsurance.example", cfg))
    }

    func testTwoProportionTest() {
        XCTAssertEqual(0.0, Validation.twoProportionZ(1, 0, 1, 10))
        XCTAssertTrue(Validation.twoProportionZ(30, 100, 10, 100) > 3.0)
        XCTAssertEqual(0.0, Validation.twoProportionZ(10, 100, 10, 100))
    }

    func testVerdictWaitsForThreeDaysThenJudges() {
        let day = 86_400_000
        func ads(_ n: Int, _ interest: String?) -> [AdSeen] { (0..<n).map { AdSeen(domain: "d\($0).example", interest: interest) } }
        var s = ProbeState()
        s = Validation.addCycle(s, ProbeCycle(at: 0, noise: ads(10, "woodworking") + ads(10, nil), control: ads(2, "woodworking") + ads(18, nil)))
        let early = Validation.verdict(s, ["woodworking"])
        XCTAssertNil(early.pass)
        XCTAssertEqual(1, early.days)
        s = Validation.addCycle(s, ProbeCycle(at: 2 * day + 5, noise: ads(10, "woodworking") + ads(10, nil), control: ads(2, "woodworking") + ads(18, nil)))
        let v = Validation.verdict(s, ["woodworking"])
        XCTAssertEqual(3, v.days)
        XCTAssertEqual(40, v.noiseAds)
        XCTAssertEqual(20, v.noiseMatched)
        XCTAssertEqual(4, v.controlMatched)
        XCTAssertEqual([20, 4], v.perInterest["woodworking"])
        XCTAssertEqual(true, v.pass)
        let noEffect = Validation.verdict(ProbeState(cycles: [ProbeCycle(at: 0, noise: ads(5, "woodworking")), ProbeCycle(at: 3 * day, control: ads(5, "woodworking"))]), ["woodworking"])
        XCTAssertEqual(false, noEffect.pass)
    }

    func testProbeConfigParses() throws {
        let c = try ProbeConfig.parse(#"{"seeds":{"woodworker":["https://shop.example/p/1"]},"probes":["https://news.example/"],"advertisers":{},"keywords":{},"personaInterest":{"woodworker":"woodworking"},"extra":1}"#)
        XCTAssertEqual(["https://news.example/"], c.probes)
        XCTAssertEqual("woodworking", c.personaInterest["woodworker"])
    }
}
