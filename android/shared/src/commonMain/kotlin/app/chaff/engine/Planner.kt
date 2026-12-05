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

    /** Personas that may run: unlocked (when required) and not weighted Off. */
    fun eligible(catalog: Catalog, s: ChaffState, requireUnlocked: Boolean = true): List<Persona> {
        val pts = Progress.points(s)
        return catalog.personas.filter {
            s.settings.weightOf(it).value > 0 && (!requireUnlocked || Progress.isUnlocked(it, pts))
        }
    }

    /**
     * Weighted random persona: the user's per-persona weight, nudged towards personas that have
     * run less (so the profile stays mixed rather than dominated by one interest).
     */
    fun pickPersona(catalog: Catalog, s: ChaffState, rng: Random, requireUnlocked: Boolean = true): Persona? {
        val list = eligible(catalog, s, requireUnlocked)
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
    /** Why a background session may not start now, or null when it may. */
    fun blockedReason(s: ChaffState, c: Conditions, today: String): String? {
        val st = s.settings
        return when {
            !st.backgroundEnabled -> "Background mode is off"
            s.backgroundToday.on(today).count >= st.intensity.runsPerDay -> "Done for today (${st.intensity.runsPerDay} sessions)"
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

    /**
     * Random wait before the next background session: the active day spread over the day's
     * session budget, with +/-50% jitter, never under 5 minutes.
     */
    fun nextDelayMs(st: Settings, rng: Random): Long {
        val gapMin = activeHoursPerDay(st) * 60.0 / st.intensity.runsPerDay
        val minutes = (gapMin * (0.5 + rng.nextDouble())).coerceAtLeast(5.0)
        return (minutes * 60_000).toLong()
    }

    /** How long to wait before re-checking when blocked (conditions such as Wi-Fi can change any time). */
    const val RECHECK_MS = 5 * 60_000L
}
