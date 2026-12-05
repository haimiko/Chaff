package app.chaff.engine

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue

/** Saved state from version 1 (points, unlocks, old persona ids) upgrades without losing choices. */
class MigrationTest {
    private fun p(id: String, defaultOn: Boolean = false, sensitive: Boolean = false) =
        Persona(id, id, sites = listOf("https://$id.example/"), defaultOn = defaultOn, sensitive = sensitive)

    // The shared catalogue's ids that matter here, with its defaults.
    private val catalog = Catalog(listOf(
        p("sourdough-baker", true), p("suburban-homeowner", true), p("chess-regular", true), p("plant-parent", true),
        p("fly-fisher", true), p("stargazer", true), p("birder"), p("beekeeper"), p("woodworker"), p("synth-collector"),
        p("parent-to-be", sensitive = true), p("day-trader", sensitive = true), p("gut-health", sensitive = true), p("van-lifer"),
    ))

    /** A version 1 file, with stray point and rank fields as an older build might have left. */
    private val v1 = """
        {"version":1,"points":4321,"rank":"Static",
         "settings":{"backgroundEnabled":true,"personaWeights":{"home-baker":"HIGH","birder":"OFF","expecting":"LOW","woodworker":"LOW"}},
         "personas":{"home-baker":{"runs":4,"pages":20,"trackers":90},"chess-climber":{"runs":1,"pages":5},"plant-collector":{"added":["https://x.example/"]}},
         "stats":{"sessions":5,"pages":120,"trackers":300,"points":4321,"rankTitle":"Static","activityDates":["2026-12-03","2026-12-04"]},
         "priceChecks":[{"at":1,"url":"https://s.example/","personaId":"synth-tinkerer","noise":{},"fresh":{}}],
         "probe":{"seededPersonas":["home-baker","fly-fisher"]},
         "linked":{"log":[{"at":2,"personaId":"crypto","providers":[],"domains":[],"pages":1}]}}
    """.trimIndent()

    @Test fun versionOneFileUpgrades() {
        val s = ChaffState.fromJson(v1)
        assertEquals(Migration.CURRENT, s.version)
        assertTrue(s.settings.backgroundEnabled)
        // Stats and per-persona data survive, under the new ids.
        assertEquals(120, s.stats.pages)
        assertEquals(300, s.stats.trackers)
        assertEquals(2, s.stats.activityDates.size)
        assertEquals(4, s.persona("sourdough-baker").runs)
        assertEquals(1, s.persona("chess-regular").runs)
        assertEquals(listOf("https://x.example/"), s.persona("plant-parent").added)
        assertFalse("home-baker" in s.personas)
        assertEquals("synth-collector", s.priceChecks.single().personaId)
        assertEquals(listOf("sourdough-baker", "fly-fisher"), s.probe.seededPersonas)
        assertEquals("day-trader", s.linked.log.single().personaId)

        val w = s.settings
        fun on(id: String) = w.isOn(catalog[id]!!)
        // Explicit choices are kept, under the new ids.
        assertEquals(PersonaWeight.HIGH, w.weightOf(catalog["sourdough-baker"]!!))
        assertFalse(on("birder"))
        assertEquals(PersonaWeight.LOW, w.weightOf(catalog["parent-to-be"]!!))
        assertEquals(PersonaWeight.LOW, w.weightOf(catalog["woodworker"]!!))
        // 120 pages, 300 trackers = 1500 version 1 points: personas unlocked by then ran at Normal and stay on.
        assertTrue(on("chess-regular") && on("suburban-homeowner") && on("stargazer"))
        assertTrue(on("beekeeper")) // unlocked at 600, not defaultOn: kept on
        assertTrue(on("plant-parent")) // unlocked at 1500
        assertTrue(on("synth-collector")) // unlocked at 1000
        // Woodworker was still locked (5000) but the user had chosen Low for it: the choice is kept.
        assertEquals(PersonaWeight.LOW, w.weightOf(catalog["woodworker"]!!))
        // Sensitive personas stay off unless the user chose them.
        assertFalse(on("day-trader"))
        assertFalse(on("gut-health"))
        // New to this install: off unless defaultOn.
        assertFalse(on("van-lifer"))
    }

    @Test fun lockedVersionOnePersonasFollowTheNewDefaults() {
        // 0 points: only version 1's free personas had run.
        val s = ChaffState.fromJson("""{"version":1,"settings":{}}""")
        val w = s.settings
        fun on(id: String) = w.isOn(catalog[id]!!)
        assertTrue(on("birder")) // free in version 1, not defaultOn now: stays on for this user
        assertTrue(on("sourdough-baker") && on("chess-regular"))
        assertTrue(on("fly-fisher")) // was locked; defaultOn now
        assertFalse(on("beekeeper") || on("woodworker") || on("synth-collector")) // were locked, not defaultOn
        assertFalse(on("parent-to-be") || on("day-trader") || on("gut-health"))
    }

    @Test fun freshAndCurrentStateAreNotMigrated() {
        val fresh = ChaffState.fromJson(null)
        assertEquals(Migration.CURRENT, fresh.version)
        assertTrue(fresh.settings.personaWeights.isEmpty())
        assertFalse(fresh.settings.isOn(catalog["birder"]!!))
        assertEquals(listOf("sourdough-baker", "suburban-homeowner", "chess-regular", "plant-parent", "fly-fisher", "stargazer"),
            Planner.eligible(catalog, fresh).map { it.id })
        // A current file is loaded as is; a second load does not re-run the migration.
        val once = ChaffState.fromJson(v1)
        assertEquals(once, ChaffState.fromJson(once.toJson()))
        val current = ChaffState.fromJson("""{"version":2,"settings":{"personaWeights":{"birder":"OFF"}}}""")
        assertEquals(mapOf("birder" to PersonaWeight.OFF), current.settings.personaWeights)
        assertNull(current.settings.personaWeights["home-baker"])
    }

    @Test fun everyRenamedIdExistsInTheCatalogue() {
        for (id in Migration.RENAMED.values) assertTrue(catalog[id] != null, id)
    }
}
