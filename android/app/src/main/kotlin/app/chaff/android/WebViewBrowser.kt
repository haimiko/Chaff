package app.chaff.android

import android.annotation.SuppressLint
import android.content.Context
import android.app.Presentation
import android.graphics.Bitmap
import android.graphics.PixelFormat
import android.hardware.display.DisplayManager
import android.hardware.display.VirtualDisplay
import android.media.ImageReader
import android.os.Handler
import android.os.Looper
import android.widget.FrameLayout
import android.net.http.SslError
import android.view.View
import android.view.ViewGroup
import android.webkit.CookieManager
import android.webkit.GeolocationPermissions
import android.webkit.JsPromptResult
import android.webkit.JsResult
import android.webkit.PermissionRequest
import android.webkit.RenderProcessGoneDetail
import android.webkit.SslErrorHandler
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.webkit.ProfileStore
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import app.chaff.engine.FrameReport
import app.chaff.engine.LoadResult
import app.chaff.engine.NoiseBrowser
import app.chaff.engine.Persona
import java.util.concurrent.ConcurrentLinkedQueue
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlin.coroutines.resume

/** The WebView of the session that is running now, so the Watch screen can show it. */
object SessionHost {
    val webView = MutableStateFlow<WebView?>(null)

    private var display: VirtualDisplay? = null
    private var reader: ImageReader? = null
    private var presentation: Presentation? = null
    private var container: FrameLayout? = null

    /**
     * Hosts a WebView that is not on screen. A WebView that is not attached to any window gets no
     * frames, so scroll events, animation frames and lazy loading never happen and the page acts
     * as if nobody were reading it. It is therefore attached to a window on a private virtual
     * display owned by Chaff (nothing is shown anywhere, no permission is needed, frames are
     * discarded). If that is not possible, it is at least given a size so pages lay out.
     */
    fun park(wv: WebView) {
        val host = runCatching { ensureDisplay(wv.context.applicationContext) }.getOrNull()
        (wv.parent as? ViewGroup)?.removeView(wv)
        if (host != null) {
            host.addView(wv, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
        } else {
            layoutOffscreen(wv)
        }
    }

    /** True while off-screen pages are hosted on the virtual display (they render normally). */
    val rendersOffscreen: Boolean get() = presentation?.isShowing == true

    private fun ensureDisplay(ctx: Context): FrameLayout? {
        container?.let { if (presentation?.isShowing == true) return it }
        val dm = ctx.resources.displayMetrics
        val w = dm.widthPixels
        val h = dm.heightPixels
        val r = ImageReader.newInstance(w, h, PixelFormat.RGBA_8888, 2)
        // Frames are thrown away as they arrive; nothing is captured or stored.
        r.setOnImageAvailableListener({ it.acquireLatestImage()?.close() }, Handler(Looper.getMainLooper()))
        val vd = ctx.getSystemService(DisplayManager::class.java).createVirtualDisplay(
            "chaff-offscreen", w, h, dm.densityDpi, r.surface,
            DisplayManager.VIRTUAL_DISPLAY_FLAG_PRESENTATION or DisplayManager.VIRTUAL_DISPLAY_FLAG_OWN_CONTENT_ONLY,
        ) ?: run { r.close(); return null }
        val pres = Presentation(ctx, vd.display)
        val box = FrameLayout(pres.context)
        pres.setContentView(box)
        try {
            pres.show()
        } catch (e: Exception) {
            vd.release(); r.close(); return null
        }
        reader = r; display = vd; presentation = pres; container = box
        return box
    }

    /** Gives a WebView that is not on screen a real size, so pages lay out and can scroll. */
    fun layoutOffscreen(wv: WebView) {
        val dm = wv.resources.displayMetrics
        val w = dm.widthPixels
        val h = dm.heightPixels
        wv.measure(View.MeasureSpec.makeMeasureSpec(w, View.MeasureSpec.EXACTLY), View.MeasureSpec.makeMeasureSpec(h, View.MeasureSpec.EXACTLY))
        wv.layout(0, 0, w, h)
    }
}

/**
 * How a [WebViewBrowser] is set up.
 * @param profile WebView profile (cookies, storage, cache) to use.
 * @param frameScripts scripts injected at document start into every frame; they may report back
 *   through `window.ChaffBridge.report(jsonString)` (validation counter, ad reader). Empty for
 *   ordinary noise sessions, which inject nothing at load time.
 * @param guard decides each request (url, method, isMainFrame); false blocks it (linked profile).
 * @param deleteProfileOnClose throwaway profiles (price check "fresh" side).
 * @param mapRequestUrl test-only rewrite of observed request URLs (level 1 path scheme).
 * @param keepHistory keep every request with its Referer for validation reports.
 */
data class BrowserOptions(
    val profile: String,
    val frameScripts: List<String> = emptyList(),
    val guard: ((String, String, Boolean) -> Boolean)? = null,
    val deleteProfileOnClose: Boolean = false,
    val mapRequestUrl: (String) -> String = { it },
    val keepHistory: Boolean = false,
)

/** One observed request and its Referer header (validation only). */
data class SeenRequest(val url: String, val referer: String?, val method: String, val mainFrame: Boolean)

class WebViewBrowser private constructor(
    private val webView: WebView,
    private val pageJs: String,
    private val options: BrowserOptions,
) : NoiseBrowser {
    private val requests = ConcurrentLinkedQueue<String>()
    private val frameReports = ConcurrentLinkedQueue<FrameReport>()
    /** Every request since creation (only with [BrowserOptions.keepHistory]). */
    val history = ConcurrentLinkedQueue<SeenRequest>()
    /** Requests the guard refused. */
    val blocked = ConcurrentLinkedQueue<String>()
    /** Requests that never reached a server (see [isUnreachable]); drained by [takeFailedRequests]. */
    private val failed = ConcurrentLinkedQueue<String>()
    /** With keepHistory: every request URL that never reached a server (kept, not drained). */
    val failedHistory = ConcurrentLinkedQueue<String>()
    @Volatile private var pending: CompletableDeferred<LoadResult>? = null
    @Volatile private var dead = false
    /** True from loadUrl until the new navigation starts, so a late "finished" from the old page is ignored. */
    @Volatile private var awaitingStart = false
    private val json = Json

    companion object {
        const val LOAD_TIMEOUT_MS = 30_000L
        private const val CALL_TIMEOUT_MS = 8_000L

        fun profileName(personaId: String) = "chaff-$personaId"

        /**
         * True for errors where the request never reached a server: refused or unresolvable
         * connections (what a DNS ad blocker's 0.0.0.0 answer produces), unreachable addresses and
         * timeouts. Aborted requests (the page moved on) may have reached the server and are not counted.
         */
        fun isUnreachable(code: Int, description: String?): Boolean {
            val d = description.orEmpty()
            if (d.contains("ERR_ABORTED")) return false
            return code == WebViewClient.ERROR_HOST_LOOKUP || code == WebViewClient.ERROR_CONNECT || code == WebViewClient.ERROR_TIMEOUT ||
                listOf("ERR_CONNECTION_REFUSED", "ERR_NAME_NOT_RESOLVED", "ERR_ADDRESS_INVALID", "ERR_ADDRESS_UNREACHABLE", "ERR_CONNECTION_TIMED_OUT", "ERR_NAME_RESOLUTION_FAILED").any { d.contains(it) }
        }

        val profilesSupported: Boolean get() = WebViewFeature.isFeatureSupported(WebViewFeature.MULTI_PROFILE)

        suspend fun create(ctx: Context, persona: Persona, pageJs: String): WebViewBrowser =
            create(ctx, BrowserOptions(profileName(persona.id)), pageJs)

        suspend fun create(ctx: Context, options: BrowserOptions, pageJs: String): WebViewBrowser = withContext(Dispatchers.Main) {
            val wv = WebView(ctx.applicationContext)
            if (profilesSupported) {
                ProfileStore.getInstance().getOrCreateProfile(options.profile)
                WebViewCompat.setProfile(wv, options.profile)
            }
            val b = WebViewBrowser(wv, pageJs, options)
            b.configure()
            SessionHost.park(wv)
            SessionHost.webView.value = wv
            b
        }

        /** True when frame scripts and their message channel can be used on this WebView. */
        val frameScriptsSupported: Boolean
            get() = WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT) &&
                WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)

        /** Cookie names (never values) set for [url] in [profile]. */
        suspend fun cookieNames(profile: String, url: String): List<String> = withContext(Dispatchers.Main) {
            cookieManager(profile).getCookie(url).orEmpty().split(';').mapNotNull { it.substringBefore('=').trim().ifEmpty { null } }
        }

        /** Raw cookie pairs for [url]; callers hash the values at once and never store them. */
        suspend fun cookiePairs(profile: String, url: String): List<Pair<String, String>> = withContext(Dispatchers.Main) {
            cookieManager(profile).getCookie(url).orEmpty().split(';').mapNotNull {
                val name = it.substringBefore('=').trim()
                if (name.isEmpty()) null else name to it.substringAfter('=', "").trim()
            }
        }

        private fun cookieManager(profile: String): CookieManager =
            if (profilesSupported) ProfileStore.getInstance().getOrCreateProfile(profile).cookieManager else CookieManager.getInstance()

        /** Deletes one profile (all its cookies, storage and cache). */
        suspend fun deleteProfile(profile: String): Boolean = withContext(Dispatchers.Main) {
            profilesSupported && ProfileStore.getInstance().getProfile(profile) != null &&
                runCatching { ProfileStore.getInstance().deleteProfile(profile) }.isSuccess
        }

        /** Removes leftover throwaway profiles (a price check that was killed before it could clean up). */
        suspend fun deleteProfilesStartingWith(prefix: String): Int = withContext(Dispatchers.Main) {
            if (!profilesSupported) return@withContext 0
            val store = ProfileStore.getInstance()
            store.allProfileNames.filter { it.startsWith(prefix) }.count { runCatching { store.deleteProfile(it) }.isSuccess }
        }

        private const val NO_SUBMIT =
            "document.addEventListener('submit',function(e){e.preventDefault();e.stopImmediatePropagation();},true);"

        /** Exposes `window.ChaffBridge.report(s)` to frame scripts, backed by a web message listener. */
        private const val BRIDGE_SHIM =
            "(function(){if(window.ChaffBridge)return;var p=window.chaffBridgePort;if(!p)return;" +
                "window.ChaffBridge={report:function(s){try{p.postMessage(String(s));}catch(e){}}};})();"

        /** Deletes every persona's cookies, storage and cache ("clear the noise profiles"). */
        suspend fun clearAllProfiles(personaIds: List<String>): Int = withContext(Dispatchers.Main) {
            var n = 0
            if (profilesSupported) {
                val store = ProfileStore.getInstance()
                for (id in personaIds) {
                    if (store.getProfile(profileName(id)) != null && runCatching { store.deleteProfile(profileName(id)) }.isSuccess) n++
                }
            }
            // The default profile (used when profiles are unsupported) belongs to Chaff alone too.
            CookieManager.getInstance().removeAllCookies(null)
            android.webkit.WebStorage.getInstance().deleteAllData()
            n
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun configure() {
        with(webView.settings) {
            javaScriptEnabled = true
            domStorageEnabled = true
            mediaPlaybackRequiresUserGesture = true // no autoplaying video eating data
            setSupportMultipleWindows(false)        // pop-ups are dropped
            javaScriptCanOpenWindowsAutomatically = false
            allowFileAccess = false
            allowContentAccess = false
            setGeolocationEnabled(false)
            mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
            cacheMode = WebSettings.LOAD_DEFAULT
        }
        // Third-party cookies on: trackers are meant to see (and profile) the persona.
        // With multi-profile WebView the setting must go through the profile's own cookie manager.
        val cm = cookieManager(options.profile)
        cm.setAcceptThirdPartyCookies(webView, true)
        CookieManager.getInstance().setAcceptThirdPartyCookies(webView, true)
        webView.setDownloadListener { _, _, _, _, _ -> /* never download */ }
        if (options.frameScripts.isNotEmpty() && frameScriptsSupported) {
            WebViewCompat.addWebMessageListener(webView, "chaffBridgePort", setOf("*")) { _, message, sourceOrigin, _, _ ->
                message.data?.let { parseReport(it, sourceOrigin.toString()) }?.let { frameReports.add(it) }
            }
            WebViewCompat.addDocumentStartJavaScript(webView, BRIDGE_SHIM, setOf("*"))
            for (js in options.frameScripts) WebViewCompat.addDocumentStartJavaScript(webView, js, setOf("*"))
        }
        if (options.guard != null && WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) {
            // Linked profile, belt and braces: forms are never submitted (the guard also refuses non-GET navigations).
            WebViewCompat.addDocumentStartJavaScript(webView, NO_SUBMIT, setOf("*"))
        }
        webView.webViewClient = object : WebViewClient() {
            override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? {
                val raw = request.url.toString()
                val guard = options.guard
                if (guard != null && !guard(options.mapRequestUrl(raw), request.method ?: "GET", request.isForMainFrame)) {
                    blocked.add(raw)
                    return WebResourceResponse("text/plain", "utf-8", 403, "Blocked by Chaff", emptyMap(), java.io.ByteArrayInputStream(ByteArray(0)))
                }
                val url = options.mapRequestUrl(raw)
                requests.add(url)
                if (options.keepHistory) {
                    val ref = request.requestHeaders.entries.firstOrNull { it.key.equals("Referer", true) }?.value
                    history.add(SeenRequest(url, ref?.let(options.mapRequestUrl), request.method ?: "GET", request.isForMainFrame))
                }
                return null // observe only; every allowed request goes ahead unchanged
            }

            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                val scheme = request.url.scheme?.lowercase()
                if (scheme != "http" && scheme != "https") return true // no intents, app links, mailto:, tel:
                val guard = options.guard ?: return false
                val ok = guard(options.mapRequestUrl(request.url.toString()), request.method ?: "GET", request.isForMainFrame)
                if (!ok) blocked.add(request.url.toString())
                return !ok
            }

            override fun onPageStarted(view: WebView, url: String, favicon: Bitmap?) {
                awaitingStart = false
            }

            override fun onPageFinished(view: WebView, url: String) {
                if (!awaitingStart && url.startsWith("http")) pending?.complete(LoadResult(true, url))
            }

            override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
                if (request.isForMainFrame) pending?.complete(LoadResult(false, request.url.toString(), "${error.description} (${error.errorCode})"))
                else if (isUnreachable(error.errorCode, error.description?.toString())) {
                    val u = options.mapRequestUrl(request.url.toString())
                    failed.add(u)
                    if (options.keepHistory) failedHistory.add(u)
                }
            }

            override fun onReceivedHttpError(view: WebView, request: WebResourceRequest, response: WebResourceResponse) {
                if (request.isForMainFrame && response.statusCode >= 400) {
                    pending?.complete(LoadResult(false, request.url.toString(), "HTTP ${response.statusCode}"))
                }
            }

            @SuppressLint("WebViewClientOnReceivedSslError")
            override fun onReceivedSslError(view: WebView, handler: SslErrorHandler, error: SslError) {
                handler.cancel()
                pending?.complete(LoadResult(false, error.url, "certificate error"))
            }

            override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
                dead = true
                pending?.complete(LoadResult(false, view.url ?: "", "browser process ended"))
                SessionHost.webView.compareAndSet(view, null)
                (view.parent as? ViewGroup)?.removeView(view)
                view.destroy()
                return true
            }
        }
        webView.webChromeClient = object : WebChromeClient() {
            override fun onGeolocationPermissionsShowPrompt(origin: String, callback: GeolocationPermissions.Callback) =
                callback.invoke(origin, false, false)
            override fun onPermissionRequest(request: PermissionRequest) = request.deny()
            override fun onJsAlert(view: WebView, url: String, message: String, result: JsResult): Boolean { result.cancel(); return true }
            override fun onJsConfirm(view: WebView, url: String, message: String, result: JsResult): Boolean { result.cancel(); return true }
            override fun onJsPrompt(view: WebView, url: String, message: String, defaultValue: String?, result: JsPromptResult): Boolean { result.cancel(); return true }
            override fun onJsBeforeUnload(view: WebView, url: String, message: String, result: JsResult): Boolean { result.confirm(); return true }
        }
    }

    override suspend fun load(url: String, referrer: String?): LoadResult {
        if (dead) return LoadResult(false, url, "browser process ended")
        val done = CompletableDeferred<LoadResult>()
        withContext(Dispatchers.Main) {
            pending = done
            awaitingStart = true
            val headers = if (referrer != null) mapOf("Referer" to referrer) else emptyMap()
            webView.loadUrl(url, headers)
        }
        val r = withTimeoutOrNull(LOAD_TIMEOUT_MS) { done.await() }
        pending = null
        if (r != null) return r
        // Slow pages (endless ad auctions) may never fire "finished"; if the document is there, use it.
        val info = call("info")
        val hasContent = info != null && runCatching {
            val o = json.parseToJsonElement(info) as JsonObject
            o["text"]!!.jsonPrimitive.content.isNotBlank()
        }.getOrDefault(false)
        val current = withContext(Dispatchers.Main) { webView.url } ?: url
        return if (hasContent) LoadResult(true, current) else {
            withContext(Dispatchers.Main) { webView.stopLoading() }
            LoadResult(false, url, "timed out")
        }
    }

    override suspend fun call(fn: String, arg: String): String? {
        if (dead) return null
        val script = pageJs + "\n;JSON.stringify(window.__chaff." + fn + "(" + JsonPrimitive(arg) + "))"
        return withTimeoutOrNull(CALL_TIMEOUT_MS) {
            withContext(Dispatchers.Main) {
                suspendCancellableCoroutine { cont ->
                    webView.evaluateJavascript(script) { raw -> if (cont.isActive) cont.resume(decode(raw)) }
                }
            }
        }
    }

    /** evaluateJavascript hands back the JSON encoding of the value; ours is a string (or null). */
    private fun decode(raw: String?): String? {
        if (raw == null) return null
        val el = runCatching { json.parseToJsonElement(raw) }.getOrNull() ?: return null
        return if (el is JsonPrimitive && el !is JsonNull && el.isString) el.content else null
    }

    override fun takeFrameReports(): List<FrameReport> {
        val out = ArrayList<FrameReport>()
        while (true) out.add(frameReports.poll() ?: break)
        return out
    }

    /** counter.js sends {page, urls}; adscan.js sends {kind: "ads", page, urls}. */
    private fun parseReport(text: String, origin: String): FrameReport? = runCatching {
        val o = json.parseToJsonElement(text).jsonObject
        val urls = (o["urls"] as? JsonArray)?.map { options.mapRequestUrl(it.jsonPrimitive.content) } ?: return null
        val answered = (o["answered"] as? JsonArray)?.map { (it as? kotlinx.serialization.json.JsonPrimitive)?.content?.toBooleanStrictOrNull() }.orEmpty()
        FrameReport(o["kind"]?.jsonPrimitive?.content ?: "resources", options.mapRequestUrl(o["page"]?.jsonPrimitive?.content ?: origin), urls, answered)
    }.getOrNull()

    override fun takeFailedRequests(): List<String> {
        val out = ArrayList<String>()
        while (true) out.add(failed.poll() ?: break)
        return out
    }

    override fun takeRequests(): List<String> {
        val out = ArrayList<String>()
        while (true) out.add(requests.poll() ?: break)
        return out
    }

    override suspend fun close() = withContext(Dispatchers.Main) {
        SessionHost.webView.compareAndSet(webView, null)
        (webView.parent as? ViewGroup)?.removeView(webView)
        if (!dead) {
            webView.stopLoading()
            webView.destroy()
        }
        if (options.deleteProfileOnClose && profilesSupported) {
            // The profile may still be held for a moment after destroy(); leftovers are removed at the next start.
            runCatching { ProfileStore.getInstance().deleteProfile(options.profile) }
        }
    }
}
