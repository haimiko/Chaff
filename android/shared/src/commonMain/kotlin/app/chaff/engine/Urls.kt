package app.chaff.engine

/** A parsed absolute http(s) URL. Small on purpose: common code has no java.net.URI. */
data class ParsedUrl(
    val scheme: String,
    val host: String,
    val port: Int?,
    val path: String,
    val query: String,
    val fragment: String,
) {
    val origin: String get() = "$scheme://$host" + (port?.let { ":$it" } ?: "")

    /** The full URL without its #fragment. */
    val withoutFragment: String
        get() = origin + path + (if (query.isNotEmpty()) "?$query" else "")

    override fun toString(): String = withoutFragment + (if (fragment.isNotEmpty()) "#$fragment" else "")
}

object Urls {
    /** Parses an absolute http/https URL; anything else (mailto:, intent:, relative paths) gives null. */
    fun parse(raw: String?): ParsedUrl? {
        if (raw == null) return null
        val s = raw.trim()
        val sep = s.indexOf("://")
        if (sep <= 0) return null
        val scheme = s.substring(0, sep).lowercase()
        if (scheme != "http" && scheme != "https") return null
        var rest = s.substring(sep + 3)
        var fragment = ""
        rest.indexOf('#').takeIf { it >= 0 }?.let { fragment = rest.substring(it + 1); rest = rest.substring(0, it) }
        var query = ""
        rest.indexOf('?').takeIf { it >= 0 }?.let { query = rest.substring(it + 1); rest = rest.substring(0, it) }
        val slash = rest.indexOf('/')
        var authority = if (slash >= 0) rest.substring(0, slash) else rest
        val path = if (slash >= 0) rest.substring(slash) else "/"
        authority = authority.substringAfterLast('@') // drop any user:pass@
        if (authority.isEmpty()) return null
        var host = authority
        var port: Int? = null
        if (!authority.startsWith("[")) {
            val colon = authority.lastIndexOf(':')
            if (colon >= 0) {
                port = authority.substring(colon + 1).toIntOrNull() ?: return null
                host = authority.substring(0, colon)
            }
        }
        host = host.lowercase().trimEnd('.')
        if (host.isEmpty() || host.any { it.isWhitespace() }) return null
        if ((scheme == "http" && port == 80) || (scheme == "https" && port == 443)) port = null
        return ParsedUrl(scheme, host, port, path, query, fragment)
    }

    fun isHttp(raw: String?): Boolean = parse(raw) != null

    /** Resolves [href] against [base]: absolute, protocol-relative, root-relative, relative, ?query and #frag. */
    fun resolve(base: String, href: String): String? {
        val h = href.trim()
        if (h.isEmpty()) return null
        parse(h)?.let { return it.toString() }
        if (h.contains(':') && h.indexOf(':') < (h.indexOfFirst { it == '/' || it == '?' || it == '#' }.takeIf { it >= 0 } ?: h.length)) {
            return null // some other scheme (mailto:, javascript:, intent:)
        }
        val b = parse(base) ?: return null
        val raw = when {
            h.startsWith("//") -> "${b.scheme}:$h"
            h.startsWith("/") -> b.origin + h
            h.startsWith("?") -> b.origin + b.path + h
            h.startsWith("#") -> b.withoutFragment + h
            else -> b.origin + b.path.substringBeforeLast('/') + "/" + h
        }
        return parse(raw)?.let { it.copy(path = normalizePath(it.path)).toString() }
    }

    private fun normalizePath(path: String): String {
        val out = ArrayList<String>()
        val parts = path.split('/')
        for ((i, p) in parts.withIndex()) {
            when (p) {
                "." -> if (i == parts.lastIndex) out.add("")
                ".." -> { if (out.size > 1) out.removeAt(out.lastIndex); if (i == parts.lastIndex) out.add("") }
                else -> out.add(p)
            }
        }
        val joined = out.joinToString("/")
        return if (joined.startsWith("/")) joined else "/$joined"
    }

    /** Lower-case host with a leading "www." removed, or null when the URL is not http(s). */
    fun bareHost(url: String): String? = parse(url)?.host?.removePrefix("www.")

    /** Registrable-ish site: last two labels, three for common two-level suffixes such as co.uk. */
    fun siteOf(host: String): String {
        val parts = host.lowercase().removePrefix("www.").split('.').filter { it.isNotEmpty() }
        if (parts.size <= 2) return parts.joinToString(".")
        val secondLast = parts[parts.size - 2]
        val twoLevel = parts.last().length == 2 && secondLast in setOf("co", "com", "org", "net", "gov", "ac", "edu")
        return parts.takeLast(if (twoLevel) 3 else 2).joinToString(".")
    }

    /** True when [host] equals [domain] or is one of its subdomains. */
    fun hostMatches(host: String, domain: String): Boolean {
        val h = host.lowercase()
        val d = domain.lowercase()
        return h == d || h.endsWith(".$d")
    }

    fun queryParam(url: String, name: String): String? {
        val q = parse(url)?.query ?: return null
        for (pair in q.split('&')) {
            val k = pair.substringBefore('=')
            if (decode(k) == name) return decode(pair.substringAfter('=', ""))
        }
        return null
    }

    /** application/x-www-form-urlencoded style encoding (spaces become '+'). */
    fun encode(text: String): String {
        val sb = StringBuilder()
        for (b in text.encodeToByteArray()) {
            val c = b.toInt() and 0xff
            val ch = c.toChar()
            when {
                ch in 'a'..'z' || ch in 'A'..'Z' || ch in '0'..'9' || ch in "-_.~" -> sb.append(ch)
                ch == ' ' -> sb.append('+')
                else -> sb.append('%').append(HEX[c shr 4]).append(HEX[c and 0xf])
            }
        }
        return sb.toString()
    }

    fun decode(text: String): String {
        val bytes = ArrayList<Byte>(text.length)
        var i = 0
        while (i < text.length) {
            val c = text[i]
            if (c == '%' && i + 2 <= text.lastIndex) {
                val v = text.substring(i + 1, i + 3).toIntOrNull(16)
                if (v != null) { bytes.add(v.toByte()); i += 3; continue }
            }
            if (c == '+') bytes.add(' '.code.toByte())
            else c.toString().encodeToByteArray().forEach { bytes.add(it) }
            i++
        }
        return bytes.toByteArray().decodeToString()
    }

    private const val HEX = "0123456789ABCDEF"
}
