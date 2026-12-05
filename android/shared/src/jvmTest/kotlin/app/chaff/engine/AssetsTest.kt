package app.chaff.engine

import java.io.File
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

/** Checks the shipped data files (shared with iOS) parse and are usable by the engine. */
class AssetsTest {
    private fun asset(name: String) = File("assets/$name").readText()

    @Test fun personasAreWellFormed() {
        val c = Catalog.parse(asset("personas.json"))
        assertEquals(16, c.personas.size)
        // Sensitive themes ship, but off by default and labelled.
        assertEquals(setOf("gut-health", "expecting", "crypto"), c.personas.filter { it.sensitive }.map { it.id }.toSet())
        assertTrue(c.personas.filter { it.sensitive }.all { Settings().weightOf(it) == PersonaWeight.OFF })
        assertTrue(c.personas.none { "oaks" in it.id || "hoa" in it.id }, "no real-town persona")
        assertEquals(c.personas.size, c.personas.map { it.id }.toSet().size)
        assertTrue(c.personas.count { it.unlockPoints == 0 } >= 3, "a new user must have personas to run")
        val allSites = c.personas.flatMap { it.sites }
        assertEquals(allSites.size, allSites.toSet().size, "a site belongs to one persona only")
        val bySite = c.personas.flatMap { p -> p.sites.map { Urls.siteOf(Urls.parse(it)!!.host) to p.id } }
        assertEquals(bySite.size, bySite.map { it.first }.toSet().size, "no two personas share a registrable site")
        val trackers = TrackerList.parse(asset("trackers.json"))
        for (p in c.personas) {
            assertTrue(p.sites.size >= 8, p.id)
            assertTrue(p.searches.size >= 6, p.id)
            assertTrue(p.name.isNotBlank() && p.emoji.isNotBlank() && p.blurb.isNotBlank(), p.id)
            for (s in p.sites) {
                val u = assertNotNull(Urls.parse(s), s)
                assertEquals("https", u.scheme, s)
                assertTrue(!trackers.isTrackerHost(u.host), "$s is a tracker domain")
                assertTrue(SearchResults.excludedDomains.none { Urls.hostMatches(u.host, it) }, s)
            }
        }
    }

    @Test fun trackerListClassifies() {
        val t = TrackerList.parse(asset("trackers.json"))
        assertTrue(t.size > 150, "size ${t.size}")
        assertEquals("doubleclick.net", t.classify("https://stats.g.doubleclick.net/r/collect")?.domain)
        assertEquals("advertising", t.classify("https://securepubads.g.doubleclick.net/x")?.category)
        assertEquals("facebook.com/tr", t.classify("https://www.facebook.com/tr?id=1&ev=PageView")?.domain)
        assertNull(t.classify("https://www.facebook.com/somepage"))
        assertNull(t.classify("https://www.kingarthurbaking.com/recipes"))
        assertTrue(t.categories.containsKey("data_broker"))
        assertTrue(t.categories.values.all { it.label.isNotBlank() })
    }

    @Test fun pageScriptDefinesEveryFunctionTheEngineCalls() {
        val js = asset("page.js")
        for (fn in listOf("info", "links", "scroll", "searchHits", "prices")) assertTrue(Regex("""\b$fn\s*:\s*function""").containsMatchIn(js), fn)
    }

    @Test fun validationAssetsAreConsistent() {
        val c = Catalog.parse(asset("personas.json"))
        val cfg = ProbeConfig.parse(asset("validation/probes.json"))
        val trackers = TrackerList.parse(asset("trackers.json"))
        assertTrue(cfg.probes.size >= 3)
        for ((id, urls) in cfg.seeds) {
            val p = assertNotNull(c[id], id)
            assertTrue(!p.sensitive, "sensitive personas are not seeded: $id")
            assertTrue(urls.isNotEmpty() && urls.all { Urls.parse(it)?.scheme == "https" }, id)
            assertNotNull(cfg.personaInterest[id], id)
        }
        // Every seeded retailer is in the advertiser table under its persona's interest.
        for ((id, urls) in cfg.seeds) for (u in urls) {
            val site = Urls.siteOf(Urls.parse(u)!!.host)
            assertEquals(cfg.personaInterest[id], Validation.interestOf(site, cfg), u)
        }
        for (u in cfg.probes) assertTrue(!trackers.isTrackerHost(Urls.parse(u)!!.host), u)
        val counter = asset("validation/counter.js")
        assertTrue("ChaffBridge" in counter && "PerformanceObserver" in counter)
        assertTrue("answered" in counter, "counter.js reports answered flags")
        // The copy must match the shared validation counter whenever the repository has it.
        val shared = java.io.File("../../desktop/validation/shared/counter.js").takeIf { it.exists() }
            ?: java.io.File("../desktop/validation/shared/counter.js").takeIf { it.exists() }
        if (shared != null) assertEquals(shared.readText().replace("\r\n", "\n"), counter.replace("\r\n", "\n"), "counter.js differs from the shared copy")
        assertTrue("ChaffBridge" in asset("validation/adscan.js"))
    }
}
