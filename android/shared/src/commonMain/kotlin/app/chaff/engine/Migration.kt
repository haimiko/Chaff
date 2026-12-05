package app.chaff.engine

/**
 * Upgrades saved state from older app versions so nobody's choices or counts are lost.
 *
 * Version 1 had points and persona unlocks, and its own persona ids. Version 2 uses the shared
 * persona catalogue: some ids were merged with the desktop app's, every persona has an on/off
 * switch, and only the catalogue's defaultOn personas are on after a fresh install. Points were
 * never stored (they were computed), so there is nothing to delete; old files with stray point
 * or rank fields still load because unknown fields are ignored.
 */
object Migration {
    const val CURRENT = 2

    /** Version 1 persona id -> shared catalogue id. */
    val RENAMED: Map<String, String> = mapOf(
        "home-baker" to "sourdough-baker",
        "homeowner" to "suburban-homeowner",
        "chess-climber" to "chess-regular",
        "expecting" to "parent-to-be",
        "crypto" to "day-trader",
        "plant-collector" to "plant-parent",
        "synth-tinkerer" to "synth-collector",
    )

    /**
     * Version 1's non-sensitive personas and the points each needed. A version 1 persona with no
     * explicit weight ran at Normal once unlocked, so it stays on; one still locked had never run
     * and now follows the catalogue default. Sensitive personas were off unless chosen, as now.
     */
    private val V1_UNLOCK_POINTS: Map<String, Int> = mapOf(
        "birder" to 0, "home-baker" to 0, "stargazer" to 0, "chess-climber" to 0, "homeowner" to 0,
        "fly-fisher" to 300, "beekeeper" to 600, "synth-tinkerer" to 1000, "plant-collector" to 1500,
        "ham-radio" to 2200, "quilter" to 3000, "bike-tourer" to 4000, "woodworker" to 5000,
    )

    /** Version 1's point formula, used only to tell which personas were unlocked. */
    private fun v1Points(s: ChaffState): Int =
        s.stats.pages * 10 + s.stats.trackers + s.stats.priceChecks * 10 + s.flaggedDomains.size * 250

    fun newId(id: String): String = RENAMED[id] ?: id

    fun upgrade(s: ChaffState): ChaffState = if (s.version >= CURRENT) s else fromV1(s)

    private fun fromV1(s: ChaffState): ChaffState {
        val points = v1Points(s)
        val weights = s.settings.personaWeights.mapKeys { newId(it.key) }.toMutableMap()
        for ((old, need) in V1_UNLOCK_POINTS) {
            val id = newId(old)
            if (points >= need && id !in weights) weights[id] = PersonaWeight.NORMAL
        }
        return s.copy(
            version = CURRENT,
            settings = s.settings.copy(personaWeights = weights),
            personas = s.personas.mapKeys { newId(it.key) },
            priceChecks = s.priceChecks.map { it.copy(personaId = newId(it.personaId)) },
            probe = s.probe.copy(seededPersonas = s.probe.seededPersonas.map(::newId).distinct()),
            linked = s.linked.copy(log = s.linked.log.map { it.copy(personaId = newId(it.personaId)) }),
        )
    }
}
