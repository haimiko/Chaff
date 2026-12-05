package app.chaff.engine

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

/** Settings persistence and defaults. */
class StateTest {
    @Test fun everythingRoundTripsThroughJson() {
        val s = ChaffState(
            settings = Settings(
                backgroundEnabled = true, intensity = Intensity.HIGH, activeHoursEnabled = true, activeStartHour = 9, activeEndHour = 21,
                wifiOnly = false, chargingOnly = true, onlyWhenIdle = true, searchEngine = SearchEngine.BING, discoveryEnabled = true,
                startOnBoot = true, personaWeights = mapOf("birder" to PersonaWeight.HIGH, "gut" to PersonaWeight.LOW), probeEnabled = true,
            ),
            personas = mapOf("birder" to PersonaData(added = listOf("https://x.example/"), failures = mapOf("https://y.example/" to 2), runs = 3)),
            nextSessionAt = 42,
            priceChecks = listOf(PriceCheckRecord(1, "https://s.example/", "birder", PriceSide(prices = listOf(1.0)), PriceSide(), listOf("price_gap"))),
            flaggedDomains = mapOf("s.example" to "price_gap"),
            linked = LinkedState().with(Provider.TIKTOK) { it.copy(consented = true, enabled = true, pausedReason = "x") },
            probe = ProbeState(startedAt = 5, cycles = listOf(ProbeCycle(6, listOf(AdSeen("a.example", "w"))))),
        )
        assertEquals(s, ChaffState.fromJson(s.toJson()))
    }

    @Test fun oldOrBrokenFilesLoad() {
        assertEquals(ChaffState(), ChaffState.fromJson(null))
        assertEquals(ChaffState(), ChaffState.fromJson("{not json"))
        // A file from before price checks, linked accounts and the probe existed.
        val old = ChaffState.fromJson("""{"version":1,"settings":{"backgroundEnabled":true},"nextSessionAt":7,"unknownField":3}""")
        assertTrue(old.settings.backgroundEnabled)
        assertEquals(7, old.nextSessionAt)
        assertEquals(LinkedState(), old.linked)
    }

    @Test fun onlyDefaultOnPersonasStartOnAndSensitiveNeverDo() {
        // Sensitive personas are never on by default, even if a catalogue marked one defaultOn.
        val sensitive = testPersona.copy(id = "gut", sensitive = true, defaultOn = true)
        val plain = testPersona.copy(id = "plain", defaultOn = false)
        assertEquals(PersonaWeight.OFF, Settings().weightOf(sensitive))
        assertEquals(PersonaWeight.NORMAL, Settings().weightOf(testPersona))
        assertEquals(PersonaWeight.OFF, Settings().weightOf(plain))
        assertTrue(Settings(personaWeights = mapOf("plain" to PersonaWeight.LOW)).isOn(plain))
        assertEquals(PersonaWeight.LOW, Settings(personaWeights = mapOf("gut" to PersonaWeight.LOW)).weightOf(sensitive))
        val catalog = Catalog(listOf(testPersona, sensitive, plain))
        assertEquals(listOf(testPersona), Planner.eligible(catalog, ChaffState()))
    }

    @Test fun fileWithOldDailyCapFieldsLoads() {
        // Saved before the daily caps were removed: per-day counters and today's stats are ignored.
        val s = ChaffState.fromJson(
            """{"version":2,"manualToday":{"day":"2026-12-04","count":10},"backgroundToday":{"day":"2026-12-04","count":5},
               "settings":{"backgroundEnabled":true,"intensity":"HIGH"},
               "stats":{"sessions":7,"pages":40,"trackers":90,"today":{"day":"2026-12-04","sessions":3,"pages":12,"trackers":20},"activityDates":["2026-12-04"]}}""",
        )
        assertTrue(s.settings.backgroundEnabled)
        assertEquals(Intensity.HIGH, s.settings.intensity)
        assertEquals(7, s.stats.sessions)
        assertEquals(40, s.stats.pages)
        assertEquals(90, s.stats.trackers)
        assertEquals(listOf("2026-12-04"), s.stats.activityDates)
        assertTrue("manualToday" !in s.toJson() && "backgroundToday" !in s.toJson())
    }

    @Test fun resetStatsClearsScansToo() {
        val s = ChaffState(flaggedDomains = mapOf("a" to "b"), stats = Stats(pages = 3, priceChecks = 2))
        val r = Ledger.resetStats(s)
        assertEquals(Stats(), r.stats)
        assertTrue(r.flaggedDomains.isEmpty())
    }
}
