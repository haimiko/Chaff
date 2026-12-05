package app.chaff.engine

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

class PriceCheckTest {
    private val trackers = TrackerList.parse(
        """{"categories":{"pricing":{"label":"Pricing","description":""}},
           "domains":{"dynamicyield.com":["Dynamic Yield","pricing"],"doubleclick.net":["Google","advertising"]}}""",
    )

    private fun raw(title: String = "Walnut Shaker Table", structured: String = "[]", hydration: String = "[]", rendered: String = "[]", text: String = "") =
        PriceCheck.parseRaw("""{"title":"$title","structured":$structured,"hydration":$hydration,"rendered":$rendered,"text":"$text"}""")!!

    @Test fun structuredPricesMustMatchTheTitle() {
        val r = raw(structured = """[{"name":"Walnut table","price":499.0},{"name":"Gift card","price":25}]""")
        assertEquals("structured" to listOf(499.0), PriceCheck.pickPrices(r))
        // Named items that share no word with the title: this tier yields nothing, next tier is used.
        val r2 = raw(structured = """[{"name":"Gift card","price":25}]""", rendered = "[19.99]")
        assertEquals("text" to listOf(19.99), PriceCheck.pickPrices(r2))
    }

    @Test fun tiersFallBackInOrder() {
        assertEquals("hydration" to listOf(12.5), PriceCheck.pickPrices(raw(hydration = """[{"name":"","price":12.5}]""", rendered = "[3]")))
        assertEquals("text" to listOf(3.0, 4.0), PriceCheck.pickPrices(raw(rendered = "[3, 4, 3]")))
        assertEquals("" to emptyList(), PriceCheck.pickPrices(raw()))
    }

    @Test fun sideClassifiesTrackersAndDetectsBlocks() {
        val reqs = listOf("https://cdn.dynamicyield.com/api/x.js", "https://ad.doubleclick.net/p", "https://shop.example/a.js")
        val s = PriceCheck.side(raw(structured = """[{"name":"Walnut Shaker Table","price":499}]"""), reqs, trackers)
        assertEquals(listOf("dynamicyield.com", "doubleclick.net"), s.trackers)
        assertEquals(listOf("dynamicyield.com"), s.pricingTrackers)
        val blocked = PriceCheck.side(raw(title = "Just a moment...", rendered = "[10]"), emptyList(), trackers)
        assertTrue(blocked.blocked)
        assertTrue(blocked.prices.isEmpty())
        val failed = PriceCheck.side(null, emptyList(), trackers, "HTTP 403")
        assertEquals("HTTP 403", failed.error)
    }

    @Test fun signals() {
        val a = PriceSide(source = "structured", prices = listOf(100.0, 120.0), rendered = listOf(100.0))
        val same = a.copy()
        assertTrue(PriceCheck.signals(a, same).isEmpty())
        val dearer = a.copy(prices = listOf(102.0, 120.0), rendered = listOf(102.0))
        assertEquals(listOf(PriceCheck.SIGNAL_PRICE_GAP), PriceCheck.signals(dearer, a))
        // Different number of prices: no gap judgement.
        assertTrue(PriceCheck.signals(a.copy(prices = listOf(150.0), rendered = listOf(150.0)), a).isEmpty())
        assertEquals(listOf(PriceCheck.SIGNAL_PRICING_TRACKER), PriceCheck.signals(a.copy(pricingTrackers = listOf("dynamicyield.com")), a))
        // Structured says 100, the page shows 90: mismatch.
        val mism = a.copy(rendered = listOf(90.0))
        assertNotNull(PriceCheck.mismatch(mism))
        assertEquals(listOf(PriceCheck.SIGNAL_MISMATCH), PriceCheck.signals(mism, a))
        assertNull(PriceCheck.mismatch(a.copy(rendered = listOf(100.004))))
    }

    @Test fun recordFlagsDomainsOnceAndScoresPoints() {
        val rec = PriceCheckRecord(1, "https://www.shop.example/p/1", "birder", PriceSide(), PriceSide(), listOf(PriceCheck.SIGNAL_PRICE_GAP))
        var s = PriceCheck.record(ChaffState(), rec)
        s = PriceCheck.record(s, rec.copy(signals = listOf(PriceCheck.SIGNAL_MISMATCH)))
        assertEquals(mapOf("shop.example" to PriceCheck.SIGNAL_PRICE_GAP), s.flaggedDomains)
        assertEquals(2, s.stats.priceChecks)
        assertEquals(2 * PriceCheck.POINTS_PER_CHECK + PriceCheck.POINTS_PER_FLAGGED_DOMAIN, Progress.points(s))
        repeat(120) { s = PriceCheck.record(s, rec.copy(signals = emptyList())) }
        assertEquals(100, s.priceChecks.size)
    }

    @Test fun persistentGapNeedsRepeatedSameDirectionGaps() {
        fun r(noise: Double, fresh: Double) = PriceCheckRecord(1, "https://s.example/x", "p", PriceSide(prices = listOf(noise)), PriceSide(prices = listOf(fresh)))
        val t1 = PriceCheck.trends(listOf(r(105.0, 100.0), r(106.0, 100.0), r(100.0, 100.0)))
        assertTrue(t1.single().persistent)
        assertTrue(t1.single().noiseHigher)
        assertEquals(0.0, t1.single().latestGap)
        assertFalse(PriceCheck.trends(listOf(r(105.0, 100.0))).single().persistent)
        assertFalse(PriceCheck.trends(listOf(r(105.0, 100.0), r(95.0, 100.0), r(100.0, 100.0))).single().persistent)
    }

    @Test fun cleanUrls() {
        val urls = PriceCheck.cleanUrls("https://a.example/1\nnot a url  https://a.example/1 ftp://x.example/ http://b.example/2")
        assertEquals(listOf("https://a.example/1", "http://b.example/2"), urls)
    }
}
