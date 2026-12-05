package app.chaff.engine

import kotlin.random.Random

sealed class Step {
    /** Open one of the persona's sites directly (as if from a bookmark). */
    data class Visit(val url: String) : Step()

    /** Type a persona query into the search engine, then open one organic result. */
    data class Search(val query: String) : Step()
}

/** Timing of a session. [Pacing.HUMAN] for real runs; tests use [Pacing.INSTANT]. */
data class Pacing(
    val dwellMinMs: Long = 4_000,
    val dwellMaxMs: Long = 12_000,
    val gapMinMs: Long = 10_000,
    val gapMaxMs: Long = 30_000,
    val scrollEveryMinMs: Long = 1_200,
    val scrollEveryMaxMs: Long = 3_200,
    val maxHops: Int = 2,
    /** Price check: how long to keep looking for prices, how often, and the pause between the two profiles. */
    val pricePollForMs: Long = 15_000,
    val pricePollEveryMs: Long = 1_500,
    val priceSideGapMs: Long = 3_000,
) {
    companion object {
        val HUMAN = Pacing()
        val INSTANT = Pacing(0, 0, 0, 0, 0, 0, pricePollForMs = 0, pricePollEveryMs = 0, priceSideGapMs = 0)
    }
}

object Planner {
    const val MIN_STEPS = 5
    const val MAX_STEPS = 8

    /** Personas the user has switched on (any weight but Off). */
    fun eligible(catalog: Catalog, s: ChaffState): List<Persona> = catalog.personas.filter { s.settings.isOn(it) }

    /**
     * Weighted random persona: the user's per-persona weight, nudged towards personas that have
     * run less (so the profile stays mixed rather than dominated by one interest).
     */
    fun pickPersona(catalog: Catalog, s: ChaffState, rng: Random): Persona? {
        val list = eligible(catalog, s)
        if (list.isEmpty()) return null
        val maxRuns = list.maxOf { s.persona(it.id).runs }
        return Weighted.pick(list, { p ->
            val base = s.settings.weightOf(p).value
            val behind = (maxRuns - s.persona(p.id).runs).coerceIn(0, 5)
            base * (1.0 + behind * 0.2)
        }, rng)
    }

    /**
     * 5 to 8 steps: mostly site visits, plus one or two searches when the persona has queries.
     * Sites that are close to removal (have strikes) are tried less often.
     */
    fun plan(persona: Persona, liveSites: List<String>, data: PersonaData, rng: Random): List<Step> {
        val total = MIN_STEPS + rng.nextInt(MAX_STEPS - MIN_STEPS + 1)
        val searches = when {
            persona.searches.isEmpty() -> 0
            liveSites.isEmpty() -> minOf(total, persona.searches.size)
            else -> 1 + rng.nextInt(2)
        }
        val visits = minOf(total - searches, liveSites.size)
        val sites = Weighted.shuffle(liveSites, { 1.0 / (1 + (data.failures[it] ?: 0)) }, rng).take(visits)
        val queries = persona.searches.shuffled(rng).take(searches)
        return (sites.map { Step.Visit(it) } + queries.map { Step.Search(it) }).shuffled(rng)
    }
}

/** Device conditions the platform reports when the scheduler asks whether it may run now. */
data class Conditions(
    val localHour: Int,
    val onWifi: Boolean,
    val charging: Boolean,
    val idle: Boolean,
    val online: Boolean = true,
)

object Scheduler {
    /** Why a background session may not start now, or null when it may. With [catalog], also needs a persona switched on. */
    fun blockedReason(s: ChaffState, c: Conditions, catalog: Catalog? = null): String? {
        val st = s.settings
        return when {
            !st.backgroundEnabled -> "Background mode is off"
            catalog != null && Planner.eligible(catalog, s).isEmpty() -> NO_PERSONAS
            !c.online -> "Waiting for a connection"
            st.wifiOnly && !c.onWifi -> "Waiting for Wi-Fi"
            st.chargingOnly && !c.charging -> "Waiting for the charger"
            st.activeHoursEnabled && !inActiveHours(c.localHour, st.activeStartHour, st.activeEndHour) ->
                "Outside active hours (${st.activeStartHour}:00-${st.activeEndHour}:00)"
            st.onlyWhenIdle && !c.idle -> "Waiting until the phone is not in use"
            else -> null
        }
    }

    /** Active hours may wrap past midnight (e.g. 22 to 6). start == end means all day. */
    fun inActiveHours(hour: Int, start: Int, end: Int): Boolean = when {
        start == end -> true
        start < end -> hour in start until end
        else -> hour >= start || hour < end
    }

    private fun activeHoursPerDay(st: Settings): Int = when {
        !st.activeHoursEnabled || st.activeStartHour == st.activeEndHour -> 16 // assume a waking day
        st.activeStartHour < st.activeEndHour -> st.activeEndHour - st.activeStartHour
        else -> 24 - st.activeStartHour + st.activeEndHour
    }

    /** The typical gap between background sessions, in minutes: the active day divided by the intensity's pace. */
    fun typicalGapMinutes(st: Settings): Double = activeHoursPerDay(st) * 60.0 / st.intensity.pace

    /**
     * Random wait before the next background session: the typical gap with +/-50% jitter, never
     * under 5 minutes. This spacing is the only throttle; there is no daily ceiling.
     */
    fun nextDelayMs(st: Settings, rng: Random): Long {
        val minutes = (typicalGapMinutes(st) * (0.5 + rng.nextDouble())).coerceAtLeast(5.0)
        return (minutes * 60_000).toLong()
    }

    const val NO_PERSONAS = "No personas are switched on. Turn on at least one persona."

    /** How long to wait before re-checking when blocked (conditions such as Wi-Fi can change any time). */
    const val RECHECK_MS = 5 * 60_000L
}
