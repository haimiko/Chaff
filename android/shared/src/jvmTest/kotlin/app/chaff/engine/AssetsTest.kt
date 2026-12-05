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

    /** The repository's shared/ folder, seen from this module (android/shared). */
    private val sharedRoot = File("../../shared")

    @Test fun personasAreWellFormed() {
        val c = Catalog.parse(asset("personas.json"))
        assertEquals(30, c.personas.size)
        // Sensitive themes ship, but are never on by default, and are labelled.
        assertEquals(setOf("gut-health", "parent-to-be", "day-trader"), c.personas.filter { it.sensitive }.map { it.id }.toSet())
        assertTrue(c.personas.filter { it.sensitive }.none { it.defaultOn || Settings().isOn(it) })
        // A fresh install runs exactly the six defaultOn personas.
        val defaults = setOf("sourdough-baker", "suburban-homeowner", "plant-parent", "fly-fisher", "stargazer", "chess-regular")
        assertEquals(defaults, c.personas.filter { Settings().isOn(it) }.map { it.id }.toSet())
        assertEquals(defaults, Planner.eligible(c, ChaffState()).map { it.id }.toSet())
        assertTrue(c.personas.none { p -> p.id.split('-').any { it == "oaks" || it == "hoa" } }, "no real-town persona")
        assertEquals(c.personas.size, c.personas.map { it.id }.toSet().size)
        // Every id a version 1 install may have saved maps to a persona in the catalogue.
        for (id in Migration.RENAMED.values) assertNotNull(c[id], id)
        // The shared catalogue lets related personas share a page (each browses it in its own profile),
        // but a persona lists each page once.
        for (p in c.personas) assertEquals(p.sites.size, p.sites.toSet().size, "${p.id} lists a page twice")
        val trackers = TrackerList.parse(asset("trackers.json"))
        for (p in c.personas) {
            assertTrue(p.sites.size >= 8, p.id)
            assertTrue(p.searches.size >= 4, p.id)
            assertTrue(p.name.isNotBlank() && p.emoji.isNotBlank() && p.blurb.isNotBlank(), p.id)
            for (s in p.sites) {
                val u = assertNotNull(Urls.parse(s), s)
                assertEquals("https", u.scheme, s)
                assertTrue(!trackers.isTrackerHost(u.host), "$s is a tracker domain")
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
        assertTrue("ChaffBridge" in asset("validation/adscan.js"))
    }

    /** The three data files are copies of the repository's shared/ files (line endings ignored). */
    @Test fun sharedDataHasNotDrifted() {
        assertTrue(File(sharedRoot, "personas.json").isFile, "shared/ not found at ${sharedRoot.path}")
        val copies = mapOf(
            "personas.json" to "personas.json",
            "trackers.json" to "trackers.json",
            "counter.js" to "validation/counter.js",
        )
        for ((source, copy) in copies) {
            val want = File(sharedRoot, source).readText().replace("\r\n", "\n")
            val have = asset(copy).replace("\r\n", "\n")
            assertEquals(want, have, "android/shared/assets/$copy differs from shared/$source: copy it again")
        }
    }
}
