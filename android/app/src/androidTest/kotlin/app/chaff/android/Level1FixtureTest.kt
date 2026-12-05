package app.chaff.android

import android.util.Log
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import app.chaff.engine.Catalog
import app.chaff.engine.ChaffEngine
import app.chaff.engine.Ledger
import app.chaff.engine.Pacing
import app.chaff.engine.Persona
import app.chaff.engine.Platform
import app.chaff.engine.Progress
import app.chaff.engine.TrackerList
import app.chaff.engine.Validation
import app.chaff.engine.runForValidation
import java.io.File
import java.time.LocalDate
import kotlin.random.Random
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.int
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith

/**
 * Validation level 1 (VALIDATION.md): the real engine and the real WebView browse the shared
 * fixture site, served from inside the test, with the test-only tracker list. Both counters
 * (shouldInterceptRequest and counter.js Resource Timing reports) must match the manifest
 * exactly; only the safe link is followed; the 500 page and the challenge page take strikes and
 * are removed after three; points are credited only for pages actually visited.
 */
@RunWith(AndroidJUnit4::class)
class Level1FixtureTest {
    private val inst = InstrumentationRegistry.getInstrumentation()
    private val ctx = inst.targetContext
    private lateinit var server: FixtureServer

    private fun testAsset(name: String) = inst.context.assets.open(name).bufferedReader().use { it.readText() }

    @Before fun start() { server = FixtureServer(inst.context.assets) }
    @After fun stop() { server.close() }

    private class Mem : Platform {
        var stored: String? = null
        override fun now() = System.currentTimeMillis()
        override fun today() = LocalDate.now().toString()
        override fun readState() = stored
        override fun writeState(text: String) { stored = text }
    }

    @Test fun fixtureSessionMatchesTheManifest() = runBlocking {
        val manifest = Json.parseToJsonElement(testAsset("fixture/site/manifest.json")).jsonObject
        val expected = manifest["expected"]!!.jsonObject
        val trackers = TrackerList.parse(testAsset("fixture/fixture-trackers.json"))
        val base = server.base
        val persona = Persona("fixture", "Fixture Baker", sites = listOf("$base/index.html", "$base/broken", "$base/challenge"))
        val pacing = Pacing(dwellMinMs = 2_500, dwellMaxMs = 2_500, gapMinMs = 0, gapMaxMs = 0, scrollEveryMinMs = 800, scrollEveryMaxMs = 800, maxHops = 2)
        val engine = ChaffEngine(Catalog(listOf(persona)), trackers, Mem(), Random(7), pacing)
        val profile = "chaff-level1-test"
        WebViewBrowser.deleteProfile(profile)
        val browsers = ArrayList<WebViewBrowser>()
        val app = ChaffApp.instance
        val factory: suspend (Persona) -> WebViewBrowser = {
            WebViewBrowser.create(ctx, BrowserOptions(profile, frameScripts = listOf(app.counterJs), mapRequestUrl = Validation::unwrapPathScheme, keepHistory = true), app.pageJs)
                .also { browsers.add(it) }
        }

        val summary = engine.runForValidation("fixture", factory)
        val history = browsers.flatMap { it.history.toList() }
        val reports = browsers.flatMap { it.takeFrameReports() }.filter { it.kind == "resources" }
        // Connected requests on both sides (none fail in the fixture, so this must change nothing).
        val failedUrls = browsers.flatMap { it.failedHistory.toList() }
        val hookUrls = Validation.connected(history.map { it.url }, failedUrls)
        val counterUrls = Validation.reconcile(reports, failedUrls)
        val hook = Validation.tally(hookUrls, trackers)
        val counter = Validation.tally(counterUrls, trackers)
        val syncs = Validation.syncPairs(history.map { Validation.Req(it.url, it.referer) }, trackers)
        val st = engine.state.value
        val log = StringBuilder()
        log.appendLine("failed=$failedUrls answeredFlags=${reports.sumOf { it.answered.size }}/${reports.sumOf { it.urls.size }}")
        log.appendLine("offscreenDisplay=${SessionHost.rendersOffscreen} pages=${summary.pages} trackersFed=${summary.trackers} hook=$hook counter=$counter syncs=$syncs")
        log.appendLine("server: " + server.requests.joinToString { "${it.method} ${it.host}${it.path}" })
        Log.i("Level1", log.toString())

        val byKey = expected["byKey"]!!.jsonObject.mapValues { it.value.jsonPrimitive.int }
        val byCategory = expected["byCategory"]!!.jsonObject.mapValues { it.value.jsonPrimitive.int }
        val checks = linkedMapOf(
            "hook trackerRequests" to (hook.total == expected["trackerRequests"]!!.jsonPrimitive.int),
            "hook byKey" to (hook.byKey == byKey),
            "hook byCategory" to (hook.byCategory == byCategory),
            "counter trackerRequests" to (counter.total == expected["trackerRequests"]!!.jsonPrimitive.int),
            "counter byKey" to (counter.byKey == byKey),
            "counters agree" to (hook == counter),
            "no request failed" to failedUrls.isEmpty(),
            "counter sends answered flags" to (reports.sumOf { it.answered.size } == reports.sumOf { it.urls.size }),
            "syncCalls" to (syncs.size == expected["syncCalls"]!!.jsonPrimitive.int),
            "pagesVisited" to (summary.pages == expected["pagesVisited"]!!.jsonPrimitive.int),
            "trackersFed" to (summary.trackers == expected["trackersFedPerPage"]!!.jsonObject.values.sumOf { it.jsonPrimitive.int }),
            "page points" to (st.stats.pages * Progress.POINTS_PER_PAGE == expected["points"]!!.jsonPrimitive.int),
            "safe links followed" to listOf("/page2.html", "/page3.html").all { p -> server.requests.any { it.host == FixtureServer.SITE_HOST && it.path == p } },
            "never requested" to manifest["neverRequested"]!!.jsonArray.map { it.jsonPrimitive.content }.none { bad ->
                server.requests.any { r -> if (bad.startsWith("/")) r.host == FixtureServer.SITE_HOST && r.path.substringBefore('?') == bad else r.host == bad }
            },
            "no POST" to server.requests.none { it.method != "GET" },
            "500 page struck" to (st.persona("fixture").failures["$base/broken"] == 1),
            "challenge struck" to (st.persona("fixture").failures["$base/challenge"] == 1),
        )

        // Two more sessions: the broken and challenge pages reach three strikes and leave rotation.
        repeat(2) { engine.runForValidation("fixture", factory) }
        val live = Ledger.liveSites(persona, engine.state.value.persona("fixture"))
        checks["removed after 3 strikes"] = live == listOf("$base/index.html")
        checks["challenge never solved"] = server.requests.none { it.path.startsWith("/challenge/solve") }

        val report = buildString {
            appendLine("{")
            appendLine("  \"level\": 1, \"platform\": \"android\", \"date\": \"${LocalDate.now()}\",")
            appendLine("  \"hook\": {\"total\": ${hook.total}, \"byKey\": ${JsonObject(hook.byKey.mapValues { kotlinx.serialization.json.JsonPrimitive(it.value) })}},")
            appendLine("  \"counter\": {\"total\": ${counter.total}, \"byKey\": ${JsonObject(counter.byKey.mapValues { kotlinx.serialization.json.JsonPrimitive(it.value) })}},")
            appendLine("  \"syncCalls\": ${syncs.size}, \"pagesVisited\": ${summary.pages},")
            appendLine("  \"checks\": {" + checks.entries.joinToString(", ") { "\"${it.key}\": ${it.value}" } + "},")
            appendLine("  \"pass\": ${checks.values.all { it }}")
            appendLine("}")
        }
        File(LiveValidation.reportDir(ctx), "level1-android-${LocalDate.now()}.json").writeText(report)
        Log.i("Level1", report)
        WebViewBrowser.deleteProfile(profile)
        assertTrue("failed: " + checks.filterValues { !it }.keys + "\n" + log, checks.values.all { it })
    }

    @Test fun adReaderFindsAdLinksInFramesWithoutOpeningThem() = runBlocking {
        val app = ChaffApp.instance
        val b = WebViewBrowser.create(ctx, BrowserOptions("chaff-adscan-test", frameScripts = listOf(app.adScanJs), mapRequestUrl = Validation::unwrapPathScheme), app.pageJs)
        try {
            assertTrue(b.load("${server.base}/probe/page.html").ok)
            kotlinx.coroutines.delay(5_500)
            val links = b.takeFrameReports().filter { it.kind == "ads" }.flatMap { it.urls }.distinct()
            val domains = links.mapNotNull { Validation.landingDomain(it, ChaffApp.engine.trackers) }.toSet()
            Log.i("Level1", "ad links: $links -> $domains")
            assertTrue("$links", "woodcraft.com" in domains)
            assertTrue("$links", "direct-advertiser.test" in domains)
            assertTrue("story link is not an ad: $links", links.none { it.endsWith("/story.html") })
            assertEquals("ad click URLs are never requested", 0, server.requests.count { it.path.startsWith("/aclk") })
        } finally {
            b.close()
            WebViewBrowser.deleteProfile("chaff-adscan-test")
        }
    }
}
