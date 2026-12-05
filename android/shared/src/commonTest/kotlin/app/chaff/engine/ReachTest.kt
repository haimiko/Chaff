package app.chaff.engine

import kotlin.random.Random
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull
import kotlin.test.assertTrue
import kotlinx.coroutines.test.runTest

/** Trackers are credited only when a request reached them; network-blocked ones are tallied apart. */
class ReachTest {
    private val trackers = TrackerList.parse(
        """{"categories":{"advertising":{"label":"Advertising","description":"ads"}},
           "domains":{"doubleclick.net":["Google","advertising"],"criteo.com":["Criteo","advertising"],"facebook.com/tr":["Meta","social"]}}""",
    )

    @Test fun takeReachSplitsDuplicatesOneForOne() {
        val b = FakeBrowser(mapOf("https://a.example/" to FakePage(
            requests = listOf("https://x.doubleclick.net/p", "https://x.doubleclick.net/p", "https://static.criteo.com/js"),
            failedRequests = listOf("https://x.doubleclick.net/p"),
        )))
        kotlinx.coroutines.test.runTest { b.load("https://a.example/", null) }
        val r = b.takeReach()
        assertEquals(listOf("https://x.doubleclick.net/p"), r.unreachable)
        assertEquals(listOf("https://a.example/", "https://x.doubleclick.net/p", "https://static.criteo.com/js"), r.reached)
        assertEquals(Reach(emptyList(), emptyList()), b.takeReach())
    }

    @Test fun blockedTrackersAreNotCreditedButTallied() = runTest {
        val persona = testPersona.copy(sites = listOf("https://a.example/"))
        val e = ChaffEngine(Catalog(listOf(persona)), trackers, MemoryPlatform(), Random(3), Pacing.INSTANT.copy(maxHops = 0))
        val page = FakePage(
            requests = listOf("https://stats.g.doubleclick.net/pixel", "https://static.criteo.com/js", "https://static.criteo.com/js2", "https://www.facebook.com/tr?id=1"),
            // doubleclick never connects; criteo fails once but its other request gets through.
            failedRequests = listOf("https://stats.g.doubleclick.net/pixel", "https://static.criteo.com/js"),
        )
        val r = e.runForValidation(persona.id) { FakeBrowser(emptyMap(), page) }
        assertNull(r.error)
        val s = e.state.value
        assertEquals(setOf("criteo.com", "facebook.com/tr"), r.trackerDomains.toSet())
        assertEquals(r.pages * 2, s.stats.trackers)
        assertEquals(r.pages * 3, s.reach.tried)
        assertEquals(r.pages, s.reach.unreachable)
        assertEquals(mapOf("doubleclick.net" to r.pages), s.reach.blocked)
        assertEquals(0, Ledger.resetStats(s).reach.tried)
    }

    @Test fun summaryWordsFollowTheShare() {
        assertNull(TrackerReach(tried = 5, unreachable = 5).summary())
        assertTrue(TrackerReach(tried = 100, unreachable = 80).summary()!!.startsWith("Your network blocks most trackers: 80%"))
        assertTrue(TrackerReach(tried = 100, unreachable = 20).summary()!!.startsWith("Some trackers are blocked"))
        assertTrue(TrackerReach(tried = 100, unreachable = 2).summary()!!.startsWith("Trackers are reachable"))
        val t = TrackerReach().add(listOf("a", "b"), listOf("b"), 50).add(listOf("b"), listOf("b"), 60)
        assertEquals(TrackerReach(3, 2, mapOf("b" to 2), 50), t)
    }
}
