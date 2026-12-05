package app.chaff.android

import android.util.Log
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import app.chaff.engine.Challenge
import java.io.File
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith

/**
 * Loads every shipped persona site once in the real WebView, the way a session would, and writes a
 * report (files/site-health.txt). Fails if fewer than 80% of sites are usable, so a stale persona
 * list is caught before release. Needs network; run with -Pandroid.testInstrumentationRunnerArguments.class=...
 */
@RunWith(AndroidJUnit4::class)
class SiteHealthTest {
    @Test fun shippedSitesMostlyLoad() = runBlocking {
        val ctx = InstrumentationRegistry.getInstrumentation().targetContext
        val app = ctx.applicationContext as ChaffApp
        val lines = ArrayList<String>()
        var usable = 0
        var total = 0
        // Optional: -Pandroid.testInstrumentationRunnerArguments.personas=beekeeper,stargazer
        val only = InstrumentationRegistry.getArguments().getString("personas")?.split(',')?.toSet()
        for (p in app.engine.catalog.personas.filter { only == null || it.id in only }) {
            val b = WebViewBrowser.create(ctx, p.copy(id = "health-check"), app.pageJs)
            try {
                for (site in p.sites) {
                    total++
                    val r = b.load(site)
                    val verdict = if (!r.ok) "FAIL ${r.error}" else {
                        val info = b.call("info")?.let { Json.parseToJsonElement(it).jsonObject }
                        val title = info?.get("title")?.jsonPrimitive?.content
                        val text = info?.get("text")?.jsonPrimitive?.content
                        if (Challenge.isChallenge(title, text)) "CHALLENGE \"$title\"" else { usable++; "ok \"${title?.take(50)}\"" }
                    }
                    b.takeRequests()
                    lines.add("${p.id}\t$site\t$verdict")
                    Log.i("SiteHealth", lines.last())
                }
            } finally {
                b.close()
            }
        }
        val report = "usable $usable of $total\n" + lines.joinToString("\n")
        File(ctx.filesDir, "site-health.txt").writeText(report)
        Log.i("SiteHealth", "usable $usable of $total")
        assertTrue(report, usable >= total * 0.8)
    }
}
