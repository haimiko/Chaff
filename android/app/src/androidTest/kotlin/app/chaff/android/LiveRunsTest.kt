package app.chaff.android

import android.util.Log
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import app.chaff.engine.Validation
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Test
import org.junit.runner.RunWith

/**
 * Validation level 2 and the level 3 dry run on the live web, the same code the debug buttons on
 * the Validation screen run. Skipped unless asked for, since they need the network and take
 * minutes: -Pandroid.testInstrumentationRunnerArguments.live=true
 */
@RunWith(AndroidJUnit4::class)
class LiveRunsTest {
    private val ctx = InstrumentationRegistry.getInstrumentation().targetContext
    private val asked = InstrumentationRegistry.getArguments().getString("live") == "true"

    @Test fun level2LiveValidationWritesAReport() = runBlocking {
        assumeTrue(asked)
        val file = LiveValidation.run(ctx) { Log.i("Level2", it) }
        val text = file.readText()
        Log.i("Level2", "report ${file.name} (${text.length} chars)")
        text.chunked(3_000).forEach { Log.i("Level2", it) }
        val report = Json.parseToJsonElement(text).jsonObject
        assertTrue("report has checks", "checks" in report)
        assertTrue("the report names its own file", file.name.startsWith("level2-android-"))
    }

    /** Trackers must be able to set their (third-party) ID cookies in a persona profile. */
    @Test fun trackerCookiesAreStoredInThePersonaProfile() = runBlocking {
        assumeTrue(asked)
        val app = ChaffApp.instance
        val engine = ChaffApp.engine
        val profile = "chaff-cookie-check"
        WebViewBrowser.deleteProfile(profile)
        val b = WebViewBrowser.create(ctx, BrowserOptions(profile, keepHistory = true), app.pageJs)
        try {
            for (url in listOf("https://www.allrecipes.com/", "https://www.independent.co.uk/")) {
                Log.i("Cookies", "load $url -> ${b.load(url)}")
                kotlinx.coroutines.delay(12_000)
            }
            val hosts = b.history.mapNotNull { android.net.Uri.parse(it.url).host }
                .filter { engine.trackers.isTrackerHost(it) }.distinct()
            var withCookies = 0
            for (h in hosts) {
                val names = WebViewBrowser.cookieNames(profile, "https://$h/")
                if (names.isNotEmpty()) withCookies++
                Log.i("Cookies", "$h -> ${names.take(6)}")
            }
            Log.i("Cookies", "tracker hosts=${hosts.size} with cookies=$withCookies; first-party=" +
                WebViewBrowser.cookieNames(profile, "https://www.allrecipes.com/").size)
            assertTrue("no tracker host could set a cookie in the persona profile", withCookies > 0)
        } finally {
            b.close()
            WebViewBrowser.deleteProfile(profile)
        }
    }

    @Test fun level3ProbeDryRun() = runBlocking {
        assumeTrue(asked)
        val engine = ChaffApp.engine
        // Seeded personas are on by default; make sure at least the first two are eligible.
        val cycle = ProbeRun.once(ctx, forceSeed = true)
        val st = engine.state.value.probe
        Log.i("Level3", "seeded=${st.seededPersonas} seedVisits=${st.seedVisits} cycles=${st.cycles.size}")
        Log.i("Level3", "cycle pages=${cycle?.pages} noise=${cycle?.noise} control=${cycle?.control}")
        Log.i("Level3", "verdict=${Validation.verdict(st, ProbeRun.personas().mapNotNull { ChaffApp.instance.probeConfig.personaInterest[it] }.toSet())}")
        assertNotNull("a probe cycle ran", cycle)
        assertTrue("probe pages were visited", (cycle?.pages ?: 0) > 0)
    }
}
