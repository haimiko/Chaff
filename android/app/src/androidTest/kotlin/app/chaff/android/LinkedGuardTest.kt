package app.chaff.android

import android.util.Log
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import app.chaff.engine.Catalog
import app.chaff.engine.ChaffEngine
import app.chaff.engine.Pacing
import app.chaff.engine.Persona
import app.chaff.engine.Platform
import app.chaff.engine.Provider
import app.chaff.engine.TrackerList
import app.chaff.engine.runForValidation
import java.time.LocalDate
import kotlin.random.Random
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith

/**
 * Linked accounts: a browser on the linked profile cannot POST, cannot reach account or ad-click
 * paths, and a persona session in it follows only safe links. Uses the local fixture server only;
 * no real account is ever signed in to.
 */
@RunWith(AndroidJUnit4::class)
class LinkedGuardTest {
    private val inst = InstrumentationRegistry.getInstrumentation()
    private val ctx = inst.targetContext
    private lateinit var server: FixtureServer
    private val profile = "chaff-linked-test"

    @Before fun start() { server = FixtureServer(inst.context.assets) }
    @After fun stop() {
        server.close()
        runBlocking { WebViewBrowser.deleteProfile(profile) }
    }

    private suspend fun browser() = WebViewBrowser.create(ctx, Profiles.linkedOptions(setOf(Provider.TIKTOK), profile), ChaffApp.instance.pageJs)

    @Test fun formPostsNeverLeave() = runBlocking {
        val b = browser()
        try {
            b.load("${server.base}/linked/form.html")
            delay(2_000)
            Log.i("LinkedGuard", "requests: ${server.requests} blocked: ${b.blocked}")
            assertTrue("the form page itself loads", server.requests.any { it.path == "/linked/form.html" })
            assertFalse("no POST reached the server", server.requests.any { it.method != "GET" })
            assertTrue("the POST was blocked", b.blocked.any { it.contains("/linked/submit") })
        } finally {
            b.close()
        }
    }

    @Test fun accountAndAdClickNavigationsAreBlocked() = runBlocking {
        val b = browser()
        try {
            b.load("${server.base}/linked/nav.html")
            delay(1_500)
            b.load("${server.base}/linked/adclick.html")
            delay(1_500)
            Log.i("LinkedGuard", "requests: ${server.requests} blocked: ${b.blocked}")
            assertFalse(server.requests.any { it.path.startsWith("/account") })
            assertFalse(server.requests.any { it.path.startsWith("/pagead") })
            assertTrue(b.blocked.any { it.contains("/account/settings") })
            assertTrue(b.blocked.any { it.contains("/pagead/aclk") })
        } finally {
            b.close()
        }
    }

    private class Mem : Platform {
        var stored: String? = null
        override fun now() = System.currentTimeMillis()
        override fun today() = LocalDate.now().toString()
        override fun readState() = stored
        override fun writeState(text: String) { stored = text }
    }

    @Test fun linkedSessionFollowsOnlySafeLinksAndTypesNothing() = runBlocking {
        val persona = Persona("linked-fixture", "Linked fixture", sites = listOf("${server.base}/linked/home.html"))
        val engine = ChaffEngine(Catalog(listOf(persona)), TrackerList.parse("""{"categories":{},"domains":{}}"""), Mem(), Random(1),
            Pacing(dwellMinMs = 800, dwellMaxMs = 800, gapMinMs = 0, gapMaxMs = 0, scrollEveryMinMs = 400, scrollEveryMaxMs = 400, maxHops = 2))
        var b: WebViewBrowser? = null
        val r = engine.runForValidation("linked-fixture") { browser().also { b = it } }
        val paths = server.requests.map { it.path }
        Log.i("LinkedGuard", "session pages=${r.pages} paths=$paths")
        assertEquals(2, r.pages) // home and the article
        for (bad in listOf("/logout", "/cart", "/settings/profile", "/account/delete")) assertFalse(bad, bad in paths)
        assertFalse(server.requests.any { it.method != "GET" })
        // The engine's page script can read and scroll, but has nothing that types, clicks or submits.
        val js = ChaffApp.instance.pageJs
        for (forbidden in listOf(".click(", ".submit(", ".value =", ".value=", "dispatchEvent", "execCommand", "KeyboardEvent")) {
            assertFalse("page.js contains $forbidden", js.contains(forbidden))
        }
        assertTrue(b != null)
    }
}
