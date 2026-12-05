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
    val personaWeights: Map<String, PersonaWeight> = emptyMap(),
    /** Validation level 3: seed and probe twice a day. Off by default. */
    val probeEnabled: Boolean = false,
) {
    /** The user's choice, else the default: Normal, or Off for sensitive personas. */
    fun weightOf(p: Persona): PersonaWeight = personaWeights[p.id] ?: if (p.sensitive) PersonaWeight.OFF else PersonaWeight.NORMAL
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

@Serializable
data class LogEntry(val at: Long, val text: String)

@Serializable
data class ChaffState(
    val version: Int = 1,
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
) {
    /** When the last anonymous session ended (approximately: the latest persona run). */
    val lastAnonymousRunAt: Long get() = personas.values.maxOfOrNull { it.lastRunAt } ?: 0
    fun persona(id: String): PersonaData = personas[id] ?: PersonaData()

    fun withPersona(id: String, f: (PersonaData) -> PersonaData): ChaffState =
        copy(personas = personas + (id to f(persona(id))))

    fun toJson(): String = json.encodeToString(serializer(), this)

    companion object {
        private val json = Json { ignoreUnknownKeys = true; encodeDefaults = true; prettyPrint = false }

        /** Tolerates a missing or corrupt file by starting fresh. */
        fun fromJson(text: String?): ChaffState =
            if (text.isNullOrBlank()) ChaffState()
            else runCatching { json.decodeFromString(serializer(), text) }.getOrElse { ChaffState() }
    }
}
