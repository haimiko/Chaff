package app.chaff.engine

import kotlin.random.Random
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

class UrlsTest {
    @Test fun parsesHttpUrls() {
        val u = assertNotNull(Urls.parse("HTTPS://WWW.Example.com:443/a/b?x=1#top"))
        assertEquals("https", u.scheme)
        assertEquals("www.example.com", u.host)
        assertNull(u.port)
        assertEquals("/a/b", u.path)
        assertEquals("x=1", u.query)
        assertEquals("top", u.fragment)
        assertEquals("https://www.example.com/a/b?x=1", u.withoutFragment)
        assertEquals("/", Urls.parse("http://example.com")!!.path)
        assertEquals(8080, Urls.parse("http://user:pw@example.com:8080/")!!.port)
    }

    @Test fun rejectsNonHttp() {
        listOf("mailto:a@b.c", "javascript:alert(1)", "intent://x#Intent;end", "/relative", "ftp://x.com/", "", "https://", "http://bad host/")
            .forEach { assertNull(Urls.parse(it), it) }
    }

    @Test fun resolvesRelativeLinks() {
        val base = "https://site.com/dir/page.html?q=1"
        assertEquals("https://site.com/dir/other", Urls.resolve(base, "other"))
        assertEquals("https://site.com/root", Urls.resolve(base, "/root"))
        assertEquals("https://cdn.site.com/x", Urls.resolve(base, "//cdn.site.com/x"))
        assertEquals("https://site.com/dir/page.html?z=2", Urls.resolve(base, "?z=2"))
        assertEquals("https://site.com/up", Urls.resolve(base, "../up"))
        assertEquals("https://other.org/", Urls.resolve(base, "https://other.org"))
        assertNull(Urls.resolve(base, "mailto:x@y.z"))
        assertNull(Urls.resolve(base, "javascript:void(0)"))
    }

    @Test fun encodesAndDecodes() {
        assertEquals("best+binoculars+%26+scopes", Urls.encode("best binoculars & scopes"))
        assertEquals("caf%C3%A9", Urls.encode("café"))
        assertEquals("café au lait", Urls.decode("caf%C3%A9+au%20lait"))
        assertEquals("100%", Urls.decode("100%"))
        val q = "https://duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.org%2Fpage%3Fa%3D1&rut=abc"
        assertEquals("https://example.org/page?a=1", Urls.queryParam(q, "uddg"))
        assertNull(Urls.queryParam(q, "missing"))
    }

    @Test fun sitesAndHosts() {
        assertEquals("example.com", Urls.siteOf("a.b.example.com"))
        assertEquals("bbc.co.uk", Urls.siteOf("www.news.bbc.co.uk"))
        assertEquals("example.com", Urls.bareHost("https://www.example.com/x"))
        assertTrue(Urls.hostMatches("stats.g.doubleclick.net", "doubleclick.net"))
        assertFalse(Urls.hostMatches("notdoubleclick.net", "doubleclick.net"))
    }
}

class LinkRulesTest {
    private val cur = "https://www.birds.org/articles/warblers"

    @Test fun acceptsOrdinarySameSiteLinks() {
        assertTrue(LinkRules.isSafeInternalLink(cur, "https://www.birds.org/articles/owls"))
        assertTrue(LinkRules.isSafeInternalLink(cur, "https://www.birds.org/articles/warblers?page=2"))
    }

    @Test fun rejectsUnsafeLinks() {
        val bad = listOf(
            "https://shop.birds.org/feeders" to null,            // other host (subdomain)
            "https://www.birds.org/articles/warblers#comments" to null, // same page
            "https://www.birds.org/cart" to null,
            "https://www.birds.org/account/settings" to null,
            "https://www.birds.org/Sign-In" to null,
            "https://www.birds.org/deals?utm_source=x" to null,
            "https://www.birds.org/our-partners" to null,
            "https://www.birds.org/guide.pdf" to null,
            "https://www.birds.org/ok" to "nofollow noopener",
            "https://www.birds.org/ok2" to "Sponsored",
            "mailto:hi@example.org" to null,
        )
        for ((href, rel) in bad) assertFalse(LinkRules.isSafeInternalLink(cur, href, rel), href)
    }

    @Test fun challengeDetection() {
        assertTrue(Challenge.isChallenge("Just a moment...", ""))
        assertTrue(Challenge.isChallenge("", "Please verify you are human by completing the action below."))
        assertTrue(Challenge.isChallenge("Access Denied", null))
        assertTrue(Challenge.isChallenge("Challenge Validation", null)) // seen on a pharmacy search page
        assertFalse(Challenge.isChallenge("Best Bread Pan for Any Bread Baking | Challenger Breadware", ""))
        assertFalse(Challenge.isChallenge("Warbler guide", "All about warblers."))
        // A long article that merely mentions captchas is not a challenge page.
        assertFalse(Challenge.isChallenge("Spam bots", "captcha ".repeat(400)))
    }
}

class WeightedTest {
    @Test fun neverPicksZeroWeight() {
        val rng = Random(1)
        repeat(500) { assertEquals("b", Weighted.pick(listOf("a", "b", "c"), { if (it == "b") 1.0 else 0.0 }, rng)) }
        assertNull(Weighted.pick(listOf("a"), { 0.0 }, rng))
        assertNull(Weighted.pick(emptyList<String>(), { 1.0 }, rng))
    }

    @Test fun pickFollowsWeights() {
        val rng = Random(7)
        val counts = mutableMapOf("low" to 0, "high" to 0)
        repeat(4000) { val k = Weighted.pick(listOf("low", "high"), { if (it == "high") 3.0 else 1.0 }, rng)!!; counts[k] = counts[k]!! + 1 }
        val ratio = counts["high"]!!.toDouble() / counts["low"]!!
        assertTrue(ratio in 2.4..3.8, "ratio $ratio")
    }

    @Test fun shuffleKeepsEveryItem() {
        val items = (1..20).toList()
        val out = Weighted.shuffle(items, { it.toDouble() }, Random(3))
        assertEquals(items.toSet(), out.toSet())
        assertEquals(20, out.size)
    }
}
