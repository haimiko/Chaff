package app.chaff.engine

import kotlin.random.Random

/** Which followed links are safe, and which pages are bot challenges. Shared by every platform. */
object LinkRules {
    private val blockedSegments = setOf(
        "ad", "ads", "sponsored", "affiliate", "affiliates", "cart", "checkout", "basket", "login", "log-in",
        "signin", "sign-in", "signup", "sign-up", "register", "account", "my-account", "subscribe", "donate",
        "logout", "password", "sspa", "download", "downloads",
    )
    private val blockedSubstrings = listOf(
        "advert", "sponsor", "affiliate", "doubleclick", "partner", "utm_source", "clickid", "gclid", "fbclid",
    )
    private val fileExtensions = setOf(
        "pdf", "zip", "exe", "apk", "dmg", "msi", "mp3", "mp4", "mov", "avi", "jpg", "jpeg", "png", "gif", "webp",
        "svg", "doc", "docx", "xls", "xlsx", "ppt", "pptx", "rar", "7z", "gz", "tar", "iso", "ics",
    )

    /**
     * A link may be followed only when it stays on the same host, is not the current page, is not
     * marked sponsored/nofollow, and does not look like an ad, sign-in, shop checkout or file download.
     */
    fun isSafeInternalLink(currentUrl: String, href: String, rel: String? = null): Boolean {
        val cur = Urls.parse(currentUrl) ?: return false
        val t = Urls.parse(href) ?: return false
        if (t.host != cur.host) return false
        if (t.withoutFragment == cur.withoutFragment) return false
        val relTokens = (rel ?: "").lowercase().split(' ', '\t').filter { it.isNotEmpty() }
        if ("sponsored" in relTokens || "nofollow" in relTokens || "ugc" in relTokens) return false
        val path = t.path.lowercase()
        val segments = path.split('/').filter { it.isNotEmpty() }
        if (segments.any { it in blockedSegments }) return false
        val query = t.query.lowercase()
        if (blockedSubstrings.any { path.contains(it) || query.contains(it) }) return false
        val ext = segments.lastOrNull()?.substringAfterLast('.', "")
        if (ext != null && ext in fileExtensions) return false
        return true
    }
}

object Challenge {
    private val phrases = listOf(
        "access denied", "are you a human", "are you a robot", "verify you are human", "verifying you are human",
        "unusual traffic", "enable javascript and cookies", "robot check", "just a moment", "attention required",
        "client challenge", "press and hold", "press & hold", "captcha", "type the characters you see",
        "not a robot", "security check", "request blocked", "pardon our interruption", "checking your browser",
        "one more step", "bot detection", "challenge validation",
    )

    /**
     * True when the page looks like a bot check. Chaff never tries to get past one: the visit is
     * abandoned and the site takes a strike, so repeatedly challenged sites drop out of rotation.
     */
    fun isChallenge(title: String?, bodyStart: String?): Boolean {
        val t = (title ?: "").lowercase()
        if (phrases.any { t.contains(it) }) return true
        val b = (bodyStart ?: "").take(2000).lowercase()
        return b.length < 2000 && phrases.any { b.contains(it) }
    }
}

/** Weighted random picking. Items with weight <= 0 are never picked. */
object Weighted {
    fun <T> pick(items: List<T>, weight: (T) -> Double, rng: Random): T? {
        val ws = items.map { maxOf(0.0, weight(it)) }
        val total = ws.sum()
        if (total <= 0.0) return null
        var r = rng.nextDouble() * total
        for ((i, w) in ws.withIndex()) {
            if (w <= 0.0) continue
            r -= w
            if (r < 0) return items[i]
        }
        return items.indices.last { ws[it] > 0.0 }.let { items[it] }
    }

    /** Full ordering by repeated weighted picks without replacement (heavier items tend to come first). */
    fun <T> shuffle(items: List<T>, weight: (T) -> Double, rng: Random): List<T> {
        val pool = items.toMutableList()
        val out = ArrayList<T>(items.size)
        while (pool.isNotEmpty()) {
            val p = pick(pool, { maxOf(weight(it), 1e-9) }, rng) ?: break
            out.add(p)
            pool.remove(p)
        }
        return out
    }
}
