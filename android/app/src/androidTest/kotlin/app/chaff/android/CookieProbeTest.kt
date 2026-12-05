package app.chaff.android

import android.util.Log
import android.webkit.CookieManager
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import androidx.webkit.ProfileStore
import androidx.webkit.ServiceWorkerClientCompat
import androidx.webkit.ServiceWorkerControllerCompat
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import app.chaff.engine.Urls
import java.util.concurrent.ConcurrentLinkedQueue
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withContext
import org.junit.Assume.assumeTrue
import org.junit.Test
import org.junit.runner.RunWith

/**
 * Live diagnostics (skipped unless -Pandroid.testInstrumentationRunnerArguments.live=true):
 * where third-party cookies go missing, and which requests the in-page counter sees that the
 * request hook does not. Logs only; tag CookieProbe / HookGap.
 */
@RunWith(AndroidJUnit4::class)
class CookieProbeTest {
    private val ctx = InstrumentationRegistry.getInstrumentation().targetContext
    private val asked = InstrumentationRegistry.getArguments().getString("live") == "true"
    private val hosts = listOf("https://match.adsrvr.org/", "https://rp.liadm.com/", "https://securepubads.g.doubleclick.net/", "https://doubleclick.net/", "https://criteo.com/", "https://adnxs.com/")

    private suspend fun run(label: String, profile: String?) {
        val cm = withContext(Dispatchers.Main) {
            val wv = WebView(ctx.applicationContext)
            if (profile != null) { ProfileStore.getInstance().getOrCreateProfile(profile); WebViewCompat.setProfile(wv, profile) }
            val cm = if (profile != null) ProfileStore.getInstance().getProfile(profile)!!.cookieManager else CookieManager.getInstance()
            wv.settings.javaScriptEnabled = true
            wv.settings.domStorageEnabled = true
            wv.webViewClient = WebViewClient()
            cm.setAcceptCookie(true)
            cm.setAcceptThirdPartyCookies(wv, true)
            // Read path check: a cookie set through the API for another site must read back.
            cm.setCookie("https://readback.example.com/", "probe=1; SameSite=None; Secure")
            SessionHost.park(wv)
            wv.loadUrl("https://www.allrecipes.com/")
            cm
        }
        delay(20_000)
        withContext(Dispatchers.Main) {
            Log.i("CookieProbe", "$label acceptCookie=${cm.acceptCookie()} readback=${cm.getCookie("https://readback.example.com/")} firstParty=${cm.getCookie("https://www.allrecipes.com/")?.split(';')?.size}")
            for (h in hosts) Log.i("CookieProbe", "$label $h -> ${cm.getCookie(h)?.split(';')?.map { it.substringBefore('=').trim() }}")
        }
    }

    @Test fun compareProfiles() = runBlocking {
        assumeTrue(asked)
        run("default", null)
        run("named", "chaff-cookie-probe")
    }

    /** Diagnostic frame script: every resource entry with its initiator type and transfer size. */
    private val diagJs = """
        (function(){ if (window.__diag) return; window.__diag = 1;
          function send(es){ var out=[]; for (var i=0;i<es.length;i++){ var e=es[i]; out.push(e.name.split('?')[0]+' |'+e.initiatorType+'|'+e.transferSize+'|'+e.responseStatus); }
            if (out.length && window.ChaffBridge) ChaffBridge.report(JSON.stringify({kind:'diag', page:String(location.href), urls:out})); }
          try { send(performance.getEntriesByType('resource')); new PerformanceObserver(function(l){ send(l.getEntries()); }).observe({entryTypes:['resource']}); } catch(e){}
        })();
    """.trimIndent()

    @Test fun hookGap() = runBlocking {
        assumeTrue(asked)
        val sw = ConcurrentLinkedQueue<String>()
        if (WebViewFeature.isFeatureSupported(WebViewFeature.SERVICE_WORKER_BASIC_USAGE)) withContext(Dispatchers.Main) {
            ServiceWorkerControllerCompat.getInstance().setServiceWorkerClient(object : ServiceWorkerClientCompat() {
                override fun shouldInterceptRequest(request: WebResourceRequest): WebResourceResponse? { sw.add(request.url.toString().substringBefore('?')); return null }
            })
        }
        val app = ChaffApp.instance
        val trackers = ChaffApp.engine.trackers
        val profile = "chaff-hookgap"
        WebViewBrowser.deleteProfile(profile)
        val b = WebViewBrowser.create(ctx, BrowserOptions(profile, frameScripts = listOf(diagJs), keepHistory = true), app.pageJs)
        try {
            for (url in listOf("https://www.kingarthurbaking.com/", "https://www.kingarthurbaking.com/recipes", "https://www.skyandtelescope.org/")) {
                b.load(url)
                delay(15_000)
            }
            val hookHosts = b.history.mapNotNull { Urls.parse(it.url)?.host }.toSet()
            val hookDomains = b.history.mapNotNull { trackers.classify(it.url)?.domain }.toSet()
            val entries = b.takeFrameReports().filter { it.kind == "diag" }.flatMap { r -> r.urls.map { r.page to it } }
            val counterDomains = entries.mapNotNull { trackers.classify(it.second.substringBefore(' '))?.domain }.toSet()
            Log.i("HookGap", "hook tracker domains=${hookDomains.size} counter=${counterDomains.size} counterOnly=${counterDomains - hookDomains} hookOnly=${hookDomains - counterDomains}")
            for ((page, e) in entries) {
                val u = e.substringBefore(' ')
                val d = trackers.classify(u)?.domain ?: continue
                if (d in hookDomains) continue
                Log.i("HookGap", "counterOnly $e hostSeenByHook=${Urls.parse(u)?.host in hookHosts} frame=${page.take(90)}")
            }
            Log.i("HookGap", "service-worker requests: ${sw.size} ${sw.take(10)}")
            Unit
        } finally {
            b.close()
            WebViewBrowser.deleteProfile(profile)
        }
    }

    /**
     * Holds a Chaff WebView (persona-style profile, third-party cookies allowed) open with
     * DevTools debugging on, for validation/cookie_devtools.js on the computer to drive.
     * Run with -e hold true as well as -e live true.
     */
    @Test fun holdForDevtools() = runBlocking {
        assumeTrue(asked && InstrumentationRegistry.getArguments().getString("hold") == "true")
        val profile = "chaff-devtools-probe"
        WebViewBrowser.deleteProfile(profile)
        withContext(Dispatchers.Main) { WebView.setWebContentsDebuggingEnabled(true) }
        val b = WebViewBrowser.create(ctx, BrowserOptions(profile, keepHistory = true), ChaffApp.instance.pageJs)
        try {
            b.load("about:blank")
            Log.i("CookieProbe", "holding WebView for DevTools")
            delay(150_000)
        } finally {
            b.close()
            WebViewBrowser.deleteProfile(profile)
        }
        Unit
    }
}
