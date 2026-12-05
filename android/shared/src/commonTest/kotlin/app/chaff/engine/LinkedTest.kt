package app.chaff.engine

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue
import app.chaff.engine.LinkedRules.Verdict

class LinkedTest {
    private val none = emptySet<Provider>()

    @Test fun ordinaryPagesAndPixelsAreAllowed() {
        assertEquals(Verdict.ALLOW, LinkedRules.check("https://www.birdwatchingdaily.com/news/warblers/", "GET", true, none))
        assertEquals(Verdict.ALLOW, LinkedRules.check("https://www.facebook.com/tr?id=1&ev=PageView", "GET", false, setOf(Provider.META)))
        assertEquals(Verdict.ALLOW, LinkedRules.check("https://connect.facebook.net/en_US/fbevents.js", "GET", false, none))
        assertEquals(Verdict.ALLOW, LinkedRules.check("https://bat.bing.com/action/0?ti=1", "POST", false, none)) // a pixel beacon, not a navigation
    }

    @Test fun nonGetNavigationsAreBlocked() {
        assertEquals(Verdict.BLOCK_METHOD, LinkedRules.check("https://shop.example/search", "POST", true, none))
    }

    @Test fun adClicksAreBlockedEverywhere() {
        assertEquals(Verdict.BLOCK_AD_CLICK, LinkedRules.check("https://googleads.g.doubleclick.net/aclk?sa=l&adurl=x", "GET", true, none))
        assertEquals(Verdict.BLOCK_AD_CLICK, LinkedRules.check("https://www.googleadservices.com/pagead/aclk?x=1", "GET", false, none))
        assertEquals(Verdict.BLOCK_AD_CLICK, LinkedRules.check("https://www.google.com/pagead/aclk?x=1", "GET", false, none))
    }

    @Test fun accountPathsAreBlocked() {
        for (path in listOf("/account/settings", "/checkout", "/cart", "/logout", "/messages/new", "/compose/tweet", "/follow/abc", "/settings/delete")) {
            assertEquals(Verdict.BLOCK_PATH, LinkedRules.check("https://shop.example$path", "GET", true, none), path)
        }
        // On a provider's own domain even subresource requests to such paths are blocked.
        assertEquals(Verdict.BLOCK_PATH, LinkedRules.check("https://www.tiktok.com/api/follow/user", "GET", false, setOf(Provider.TIKTOK)))
        // Third-party subresources with such words are not navigations and are left alone.
        assertEquals(Verdict.ALLOW, LinkedRules.check("https://cdn.example/share/buttons.js", "GET", false, none))
    }

    @Test fun providersOwnSitesAreNeverBrowsed() {
        assertEquals(Verdict.BLOCK_PROVIDER_SITE, LinkedRules.check("https://www.facebook.com/somepage", "GET", true, setOf(Provider.META)))
        assertEquals(Verdict.BLOCK_PROVIDER_SITE, LinkedRules.check("https://www.linkedin.com/feed/", "GET", true, setOf(Provider.LINKEDIN)))
        assertEquals(Verdict.BLOCK_PROVIDER_SITE, LinkedRules.check("https://www.amazon.com/dp/B000123", "GET", true, none))
        assertEquals(Verdict.ALLOW, LinkedRules.check("https://www.amazon.com/dp/B000123", "GET", true, setOf(Provider.AMAZON)))
        assertEquals(Verdict.BLOCK_PROVIDER_SITE, LinkedRules.check("https://www.amazon.com/s?k=chisels", "GET", true, setOf(Provider.AMAZON)))
        assertEquals(Verdict.BLOCK_PATH, LinkedRules.check("https://www.amazon.com/gp/cart/view.html", "GET", true, setOf(Provider.AMAZON)))
    }

    @Test fun signedInFromCookieNamesOnly() {
        assertTrue(LinkedRules.signedIn(Provider.TIKTOK, listOf("tt_csrf_token", "sessionid")))
        assertFalse(LinkedRules.signedIn(Provider.TIKTOK, listOf("tt_csrf_token")))
    }

    @Test fun googleIsNotAvailableOnPhones() {
        val s = LinkedState().with(Provider.GOOGLE) { it.copy(consented = true, enabled = true) }
        assertTrue(s.activeProviders().isEmpty())
        assertFalse(Provider.GOOGLE.worksOnPhones)
    }

    private val active = LinkedState().with(Provider.TIKTOK) { it.copy(consented = true, enabled = true) }

    @Test fun rateLimiter() {
        val hour = 3_600_000L
        val now = 100 * hour
        assertNotNull(LinkedRules.blocker(LinkedState(), now, 12, "d", 0)) // nothing linked
        assertNull(LinkedRules.blocker(active, now, 12, "d", 0))
        assertNotNull(LinkedRules.blocker(active, now, 7, "d", 0))
        assertNotNull(LinkedRules.blocker(active, now, 23, "d", 0))
        assertNotNull(LinkedRules.blocker(active.copy(lastSessionAt = now - 30 * 60_000), now, 12, "d", 0))
        assertNull(LinkedRules.blocker(active.copy(lastSessionAt = now - 46 * 60_000), now, 12, "d", 0))
        assertNotNull(LinkedRules.blocker(active, now, 12, "d", now - 5 * 60_000))
        var s = active
        repeat(4) { s = LinkedRules.recordSession(s, now - 10 * hour + it, "d", LinkedLogEntry(0, "p", listOf("TIKTOK"), emptyList(), 1)) }
        assertEquals("Today's 4 linked sessions are done", LinkedRules.blocker(s, now, 12, "d", 0))
        assertNull(LinkedRules.blocker(s, now, 12, "next-day", 0))
        // A setting above the maximum is capped at 8 a day.
        var s8 = active.copy(sessionsPerDay = 50)
        repeat(8) { s8 = LinkedRules.recordSession(s8, now - 10 * hour + it, "d", LinkedLogEntry(0, "p", listOf("TIKTOK"), emptyList(), 1)) }
        assertNotNull(LinkedRules.blocker(s8, now, 12, "d", 0))
        assertEquals(4, s.log.size)
    }

    @Test fun pausedOrUnconsentedProvidersAreInactive() {
        assertTrue(active.with(Provider.TIKTOK) { it.copy(pausedReason = "x") }.activeProviders().isEmpty())
        assertTrue(LinkedState().with(Provider.TIKTOK) { it.copy(enabled = true) }.activeProviders().isEmpty())
    }

    @Test fun pauseTriggers() {
        val set = setOf(Provider.TIKTOK, Provider.X, Provider.LINKEDIN, Provider.PINTEREST)
        val out = LinkedRules.pauseTriggers(
            set,
            mapOf(Provider.TIKTOK to false, Provider.X to true, Provider.LINKEDIN to true, Provider.PINTEREST to true),
            challengedHosts = listOf("x.com"),
            rateLimitedHosts = listOf("www.linkedin.com", "unrelated.example"),
        )
        assertEquals(
            mapOf(Provider.TIKTOK to LinkedRules.PauseReason.SIGNED_OUT, Provider.X to LinkedRules.PauseReason.CHALLENGE, Provider.LINKEDIN to LinkedRules.PauseReason.RATE_LIMITED),
            out,
        )
    }

    @Test fun sensitivePersonasNeverRunLinked() {
        assertFalse(LinkedRules.personaAllowed(testPersona.copy(sensitive = true)))
        assertTrue(LinkedRules.personaAllowed(testPersona))
    }
}
