package app.chaff.android

import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import app.chaff.engine.LinkRules
import app.chaff.engine.Persona
import app.chaff.engine.SearchHit
import app.chaff.engine.SearchResults
import kotlin.coroutines.resume
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.boolean
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith

/** Exercises the real WebView: loading, page.js calls, request capture, failures and search parsing. */
@RunWith(AndroidJUnit4::class)
class WebViewBrowserTest {
    private val ctx = InstrumentationRegistry.getInstrumentation().targetContext
    private val app get() = ctx.applicationContext as ChaffApp
    private val persona = Persona(id = "test-persona", name = "Test")

    @Test fun loadsAPageAndRunsPageScript() = runBlocking {
        val b = WebViewBrowser.create(ctx, persona, app.pageJs)
        try {
            val r = b.load("https://example.com/")
            assertTrue(r.error ?: "", r.ok)
            val info = Json.parseToJsonElement(b.call("info")!!).jsonObject
            assertEquals("Example Domain", info["title"]!!.jsonPrimitive.content)
            val links = Json.parseToJsonElement(b.call("links")!!) as JsonArray
            assertTrue("expected a link", links.isNotEmpty())
            val scroll = Json.parseToJsonElement(b.call("scroll", "0.5")!!).jsonObject
            assertNotNull(scroll["y"])
            val reqs = b.takeRequests()
            assertTrue(reqs.toString(), reqs.any { it.startsWith("https://example.com/") })
            assertTrue("requests are drained", b.takeRequests().isEmpty())
            // Its one link goes to another host, so the engine would not follow it.
            val href = links.first().jsonObject["href"]!!.jsonPrimitive.content
            assertFalse(LinkRules.isSafeInternalLink("https://example.com/", href))
        } finally {
            b.close()
        }
    }

    @Test fun refererIsSentAndRealPagesExposeLinks() = runBlocking {
        val b = WebViewBrowser.create(ctx, persona, app.pageJs)
        try {
            val r = b.load("https://httpbin.org/headers", referrer = "https://example.com/start")
            assertTrue(r.error ?: "", r.ok)
            val text = Json.parseToJsonElement(b.call("info")!!).jsonObject["text"]!!.jsonPrimitive.content
            // Chromium's default referrer policy trims a cross-site referrer to its origin.
            assertTrue(text, text.contains("\"Referer\": \"https://example.com/\""))
            // The WebView announces itself as one; Chaff does not change its identity.
            assertTrue(text, text.contains("Android WebView"))
        } finally {
            b.close()
        }
    }

    @Test fun unknownHostFails() = runBlocking {
        val b = WebViewBrowser.create(ctx, persona, app.pageJs)
        try {
            val r = b.load("https://no-such-host.invalid/")
            assertFalse(r.ok)
            assertNotNull(r.error)
        } finally {
            b.close()
        }
    }

    @Test fun http404CountsAsFailure() = runBlocking {
        val b = WebViewBrowser.create(ctx, persona, app.pageJs)
        try {
            val r = b.load("https://httpbin.org/status/404")
            assertFalse(r.ok)
            assertEquals("HTTP 404", r.error)
        } finally {
            b.close()
        }
    }

    /** page.js against offline copies of the two result-page layouts it understands. */
    @Test fun searchHitsParsesDuckDuckGoAndBingLayouts() = runBlocking {
        val ddg = """
            <div class="result results_links result--ad"><a class="result__a" href="https://ads.example/x">Ad one</a></div>
            <div class="result results_links"><a class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fbees.example%2Fhive&rut=1">Bees</a></div>
            <div class="result"><span>Ad</span><a class="result__a" href="https://ads2.example/">Sponsored</a></div>
        """.trimIndent()
        val ddgHits = hitsFor("https://html.duckduckgo.com/html/?q=bees", ddg, "DUCKDUCKGO")
        assertEquals(3, ddgHits.size)
        assertEquals(listOf(true, false, true), ddgHits.map { it.ad })
        assertEquals(listOf("https://bees.example/hive"), SearchResults.organic(ddgHits, app.engine.trackers))

        val bing = """
            <ol id="b_results">
              <li class="b_ad"><h2><a href="https://ad.example/">Ad</a></h2></li>
              <li class="b_algo"><h2><a href="https://www.bing.com/ck/a?!&&p=1&u=a1aHR0cHM6Ly9oaXZlcy5leGFtcGxlL2d1aWRl&ntb=1">Hives</a></h2></li>
            </ol>
        """.trimIndent()
        val bingHits = hitsFor("https://www.bing.com/search?q=bees", bing, "BING")
        assertEquals(listOf(true, false), bingHits.map { it.ad })
        assertEquals(listOf("https://hives.example/guide"), SearchResults.organic(bingHits, app.engine.trackers))
    }

    private suspend fun hitsFor(baseUrl: String, body: String, engine: String): List<SearchHit> = withContext(Dispatchers.Main) {
        val wv = WebView(ctx)
        wv.settings.javaScriptEnabled = true
        suspendCancellableCoroutine<Unit> { c ->
            wv.webViewClient = object : WebViewClient() {
                override fun onPageFinished(view: WebView, url: String) { if (c.isActive) c.resume(Unit) }
            }
            wv.loadDataWithBaseURL(baseUrl, "<html><body>$body</body></html>", "text/html", "utf-8", null)
        }
        val raw = suspendCancellableCoroutine<String> { c ->
            wv.evaluateJavascript(app.pageJs + "\n;JSON.stringify(window.__chaff.searchHits('$engine'))") { c.resume(it) }
        }
        wv.destroy()
        val arr = Json.parseToJsonElement(Json.parseToJsonElement(raw).jsonPrimitive.content) as JsonArray
        arr.map { val o = it as JsonObject; SearchHit(o["href"]!!.jsonPrimitive.content, o["ad"]!!.jsonPrimitive.boolean) }
    }
}
