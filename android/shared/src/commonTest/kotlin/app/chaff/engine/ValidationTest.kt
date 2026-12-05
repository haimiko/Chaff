package app.chaff.engine

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue

class ValidationTest {
    /** Same shape as the shared level 1 fixture list (a host key and a host + path key). */
    private val trackers = TrackerList.parse(
        """{"categories":{},"domains":{
            "tracker-a.test":["Tracker A","advertising"],"px.tracker-b.test/collect":["Tracker B","analytics"],
            "broker-c.test":["Broker C","data_broker"],"doubleclick.net":["Google","advertising"],"googleadservices.com":["Google","advertising"]}}""",
    )

    @Test fun pathSchemeUnwraps() {
        assertEquals("http://px.tracker-b.test/collect?p=index&via=js", Validation.unwrapPathScheme("http://127.0.0.1:8123/t/px.tracker-b.test/collect?p=index&via=js"))
        assertEquals("http://cdn.tracker-a.test/", Validation.unwrapPathScheme("http://127.0.0.1:8123/t/cdn.tracker-a.test"))
        assertEquals("http://127.0.0.1:8123/page2.html", Validation.unwrapPathScheme("http://127.0.0.1:8123/page2.html"))
        assertEquals("http://127.0.0.1:1/t/example.com/x", Validation.unwrapPathScheme("http://127.0.0.1:1/t/example.com/x"))
    }

    @Test fun tallyCountsEveryRequestByKeyAndCategory() {
        val t = Validation.tally(listOf(
            "http://cdn.tracker-a.test/tag.js", "http://ads.tracker-a.test/pixel.gif", "http://px.tracker-b.test/collect?x",
            "http://px.tracker-b.test/static/logo.gif", "http://site.fixture.test/local.gif",
        ), trackers)
        assertEquals(3, t.total)
        assertEquals(mapOf("tracker-a.test" to 2, "px.tracker-b.test/collect" to 1), t.byKey)
        assertEquals(mapOf("advertising" to 2, "analytics" to 1), t.byCategory)
    }

    @Test fun syncCallsNeedTwoTrackersAndAnId() {
        val reqs = listOf(
            Validation.Req("http://sync.broker-c.test/match?id=fixture-uid-123&partner=tracker-a", "http://ads.tracker-a.test/frame.html?p=page2"),
            Validation.Req("http://sync.broker-c.test/match?id=12", "http://ads.tracker-a.test/frame.html"),       // id too short
            Validation.Req("http://sync.broker-c.test/match?uid=abcdefgh", "http://site.fixture.test/"),        // from a non-tracker
            Validation.Req("http://ads.tracker-a.test/x?uid=abcdefgh", "http://cdn.tracker-a.test/tag.js"),      // same tracker
            Validation.Req("http://sync.broker-c.test/match?id=abcdefgh", null),
        )
        assertEquals(listOf("tracker-a.test -> broker-c.test"), Validation.syncPairs(reqs, trackers))
    }

    @Test fun agreementAndIdLikeValues() {
        assertEquals(1.0, Validation.agreement(0, 0))
        assertEquals(0.9, Validation.agreement(9, 10), 1e-9)
        assertEquals(90.0, Validation.pct(0.9))
        assertTrue(Validation.isIdLike("a1b2c3d4e5"))
        assertFalse(Validation.isIdLike("true"))
        assertFalse(Validation.isIdLike("1700000000"))
        assertFalse(Validation.isIdLike("short"))
    }

    @Test fun reconcileDropsOneUnsureReportPerFailedUrl() {
        val reports = listOf(
            FrameReport("resources", "https://a.example/", listOf("https://t.example/p", "https://t.example/p", "https://u.example/q", "https://v.example/r"), listOf(null, null, true, null)),
            FrameReport("resources", "https://a.example/f", listOf("https://u.example/q")),
        )
        val failed = listOf("https://t.example/p", "https://u.example/q", "https://w.example/never-reported")
        // One of the two unsure t.example reports goes; the surely-answered u.example report stays and
        // the failure takes the next, unflagged one instead.
        assertEquals(listOf("https://t.example/p", "https://u.example/q", "https://v.example/r"), Validation.reconcile(reports, failed))
        assertEquals(reports.flatMap { it.urls }, Validation.reconcile(reports, emptyList()))
        assertEquals(listOf("b", "a"), Validation.connected(listOf("a", "b", "a"), listOf("a")))
    }

    @Test fun firstPartyTrackerIdsAreRecognisedAndMatchedInRequests() {
        assertEquals("Google Analytics", Validation.firstPartyIdOwner("_ga_ABC123"))
        assertEquals("Meta", Validation.firstPartyIdOwner("_fbp"))
        assertNull(Validation.firstPartyIdOwner("session"))
        val ga = Validation.idForms("_ga", "GA1.1.1234567890.1733300000")
        assertTrue("1234567890.1733300000" in ga)
        assertTrue(Validation.carriesId("https://region1.google-analytics.com/g/collect?v=2&cid=1234567890.1733300000&tid=G-X", ga))
        val fbp = Validation.idForms("_fbp", "fb.1.1733300000000.987654321")
        assertTrue(Validation.carriesId("https://www.facebook.com/tr/?id=1&fbp=fb.1.1733300000000.987654321", fbp))
        assertTrue(Validation.carriesId("https://x.example/p?u=fb%2E1%2E1733300000000%2E987654321", fbp))
        assertFalse(Validation.carriesId("https://www.facebook.com/tr/?id=1", fbp))
        assertTrue(Validation.idForms("_gid", "true").isEmpty())
    }

    @Test fun publisherPromosAndAdIntermediariesAreNotAdvertisers() {
        val page = "https://www.recipes.example/today"
        assertNull(Validation.advertiserOf("https://www.recipes.example/newsletter", page, trackers))
        assertNull(Validation.advertiserOf("https://googleads.g.doubleclick.net/aclk?adurl=https%3A%2F%2Fshop.recipes.example%2F", page, trackers))
        assertNull(Validation.advertiserOf("https://adssettings.google.com/whythisad?x=1", page, trackers))
        assertNull(Validation.advertiserOf("https://www.google.com/url?q=1", page, trackers))
        assertNull(Validation.advertiserOf("https://popular.tblcontent.com/article/1", page, trackers))
        assertEquals("woodcraft.com", Validation.advertiserOf("https://googleads.g.doubleclick.net/aclk?adurl=https%3A%2F%2Fwww.woodcraft.com%2Fp", page, trackers))
    }

    @Test fun landingDomainIsReadFromTheLinkNeverFetched() {
        assertEquals("woodcraft.com", Validation.landingDomain("https://googleads.g.doubleclick.net/aclk?sa=l&adurl=https%3A%2F%2Fwww.woodcraft.com%2Fp%2F1", trackers))
        assertEquals("woodcraft.com", Validation.landingDomain("https://www.googleadservices.com/pagead/aclk?adurl=https://shop.woodcraft.com/x", trackers))
        assertEquals("example-shop.com", Validation.landingDomain("https://www.example-shop.com/sale", trackers))
        assertNull(Validation.landingDomain("https://ad.doubleclick.net/ddm/clk/123", trackers))
    }

    private val cfg = ProbeConfig(
        advertisers = mapOf("woodcraft.com" to "woodworking"),
        keywords = mapOf("beekeeping" to listOf("bee", "hive")),
        personaInterest = mapOf("woodworker" to "woodworking", "beekeeper" to "beekeeping"),
    )

    @Test fun interestsFromTableThenKeywords() {
        assertEquals("woodworking", Validation.interestOf("woodcraft.com", cfg))
        assertEquals("beekeeping", Validation.interestOf("betterhives.com", cfg))
        assertNull(Validation.interestOf("carinsurance.example", cfg))
    }

    @Test fun twoProportionTest() {
        assertEquals(0.0, Validation.twoProportionZ(1, 0, 1, 10))
        val z = Validation.twoProportionZ(30, 100, 10, 100)
        assertTrue(z > 3.0, "z=$z")
        assertTrue(Validation.twoProportionZ(10, 100, 10, 100) == 0.0)
    }

    @Test fun verdictWaitsForThreeDaysThenJudges() {
        val day = 86_400_000L
        fun ads(n: Int, interest: String?) = List(n) { AdSeen("d$it.example", interest) }
        var s = ProbeState()
        s = Validation.addCycle(s, ProbeCycle(0, ads(10, "woodworking") + ads(10, null), ads(2, "woodworking") + ads(18, null)))
        val early = Validation.verdict(s, setOf("woodworking"))
        assertNull(early.pass)
        assertEquals(1, early.days)
        s = Validation.addCycle(s, ProbeCycle(2 * day + 5, ads(10, "woodworking") + ads(10, null), ads(2, "woodworking") + ads(18, null)))
        val v = Validation.verdict(s, setOf("woodworking"))
        assertEquals(3, v.days)
        assertEquals(40, v.noiseAds)
        assertEquals(20, v.noiseMatched)
        assertEquals(4, v.controlMatched)
        assertEquals(20 to 4, v.perInterest["woodworking"])
        assertEquals(true, v.pass)
        val noEffect = Validation.verdict(ProbeState(cycles = listOf(ProbeCycle(0, ads(5, "woodworking")), ProbeCycle(3 * day, control = ads(5, "woodworking")))), setOf("woodworking"))
        assertEquals(false, noEffect.pass)
    }

    @Test fun probeConfigParses() {
        val c = ProbeConfig.parse("""{"seeds":{"woodworker":["https://shop.example/p/1"]},"probes":["https://news.example/"],"advertisers":{},"keywords":{},"personaInterest":{"woodworker":"woodworking"},"extra":1}""")
        assertEquals(listOf("https://news.example/"), c.probes)
        assertEquals("woodworking", c.personaInterest["woodworker"])
    }
}
