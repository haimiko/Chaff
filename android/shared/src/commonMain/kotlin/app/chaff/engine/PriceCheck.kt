package app.chaff.engine

import kotlin.math.abs
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive

/**
 * "Price check": does a site show this browser different prices once trackers know it? The same product page
 * is read in a persona's aged noise profile and in a brand-new empty profile, seconds apart, on the
 * same network, and the prices and trackers are compared. It never uses the user's own browser or
 * accounts, saves no screenshots, HAR files or cookies, and makes no IP lookup.
 */
object PriceCheck {
    const val MAX_URLS = 20
    const val POLL_EVERY_MS = 1_500L
    const val POLL_FOR_MS = 15_000L
    const val GAP_BETWEEN_SIDES_MS = 3_000L
    const val POINTS_PER_CHECK = 10
    const val POINTS_PER_FLAGGED_DOMAIN = 250

    const val SIGNAL_PRICING_TRACKER = "pricing_tracker"
    const val SIGNAL_PRICE_GAP = "price_gap"
    const val SIGNAL_MISMATCH = "structured_rendered_mismatch"

    private val json = Json { ignoreUnknownKeys = true }

    /** Raw candidates as page.js `prices()` returns them. */
    data class Raw(
        val title: String,
        val structured: List<Pair<String, Double>>,
        val hydration: List<Pair<String, Double>>,
        val rendered: List<Double>,
        val text: String,
    )

    fun parseRaw(text: String?): Raw? {
        val o = text?.let { runCatching { json.parseToJsonElement(it).jsonObject }.getOrNull() } ?: return null
        fun items(key: String) = (o[key] as? JsonArray).orEmpty().mapNotNull { el ->
            val e = el as? JsonObject ?: return@mapNotNull null
            val p = e["price"]?.jsonPrimitive?.doubleOrNull ?: return@mapNotNull null
            (e["name"]?.jsonPrimitive?.content ?: "") to p
        }
        return Raw(
            title = o["title"]?.jsonPrimitive?.content ?: "",
            structured = items("structured"),
            hydration = items("hydration"),
            rendered = (o["rendered"] as? JsonArray).orEmpty().mapNotNull { it.jsonPrimitive.doubleOrNull },
            text = o["text"]?.jsonPrimitive?.content ?: "",
        )
    }

    private fun words(s: String): Set<String> =
        s.lowercase().split(Regex("[^a-z0-9]+")).filter { it.length >= 4 && it.any(Char::isLetter) }.toSet()

    /**
     * Structured data first (named items must share a 4+ letter word with the title, when there is
     * a title), then hydration JSON, then prices in the visible text. Up to 5 distinct prices.
     */
    fun pickPrices(raw: Raw): Pair<String, List<Double>> {
        val titleWords = words(raw.title)
        var structured = raw.structured
        if (titleWords.isNotEmpty() && structured.any { it.first.isNotBlank() }) {
            structured = structured.filter { it.first.isNotBlank() && words(it.first).any { w -> w in titleWords } }
        }
        fun distinct(l: List<Double>) = l.map { round2(it) }.distinct().take(5)
        return when {
            structured.isNotEmpty() -> "structured" to distinct(structured.map { it.second })
            raw.hydration.isNotEmpty() -> "hydration" to distinct(raw.hydration.map { it.second })
            raw.rendered.isNotEmpty() -> "text" to distinct(raw.rendered)
            else -> "" to emptyList()
        }
    }

    /** Builds one side's result from the page reading and the requests made while loading it. */
    fun side(raw: Raw?, requests: List<String>, trackerList: TrackerList, error: String? = null): PriceSide {
        val hits = requests.mapNotNull { trackerList.classify(it) }.distinctBy { it.domain }
        val trackers = hits.map { it.domain }
        val pricing = hits.filter { it.category == "pricing" }.map { it.domain }
        if (raw == null) return PriceSide(error = error ?: "page could not be read", trackers = trackers, pricingTrackers = pricing)
        val (source, prices) = pickPrices(raw)
        val blocked = Challenge.isChallenge(raw.title, if (prices.isEmpty()) raw.text else null)
        return PriceSide(
            title = raw.title.take(120),
            source = if (blocked) "" else source,
            prices = if (blocked) emptyList() else prices,
            rendered = raw.rendered.map { round2(it) }.distinct().take(5),
            trackers = trackers,
            pricingTrackers = pricing,
            blocked = blocked,
            error = error,
        )
    }

    /** Structured price that the visible text does not show (only when the page has both). */
    fun mismatch(s: PriceSide): Pair<Double, Double>? {
        if (s.source != "structured" || s.prices.isEmpty() || s.rendered.isEmpty()) return null
        val structured = s.prices.min()
        if (s.rendered.any { abs(it - structured) <= 0.01 }) return null
        val rendered = s.rendered.min()
        return if (abs(rendered - structured) >= 1.0 && rendered / structured >= 0.2) structured to rendered else null
    }

    fun signals(noise: PriceSide, fresh: PriceSide): List<String> {
        val out = ArrayList<String>()
        if (noise.pricingTrackers.isNotEmpty() || fresh.pricingTrackers.isNotEmpty()) out.add(SIGNAL_PRICING_TRACKER)
        if (noise.prices.isNotEmpty() && noise.prices.size == fresh.prices.size) {
            if (abs(noise.prices.min() - fresh.prices.min()) >= 1.0 || abs(noise.prices.max() - fresh.prices.max()) >= 1.0) out.add(SIGNAL_PRICE_GAP)
        }
        if (mismatch(noise) != null || mismatch(fresh) != null) out.add(SIGNAL_MISMATCH)
        return out
    }

    /** Records a finished comparison: history (last 100), flagged domains (first reason kept), points. */
    fun record(s: ChaffState, r: PriceCheckRecord): ChaffState {
        val domain = Urls.bareHost(r.url) ?: r.url
        val flagged = if (r.signals.isNotEmpty() && domain !in s.flaggedDomains) s.flaggedDomains + (domain to r.signals.joinToString(", ")) else s.flaggedDomains
        return s.copy(
            priceChecks = (s.priceChecks + r).takeLast(100),
            flaggedDomains = flagged,
            stats = s.stats.copy(priceChecks = s.stats.priceChecks + 1),
        )
    }

    /** Noise-minus-fresh gap in the cheapest price, or null when either side has no price. */
    fun gap(r: PriceCheckRecord): Double? =
        if (r.noise.prices.isEmpty() || r.fresh.prices.isEmpty()) null else round2(r.noise.prices.min() - r.fresh.prices.min())

    data class Trend(val url: String, val readings: Int, val latestGap: Double?, val persistent: Boolean, val noiseHigher: Boolean)

    /**
     * Per URL: a gap is persistent when at least two readings with data show |gap| >= $1, in the
     * same direction, and they are at least 60% of the readings with data.
     */
    fun trends(records: List<PriceCheckRecord>): List<Trend> =
        records.groupBy { it.url }.map { (url, rs) ->
            val gaps = rs.mapNotNull { gap(it) }
            val significant = gaps.filter { abs(it) >= 1.0 }
            val up = significant.count { it > 0 }
            val down = significant.size - up
            val majority = maxOf(up, down)
            Trend(
                url = url,
                readings = rs.size,
                latestGap = gaps.lastOrNull(),
                persistent = gaps.size >= 2 && majority >= 2 && majority.toDouble() / gaps.size >= 0.6,
                noiseHigher = up >= down,
            )
        }.sortedWith(compareByDescending<Trend> { it.persistent }.thenByDescending { abs(it.latestGap ?: 0.0) })

    /** Only http(s) URLs, deduplicated, at most [MAX_URLS]. */
    fun cleanUrls(input: String): List<String> =
        input.split(Regex("\\s+")).mapNotNull { Urls.parse(it.trim())?.toString() }.distinct().take(MAX_URLS)

    private fun round2(v: Double) = kotlin.math.round(v * 100) / 100
}

@Serializable
data class PriceSide(
    val title: String = "",
    /** Which tier the prices came from: structured, hydration or text. */
    val source: String = "",
    val prices: List<Double> = emptyList(),
    val rendered: List<Double> = emptyList(),
    val trackers: List<String> = emptyList(),
    val pricingTrackers: List<String> = emptyList(),
    val blocked: Boolean = false,
    val error: String? = null,
)

@Serializable
data class PriceCheckRecord(
    val at: Long,
    val url: String,
    val personaId: String,
    val noise: PriceSide,
    val fresh: PriceSide,
    val signals: List<String> = emptyList(),
)

private fun JsonArray?.orEmpty(): List<kotlinx.serialization.json.JsonElement> = this ?: emptyList()
