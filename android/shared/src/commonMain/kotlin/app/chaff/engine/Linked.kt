package app.chaff.engine

import kotlinx.serialization.Serializable

/**
 * Optional linked accounts (LINKED-ACCOUNTS.md). The user signs in to their own ad-platform
 * accounts, by hand, in Chaff's separate "linked" browser profile; persona noise browsed in that
 * profile then reaches those accounts through the providers' pixels on third-party pages.
 * The app never types, reads or stores credentials, never loads the providers' own sites (except
 * Amazon product pages when Amazon is on), never clicks, submits or posts, and pauses a provider on
 * any sign-out, challenge or rate limit.
 */
enum class Provider(
    val label: String,
    /** Registrable domains that belong to the provider (its own sites; never browsed by automation). */
    val domains: List<String>,
    /** Where the user signs in, in the visible linked WebView. */
    val signInUrl: String,
    /** Host whose cookies show the signed-in state, and the cookie names that mean "signed in". */
    val cookieUrl: String,
    val loginCookies: List<String>,
    /** Where the user can look at what the provider inferred (opened in their own browser). */
    val adPreferencesUrl: String,
    /** False when the provider blocks sign-in inside embedded WebViews. */
    val worksOnPhones: Boolean = true,
    /** Accounts with payment methods or strict automation bans: an extra warning, off by default. */
    val extraWarning: Boolean = false,
    val risk: String,
    val value: String,
) {
    GOOGLE(
        "Google", listOf("google.com", "youtube.com", "doubleclick.net", "googleadservices.com", "googlesyndication.com", "gstatic.com"),
        "https://accounts.google.com/", "https://www.google.com/", listOf("SID", "__Secure-1PSID"),
        "https://myadcenter.google.com/", worksOnPhones = false,
        risk = "Google blocks sign-in inside apps' web views, so it cannot be linked on a phone.",
        value = "Highest reach (DoubleClick, YouTube).",
    ),
    MICROSOFT(
        "Microsoft", listOf("microsoft.com", "live.com", "bing.com", "msn.com", "clarity.ms", "bat.bing.com"),
        "https://login.live.com/", "https://login.live.com/", listOf("MSPAuth", "MSPProf"),
        "https://account.microsoft.com/privacy/ad-settings",
        risk = "Low to moderate. Severe if this is also your Windows, Outlook or OneDrive account.",
        value = "Bing and Clarity tags are common on third-party sites.",
    ),
    TIKTOK(
        "TikTok", listOf("tiktok.com", "tiktokcdn.com", "tiktokv.com"),
        "https://www.tiktok.com/login", "https://www.tiktok.com/", listOf("sessionid", "sessionid_ss"),
        "https://www.tiktok.com/setting/ads",
        risk = "Low to moderate.",
        value = "TikTok Pixel; Ads settings list partner-shared activity.",
    ),
    X(
        "X", listOf("x.com", "twitter.com", "t.co", "twimg.com", "ads-twitter.com"),
        "https://x.com/i/flow/login", "https://x.com/", listOf("auth_token"),
        "https://x.com/settings/your_twitter_data/twitter_interests",
        risk = "Low to moderate.",
        value = "X pixel on some sites.",
    ),
    LINKEDIN(
        "LinkedIn", listOf("linkedin.com", "licdn.com"),
        "https://www.linkedin.com/login", "https://www.linkedin.com/", listOf("li_at"),
        "https://www.linkedin.com/mypreferences/d/categories/ads",
        risk = "Low to moderate.",
        value = "LinkedIn Insight tag, common on business sites.",
    ),
    PINTEREST(
        "Pinterest", listOf("pinterest.com", "pinimg.com"),
        "https://www.pinterest.com/login/", "https://www.pinterest.com/", listOf("_pinterest_sess"),
        "https://www.pinterest.com/settings/privacy",
        risk = "Low to moderate.",
        value = "Pinterest tag on shopping and craft sites.",
    ),
    AMAZON(
        "Amazon", listOf("amazon.com", "amazon-adsystem.com", "media-amazon.com"),
        "https://www.amazon.com/ap/signin", "https://www.amazon.com/", listOf("at-main", "sess-at-main"),
        "https://www.amazon.com/adprefs", extraWarning = true,
        risk = "High: the account holds payment methods and Amazon's bot checks are strict. Use a secondary account.",
        value = "Product-page visits feed recommendations and Amazon's ad network strongly.",
    ),
    META(
        "Meta (Facebook / Instagram)", listOf("facebook.com", "facebook.net", "instagram.com", "fbcdn.net"),
        "https://m.facebook.com/login/", "https://www.facebook.com/", listOf("c_user", "xs"),
        "https://accountscenter.facebook.com/ad_preferences", extraWarning = true,
        risk = "Highest: Meta's terms ban automated use and it restricts accounts for suspected automation. Use a secondary account only.",
        value = "Meta Pixel is on a large share of sites.",
    ),
    ;

    fun owns(host: String): Boolean = domains.any { Urls.hostMatches(host, it) }

    companion object {
        fun byName(name: String): Provider? = entries.firstOrNull { it.name == name }
    }
}

/** Network-layer rules for the linked profile. Pure functions, so every platform applies the same ones. */
object LinkedRules {
    const val DEFAULT_SESSIONS_PER_DAY = 4
    const val MAX_SESSIONS_PER_DAY = 8
    const val START_HOUR = 8
    const val END_HOUR = 23
    const val MIN_GAP_MS = 45 * 60_000L
    /** Gap after an anonymous session before a linked one, so the two never run back to back. */
    const val ANON_GAP_MS = 15 * 60_000L

    private val blockedSegments = setOf(
        "account", "accounts", "settings", "preferences", "profile", "payment", "payments", "billing", "wallet",
        "cart", "basket", "checkout", "order", "orders", "buy", "purchase", "subscribe", "subscription",
        "messages", "message", "messaging", "inbox", "chat", "compose", "post", "share", "tweet", "follow", "like",
        "comment", "reply", "signout", "sign-out", "logout", "log-out", "logoff", "delete", "remove", "unsubscribe",
        "login", "signin", "sign-in", "register", "signup", "join", "ap", "aclk",
    )
    private val adClick = listOf("/aclk", "/pagead/aclk", "/pagead/conversion", "/clk", "/click")

    enum class Verdict { ALLOW, BLOCK_METHOD, BLOCK_PATH, BLOCK_AD_CLICK, BLOCK_PROVIDER_SITE }

    /**
     * Decides one request made in the linked profile.
     * - Non-GET navigations (form posts) are blocked.
     * - Ad-click URLs are blocked everywhere.
     * - Navigations to account, payment, cart, messaging, posting, follow/like, sign-out, delete
     *   paths are blocked on every site; on providers' own domains every request to them is.
     * - Main-frame navigations to providers' own sites are blocked, except Amazon product pages
     *   when Amazon is linked.
     */
    fun check(url: String, method: String, isMainFrame: Boolean, linked: Set<Provider>): Verdict {
        val u = Urls.parse(url) ?: return Verdict.BLOCK_PATH
        val path = u.path.lowercase()
        if (isMainFrame && !method.equals("GET", ignoreCase = true)) return Verdict.BLOCK_METHOD
        if (adClick.any { path == it || path.startsWith("$it/") || path.startsWith("$it?") } ||
            (Urls.hostMatches(u.host, "googleadservices.com") && path.startsWith("/pagead/"))
        ) return Verdict.BLOCK_AD_CLICK
        val segments = path.split('/').filter { it.isNotEmpty() }
        val owner = Provider.entries.firstOrNull { it.owns(u.host) }
        val badPath = segments.any { it in blockedSegments }
        if (badPath && (isMainFrame || owner != null)) return Verdict.BLOCK_PATH
        if (isMainFrame && owner != null) {
            val amazonProduct = owner == Provider.AMAZON && Provider.AMAZON in linked &&
                (path.contains("/dp/") || path.startsWith("/gp/product/"))
            if (!amazonProduct) return Verdict.BLOCK_PROVIDER_SITE
        }
        return Verdict.ALLOW
    }

    /** Signed in when any of the provider's login cookies is present (names only; values never read into logs). */
    fun signedIn(p: Provider, cookieNames: Collection<String>): Boolean = p.loginCookies.any { it in cookieNames }

    /** Why a linked session may not start now, or null. */
    fun blocker(s: LinkedState, now: Long, localHour: Int, today: String, lastAnonymousEndAt: Long): String? {
        val active = s.activeProviders()
        return when {
            active.isEmpty() -> "No linked account is active"
            localHour < START_HOUR || localHour >= END_HOUR -> "Linked sessions run between $START_HOUR:00 and $END_HOUR:00"
            s.today.on(today).count >= s.sessionsPerDay.coerceIn(1, MAX_SESSIONS_PER_DAY) -> "Today's ${s.sessionsPerDay} linked sessions are done"
            s.lastSessionAt > 0 && now - s.lastSessionAt < MIN_GAP_MS -> "At least 45 minutes between linked sessions"
            lastAnonymousEndAt > 0 && now - lastAnonymousEndAt < ANON_GAP_MS -> "Waiting a while after the last anonymous session"
            else -> null
        }
    }

    enum class PauseReason(val text: String) {
        SIGNED_OUT("signed out unexpectedly"),
        CHALLENGE("showed a challenge or unusual-activity page"),
        RATE_LIMITED("answered HTTP 429 (too many requests)"),
    }

    /**
     * After a linked session: which providers to pause. Signed out (cookie gone), a challenge page
     * on the provider's own domain, or an HTTP 429 from it.
     */
    fun pauseTriggers(
        active: Set<Provider>,
        signedInAfter: Map<Provider, Boolean>,
        challengedHosts: Collection<String>,
        rateLimitedHosts: Collection<String>,
    ): Map<Provider, PauseReason> {
        val out = LinkedHashMap<Provider, PauseReason>()
        for (p in active) {
            when {
                signedInAfter[p] == false -> out[p] = PauseReason.SIGNED_OUT
                challengedHosts.any { p.owns(it) } -> out[p] = PauseReason.CHALLENGE
                rateLimitedHosts.any { p.owns(it) } -> out[p] = PauseReason.RATE_LIMITED
            }
        }
        return out
    }

    /** Personas allowed on the linked profile: never sensitive ones. */
    fun personaAllowed(p: Persona): Boolean = !p.sensitive

    fun recordSession(s: LinkedState, now: Long, today: String, entry: LinkedLogEntry): LinkedState = s.copy(
        today = s.today.on(today).let { it.copy(count = it.count + 1) },
        lastSessionAt = now,
        log = (s.log + entry).takeLast(200),
    )
}

@Serializable
data class ProviderState(
    /** The user ticked the consent screen. */
    val consented: Boolean = false,
    /** Linked and switched on. */
    val enabled: Boolean = false,
    /** Set when paused automatically; the user re-enables by hand. */
    val pausedReason: String? = null,
    val pausedAt: Long = 0,
)

@Serializable
data class LinkedLogEntry(val at: Long, val personaId: String, val providers: List<String>, val domains: List<String>, val pages: Int, val note: String = "")

@Serializable
data class LinkedState(
    val providers: Map<String, ProviderState> = emptyMap(),
    val sessionsPerDay: Int = LinkedRules.DEFAULT_SESSIONS_PER_DAY,
    val today: DayCount = DayCount(),
    val lastSessionAt: Long = 0,
    val log: List<LinkedLogEntry> = emptyList(),
) {
    fun provider(p: Provider): ProviderState = providers[p.name] ?: ProviderState()

    fun with(p: Provider, f: (ProviderState) -> ProviderState): LinkedState = copy(providers = providers + (p.name to f(provider(p))))

    /** Enabled, not paused, and usable on this platform. */
    fun activeProviders(): Set<Provider> = Provider.entries.filter {
        val st = provider(it)
        it.worksOnPhones && st.consented && st.enabled && st.pausedReason == null
    }.toSet()
}
