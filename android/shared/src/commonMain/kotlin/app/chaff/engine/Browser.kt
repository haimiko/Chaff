package app.chaff.engine

import kotlin.io.encoding.Base64
import kotlin.io.encoding.ExperimentalEncodingApi
import kotlin.random.Random

/**
 * What the engine needs from a platform browser. Android implements it with a WebView, iOS with a
 * WKWebView. The browser must be separate from the user's own browser and must not alter its
 * identity (no user-agent or automation-signal changes).
 */
interface NoiseBrowser {
    /** Navigates and waits for the main document to finish (or fail / time out). */
    suspend fun load(url: String, referrer: String? = null): LoadResult

    /**
     * Calls `window.__chaff[fn](arg)` from page.js in the current page and returns its result as
     * JSON text, or null when the page could not run it.
     */
    suspend fun call(fn: String, arg: String = ""): String?

    /** Every request URL the page made since the last call (main document, scripts, pixels, XHR...). */
    fun takeRequests(): List<String>

    /**
     * Request URLs since the last call that never reached a server: refused, unresolvable or
     * timed-out connections (a DNS ad blocker, a firewall). Each also appears in [takeRequests].
     */
    fun takeFailedRequests(): List<String> = emptyList()

    /**
     * Reports posted by scripts injected into every frame (validation counter, ad reader), since
     * the last call. Browsers without frame scripts return nothing.
     */
    fun takeFrameReports(): List<FrameReport> = emptyList()

    suspend fun close()
}

/** What a frame script reported: [kind] "resources" (counter.js) or "ads" (ad links), from frame [page]. */
data class FrameReport(
    val kind: String,
    val page: String,
    val urls: List<String>,
    /** counter.js only: per URL, true when the entry shows a response, null when it cannot tell. */
    val answered: List<Boolean?> = emptyList(),
)

data class LoadResult(val ok: Boolean, val url: String, val error: String? = null)

data class SearchHit(val href: String, val ad: Boolean)

object SearchResults {
    /** Big platforms that a persona should not "discover" or land on from a search. */
    val excludedDomains = listOf(
        "duckduckgo.com", "google.com", "bing.com", "yahoo.com", "facebook.com", "instagram.com", "twitter.com",
        "x.com", "youtube.com", "reddit.com", "tiktok.com", "pinterest.com", "linkedin.com", "amazon.com", "wikipedia.org",
        "msn.com", "microsoft.com",
    )

    /** Turns a result link into the real destination (search engines wrap results in click redirects). */
    @OptIn(ExperimentalEncodingApi::class)
    fun unwrap(href: String): String? {
        val abs = if (href.startsWith("//")) "https:$href" else href
        val u = Urls.parse(abs) ?: return null
        if (Urls.hostMatches(u.host, "duckduckgo.com") && u.path.startsWith("/l/")) {
            return Urls.queryParam(abs, "uddg")?.let { Urls.parse(it)?.toString() }
        }
        if (Urls.hostMatches(u.host, "bing.com") && u.path.startsWith("/ck/a")) {
            val enc = Urls.queryParam(abs, "u") ?: return null
            val b64 = enc.removePrefix("a1")
            val text = runCatching {
                Base64.UrlSafe.withPadding(Base64.PaddingOption.ABSENT_OPTIONAL).decode(b64).decodeToString()
            }.getOrNull() ?: return null
            return Urls.parse(text)?.toString()
        }
        return u.toString()
    }

    /** Organic results only: no ads, no search engines or social networks, no tracker domains. */
    fun organic(hits: List<SearchHit>, trackers: TrackerList, limit: Int = 8): List<String> =
        hits.take(15).asSequence()
            .filter { !it.ad }
            .mapNotNull { unwrap(it.href) }
            .filter { url ->
                val host = Urls.parse(url)!!.host
                excludedDomains.none { Urls.hostMatches(host, it) } && !trackers.isTrackerHost(host)
            }
            .distinct()
            .take(limit)
            .toList()

    /** Discovery: a result whose site is not already used by any persona. */
    fun pickNewSite(hits: List<SearchHit>, trackers: TrackerList, knownSites: Set<String>, rng: Random): String? {
        val fresh = organic(hits, trackers, 15).filter { Urls.siteOf(Urls.parse(it)!!.host) !in knownSites }
        if (fresh.isEmpty()) return null
        val pick = Urls.parse(fresh[rng.nextInt(fresh.size)])!!
        return pick.origin + "/"
    }
}

/** Requests since the last call that reached a server, and the ones that did not. */
data class Reach(val reached: List<String>, val unreachable: List<String>)

fun NoiseBrowser.takeReach(): Reach {
    val all = takeRequests()
    val failed = takeFailedRequests().groupingBy { it }.eachCount().toMutableMap()
    val reached = ArrayList<String>(all.size)
    val unreachable = ArrayList<String>()
    for (u in all) {
        val n = failed[u] ?: 0
        if (n > 0) { failed[u] = n - 1; unreachable.add(u) } else reached.add(u)
    }
    return Reach(reached, unreachable)
}

