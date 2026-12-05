package app.chaff.engine

import kotlin.random.Random
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertIs
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

internal val testPersona = Persona(
    id = "p1", name = "Tester", defaultOn = true,
    sites = (1..6).map { "https://site$it.example/" },
    searches = listOf("query one", "query two", "query three"),
)

class LedgerTest {
    @Test fun threeStrikesRemoveASite() {
        var s = ChaffState()
        val url = testPersona.sites[0]
        repeat(2) {
            val (n, removed) = Ledger.recordSiteFailure(s, "p1", url)
            assertFalse(removed); s = n
        }
        assertEquals(2, s.persona("p1").failures[url])
        val (n, removed) = Ledger.recordSiteFailure(s, "p1", url)
        assertTrue(removed)
        s = n
        assertFalse(url in Ledger.liveSites(testPersona, s.persona("p1")))
        assertEquals(1, s.persona("p1").removedSinceAdd)
        assertNull(s.persona("p1").failures[url])
    }

    @Test fun successClearsStrikes() {
        var s = Ledger.recordSiteFailure(ChaffState(), "p1", testPersona.sites[1]).first
        s = Ledger.recordSiteSuccess(s, "p1", testPersona.sites[1])
        assertTrue(s.persona("p1").failures.isEmpty())
    }

    @Test fun addSiteValidatesAndResetsCounter() {
        var s = ChaffState().withPersona("p1") { it.copy(removedSinceAdd = 2) }
        assertIs<Ledger.AddResult.Rejected>(Ledger.addSite(s, testPersona, "not a url"))
        assertIs<Ledger.AddResult.Rejected>(Ledger.addSite(s, testPersona, testPersona.sites[0]))
        val r = assertIs<Ledger.AddResult.Added>(Ledger.addSite(s, testPersona, "https://new.example/x"))
        s = r.state
        assertEquals(0, s.persona("p1").removedSinceAdd)
        assertEquals("https://new.example/x", Ledger.liveSites(testPersona, s.persona("p1")).last())
    }

    @Test fun addSiteEvictsOldestBeyondFifty() {
        var s = ChaffState()
        for (i in 1..50) s = (Ledger.addSite(s, testPersona, "https://add$i.example/") as Ledger.AddResult.Added).state
        val live = Ledger.liveSites(testPersona, s.persona("p1"))
        assertEquals(Ledger.MAX_SITES, live.size)
        // 6 shipped + 50 added = 56: the 6 shipped (oldest) were evicted first.
        assertTrue(testPersona.sites.none { it in live })
        assertEquals(testPersona.sites.toSet(), s.persona("p1").removed.toSet())
        val r = Ledger.addSite(s, testPersona, "https://add51.example/") as Ledger.AddResult.Added
        assertEquals(listOf("https://add1.example/"), r.evicted)
        assertFalse("https://add1.example/" in r.state.persona("p1").added)
    }

    @Test fun recordPageCountsDistinctTrackers() {
        val hits = listOf(TrackerHit("doubleclick.net", "Google", "advertising"), TrackerHit("doubleclick.net", "Google", "advertising"), TrackerHit("hotjar.com", "Hotjar", "session_replay"))
        var s = Ledger.recordPage(ChaffState(), "p1", hits, "2026-12-04")
        s = Ledger.recordPage(s, "p1", emptyList(), "2026-12-04")
        assertEquals(2, s.stats.pages)
        assertEquals(2, s.stats.trackers)
        assertEquals(1, s.stats.trackerDomains["doubleclick.net"])
        assertEquals(1, s.stats.trackerCategories["session_replay"])
        assertEquals(listOf("2026-12-04"), s.stats.activityDates)
        assertEquals(DayStats("2026-12-04", 0, 2, 2), s.stats.today)
        assertEquals(2, s.persona("p1").pages)
        // A new day resets today's numbers only.
        s = Ledger.recordPage(s, "p1", emptyList(), "2026-12-05")
        assertEquals(DayStats("2026-12-05", 0, 1, 0), s.stats.today)
        assertEquals(3, s.stats.pages)
    }

    @Test fun runsOnlyCountWithPages() {
        var s = Ledger.recordRun(ChaffState(), "p1", 0, 1, "2026-12-04")
        assertEquals(0, s.stats.sessions)
        s = Ledger.recordRun(s, "p1", 3, 5, "2026-12-04")
        assertEquals(1, s.stats.sessions)
        assertEquals(1, s.persona("p1").runs)
        assertEquals(5, s.persona("p1").lastRunAt)
    }

    @Test fun manualBudgetResetsDaily() {
        var s = ChaffState()
        repeat(10) { s = Ledger.chargeManual(s, "2026-12-04") }
        assertEquals(0, Ledger.manualRemaining(s, "2026-12-04"))
        assertEquals(10, Ledger.manualRemaining(s, "2026-12-05"))
    }

    @Test fun logIsBounded() {
        var s = ChaffState()
        repeat(Ledger.LOG_LIMIT + 20) { s = Ledger.log(s, it.toLong(), "line $it") }
        assertEquals(Ledger.LOG_LIMIT, s.log.size)
        assertEquals("line ${Ledger.LOG_LIMIT + 19}", s.log.last().text)
    }

    @Test fun stateRoundTripsAndToleratesGarbage() {
        val s = Ledger.recordPage(ChaffState(settings = Settings(intensity = Intensity.HIGH)), "p1", emptyList(), "2026-12-04")
        assertEquals(s, ChaffState.fromJson(s.toJson()))
        assertEquals(ChaffState(), ChaffState.fromJson("{not json"))
        assertEquals(ChaffState(), ChaffState.fromJson(null))
    }
}

class ProgressTest {
    @Test fun datesRoundTrip() {
        assertEquals(0L, Dates.toEpochDay("1970-01-01"))
        for (d in listOf("2024-02-29", "2026-12-04", "2000-03-01", "1999-12-31")) assertEquals(d, Dates.fromEpochDay(Dates.toEpochDay(d)!!))
        assertEquals("2025-01-01", Dates.fromEpochDay(Dates.toEpochDay("2024-12-31")!! + 1))
        assertNull(Dates.toEpochDay("2026-13-01"))
    }

    @Test fun streaks() {
        assertEquals(0, Progress.streak(emptyList(), "2026-12-04"))
        assertEquals(3, Progress.streak(listOf("2026-12-02", "2026-12-03", "2026-12-04"), "2026-12-04"))
        // Today not yet active: the streak through yesterday still counts.
        assertEquals(2, Progress.streak(listOf("2026-12-02", "2026-12-03"), "2026-12-04"))
        assertEquals(0, Progress.streak(listOf("2026-12-01"), "2026-12-04"))
        assertEquals(2, Progress.streak(listOf("2026-12-31", "2027-01-01"), "2027-01-01"))
    }

}

class PlannerTest {
    private val catalog = Catalog(listOf(testPersona, testPersona.copy(id = "dormant", defaultOn = false), testPersona.copy(id = "p3")))

    @Test fun planHasFiveToEightStepsWithSearches() {
        val rng = Random(11)
        repeat(200) {
            val steps = Planner.plan(testPersona, testPersona.sites, PersonaData(), rng)
            assertTrue(steps.size in 5..8, "size ${steps.size}")
            val searches = steps.count { it is Step.Search }
            assertTrue(searches in 1..2)
            assertEquals(steps.size, steps.distinct().size)
        }
    }

    @Test fun planWithNoSitesUsesSearches() {
        val steps = Planner.plan(testPersona, emptyList(), PersonaData(), Random(1))
        assertTrue(steps.isNotEmpty() && steps.all { it is Step.Search })
    }

    @Test fun pickUsesOnlyPersonasThatAreOn() {
        // "dormant" is not defaultOn, so it is off until the user turns it on.
        val s = ChaffState(settings = Settings(personaWeights = mapOf("p3" to PersonaWeight.OFF)))
        val rng = Random(5)
        repeat(100) { assertEquals("p1", Planner.pickPersona(catalog, s, rng)!!.id) }
        val none = ChaffState(settings = Settings(personaWeights = mapOf("p1" to PersonaWeight.OFF, "p3" to PersonaWeight.OFF)))
        assertNull(Planner.pickPersona(catalog, none, rng))
        assertTrue(Planner.eligible(catalog, none).isEmpty())
        // Any weight but Off counts as on.
        val dormantLow = none.copy(settings = none.settings.copy(personaWeights = none.settings.personaWeights + ("dormant" to PersonaWeight.LOW)))
        assertEquals("dormant", Planner.pickPersona(catalog, dormantLow, rng)!!.id)
    }

    @Test fun schedulerGates() {
        val ok = Conditions(localHour = 12, onWifi = true, charging = false, idle = false)
        val on = ChaffState(settings = Settings(backgroundEnabled = true))
        assertEquals("Background mode is off", Scheduler.blockedReason(ChaffState(), ok, "d"))
        assertNull(Scheduler.blockedReason(on, ok, "d", catalog))
        val allOff = on.copy(settings = on.settings.copy(personaWeights = mapOf("p1" to PersonaWeight.OFF, "p3" to PersonaWeight.OFF)))
        assertEquals(Scheduler.NO_PERSONAS, Scheduler.blockedReason(allOff, ok, "d", catalog))
        assertNull(Scheduler.blockedReason(on, ok, "d"))
        assertEquals("Waiting for Wi-Fi", Scheduler.blockedReason(on, ok.copy(onWifi = false), "d"))
        assertNull(Scheduler.blockedReason(on.copy(settings = on.settings.copy(wifiOnly = false)), ok.copy(onWifi = false), "d"))
        assertEquals("Waiting for the charger", Scheduler.blockedReason(on.copy(settings = on.settings.copy(chargingOnly = true)), ok, "d"))
        assertNotNull(Scheduler.blockedReason(on.copy(settings = on.settings.copy(onlyWhenIdle = true)), ok, "d"))
        val hours = on.copy(settings = on.settings.copy(activeHoursEnabled = true, activeStartHour = 9, activeEndHour = 17))
        assertNotNull(Scheduler.blockedReason(hours, ok.copy(localHour = 20), "d"))
        val full = on.copy(backgroundToday = DayCount("d", 5))
        assertEquals("Done for today (5 sessions)", Scheduler.blockedReason(full, ok, "d"))
        assertNull(Scheduler.blockedReason(full, ok, "next-day"))
    }

    @Test fun activeHoursWrap() {
        assertTrue(Scheduler.inActiveHours(23, 22, 6))
        assertTrue(Scheduler.inActiveHours(3, 22, 6))
        assertFalse(Scheduler.inActiveHours(12, 22, 6))
        assertTrue(Scheduler.inActiveHours(12, 7, 7))
        assertFalse(Scheduler.inActiveHours(17, 9, 17))
    }

    @Test fun delaysSpreadSessionsOverTheDay() {
        val rng = Random(9)
        val st = Settings(intensity = Intensity.MEDIUM) // 16h / 5 = 192 min, jitter 96..288
        repeat(200) {
            val m = Scheduler.nextDelayMs(st, rng) / 60_000.0
            assertTrue(m in 96.0..288.0, "$m")
        }
        val high = Settings(intensity = Intensity.HIGH, activeHoursEnabled = true, activeStartHour = 9, activeEndHour = 10)
        repeat(50) { assertTrue(Scheduler.nextDelayMs(high, rng) >= 5 * 60_000) }
    }
}
