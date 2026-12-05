package app.chaff.engine

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json

@Serializable
enum class Intensity(val runsPerDay: Int) { LOW(2), MEDIUM(5), HIGH(10) }

@Serializable
enum class PersonaWeight(val value: Double) { OFF(0.0), LOW(1.0), NORMAL(2.0), HIGH(4.0) }

@Serializable
enum class SearchEngine(val label: String) {
    DUCKDUCKGO("DuckDuckGo"), BING("Bing");

    fun searchUrl(query: String): String = when (this) {
        DUCKDUCKGO -> "https://html.duckduckgo.com/html/?q=" + Urls.encode(query)
        BING -> "https://www.bing.com/search?q=" + Urls.encode(query)
    }
}

@Serializable
data class Settings(
    val backgroundEnabled: Boolean = false,
    val intensity: Intensity = Intensity.MEDIUM,
    val activeHoursEnabled: Boolean = false,
    val activeStartHour: Int = 8,
    val activeEndHour: Int = 22,
    val wifiOnly: Boolean = true,
    val chargingOnly: Boolean = false,
    val onlyWhenIdle: Boolean = false,
    val searchEngine: SearchEngine = SearchEngine.DUCKDUCKGO,
    /** Off by default: lets a persona add one new site per session found by a DuckDuckGo search. */
    val discoveryEnabled: Boolean = false,
    val startOnBoot: Boolean = false,
    /** The user's per-persona choice. A persona with no entry is on only if the catalogue marks it defaultOn. */
    val personaWeights: Map<String, PersonaWeight> = emptyMap(),
    /** Validation level 3: seed and probe twice a day. Off by default. */
    val probeEnabled: Boolean = false,
) {
    /** The user's choice, else the default: Normal for defaultOn personas, Off for the rest. Sensitive personas are never on by default. */
    fun weightOf(p: Persona): PersonaWeight =
        personaWeights[p.id] ?: if (p.defaultOn && !p.sensitive) PersonaWeight.NORMAL else PersonaWeight.OFF

    /** On means any weight but Off. */
    fun isOn(p: Persona): Boolean = weightOf(p) != PersonaWeight.OFF
}

@Serializable
data class PersonaData(
    val added: List<String> = emptyList(),
    val removed: List<String> = emptyList(),
    val failures: Map<String, Int> = emptyMap(),
    val removedSinceAdd: Int = 0,
    val runs: Int = 0,
    val pages: Int = 0,
    val trackers: Int = 0,
    val lastRunAt: Long = 0,
)

@Serializable
data class DayCount(val day: String = "", val count: Int = 0) {
    fun on(today: String): DayCount = if (day == today) this else DayCount(today, 0)
}

@Serializable
data class DayStats(val day: String = "", val sessions: Int = 0, val pages: Int = 0, val trackers: Int = 0) {
    fun on(today: String): DayStats = if (day == today) this else DayStats(today)
}

@Serializable
data class Stats(
    val sessions: Int = 0,
    val pages: Int = 0,
    val trackers: Int = 0,
    val today: DayStats = DayStats(),
    /** Local dates (YYYY-MM-DD) on which at least one page was visited. */
    val activityDates: List<String> = emptyList(),
    /** Tracker domain -> number of pages on which it was contacted. */
    val trackerDomains: Map<String, Int> = emptyMap(),
    val trackerCategories: Map<String, Int> = emptyMap(),
    /** Price checks (profile comparisons) completed. */
    val priceChecks: Int = 0,
)

/**
 * How much of the tracker traffic actually reaches trackers from this device and network. A page
 * "tries" a tracker when it requests it; the tracker is "unreachable" on that page when every
 * request to it failed to connect (typically a DNS ad blocker answering 0.0.0.0).
 */
@Serializable
data class TrackerReach(
    val tried: Int = 0,
    val unreachable: Int = 0,
    /** Unreachable tracker domains with counts (top 30 kept). */
    val blocked: Map<String, Int> = emptyMap(),
    val since: Long = 0,
) {
    val unreachableShare: Double get() = if (tried == 0) 0.0 else unreachable.toDouble() / tried

    fun add(tried: Collection<String>, unreachable: Collection<String>, now: Long): TrackerReach {
        val b = blocked.toMutableMap()
        unreachable.forEach { b[it] = (b[it] ?: 0) + 1 }
        val top = b.entries.sortedByDescending { it.value }.take(30).associate { it.key to it.value }
        return TrackerReach(this.tried + tried.size, this.unreachable + unreachable.size, top, if (since == 0L) now else since)
    }

    /** Plain-language status, or null before anything was measured. */
    fun summary(): String? {
        if (tried < 10) return null
        val pct = (unreachableShare * 100).toInt()
        return when {
            pct >= 50 -> "Your network blocks most trackers: $pct% of tracker contacts never connected (likely a DNS ad blocker or filter). Chaff can only add noise for trackers that get through, so its tracker counts here are low; your network is already protecting you."
            pct >= 10 -> "Some trackers are blocked on this network: $pct% of tracker contacts never connected. Only trackers that connect are counted."
            else -> "Trackers are reachable from this network ($pct% of tracker contacts failed to connect)."
        }
    }
}

@Serializable
data class LogEntry(val at: Long, val text: String)

@Serializable
data class ChaffState(
    /** Saved-state format; older files are upgraded by [Migration] when loaded. */
    val version: Int = Migration.CURRENT,
    val settings: Settings = Settings(),
    val personas: Map<String, PersonaData> = emptyMap(),
    val stats: Stats = Stats(),
    val manualToday: DayCount = DayCount(),
    val backgroundToday: DayCount = DayCount(),
    val log: List<LogEntry> = emptyList(),
    val nextSessionAt: Long = 0,
    /** Recent price checks, newest last (at most 100). */
    val priceChecks: List<PriceCheckRecord> = emptyList(),
    /** Domains a price check flagged, with the first reason. */
    val flaggedDomains: Map<String, String> = emptyMap(),
    val linked: LinkedState = LinkedState(),
    val probe: ProbeState = ProbeState(),
    val reach: TrackerReach = TrackerReach(),
) {
    /** When the last anonymous session ended (approximately: the latest persona run). */
    val lastAnonymousRunAt: Long get() = personas.values.maxOfOrNull { it.lastRunAt } ?: 0
    fun persona(id: String): PersonaData = personas[id] ?: PersonaData()

    fun withPersona(id: String, f: (PersonaData) -> PersonaData): ChaffState =
        copy(personas = personas + (id to f(persona(id))))

    fun toJson(): String = json.encodeToString(serializer(), this)

    companion object {
        private val json = Json { ignoreUnknownKeys = true; encodeDefaults = true; prettyPrint = false }

        /** Tolerates a missing or corrupt file by starting fresh; upgrades older formats. */
        fun fromJson(text: String?): ChaffState =
            if (text.isNullOrBlank()) ChaffState()
            else runCatching { Migration.upgrade(json.decodeFromString(serializer(), text)) }.getOrElse { ChaffState() }
    }
}
