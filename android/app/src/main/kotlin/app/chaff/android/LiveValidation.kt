package app.chaff.android

import android.content.Context
import app.chaff.engine.BrowserFactory
import app.chaff.engine.Ledger
import app.chaff.engine.Planner
import app.chaff.engine.Progress
import app.chaff.engine.Urls
import app.chaff.engine.Validation
import app.chaff.engine.runForValidation
import app.chaff.engine.visitOnce
import java.io.File
import java.security.MessageDigest
import java.time.Instant
import java.time.LocalDate
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.addJsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonArray
import kotlinx.serialization.json.putJsonObject

/**
 * Validation level 2 on Android (debug builds): three live persona sessions with both counters
 * (shouldInterceptRequest and counter.js's Resource Timing reports from every frame), then the
 * persona profile's third-party tracker ID cookies, a next visit, and the cookies again.
 *
 * The independent capture is mitmproxy outside the app (validation/LEVEL2-ANDROID.md): the
 * report keeps each session's UTC start and end and its tracker domains so
 * validation/compare_mitm.py can match the capture to it. Without a capture, the in-page counter
 * is the cross-check.
 *
 * Writes files/validation/level2-android-<date>.json. Cookie values are sha256-hashed (12 hex
 * characters) at once; no values, IP addresses or device identifiers are stored.
 */
object LiveValidation {
    const val SESSIONS = 3

    fun reportDir(ctx: Context) = File(ctx.filesDir, "validation").apply { mkdirs() }

    fun latest(ctx: Context): File? = reportDir(ctx).listFiles { f -> f.name.startsWith("level2-android-") }?.maxByOrNull { it.lastModified() }

    fun hash(v: String): String = MessageDigest.getInstance("SHA-256").digest(v.toByteArray()).joinToString("") { "%02x".format(it) }.take(12)

    suspend fun run(ctx: Context, onProgress: (String) -> Unit = {}): File {
        val engine = ChaffApp.engine
        val app = ChaffApp.instance
        val started = Instant.now()
        val s0 = engine.state.value
        val personas = Planner.eligible(engine.catalog, s0).filter { !it.sensitive && Progress.isUnlocked(it, Progress.points(s0)) }.take(SESSIONS)
        val sessions = ArrayList<JsonObject>()
        val cookieChecks = ArrayList<JsonObject>()
        var totalSyncs = 0
        val pairs = HashMap<String, Int>()
        var idCookies = 0
        var keptTotal = 0
        for (p in personas) {
            onProgress("Session as ${p.name}")
            val browsers = ArrayList<WebViewBrowser>()
            val factory: BrowserFactory = { persona ->
                WebViewBrowser.create(ctx, BrowserOptions(Profiles.persona(persona.id), frameScripts = listOf(app.counterJs), keepHistory = true), app.pageJs)
                    .also { browsers.add(it) }
            }
            val t0 = Instant.now()
            val summary = engine.runForValidation(p.id, factory)
            val t1 = Instant.now()
            val history = browsers.flatMap { it.history.toList() }
            val reports = browsers.flatMap { it.takeFrameReports() }.filter { it.kind == "resources" }
            val intercept = history.mapNotNull { engine.trackers.classify(it.url)?.domain }.toSet()
            val counter = reports.flatMap { r -> r.urls }.mapNotNull { engine.trackers.classify(it)?.domain }.toSet()
            val reqs = history.map { Validation.Req(it.url, it.referer) } +
                reports.flatMap { r -> r.urls.map { Validation.Req(it, r.page) } }
            val syncs = Validation.syncPairs(reqs.distinct(), engine.trackers)
            syncs.forEach { pairs[it] = (pairs[it] ?: 0) + 1 }
            totalSyncs += syncs.size
            val ag = Validation.agreement(intercept.size, counter.size)
            sessions.add(buildJsonObject {
                put("persona", p.id)
                put("startedUtc", t0.toString()); put("finishedUtc", t1.toString())
                put("seconds", (t1.epochSecond - t0.epochSecond))
                put("pagesVisited", summary.pages)
                summary.error?.let { put("error", it) }
                putJsonObject("app") {
                    put("uniqueTrackerDomains", intercept.size)
                    put("trackerDomainsFed", summary.trackers)
                    put("trackerRequests", history.count { engine.trackers.classify(it.url) != null })
                    putJsonArray("domains") { intercept.sorted().forEach { add(kotlinx.serialization.json.JsonPrimitive(it)) } }
                }
                putJsonObject("inPageCounter") {
                    put("kind", "counter.js Resource Timing reports from every frame")
                    put("uniqueTrackerDomains", counter.size)
                    put("resourceUrls", reports.sumOf { it.urls.size })
                }
                put("counterAgreement", Validation.pct(ag))
                putJsonArray("interceptOnly") { (intercept - counter).sorted().forEach { add(kotlinx.serialization.json.JsonPrimitive(it)) } }
                putJsonArray("counterOnly") { (counter - intercept).sorted().forEach { add(kotlinx.serialization.json.JsonPrimitive(it)) } }
                put("syncCalls", syncs.size)
                put("pass", summary.pages > 0 && ag >= Validation.AGREEMENT_MIN)
            })

            // Cookies after the run, a next visit in the same profile, then cookies again.
            onProgress("Checking ${p.name}'s cookies")
            val sites = Ledger.liveSites(p, engine.state.value.persona(p.id)).mapNotNull { Urls.parse(it)?.host?.let(Urls::siteOf) }.toSet()
            val hosts = (intercept.map { it.substringBefore('/') } + history.mapNotNull { Urls.parse(it.url)?.host }
                .filter { engine.trackers.isTrackerHost(it) }).distinct()
            val before = trackerCookies(Profiles.persona(p.id), hosts, sites)
            val nextUrl = Ledger.liveSites(p, engine.state.value.persona(p.id)).firstOrNull()
            val nextOk = nextUrl != null && engine.visitOnce(p.id, nextUrl, Profiles.noiseFactory(ctx))
            val after = trackerCookies(Profiles.persona(p.id), hosts, sites).associateBy { it.key }
            val kept = before.filter { after[it.key]?.hash == it.hash }
            idCookies += before.size
            keptTotal += kept.size
            cookieChecks.add(buildJsonObject {
                put("persona", p.id)
                putJsonObject("nextRun") { put("site", nextUrl?.let { Urls.bareHost(it) }); put("ok", nextOk) }
                put("idCookiesAfterRun", before.size)
                put("idCookiesAfterNextRun", after.size)
                put("persistedSameValue", kept.size)
                put("persistRate", if (before.isEmpty()) 0.0 else Validation.pct(kept.size.toDouble() / before.size))
                putJsonArray("cookies") {
                    for (c in before) addJsonObject {
                        put("name", c.name); put("domain", c.host); put("tracker", c.tracker)
                        put("valueSha256_12", c.hash); put("sameAfterNextRun", c in kept)
                    }
                }
            })
        }
        val agreementPass = sessions.isNotEmpty() && sessions.all { it["pass"].toString() == "true" }
        val persistPass = idCookies >= Validation.MIN_ID_COOKIES && keptTotal.toDouble() / idCookies >= Validation.PERSIST_MIN
        val report = buildJsonObject {
            put("level", 2)
            put("platform", "android")
            put("app", "Chaff ${BuildConfig.VERSION_NAME}")
            put("date", LocalDate.now().toString())
            put("startedUtc", started.toString())
            put("finishedUtc", Instant.now().toString())
            put("browser", "Android System WebView ${WebViewInfo.version(ctx)}, persona profiles")
            putJsonObject("trackerList") { put("domains", engine.trackers.size) }
            putJsonArray("sessions") { sessions.forEach { add(it) } }
            putJsonArray("cookies") { cookieChecks.forEach { add(it) } }
            putJsonObject("checks") {
                putJsonObject("trackerAgreement") {
                    put("rule", "unique tracker domains, request hook vs in-page Resource Timing counter, within 10% for every session")
                    put("pass", agreementPass)
                }
                putJsonObject("independentCapture") {
                    put("rule", "app vs mitmproxy capture within 10%: run validation/compare_mitm.py with the capture")
                    put("status", "not run in the app")
                }
                putJsonObject("cookiePersistence") {
                    put("rule", "at least ${Validation.MIN_ID_COOKIES} third-party tracker ID cookies, at least 80% kept with the same value into the next run")
                    put("idCookies", idCookies); put("keptSameValue", keptTotal)
                    put("pass", persistPass)
                }
                putJsonObject("syncCalls") {
                    put("rule", "at least one ID-sync call between two classified trackers")
                    put("count", totalSyncs)
                    putJsonArray("topPairs") {
                        pairs.entries.sortedByDescending { it.value }.take(15).forEach { (k, v) -> addJsonObject { put("pair", k); put("count", v) } }
                    }
                    put("pass", totalSyncs > 0)
                }
            }
            put("pass", agreementPass && persistPass && totalSyncs > 0)
            put("note", "Cookie values are sha256-hashed (first 12 hex characters). No IP addresses, cookie values or device identifiers are stored. The linked-accounts profile is never used here.")
        }
        val out = File(reportDir(ctx), "level2-android-${LocalDate.now()}.json")
        out.writeText(prettyJson.encodeToString(JsonObject.serializer(), report) + "\n")
        engine.log("Live validation: report written (${if (report["pass"].toString() == "true") "pass" else "not all checks passed"})")
        return out
    }

    private data class IdCookie(val name: String, val host: String, val tracker: String, val hash: String) {
        val key get() = "$host|$name"
    }

    /** Third-party tracker cookies with ID-like values, hashed at once. First-party cookies of visited sites are skipped. */
    private suspend fun trackerCookies(profile: String, hosts: List<String>, personaSites: Set<String>): List<IdCookie> {
        val engine = ChaffApp.engine
        val out = LinkedHashMap<String, IdCookie>()
        for (h in hosts) {
            val site = Urls.siteOf(h)
            if (site in personaSites) continue
            val tracker = engine.trackers.classify("https://$h/")?.domain ?: continue
            for ((name, value) in WebViewBrowser.cookiePairs(profile, "https://$h/")) {
                if (!Validation.isIdLike(value)) continue
                val c = IdCookie(name, site, tracker, hash(value))
                out.putIfAbsent(c.key, c)
            }
        }
        return out.values.sortedBy { it.key }
    }

    private val prettyJson = kotlinx.serialization.json.Json { prettyPrint = true }
}

object WebViewInfo {
    fun version(ctx: Context): String =
        androidx.webkit.WebViewCompat.getCurrentWebViewPackage(ctx)?.versionName ?: "unknown"
}
