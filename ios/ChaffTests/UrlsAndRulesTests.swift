import XCTest
@testable import Chaff

final class UrlsTests: XCTestCase {
    func testParsesHttpUrls() throws {
        let u = try XCTUnwrap(Urls.parse("HTTPS://WWW.Example.com:443/a/b?x=1#top"))
        XCTAssertEqual("https", u.scheme)
        XCTAssertEqual("www.example.com", u.host)
        XCTAssertNil(u.port)
        XCTAssertEqual("/a/b", u.path)
        XCTAssertEqual("x=1", u.query)
        XCTAssertEqual("top", u.fragment)
        XCTAssertEqual("https://www.example.com/a/b?x=1", u.withoutFragment)
        XCTAssertEqual("/", Urls.parse("http://example.com")!.path)
        XCTAssertEqual(8080, Urls.parse("http://user:pw@example.com:8080/")!.port)
    }

    func testRejectsNonHttp() {
        for s in ["mailto:a@b.c", "javascript:alert(1)", "intent://x#Intent;end", "/relative", "ftp://x.com/", "", "https://", "http://bad host/"] {
            XCTAssertNil(Urls.parse(s), s)
        }
    }

    func testResolvesRelativeLinks() {
        let base = "https://site.com/dir/page.html?q=1"
        XCTAssertEqual("https://site.com/dir/other", Urls.resolve(base, "other"))
        XCTAssertEqual("https://site.com/root", Urls.resolve(base, "/root"))
        XCTAssertEqual("https://cdn.site.com/x", Urls.resolve(base, "//cdn.site.com/x"))
        XCTAssertEqual("https://site.com/dir/page.html?z=2", Urls.resolve(base, "?z=2"))
        XCTAssertEqual("https://site.com/up", Urls.resolve(base, "../up"))
        XCTAssertEqual("https://other.org/", Urls.resolve(base, "https://other.org"))
        XCTAssertNil(Urls.resolve(base, "mailto:x@y.z"))
        XCTAssertNil(Urls.resolve(base, "javascript:void(0)"))
    }

    func testEncodesAndDecodes() {
        XCTAssertEqual("best+binoculars+%26+scopes", Urls.encode("best binoculars & scopes"))
        XCTAssertEqual("caf%C3%A9", Urls.encode("café"))
        XCTAssertEqual("café au lait", Urls.decode("caf%C3%A9+au%20lait"))
        XCTAssertEqual("100%", Urls.decode("100%"))
        let q = "https://duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.org%2Fpage%3Fa%3D1&rut=abc"
        XCTAssertEqual("https://example.org/page?a=1", Urls.queryParam(q, "uddg"))
        XCTAssertNil(Urls.queryParam(q, "missing"))
    }

    func testSitesAndHosts() {
        XCTAssertEqual("example.com", Urls.siteOf("a.b.example.com"))
        XCTAssertEqual("bbc.co.uk", Urls.siteOf("www.news.bbc.co.uk"))
        XCTAssertEqual("example.com", Urls.bareHost("https://www.example.com/x"))
        XCTAssertTrue(Urls.hostMatches("stats.g.doubleclick.net", "doubleclick.net"))
        XCTAssertFalse(Urls.hostMatches("notdoubleclick.net", "doubleclick.net"))
    }

    func testSearchResultUnwrapping() {
        XCTAssertEqual("https://example.org/page", SearchResults.unwrap("//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.org%2Fpage&rut=x"))
        // Bing: "a1" + base64url of the real URL.
        let b64 = Data("https://example.org/b?x=1".utf8).base64EncodedString()
            .replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "")
        XCTAssertEqual("https://example.org/b?x=1", SearchResults.unwrap("https://www.bing.com/ck/a?!&&p=abc&u=a1\(b64)&ntb=1"))
        let t = trackerList(#"{"categories":{},"domains":{"doubleclick.net":["Google","advertising"]}}"#)
        let hits = [SearchHit(href: "https://ad.example/", ad: true), SearchHit(href: "https://www.youtube.com/watch?v=1", ad: false),
                    SearchHit(href: "https://doubleclick.net/x", ad: false), SearchHit(href: "https://good.example/a", ad: false),
                    SearchHit(href: "https://good.example/a", ad: false)]
        XCTAssertEqual(["https://good.example/a"], SearchResults.organic(hits, t))
    }
}

final class LinkRulesTests: XCTestCase {
    let cur = "https://www.birds.org/articles/warblers"

    func testAcceptsOrdinarySameSiteLinks() {
        XCTAssertTrue(LinkRules.isSafeInternalLink(cur, "https://www.birds.org/articles/owls"))
        XCTAssertTrue(LinkRules.isSafeInternalLink(cur, "https://www.birds.org/articles/warblers?page=2"))
    }

    func testRejectsUnsafeLinks() {
        let bad: [(String, String?)] = [
            ("https://shop.birds.org/feeders", nil),
            ("https://www.birds.org/articles/warblers#comments", nil),
            ("https://www.birds.org/cart", nil),
            ("https://www.birds.org/account/settings", nil),
            ("https://www.birds.org/Sign-In", nil),
            ("https://www.birds.org/deals?utm_source=x", nil),
            ("https://www.birds.org/our-partners", nil),
            ("https://www.birds.org/guide.pdf", nil),
            ("https://www.birds.org/ok", "nofollow noopener"),
            ("https://www.birds.org/ok2", "Sponsored"),
            ("mailto:hi@example.org", nil),
        ]
        for (href, rel) in bad { XCTAssertFalse(LinkRules.isSafeInternalLink(cur, href, rel: rel), href) }
    }

    func testChallengeDetection() {
        XCTAssertTrue(Challenge.isChallenge("Just a moment...", ""))
        XCTAssertTrue(Challenge.isChallenge("", "Please verify you are human by completing the action below."))
        XCTAssertTrue(Challenge.isChallenge("Access Denied", nil))
        XCTAssertFalse(Challenge.isChallenge("Warbler guide", "All about warblers."))
        // A long article that merely mentions captchas is not a challenge page.
        XCTAssertFalse(Challenge.isChallenge("Spam bots", String(repeating: "captcha ", count: 400)))
    }
}

final class WeightedTests: XCTestCase {
    func testNeverPicksZeroWeight() {
        let rng = Rng(seed: 1)
        for _ in 0..<500 { XCTAssertEqual("b", Weighted.pick(["a", "b", "c"], { $0 == "b" ? 1.0 : 0.0 }, rng)) }
        XCTAssertNil(Weighted.pick(["a"], { _ in 0.0 }, rng))
        XCTAssertNil(Weighted.pick([String](), { _ in 1.0 }, rng))
    }

    func testPickFollowsWeights() {
        let rng = Rng(seed: 7)
        var counts = ["low": 0, "high": 0]
        for _ in 0..<4000 { counts[Weighted.pick(["low", "high"], { $0 == "high" ? 3.0 : 1.0 }, rng)!]! += 1 }
        let ratio = Double(counts["high"]!) / Double(counts["low"]!)
        XCTAssertTrue((2.4...3.8).contains(ratio), "ratio \(ratio)")
    }

    func testShuffleKeepsEveryItem() {
        let items = Array(1...20)
        let out = Weighted.shuffle(items, { Double($0) }, Rng(seed: 3))
        XCTAssertEqual(Set(items), Set(out))
        XCTAssertEqual(20, out.count)
    }

    func testSeededRngIsRepeatableAndInRange() {
        let a = Rng(seed: 42), b = Rng(seed: 42)
        for _ in 0..<100 {
            XCTAssertEqual(a.nextUInt64(), b.nextUInt64())
            let d = a.nextDouble(); _ = b.nextDouble()
            XCTAssertTrue(d >= 0 && d < 1)
            XCTAssertTrue((0..<7).contains(a.nextInt(7))); _ = b.nextInt(7)
        }
    }
}
