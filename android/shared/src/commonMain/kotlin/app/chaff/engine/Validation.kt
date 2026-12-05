package app.chaff.engine

import kotlin.math.abs
import kotlin.math.round
import kotlin.math.sqrt
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json

/**
 * Shared pieces of tracker-noise validation (VALIDATION.md levels 1-3): counting, ID-sync
 * detection, counter agreement, ad landing domains and the retargeting probe statistics.
 * Reports never hold cookie values (hashed by the platform), IP addresses or device identifiers.
 */
object Validation {
    /** Same rules as the desktop build, so results compare across platforms. */
    val ID_PARAM = Regex(
        "^(id|uid|gid|puid|tdid|cid|uuid|buyeruid|bidder_?uid|partner_?u?id|external_?u?id|user_?id|ext_?uid|google_gid|google_push|redir_?uid|dsp_?id)$",
        RegexOption.IGNORE_CASE,
    )
    const val AGREEMENT_MIN = 0.9
    const val PERSIST_MIN = 0.8
    const val MIN_ID_COOKIES = 3

    /**
     * Level 1 on phones: fake tracker hosts are reached through the fixture's own address as
     * `/t/<host>/<path>`. Turns such a URL back into `http://<host>/<path>`; other URLs unchanged.
     */
    fun unwrapPathScheme(url: String): String {
        val u = Urls.parse(url) ?: return url
        val m = Regex("^/t/([a-z0-9.-]+\\.test)(/.*)?$").find(u.path) ?: return url
        val rest = (m.groupValues[2].ifEmpty { "/" }) + (if (u.query.isNotEmpty()) "?${u.query}" else "")
        return "http://${m.groupValues[1]}$rest"
    }

    data class Tally(val total: Int, val byKey: Map<String, Int>, val byCategory: Map<String, Int>)

    /** Every tracker request (not deduplicated), by tracker key and by category. */
    fun tally(urls: List<String>, trackers: TrackerList): Tally {
        val hits = urls.mapNotNull { trackers.classify(it) }
        return Tally(hits.size, hits.groupingBy { it.domain }.eachCount(), hits.groupingBy { it.category }.eachCount())
    }

    /** A request and where it came from: its Referer, or the frame that made it. */
    data class Req(val url: String, val from: String?)

    /**
     * ID-sync calls: a request to one classified tracker, made from another tracker's page or
     * frame, carrying an ID-like parameter (6+ characters). Returns "from -> to" key pairs.
     */
    fun syncPairs(reqs: List<Req>, trackers: TrackerList): List<String> = reqs.mapNotNull { r ->
        val to = trackers.classify(r.url) ?: return@mapNotNull null
        val from = r.from?.let { trackers.classify(it) } ?: return@mapNotNull null
        if (from.domain == to.domain) return@mapNotNull null
        val q = Urls.parse(r.url)?.query ?: return@mapNotNull null
        val idParam = q.split('&').any { kv ->
            val k = kv.substringBefore('=')
            val v = Urls.decode(kv.substringAfter('=', ""))
            ID_PARAM.matches(k) && v.length >= 6
        }
        if (idParam) "${from.domain} -> ${to.domain}" else null
    }

    /** 1 - |a-b| / max(a, b): 1.0 when both counters saw the same number of tracker domains. */
    fun agreement(a: Int, b: Int): Double = if (a == 0 && b == 0) 1.0 else 1.0 - abs(a - b).toDouble() / maxOf(a, b)

    fun pct(x: Double): Double = round(x * 1000) / 10

    /** A cookie value is ID-like when it is long and not a flag or small number. */
    fun isIdLike(value: String): Boolean =
        value.length >= 8 && !Regex("^(true|false|null|undefined|\\d{1,10})$", RegexOption.IGNORE_CASE).matches(value)

    /**
     * counter.js reports minus requests that never connected: a refused or unresolved
     * cross-origin load can leave a Resource Timing entry that looks like an answered one. Each
     * failed URL removes one report of that URL not marked surely answered (the same rule as the
     * desktop build's reach.reconcile).
     */
    fun reconcile(reports: List<FrameReport>, failedUrls: List<String>): List<String> {
        val left = failedUrls.groupingBy { it }.eachCount().toMutableMap()
        val out = ArrayList<String>()
        for (r in reports) r.urls.forEachIndexed { i, u ->
            val sure = r.answered.getOrNull(i) == true
            val n = left[u] ?: 0
            if (!sure && n > 0) left[u] = n - 1 else out.add(u)
        }
        return out
    }

    /** [urls] minus [failedUrls], one for one (the request hook's connected requests). */
    fun connected(urls: List<String>, failedUrls: List<String>): List<String> {
        val left = failedUrls.groupingBy { it }.eachCount().toMutableMap()
        return urls.filter { u -> val n = left[u] ?: 0; if (n > 0) { left[u] = n - 1; false } else true }
    }

    // ---- first-party tracker IDs ------------------------------------------------------------

    /**
     * First-party cookies that trackers' scripts set on the site's own domain to keep a stable ID
     * where third-party cookies do not reach. Name prefix -> who reads it.
     */
    val FIRST_PARTY_IDS = linkedMapOf(
        "_ga" to "Google Analytics", "_gid" to "Google Analytics", "_gcl_" to "Google Ads", "__gads" to "Google Ad Manager",
        "__gpi" to "Google Ad Manager", "_fbp" to "Meta", "_ttp" to "TikTok", "_pin_unauth" to "Pinterest",
        "_uetvid" to "Microsoft Ads", "_uetsid" to "Microsoft Ads", "_clck" to "Microsoft Clarity", "__qca" to "Quantcast",
        "_scid" to "Snap", "_rdt_uuid" to "Reddit", "_lc2_fpi" to "LinkedIn", "cto_bundle" to "Criteo",
        "_lr_env" to "LiveRamp", "panoramaId" to "Lotame", "_cc_id" to "Lotame", "id5id" to "ID5",
        "_pubcid" to "SharedID (Prebid)", "sharedid" to "SharedID (Prebid)", "_hjSessionUser" to "Hotjar",
        "ajs_anonymous_id" to "Segment", "_parsely_visitor" to "Parse.ly", "permutive-id" to "Permutive",
    )

    fun firstPartyIdOwner(cookieName: String): String? =
        FIRST_PARTY_IDS.entries.firstOrNull { cookieName.startsWith(it.key) }?.value

    /** The parts of a cookie value that trackers send on as an ID (e.g. _ga "GA1.1.123.456" -> "123.456"). */
    fun idForms(name: String, value: String): List<String> {
        val v = value.trim('"')
        val out = ArrayList<String>()
        if (name.startsWith("_ga") || name.startsWith("_gcl_")) v.split('.').takeLast(2).joinToString(".").let { if (it.length >= 8) out.add(it) }
        if (isIdLike(v)) out.add(v)
        return out.distinct()
    }

    /** True when one of the cookie's ID forms appears in [url] (raw or URL-decoded). */
    fun carriesId(url: String, forms: List<String>): Boolean {
        val decoded = Urls.decode(url)
        return forms.any { it.length >= 8 && (url.contains(it) || decoded.contains(it)) }
    }

    // ---- level 3: retargeting probe ----------------------------------------------------------

    private val landingParams = listOf("adurl", "url", "u", "dest", "ds_dest_url", "redirect", "rurl", "clickurl", "lp", "landing")

    /**
     * The advertiser's domain behind an ad link, read from the link itself: the destination
     * carried in the click URL (adurl=, url=...), or the link's own host when it is not an ad
     * server. Never requested: fetching an ad's click URL would register a click.
     */
    fun landingDomain(href: String, trackers: TrackerList): String? {
        val u = Urls.parse(href) ?: return null
        for (k in landingParams) {
            val v = Urls.queryParam(href, k) ?: continue
            val dest = Urls.parse(v) ?: continue
            if (!trackers.isTrackerHost(dest.host)) return Urls.siteOf(dest.host)
        }
        return if (trackers.isTrackerHost(u.host)) null else Urls.siteOf(u.host)
    }

    /**
     * Sites that show up in ad slots without being the advertiser: ad platforms' own "why this
     * ad" / ad-choices pages and content-recommendation networks' hosting domains.
     */
    val AD_INTERMEDIARIES = setOf(
        "google.com", "adssettings.google.com", "taboola.com", "tblcontent.com", "outbrain.com",
        "aboutads.info", "youradchoices.com", "youronlinechoices.com", "adchoices.com", "criteo.com",
    )

    /**
     * The advertiser behind an ad link seen on [pageUrl]: its landing domain, unless that is the
     * publisher itself (house promos in ad slots) or an ad intermediary.
     */
    fun advertiserOf(href: String, pageUrl: String, trackers: TrackerList): String? {
        val d = landingDomain(href, trackers) ?: return null
        val publisher = Urls.parse(pageUrl)?.host?.let(Urls::siteOf)
        if (d == publisher || d in AD_INTERMEDIARIES) return null
        return d
    }

    /** Interest of an advertiser domain: the table first, then keywords in the domain name. */
    fun interestOf(domain: String, cfg: ProbeConfig): String? {
        cfg.advertisers[domain]?.let { return it }
        return cfg.keywords.entries.firstOrNull { (_, words) -> words.any { domain.contains(it) } }?.key
    }

    /**
     * One-sided two-proportion z-test: are seeded-interest ads more frequent in the noise profile
     * than in control? Returns z (0 when either side has no ads).
     */
    fun twoProportionZ(hits1: Int, n1: Int, hits2: Int, n2: Int): Double {
        if (n1 == 0 || n2 == 0) return 0.0
        val p1 = hits1.toDouble() / n1
        val p2 = hits2.toDouble() / n2
        val p = (hits1 + hits2).toDouble() / (n1 + n2)
        val se = sqrt(p * (1 - p) * (1.0 / n1 + 1.0 / n2))
        return if (se == 0.0) 0.0 else (p1 - p2) / se
    }

    const val Z_PASS = 1.645 // one-sided, 5%
    const val MIN_DAYS = 3

    /** Adds one probe cycle's observations to the running tally. */
    fun addCycle(s: ProbeState, cycle: ProbeCycle): ProbeState = s.copy(cycles = (s.cycles + cycle).takeLast(60))

    data class Verdict(
        val days: Int,
        val noiseAds: Int,
        val noiseMatched: Int,
        val controlAds: Int,
        val controlMatched: Int,
        val z: Double,
        val perInterest: Map<String, Pair<Int, Int>>,
        val pass: Boolean?,
    )

    /** The running result; pass is null until [MIN_DAYS] days of probes exist. */
    fun verdict(s: ProbeState, seededInterests: Set<String>, msPerDay: Long = 86_400_000L): Verdict {
        val cycles = s.cycles
        val days = if (cycles.isEmpty()) 0 else ((cycles.last().at - cycles.first().at) / msPerDay).toInt() + 1
        fun sum(f: (ProbeCycle) -> List<String?>) = cycles.flatMap(f)
        val noise = sum { it.noise.map { a -> a.interest } }
        val control = sum { it.control.map { a -> a.interest } }
        val nm = noise.count { it != null && it in seededInterests }
        val cm = control.count { it != null && it in seededInterests }
        val z = twoProportionZ(nm, noise.size, cm, control.size)
        val per = seededInterests.associateWith { i -> noise.count { it == i } to control.count { it == i } }
        return Verdict(days, noise.size, nm, control.size, cm, round(z * 100) / 100, per, if (days < MIN_DAYS) null else z >= Z_PASS)
    }
}

/** Level 3 configuration (validation/probes.json): what to seed, where to look, how to label ads. */
@Serializable
data class ProbeConfig(
    /** Persona id -> product pages on retailers that retarget. */
    val seeds: Map<String, List<String>> = emptyMap(),
    /** Ad-carrying pages both profiles load on each probe. */
    val probes: List<String> = emptyList(),
    /** Advertiser registrable domain -> interest. */
    val advertisers: Map<String, String> = emptyMap(),
    /** Interest -> words that mark an advertiser domain as that interest. */
    val keywords: Map<String, List<String>> = emptyMap(),
    /** Persona id -> the interest its noise should produce. */
    val personaInterest: Map<String, String> = emptyMap(),
) {
    companion object {
        private val json = Json { ignoreUnknownKeys = true }
        fun parse(text: String): ProbeConfig = json.decodeFromString(serializer(), text)
    }
}

@Serializable
data class AdSeen(val domain: String, val interest: String? = null)

@Serializable
data class ProbeCycle(val at: Long, val noise: List<AdSeen> = emptyList(), val control: List<AdSeen> = emptyList(), val pages: Int = 0)

@Serializable
data class ProbeState(
    val startedAt: Long = 0,
    val seededPersonas: List<String> = emptyList(),
    val seedVisits: Int = 0,
    val lastSeedDay: String = "",
    val cycles: List<ProbeCycle> = emptyList(),
)
