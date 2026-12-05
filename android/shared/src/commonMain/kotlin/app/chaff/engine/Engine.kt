package app.chaff.engine

import kotlin.concurrent.Volatile
import kotlin.random.Random
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive

/** Clock, local calendar and storage, supplied by the platform. */
interface Platform {
    fun now(): Long
    /** Today's local date, YYYY-MM-DD. */
    fun today(): String
    fun readState(): String?
    fun writeState(text: String)
}

enum class RunKind { MANUAL, BACKGROUND, SCRAMBLE, PRICE_CHECK, LINKED, PROBE }

data class LiveStatus(
    val running: Boolean = false,
    val kind: RunKind? = null,
    val personaId: String? = null,
    val step: Int = 0,
    val steps: Int = 0,
    val pages: Int = 0,
    val trackers: Int = 0,
    val currentUrl: String? = null,
    val activity: String = "",
    val startedAt: Long = 0,
    val stopping: Boolean = false,
)

data class SessionSummary(
    val kind: RunKind,
    val personaIds: List<String>,
    val pages: Int,
    val trackers: Int,
    val cancelled: Boolean,
    val removedSites: List<String> = emptyList(),
    val discovered: String? = null,
    val error: String? = null,
    /** Distinct tracker keys contacted in the session (validation compares these). */
    val trackerDomains: List<String> = emptyList(),
)

typealias BrowserFactory = suspend (Persona) -> NoiseBrowser

/**
 * The noise engine: owns the persisted [ChaffState], runs one session at a time and reports live
 * progress. Platform code supplies browsers, the clock and storage, and decides *when* to run.
 */
class ChaffEngine(
    val catalog: Catalog,
    val trackers: TrackerList,
    private val platform: Platform,
    private val rng: Random = Random.Default,
    /** Session timing; debug builds can switch to a faster pace for testing. */
    var pacing: Pacing = Pacing.HUMAN,
) {
    private val _state = MutableStateFlow(ChaffState.fromJson(platform.readState()))
    val state: StateFlow<ChaffState> = _state.asStateFlow()

    private val _live = MutableStateFlow(LiveStatus())
    val live: StateFlow<LiveStatus> = _live.asStateFlow()

    internal val runLock = Mutex()
    @Volatile internal var cancelRequested = false

    private val json = Json { ignoreUnknownKeys = true }

    fun update(f: (ChaffState) -> ChaffState) {
        _state.update(f)
        platform.writeState(_state.value.toJson())
    }

    fun log(text: String) = update { Ledger.log(it, platform.now(), text) }

    fun points(): Int = Progress.points(_state.value)
    fun today(): String = platform.today()
    fun liveSites(personaId: String): List<String> =
        catalog[personaId]?.let { Ledger.liveSites(it, _state.value.persona(personaId)) } ?: emptyList()

    val isRunning: Boolean get() = _live.value.running

    /** Asks the running session to stop after the current page. */
    fun cancel() {
        if (!_live.value.running) return
        cancelRequested = true
        _live.update { it.copy(stopping = true, activity = "Stopping after this page...") }
    }

    /** Why a manual run of [personaId] cannot start, or null when it can. */
    fun manualBlocker(personaId: String): String? {
        val p = catalog[personaId] ?: return "Unknown persona"
        val s = _state.value
        return when {
            isRunning -> "A session is already running"
            !Progress.isUnlocked(p, Progress.points(s)) -> "Locked: ${p.unlockPoints} points needed"
            Ledger.manualRemaining(s, today()) <= 0 ->
                "Daily limit (${Ledger.MANUAL_SESSIONS_PER_DAY} manual sessions) reached; try again tomorrow"
            else -> null
        }
    }

    fun scrambleBlocker(): String? {
        val s = _state.value
        return when {
            isRunning -> "A session is already running"
            Progress.points(s) < Progress.SCRAMBLE_UNLOCK -> "Locked: ${Progress.SCRAMBLE_UNLOCK} points needed"
            Ledger.manualRemaining(s, today()) <= 0 -> "No manual sessions left today"
            Planner.eligible(catalog, s).isEmpty() -> "No personas are switched on"
            else -> null
        }
    }

    fun addSite(personaId: String, url: String): String? {
        val p = catalog[personaId] ?: return "Unknown persona"
        return when (val r = Ledger.addSite(_state.value, p, url)) {
            is Ledger.AddResult.Rejected -> r.reason
            is Ledger.AddResult.Added -> {
                update { r.state }
                log("${p.name}: added ${Urls.bareHost(url) ?: url}")
                null
            }
        }
    }

    // ---- runs ----------------------------------------------------------------------------------

    /** "Run this persona" from the UI or notification. Charges one of the daily manual sessions. */
    suspend fun runManual(personaId: String, factory: BrowserFactory): SessionSummary {
        manualBlocker(personaId)?.let { return SessionSummary(RunKind.MANUAL, listOf(personaId), 0, 0, false, error = it) }
        val p = catalog[personaId]!!
        update { Ledger.chargeManual(it, today()) }
        return runSolo(p, RunKind.MANUAL, factory)
    }

    /** A scheduled session: a weighted-random unlocked persona. Counts against the daily background budget. */
    suspend fun runBackground(factory: BrowserFactory): SessionSummary {
        if (isRunning) return SessionSummary(RunKind.BACKGROUND, emptyList(), 0, 0, false, error = "A session is already running")
        val p = Planner.pickPersona(catalog, _state.value, rng)
            ?: return SessionSummary(RunKind.BACKGROUND, emptyList(), 0, 0, false, error = "No personas are switched on")
        update { Ledger.chargeBackground(it, today()) }
        return runSolo(p, RunKind.BACKGROUND, factory)
    }

    /** "Run now" from the notification: a background-style pick, charged as a manual session. */
    suspend fun runAnyNow(factory: BrowserFactory): SessionSummary {
        val p = Planner.pickPersona(catalog, _state.value, rng)
            ?: return SessionSummary(RunKind.MANUAL, emptyList(), 0, 0, false, error = "No personas are switched on")
        return runManual(p.id, factory)
    }

    internal suspend fun runSolo(p: Persona, kind: RunKind, factory: BrowserFactory, onDone: (RunTally) -> Unit = {}): SessionSummary {
        if (!runLock.tryLock()) return SessionSummary(kind, listOf(p.id), 0, 0, false, error = "A session is already running")
        val run = RunTally()
        try {
            val s = _state.value
            val steps = Planner.plan(p, Ledger.liveSites(p, s.persona(p.id)), s.persona(p.id), rng)
            begin(kind, p.id, steps.size)
            log("${p.name}: session started (${kindLabel(kind)}, ${steps.size} steps)")
            val browser = factory(p)
            try {
                for ((i, step) in steps.withIndex()) {
                    if (cancelRequested) { run.cancelled = true; break }
                    _live.update { it.copy(step = i + 1) }
                    when (step) {
                        is Step.Visit -> visit(p, browser, step.url, null, tracked = true, run = run)
                        is Step.Search -> search(p, browser, step.query, run)
                    }
                    if (i < steps.lastIndex && !cancelRequested) pause(pacing.gapMinMs, pacing.gapMaxMs, "Taking a break")
                }
                if (cancelRequested) run.cancelled = true
                if (!run.cancelled && _state.value.settings.discoveryEnabled) discover(p, browser, run)
            } finally {
                runCatching { browser.close() }
            }
            update { Ledger.recordRun(it, p.id, run.pages, platform.now(), today()) }
            log("${p.name}: ${if (run.cancelled) "stopped" else "done"}, ${run.pages} pages, ${run.trackers} tracker contacts")
            onDone(run)
            return SessionSummary(kind, listOf(p.id), run.pages, run.trackers, run.cancelled, run.removed, run.discovered, trackerDomains = run.trackerDomains.toList())
        } catch (e: CancellationException) {
            update { Ledger.recordRun(it, p.id, run.pages, platform.now(), today()) }
            log("${p.name}: interrupted after ${run.pages} pages")
            throw e
        } catch (e: Throwable) {
            log("${p.name}: session failed: ${e.message ?: e::class.simpleName}")
            return SessionSummary(kind, listOf(p.id), run.pages, run.trackers, false, run.removed, error = e.message ?: "failed")
        } finally {
            end()
            runLock.unlock()
        }
    }

    /**
     * Scramble: two sites from every unlocked persona, shuffled into one run, each page in its
     * persona's own browser profile. Each persona touched costs one of the daily manual sessions.
     */
    suspend fun runScramble(factory: BrowserFactory): SessionSummary {
        scrambleBlocker()?.let { return SessionSummary(RunKind.SCRAMBLE, emptyList(), 0, 0, false, error = it) }
        if (!runLock.tryLock()) return SessionSummary(RunKind.SCRAMBLE, emptyList(), 0, 0, false, error = "A session is already running")
        val run = RunTally()
        val touched = LinkedHashMap<String, Int>() // persona id -> pages
        var browser: NoiseBrowser? = null
        var browserFor: String? = null
        try {
            val s = _state.value
            val queue = Planner.eligible(catalog, s).flatMap { p ->
                Ledger.liveSites(p, s.persona(p.id)).shuffled(rng).take(2).map { p to it }
            }.shuffled(rng)
            begin(RunKind.SCRAMBLE, null, queue.size)
            log("Scramble: ${queue.size} pages from ${queue.map { it.first.id }.distinct().size} personas")
            for ((i, entry) in queue.withIndex()) {
                val (p, url) = entry
                if (cancelRequested) { run.cancelled = true; break }
                if (p.id !in touched) {
                    if (Ledger.manualRemaining(_state.value, today()) <= 0) {
                        log("Scramble: daily session limit reached, stopping")
                        break
                    }
                    update { Ledger.chargeManual(it, today()) }
                    touched[p.id] = 0
                }
                if (browserFor != p.id) {
                    browser?.let { runCatching { it.close() } }
                    browser = factory(p)
                    browserFor = p.id
                }
                _live.update { it.copy(step = i + 1, personaId = p.id) }
                val before = run.pages
                visit(p, browser!!, url, null, tracked = true, run = run)
                touched[p.id] = touched.getValue(p.id) + (run.pages - before)
                if (i < queue.lastIndex && !cancelRequested) pause(pacing.gapMinMs, pacing.gapMaxMs, "Switching persona")
            }
            if (cancelRequested) run.cancelled = true
            for ((id, pages) in touched) update { Ledger.recordRun(it, id, pages, platform.now(), today()) }
            log("Scramble: ${if (run.cancelled) "stopped" else "done"}, ${run.pages} pages across ${touched.size} personas")
            return SessionSummary(RunKind.SCRAMBLE, touched.keys.toList(), run.pages, run.trackers, run.cancelled, run.removed)
        } finally {
            browser?.let { runCatching { it.close() } }
            end()
            runLock.unlock()
        }
    }

    // ---- steps ---------------------------------------------------------------------------------

    internal class RunTally {
        var pages = 0
        var trackers = 0
        var cancelled = false
        val removed = ArrayList<String>()
        var discovered: String? = null
        /** Hosts that showed a bot check, and hosts that answered HTTP 429 (linked-account pause triggers). */
        val challengedHosts = ArrayList<String>()
        val rateLimitedHosts = ArrayList<String>()
        /** Tracker domains that a page tried but never reached (network-blocked). */
        val unreachableTrackers = LinkedHashSet<String>()
        val trackerDomains = LinkedHashSet<String>()
        val pageHosts = LinkedHashSet<String>()
    }

    /**
     * Opens [url], reads it, scrolls and dwells, then follows up to [Pacing.maxHops] safe same-site
     * links. [tracked] visits are the persona's own sites and count towards URL health.
     */
    internal suspend fun visit(p: Persona, browser: NoiseBrowser, url: String, referrer: String?, tracked: Boolean, run: RunTally): Boolean {
        browser.takeRequests()
        activity(url, "Opening ${Urls.bareHost(url) ?: url}")
        val r = browser.load(url, referrer)
        if (!r.ok) {
            if (r.error == "HTTP 429") Urls.parse(url)?.host?.let { run.rateLimitedHosts.add(it) }
            if (tracked) strike(p, url, r.error ?: "did not load", run) else log("${p.name}: ${Urls.bareHost(url)} did not load (${r.error})")
            return false
        }
        if (isChallenged(browser)) {
            Urls.parse(r.url)?.host?.let { run.challengedHosts.add(it) }
            if (tracked) strike(p, url, "bot check", run) else log("${p.name}: bot check at ${Urls.bareHost(url)}, skipped")
            return false
        }
        Urls.parse(r.url)?.host?.let { run.pageHosts.add(it) }
        if (tracked) update { Ledger.recordSiteSuccess(it, p.id, url) }
        dwell(browser)
        countPage(p, browser, run)
        var current = r.url
        for (hop in 1..pacing.maxHops) {
            if (cancelRequested) break
            val links = readLinks(browser).filter { (href, rel) -> LinkRules.isSafeInternalLink(current, href, rel) }.map { it.first }.distinct()
            if (links.isEmpty()) break
            val next = links[rng.nextInt(links.size)]
            activity(next, "Following a link on ${Urls.bareHost(current)}")
            val hr = browser.load(next, current)
            if (!hr.ok) {
                if (hr.error == "HTTP 429") Urls.parse(next)?.host?.let { run.rateLimitedHosts.add(it) }
                browser.takeRequests(); break
            }
            if (isChallenged(browser)) { Urls.parse(hr.url)?.host?.let { run.challengedHosts.add(it) }; browser.takeRequests(); break }
            dwell(browser)
            countPage(p, browser, run)
            current = hr.url
        }
        return true
    }

    private suspend fun search(p: Persona, browser: NoiseBrowser, query: String, run: RunTally) {
        val engine = _state.value.settings.searchEngine
        browser.takeRequests()
        activity(engine.searchUrl(query), "Searching ${engine.label}: \"$query\"")
        val serp = engine.searchUrl(query)
        val r = browser.load(serp)
        if (!r.ok) { log("${p.name}: ${engine.label} search did not load (${r.error})"); return }
        if (isChallenged(browser)) { log("${p.name}: ${engine.label} showed a bot check, search skipped"); return }
        pause(pacing.scrollEveryMinMs, pacing.scrollEveryMaxMs, "Reading results")
        countPage(p, browser, run)
        val results = SearchResults.organic(readHits(browser, engine), trackers, 4)
        if (results.isEmpty()) { log("${p.name}: no usable results for \"$query\""); return }
        // Mostly the first result or two, like a person would.
        val pick = results[minOf(results.lastIndex, (rng.nextDouble() * rng.nextDouble() * results.size).toInt())]
        visit(p, browser, pick, r.url, tracked = false, run = run)
    }

    /** Opt-in: search "<site> alternatives" and add one result no persona uses yet. */
    private suspend fun discover(p: Persona, browser: NoiseBrowser, run: RunTally) {
        val live = liveSites(p.id)
        if (live.isEmpty()) return
        try {
            val seed = Urls.bareHost(live[rng.nextInt(live.size)]) ?: return
            val engine = _state.value.settings.searchEngine
            activity(null, "Looking for a site like $seed")
            val r = browser.load(engine.searchUrl("$seed alternatives"))
            if (!r.ok || isChallenged(browser)) return
            browser.takeRequests()
            val known = catalog.personas.flatMap { Ledger.liveSites(it, _state.value.persona(it.id)) }
                .mapNotNull { Urls.parse(it)?.host?.let(Urls::siteOf) }.toSet()
            val found = SearchResults.pickNewSite(readHits(browser, engine), trackers, known, rng)
            if (found == null) { log("${p.name}: discovery found nothing new"); return }
            val err = addSite(p.id, found)
            if (err == null) run.discovered = found
        } catch (e: CancellationException) {
            throw e
        } catch (e: Throwable) {
            log("${p.name}: discovery failed: ${e.message}")
        }
    }

    private fun strike(p: Persona, url: String, why: String, run: RunTally) {
        val (next, removed) = Ledger.recordSiteFailure(_state.value, p.id, url)
        update { next }
        val host = Urls.bareHost(url) ?: url
        if (removed) {
            run.removed.add(url)
            log("${p.name}: $host failed ${Ledger.STRIKES_TO_REMOVE} times in a row ($why) and was taken out of rotation")
        } else {
            log("${p.name}: $host failed ($why)")
        }
    }

    internal fun countPage(p: Persona, browser: NoiseBrowser, run: RunTally) {
        // Only trackers that a request actually reached are credited; a tracker whose every
        // request failed to connect on this page is counted as unreachable instead.
        val reach = browser.takeReach()
        val hits = reach.reached.mapNotNull { trackers.classify(it) }.distinctBy { it.domain }
        val reachedDomains = hits.map { it.domain }.toSet()
        val missed = reach.unreachable.mapNotNull { trackers.classify(it)?.domain }.toSet() - reachedDomains
        update {
            Ledger.recordPage(it, p.id, hits, today()).copy(reach = it.reach.add(reachedDomains + missed, missed, platformNow()))
        }
        run.unreachableTrackers.addAll(missed)
        run.pages++
        run.trackers += hits.size
        hits.forEach { run.trackerDomains.add(it.domain) }
        _live.update { it.copy(pages = run.pages, trackers = run.trackers) }
    }

    internal suspend fun isChallenged(browser: NoiseBrowser): Boolean {
        val info = browser.call("info")?.let { runCatching { json.parseToJsonElement(it).jsonObject }.getOrNull() }
        val title = info?.get("title")?.jsonPrimitive?.content
        val text = info?.get("text")?.jsonPrimitive?.content
        return Challenge.isChallenge(title, text)
    }

    private suspend fun readLinks(browser: NoiseBrowser): List<Pair<String, String>> {
        val arr = browser.call("links")?.let { runCatching { json.parseToJsonElement(it) as? JsonArray }.getOrNull() } ?: return emptyList()
        return arr.mapNotNull { el ->
            val o = el as? JsonObject ?: return@mapNotNull null
            val href = o["href"]?.jsonPrimitive?.content ?: return@mapNotNull null
            href to (o["rel"]?.jsonPrimitive?.content ?: "")
        }
    }

    private suspend fun readHits(browser: NoiseBrowser, engine: SearchEngine): List<SearchHit> {
        val arr = browser.call("searchHits", engine.name)
            ?.let { runCatching { json.parseToJsonElement(it) as? JsonArray }.getOrNull() } ?: return emptyList()
        return arr.mapNotNull { el ->
            val o = el as? JsonObject ?: return@mapNotNull null
            val href = o["href"]?.jsonPrimitive?.content ?: return@mapNotNull null
            SearchHit(href, o["ad"]?.jsonPrimitive?.booleanOrNull ?: false)
        }
    }

    /** Reads for a while, scrolling now and then (mostly down, sometimes back up). */
    internal suspend fun dwell(browser: NoiseBrowser) {
        var left = between(pacing.dwellMinMs, pacing.dwellMaxMs)
        var first = true
        do {
            if (cancelRequested) return
            val wait = minOf(left, between(pacing.scrollEveryMinMs, pacing.scrollEveryMaxMs))
            delay(wait)
            left -= wait
            // The first scroll on a page always goes down (a reader starts at the top).
            val fraction = if (!first && rng.nextDouble() < 0.15) -0.3 else 0.3 + rng.nextDouble() * 0.6
            first = false
            browser.call("scroll", fraction.toString().take(5))
        } while (left > 0)
    }

    internal suspend fun pause(minMs: Long, maxMs: Long, what: String) {
        var left = between(minMs, maxMs)
        if (left <= 0) return
        _live.update { it.copy(activity = what) }
        while (left > 0 && !cancelRequested) {
            val d = minOf(left, 1_000L)
            delay(d)
            left -= d
        }
    }

    private fun between(min: Long, max: Long): Long = if (max <= min) min else min + (rng.nextDouble() * (max - min)).toLong()

    internal fun activity(url: String?, text: String) =
        _live.update { if (it.stopping) it.copy(currentUrl = url ?: it.currentUrl) else it.copy(currentUrl = url ?: it.currentUrl, activity = text) }

    internal fun setLive(f: (LiveStatus) -> LiveStatus) = _live.update(f)
    internal fun platformNow(): Long = platform.now()

    internal fun begin(kind: RunKind, personaId: String?, steps: Int) {
        cancelRequested = false
        _live.value = LiveStatus(true, kind, personaId, 0, steps, startedAt = platform.now(), activity = "Starting")
    }

    internal fun end() {
        cancelRequested = false
        _live.value = LiveStatus()
    }

    private fun kindLabel(k: RunKind) = when (k) {
        RunKind.MANUAL -> "manual"
        RunKind.BACKGROUND -> "scheduled"
        RunKind.SCRAMBLE -> "scramble"
        RunKind.PRICE_CHECK -> "price check"
        RunKind.LINKED -> "linked accounts"
        RunKind.PROBE -> "validation"
    }
}
