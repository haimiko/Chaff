package app.chaff.engine

import kotlin.random.Random
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNotNull
import kotlin.test.assertTrue
import kotlinx.coroutines.test.runTest

/** Price check, linked-account sessions and the validation probe, run by the engine against fake browsers. */
class RunsTest {
    private val trackers = TrackerList.parse(
        """{"categories":{},"domains":{"dynamicyield.com":["Dynamic Yield","pricing"],"doubleclick.net":["Google","advertising"],
            "facebook.com/tr":["Meta","social"]}}""",
    )
    private val persona = testPersona.copy(id = "woodworker", searches = emptyList(), sites = listOf("https://a.example/", "https://b.example/"))
    private val sensitive = testPersona.copy(id = "gut", name = "Gut", sensitive = true, searches = emptyList(), sites = listOf("https://g.example/"))
    private val catalog = Catalog(listOf(persona, sensitive))

    private fun engine(p: MemoryPlatform = MemoryPlatform()) = ChaffEngine(catalog, trackers, p, Random(3), Pacing.INSTANT)

    @Test fun priceCheckComparesNoiseAndFreshProfiles() = runTest {
        val e = engine()
        val url = "https://shop.example/p/walnut-table"
        fun page(price: Double) = FakePage(
            title = "Walnut Table",
            prices = """{"title":"Walnut Table","structured":[{"name":"Walnut Table","price":$price}],"hydration":[],"rendered":[$price],"text":"x"}""",
            requests = listOf("https://cdn.dynamicyield.com/a.js"),
        )
        val noise = FakeBrowser(mapOf(url to page(110.0)))
        val fresh = FakeBrowser(mapOf(url to page(100.0)))
        val out = e.runPriceCheck("woodworker", listOf(url), { noise }, { fresh })
        val r = out.single()
        assertEquals(listOf(110.0), r.noise.prices)
        assertEquals(listOf(100.0), r.fresh.prices)
        assertEquals(listOf(PriceCheck.SIGNAL_PRICING_TRACKER, PriceCheck.SIGNAL_PRICE_GAP), r.signals)
        assertTrue(noise.closed && fresh.closed)
        assertEquals(mapOf("shop.example" to "pricing_tracker, price_gap"), e.state.value.flaggedDomains)
        assertEquals(1, e.state.value.stats.priceChecks)
        // Price checks credit no persona pages.
        assertEquals(0, e.state.value.stats.pages)
        assertTrue(!e.isRunning)
    }

    @Test fun priceCheckSurvivesAFailedSide() = runTest {
        val e = engine()
        val url = "https://shop.example/p/1"
        val out = e.runPriceCheck("woodworker", listOf(url), { FakeBrowser(mapOf(url to FakePage(fails = true, error = "HTTP 403"))) }, { FakeBrowser(emptyMap()) })
        assertEquals("HTTP 403", out.single().noise.error)
        assertTrue(out.single().signals.isEmpty())
    }

    private fun linkedState(e: ChaffEngine) = e.update {
        it.copy(linked = it.linked.with(Provider.TIKTOK) { p -> p.copy(consented = true, enabled = true) }
            .with(Provider.X) { p -> p.copy(consented = true, enabled = true) })
    }

    @Test fun linkedSessionUsesNonSensitivePersonaAndLogs() = runTest {
        val e = engine()
        e.update { it.copy(settings = it.settings.copy(personaWeights = mapOf("gut" to PersonaWeight.HIGH))) }
        linkedState(e)
        val b = FakeBrowser(emptyMap(), FakePage(requests = listOf("https://www.facebook.com/tr?id=1")))
        val r = e.runLinked({ p -> assertTrue(!p.sensitive); b }, { set -> set.associateWith { true } }, localHour = 12)
        assertEquals(RunKind.LINKED, r.kind)
        assertEquals(listOf("woodworker"), r.personaIds)
        assertTrue(r.pages > 0)
        val l = e.state.value.linked
        assertEquals(1, l.today.count)
        assertEquals(listOf("TIKTOK", "X"), l.log.single().providers)
        assertEquals(setOf(Provider.TIKTOK, Provider.X), l.activeProviders())
        // Within 45 minutes another linked session is refused.
        assertNotNull(e.runLinked({ b }, { set -> set.associateWith { true } }, 12).error)
    }

    @Test fun linkedSessionPausesOnSignOutAndChallenge() = runTest {
        val e = engine()
        linkedState(e)
        val pages = mapOf("https://a.example/" to FakePage(links = listOf("https://a.example/next")), "https://a.example/next" to FakePage(title = "Just a moment..."))
        var calls = 0
        val r = e.runLinked({ FakeBrowser(pages) }, { set -> calls++; set.associateWith { calls == 1 || it != Provider.TIKTOK } }, 12)
        assertEquals(null, r.error)
        val l = e.state.value.linked
        assertEquals("signed out unexpectedly", l.provider(Provider.TIKTOK).pausedReason)
        assertEquals(setOf(Provider.X), l.activeProviders())
    }

    @Test fun linkedSessionNeedsSignedInProviders() = runTest {
        val e = engine()
        linkedState(e)
        val r = e.runLinked({ FakeBrowser(emptyMap()) }, { set -> set.associateWith { false } }, 12)
        assertEquals("No linked account is signed in", r.error)
        assertTrue(e.state.value.linked.activeProviders().isEmpty())
    }

    @Test fun probeSeedsAndCountsAdsPerProfile() = runTest {
        val e = engine()
        val cfg = ProbeConfig(
            seeds = mapOf("woodworker" to listOf("https://tools.example/p/chisel")),
            probes = listOf("https://news.example/"),
            advertisers = mapOf("woodcraft.com" to "woodworking"),
            personaInterest = mapOf("woodworker" to "woodworking"),
        )
        assertEquals(1, e.runProbeSeed(cfg, listOf("woodworker"), { FakeBrowser(emptyMap()) }))
        assertEquals("2026-12-04", e.state.value.probe.lastSeedDay)
        val ad = "https://googleads.g.doubleclick.net/aclk?adurl=https%3A%2F%2Fwww.woodcraft.com%2Fx"
        val noise = FakeBrowser(mapOf("https://news.example/" to FakePage(adLinks = listOf(ad, "https://insurer.example/q"))))
        val control = FakeBrowser(mapOf("https://news.example/" to FakePage(adLinks = listOf("https://insurer.example/q"))))
        val cycle = e.runProbeCycle(cfg, listOf("woodworker"), { noise }, { control })!!
        assertEquals(listOf(AdSeen("woodcraft.com", "woodworking"), AdSeen("insurer.example", null)), cycle.noise)
        assertEquals(listOf(AdSeen("insurer.example", null)), cycle.control)
        // The ad click URL was never loaded.
        assertTrue(noise.loads.none { it.first.contains("aclk") })
        assertEquals(1, e.state.value.probe.cycles.size)
        // Probe pages do not count as noise pages (only the seed page did).
        assertEquals(1, e.state.value.stats.pages)
    }
}
