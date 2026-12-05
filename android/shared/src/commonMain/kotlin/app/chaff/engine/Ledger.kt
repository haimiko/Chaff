package app.chaff.engine

/**
 * Pure state transitions: URL health (three strikes), user-added sites, stats, the activity log
 * and daily counters. Everything returns a new [ChaffState]; the engine persists it.
 */
object Ledger {
    const val STRIKES_TO_REMOVE = 3
    const val MAX_SITES = 50
    const val MANUAL_SESSIONS_PER_DAY = 10
    const val LOG_LIMIT = 300
    const val REMOVED_BEFORE_ADD_PROMPT = 2

    /** The persona's effective site list: shipped sites minus removed ones, plus user/discovered additions. */
    fun liveSites(persona: Persona, data: PersonaData): List<String> {
        val removed = data.removed.toSet()
        val out = persona.sites.filter { it !in removed }.toMutableList()
        for (a in data.added) if (a !in out) out.add(a)
        return out
    }

    fun recordSiteSuccess(s: ChaffState, personaId: String, url: String): ChaffState {
        val d = s.persona(personaId)
        if (url !in d.failures) return s
        return s.withPersona(personaId) { it.copy(failures = it.failures - url) }
    }

    /** Adds a strike. Returns the new state and whether this strike removed the site from rotation. */
    fun recordSiteFailure(s: ChaffState, personaId: String, url: String): Pair<ChaffState, Boolean> {
        val d = s.persona(personaId)
        val n = (d.failures[url] ?: 0) + 1
        if (n < STRIKES_TO_REMOVE) return s.withPersona(personaId) { it.copy(failures = it.failures + (url to n)) } to false
        val next = s.withPersona(personaId) {
            val dropped = if (url in it.added) it.copy(added = it.added - url)
            else it.copy(removed = (it.removed + url).distinct())
            dropped.copy(failures = it.failures - url, removedSinceAdd = it.removedSinceAdd + 1)
        }
        return next to true
    }

    sealed class AddResult {
        data class Added(val state: ChaffState, val evicted: List<String>) : AddResult()
        data class Rejected(val reason: String) : AddResult()
    }

    /** Adds a site (by the user, or by discovery). Keeps at most [MAX_SITES], evicting the oldest first. */
    fun addSite(s: ChaffState, persona: Persona, rawUrl: String): AddResult {
        val parsed = Urls.parse(rawUrl.trim()) ?: return AddResult.Rejected("Enter a full http:// or https:// address.")
        val url = parsed.toString()
        val d = s.persona(persona.id)
        val live = liveSites(persona, d)
        if (url in live) return AddResult.Rejected("That site is already in this persona's list.")
        var added = d.added + url
        var removed = d.removed - url
        val list = (live + url).toMutableList()
        val evicted = ArrayList<String>()
        while (list.size > MAX_SITES) {
            val e = list.removeAt(0)
            evicted.add(e)
            if (e in added) added = added - e else removed = removed + e
        }
        val next = s.withPersona(persona.id) {
            it.copy(added = added, removed = removed.distinct(), removedSinceAdd = 0, failures = it.failures - url)
        }
        return AddResult.Added(next, evicted)
    }

    /** One page fed to trackers: [trackerDomains] are the distinct tracker domains it contacted. */
    fun recordPage(s: ChaffState, personaId: String, trackers: List<TrackerHit>, today: String): ChaffState {
        val distinct = trackers.distinctBy { it.domain }
        val st = s.stats
        val domains = st.trackerDomains.toMutableMap()
        val cats = st.trackerCategories.toMutableMap()
        for (t in distinct) {
            domains[t.domain] = (domains[t.domain] ?: 0) + 1
            cats[t.category] = (cats[t.category] ?: 0) + 1
        }
        val day = st.today.on(today)
        val stats = st.copy(
            pages = st.pages + 1,
            trackers = st.trackers + distinct.size,
            today = day.copy(pages = day.pages + 1, trackers = day.trackers + distinct.size),
            activityDates = if (today in st.activityDates) st.activityDates else (st.activityDates + today).takeLast(400),
            trackerDomains = domains,
            trackerCategories = cats,
        )
        return s.copy(stats = stats).withPersona(personaId) {
            it.copy(pages = it.pages + 1, trackers = it.trackers + distinct.size)
        }
    }

    /** Called once per persona per session. Only sessions that visited something count as a run. */
    fun recordRun(s: ChaffState, personaId: String, pagesVisited: Int, now: Long, today: String): ChaffState {
        if (pagesVisited <= 0) return s
        val day = s.stats.today.on(today)
        return s.copy(stats = s.stats.copy(sessions = s.stats.sessions + 1, today = day.copy(sessions = day.sessions + 1)))
            .withPersona(personaId) { it.copy(runs = it.runs + 1, lastRunAt = now) }
    }

    fun log(s: ChaffState, now: Long, text: String): ChaffState =
        s.copy(log = (s.log + LogEntry(now, text)).takeLast(LOG_LIMIT))

    fun manualRemaining(s: ChaffState, today: String): Int =
        (MANUAL_SESSIONS_PER_DAY - s.manualToday.on(today).count).coerceAtLeast(0)

    fun chargeManual(s: ChaffState, today: String): ChaffState {
        val d = s.manualToday.on(today)
        return s.copy(manualToday = d.copy(count = d.count + 1))
    }

    fun chargeBackground(s: ChaffState, today: String): ChaffState {
        val d = s.backgroundToday.on(today)
        return s.copy(backgroundToday = d.copy(count = d.count + 1))
    }

    fun resetStats(s: ChaffState): ChaffState = s.copy(
        stats = Stats(),
        personas = s.personas.mapValues { (_, d) -> d.copy(runs = 0, pages = 0, trackers = 0, lastRunAt = 0) },
        manualToday = DayCount(), backgroundToday = DayCount(), log = emptyList(),
        priceChecks = emptyList(), flaggedDomains = emptyMap(), reach = TrackerReach(),
    )
}

/** Points, ranks, persona unlocks and streaks. Chaff's own scheme; see README for the numbers. */
object Progress {
    const val POINTS_PER_PAGE = 10
    const val POINTS_PER_TRACKER = 1
    const val SCRAMBLE_UNLOCK = 3000

    data class Rank(val title: String, val threshold: Int)

    val ranks = listOf(
        Rank("Whisper", 0), Rank("Murmur", 500), Rank("Static", 2000),
        Rank("Crowd Noise", 6000), Rank("Smokescreen", 15000), Rank("Ghost in the Feed", 40000),
    )

    fun points(s: ChaffState): Int = s.stats.pages * POINTS_PER_PAGE + s.stats.trackers * POINTS_PER_TRACKER +
        s.stats.priceChecks * PriceCheck.POINTS_PER_CHECK + s.flaggedDomains.size * PriceCheck.POINTS_PER_FLAGGED_DOMAIN

    data class RankInfo(val current: Rank, val next: Rank?, val progressPercent: Int)

    fun rank(points: Int): RankInfo {
        val idx = ranks.indexOfLast { points >= it.threshold }.coerceAtLeast(0)
        val cur = ranks[idx]
        val next = ranks.getOrNull(idx + 1)
        val pct = if (next == null) 100 else (((points - cur.threshold) * 100.0) / (next.threshold - cur.threshold)).toInt().coerceIn(0, 100)
        return RankInfo(cur, next, pct)
    }

    fun isUnlocked(p: Persona, points: Int): Boolean = points >= p.unlockPoints

    /**
     * Consecutive days with activity ending today, or ending yesterday when today has none yet.
     * Dates are local calendar dates (YYYY-MM-DD) throughout.
     */
    fun streak(activityDates: Collection<String>, today: String): Int {
        val set = activityDates.mapNotNull { Dates.toEpochDay(it) }.toSet()
        var cursor = Dates.toEpochDay(today) ?: return 0
        if (cursor !in set) cursor -= 1
        var n = 0
        while (cursor in set) { n++; cursor -= 1 }
        return n
    }
}

/** Civil-date arithmetic without platform date libraries (proleptic Gregorian). */
object Dates {
    fun toEpochDay(date: String): Long? {
        val p = date.split('-')
        if (p.size != 3) return null
        val y0 = p[0].toLongOrNull() ?: return null
        val m = p[1].toLongOrNull() ?: return null
        val d = p[2].toLongOrNull() ?: return null
        if (m !in 1..12 || d !in 1..31) return null
        val y = if (m <= 2) y0 - 1 else y0
        val era = (if (y >= 0) y else y - 399) / 400
        val yoe = y - era * 400
        val doy = (153 * (if (m > 2) m - 3 else m + 9) + 2) / 5 + d - 1
        val doe = yoe * 365 + yoe / 4 - yoe / 100 + doy
        return era * 146097 + doe - 719468
    }

    fun fromEpochDay(day: Long): String {
        val z = day + 719468
        val era = (if (z >= 0) z else z - 146096) / 146097
        val doe = z - era * 146097
        val yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365
        val doy = doe - (365 * yoe + yoe / 4 - yoe / 100)
        val mp = (5 * doy + 2) / 153
        val d = doy - (153 * mp + 2) / 5 + 1
        val m = if (mp < 10) mp + 3 else mp - 9
        val y = yoe + era * 400 + (if (m <= 2) 1 else 0)
        return "${y.toString().padStart(4, '0')}-${m.toString().padStart(2, '0')}-${d.toString().padStart(2, '0')}"
    }
}
