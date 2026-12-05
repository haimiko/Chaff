package app.chaff.engine

import kotlin.random.Random
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue
import kotlinx.coroutines.async
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.yield

/** A scripted page for [FakeBrowser]. */
data class FakePage(
    val title: String = "A page",
    val text: String = "Plenty of ordinary text about the topic.",
    val links: List<String> = emptyList(),
    val requests: List<String> = emptyList(),
    val fails: Boolean = false,
    val hits: List<SearchHit> = emptyList(),
    /** JSON returned by page.js prices(), for price-check tests. */
    val prices: String? = null,
    /** Ad links that the frame script would report on this page (validation probe tests). */
    val adLinks: List<String> = emptyList(),
    /** Load error to report instead of the default when [fails]. */
    val error: String = "net::ERR_NAME_NOT_RESOLVED",
    /** Requests (also in [requests]) that fail to connect, as behind a DNS ad blocker. */
    val failedRequests: List<String> = emptyList(),
)

class FakeBrowser(private val pages: Map<String, FakePage>, private val default: FakePage? = FakePage()) : NoiseBrowser {
    val loads = ArrayList<Pair<String, String?>>()
    var closed = false
    var scrolls = 0
    private var current: FakePage? = null
    private val pending = ArrayList<String>()
    var onLoad: suspend (String) -> Unit = {}

    override suspend fun load(url: String, referrer: String?): LoadResult {
        loads.add(url to referrer)
        onLoad(url)
        val page = pages[url] ?: pages.entries.firstOrNull { url.startsWith(it.key) }?.value ?: default
        if (page == null || page.fails) { current = null; return LoadResult(false, url, page?.error ?: "net::ERR_NAME_NOT_RESOLVED") }
        current = page
        pending.add(url)
        pending.addAll(page.requests)
        failed.addAll(page.failedRequests)
        if (page.adLinks.isNotEmpty()) frames.add(FrameReport("ads", url, page.adLinks))
        return LoadResult(true, url)
    }

    override suspend fun call(fn: String, arg: String): String? {
        val p = current ?: return null
        fun q(s: String) = "\"" + s.replace("\\", "\\\\").replace("\"", "\\\"") + "\""
        return when (fn) {
            "info" -> "{\"title\":${q(p.title)},\"text\":${q(p.text)}}"
            "links" -> p.links.joinToString(",", "[", "]") { "{\"href\":${q(it)},\"rel\":\"\"}" }
            "scroll" -> { scrolls++; "{\"y\":100,\"max\":1000}" }
            "searchHits" -> p.hits.joinToString(",", "[", "]") { "{\"href\":${q(it.href)},\"ad\":${it.ad}}" }
            "prices" -> p.prices
            else -> null
        }
    }

    override fun takeRequests(): List<String> = pending.toList().also { pending.clear() }
    private val failed = ArrayList<String>()
    override fun takeFailedRequests(): List<String> = failed.toList().also { failed.clear() }
    private val frames = ArrayList<FrameReport>()
    override fun takeFrameReports(): List<FrameReport> = frames.toList().also { frames.clear() }
    override suspend fun close() { closed = true }
}

class MemoryPlatform(var day: String = "2026-12-04") : Platform {
    var stored: String? = null
    var clock = 1_000L
    override fun now() = clock++
    override fun today() = day
    override fun readState() = stored
    override fun writeState(text: String) { stored = text }
}

class EngineTest {
    private val trackers = TrackerList.parse(
        """{"categories":{"advertising":{"label":"Advertising","description":"ads"}},
           "domains":{"doubleclick.net":["Google","advertising"],"criteo.com":["Criteo","advertising"],"facebook.com/tr":["Meta","social"]}}""",
    )
    private val persona = testPersona.copy(sites = listOf("https://a.example/", "https://b.example/", "https://c.example/", "https://d.example/", "https://e.example/"))
    private val catalog = Catalog(listOf(persona, persona.copy(id = "p2", name = "Second", sites = listOf("https://z.example/")), persona.copy(id = "dormant", defaultOn = false)))

    private fun engine(platform: MemoryPlatform = MemoryPlatform(), seed: Int = 1) =
        ChaffEngine(catalog, trackers, platform, Random(seed), Pacing.INSTANT)

    private val trackerReqs = listOf("https://stats.g.doubleclick.net/pixel", "https://static.criteo.com/js", "https://www.facebook.com/tr?id=1", "https://cdn.a.example/app.js")

    @Test fun manualSessionVisitsPagesAndCountsTrackers() = runTest {
        val p = MemoryPlatform()
        val e = engine(p)
        val pages = persona.sites.associateWith { site ->
            FakePage(links = listOf(site + "article-1", site + "cart", "https://elsewhere.example/x"), requests = trackerReqs)
        } + mapOf("https://html.duckduckgo.com/" to FakePage(hits = listOf(
            SearchHit("https://ads.example/promo", ad = true),
            SearchHit("//duckduckgo.com/l/?uddg=https%3A%2F%2Fresult.example%2Fpage", ad = false),
        )))
        val b = FakeBrowser(pages)
        val r = e.runManual("p1") { b }
        assertNull(r.error)
        assertFalse(r.cancelled)
        assertTrue(b.closed)
        assertTrue(r.pages >= 5, "pages ${r.pages}")
        val s = e.state.value
        assertEquals(r.pages, s.stats.pages)
        assertEquals(1, s.stats.sessions)
        assertEquals(1, s.persona("p1").runs)
        assertEquals(1, s.manualToday.count)
        // Every landing page and hop contacted 3 distinct tracker domains.
        assertTrue(s.stats.trackerDomains.keys.containsAll(listOf("doubleclick.net", "criteo.com", "facebook.com/tr")))
        // Unsafe links (cart, other host) are never followed; searches never click ads.
        assertTrue(b.loads.none { it.first.endsWith("/cart") || it.first.startsWith("https://elsewhere") || it.first.startsWith("https://ads.") })
        // Hops carry the real previous page as referrer.
        b.loads.filter { it.first.endsWith("article-1") }.forEach { assertNotNull(it.second) }
        assertTrue(b.scrolls > 0)
        assertFalse(e.live.value.running)
        // State was persisted and reloads identically.
        assertEquals(s, ChaffState.fromJson(p.stored))
    }

    @Test fun searchOpensAnOrganicResult() = runTest {
        val serp = FakePage(hits = listOf(
            SearchHit("https://ad.example/", ad = true),
            SearchHit("https://www.youtube.com/watch?v=1", ad = false),
            SearchHit("//duckduckgo.com/l/?uddg=https%3A%2F%2Fresult.example%2Fpage&rut=x", ad = false),
        ))
        val onlySearch = persona.copy(sites = emptyList())
        val e = ChaffEngine(Catalog(listOf(onlySearch)), trackers, MemoryPlatform(), Random(2), Pacing.INSTANT)
        val b = FakeBrowser(mapOf("https://html.duckduckgo.com/" to serp))
        e.runManual("p1") { b }
        val result = b.loads.firstOrNull { it.first == "https://result.example/page" }
        assertNotNull(result, b.loads.toString())
        assertTrue(result.second!!.startsWith("https://html.duckduckgo.com/html/?q="))
        assertTrue(b.loads.none { it.first.contains("youtube") || it.first.contains("ad.example") })
    }

    @Test fun failingAndChallengedSitesTakeStrikesAndAreRemoved() = runTest {
        // No searches: five sites and five to eight steps, so every session visits all five sites.
        val e = ChaffEngine(Catalog(listOf(persona.copy(searches = emptyList()))), trackers, MemoryPlatform(), Random(4), Pacing.INSTANT)
        val pages = mapOf(
            "https://a.example/" to FakePage(fails = true),
            "https://b.example/" to FakePage(title = "Just a moment...", text = "Checking your browser"),
        )
        repeat(3) {
            e.update { it.copy(manualToday = DayCount()) }
            e.runManual("p1") { FakeBrowser(pages) }
        }
        val live = e.liveSites("p1")
        assertFalse("https://a.example/" in live)
        assertFalse("https://b.example/" in live)
        assertEquals(2, e.state.value.persona("p1").removedSinceAdd)
        assertTrue(e.state.value.log.any { it.text.contains("taken out of rotation") })
        // A challenged page is never counted as visited.
        assertEquals(0, e.state.value.stats.trackerDomains.size)
    }

    @Test fun manualRunsAreLimitedAndLocked() = runTest {
        val e = engine()
        assertNotNull(e.manualBlocker("dormant")) // switched off
        assertNotNull(e.manualBlocker("nope"))
        e.update { it.copy(manualToday = DayCount("2026-12-04", Ledger.MANUAL_SESSIONS_PER_DAY)) }
        val r = e.runManual("p1") { error("must not open a browser") }
        assertNotNull(r.error)
        assertEquals(0, e.state.value.stats.sessions)
    }

    @Test fun cancelStopsAfterCurrentPage() = runTest {
        val e = engine()
        val b = FakeBrowser(emptyMap())
        var loads = 0
        b.onLoad = { loads++; if (loads == 1) e.cancel() }
        val r = e.runManual("p1") { b }
        assertTrue(r.cancelled)
        assertEquals(1, b.loads.size, b.loads.toString())
        assertTrue(b.closed)
        assertFalse(e.live.value.running)
    }

    @Test fun onlyOneSessionAtATime() = runTest {
        val e = engine()
        val b = FakeBrowser(emptyMap())
        var second: SessionSummary? = null
        b.onLoad = { if (second == null) second = e.runBackground { error("no second browser") } }
        e.runManual("p1") { b }
        assertEquals("A session is already running", second?.error)
    }

    @Test fun backgroundRunsChargeTheBackgroundBudget() = runTest {
        val e = engine()
        val r = e.runBackground { FakeBrowser(emptyMap()) }
        assertNull(r.error)
        assertEquals(1, e.state.value.backgroundToday.count)
        assertEquals(0, e.state.value.manualToday.count)
        assertTrue(r.personaIds.single() in setOf("p1", "p2"))
    }

    @Test fun scrambleUsesPersonasThatAreOnAndCostsOneSessionPerPersona() = runTest {
        val e = engine()
        assertNull(e.scrambleBlocker()) // available from the start
        val pagesBefore = e.state.value.stats.pages
        val opened = ArrayList<String>()
        val r = e.runScramble { p -> opened.add(p.id); FakeBrowser(emptyMap()) }
        assertNull(r.error)
        assertEquals(setOf("p1", "p2"), r.personaIds.toSet()) // the switched-off persona is not used
        assertEquals(2, e.state.value.manualToday.count)
        assertEquals(3, r.pages) // two p1 sites + p2's only site, no hops (no links)
        assertEquals(pagesBefore + 3, e.state.value.stats.pages)
        assertTrue(opened.size >= 2)
    }

    @Test fun nothingStartsWhenEveryPersonaIsOff() = runTest {
        val e = engine()
        e.update { it.copy(settings = it.settings.copy(personaWeights = mapOf("p1" to PersonaWeight.OFF, "p2" to PersonaWeight.OFF))) }
        assertEquals(Scheduler.NO_PERSONAS, e.scrambleBlocker())
        assertEquals(Scheduler.NO_PERSONAS, e.runBackground { error("must not open a browser") }.error)
        assertEquals(Scheduler.NO_PERSONAS, e.runAnyNow { error("must not open a browser") }.error)
        assertNotNull(e.runManual("p1") { error("must not open a browser") }.error)
        assertEquals(0, e.state.value.backgroundToday.count)
        assertEquals(0, e.state.value.manualToday.count)
    }

    @Test fun discoveryAddsANewSiteWhenEnabled() = runTest {
        val e = engine()
        e.update { it.copy(settings = it.settings.copy(discoveryEnabled = true)) }
        val serp = FakePage(hits = listOf(
            SearchHit("//duckduckgo.com/l/?uddg=https%3A%2F%2Fwww.a.example%2Fother", ad = false), // already known site
            SearchHit("//duckduckgo.com/l/?uddg=https%3A%2F%2Fdoubleclick.net%2F", ad = false), // tracker
            SearchHit("//duckduckgo.com/l/?uddg=https%3A%2F%2Fnewbirds.example%2Fdeep%2Fpage", ad = false),
        ))
        val r = e.runManual("p1") { FakeBrowser(mapOf("https://html.duckduckgo.com/" to serp)) }
        assertEquals("https://newbirds.example/", r.discovered)
        assertTrue("https://newbirds.example/" in e.liveSites("p1"))
    }

    @Test fun discoveryIsOffByDefault() = runTest {
        val e = engine()
        val b = FakeBrowser(emptyMap())
        val r = e.runManual("p1") { b }
        assertNull(r.discovered)
        assertTrue(b.loads.none { it.first.contains("alternatives") })
    }

    @Test fun liveStatusReportsProgress() = runTest {
        val e = engine()
        val seen = ArrayList<LiveStatus>()
        val b = FakeBrowser(emptyMap())
        b.onLoad = { seen.add(e.live.value); yield() }
        val job = async { e.runManual("p1") { b } }
        job.await()
        assertTrue(seen.all { it.running && it.personaId == "p1" && it.kind == RunKind.MANUAL })
        assertTrue(seen.map { it.step }.zipWithNext().all { (a, b) -> b >= a })
    }
}
