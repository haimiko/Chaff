import Foundation

/// A parsed absolute http(s) URL. Small on purpose and identical in behaviour to the Android
/// engine's parser, so both platforms judge links and hosts the same way.
struct ParsedUrl: Equatable {
    var scheme: String
    var host: String
    var port: Int?
    var path: String
    var query: String
    var fragment: String

    var origin: String { "\(scheme)://\(host)" + (port.map { ":\($0)" } ?? "") }

    /// The full URL without its #fragment.
    var withoutFragment: String { origin + path + (query.isEmpty ? "" : "?\(query)") }

    var string: String { withoutFragment + (fragment.isEmpty ? "" : "#\(fragment)") }
}

enum Urls {
    /// Parses an absolute http/https URL; anything else (mailto:, javascript:, relative paths) gives nil.
    static func parse(_ raw: String?) -> ParsedUrl? {
        guard let raw = raw else { return nil }
        let s = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let sepRange = s.range(of: "://"), sepRange.lowerBound > s.startIndex else { return nil }
        let scheme = s[s.startIndex..<sepRange.lowerBound].lowercased()
        guard scheme == "http" || scheme == "https" else { return nil }
        var rest = String(s[sepRange.upperBound...])
        var fragment = ""
        if let i = rest.firstIndex(of: "#") { fragment = String(rest[rest.index(after: i)...]); rest = String(rest[..<i]) }
        var query = ""
        if let i = rest.firstIndex(of: "?") { query = String(rest[rest.index(after: i)...]); rest = String(rest[..<i]) }
        var authority: String
        let path: String
        if let slash = rest.firstIndex(of: "/") {
            authority = String(rest[..<slash])
            path = String(rest[slash...])
        } else {
            authority = rest
            path = "/"
        }
        if let at = authority.lastIndex(of: "@") { authority = String(authority[authority.index(after: at)...]) } // drop user:pass@
        if authority.isEmpty { return nil }
        var host = authority
        var port: Int? = nil
        if !authority.hasPrefix("[") {
            if let colon = authority.lastIndex(of: ":") {
                guard let p = Int(authority[authority.index(after: colon)...]) else { return nil }
                port = p
                host = String(authority[..<colon])
            }
        }
        host = host.lowercased()
        while host.hasSuffix(".") { host.removeLast() }
        if host.isEmpty || host.contains(where: { $0.isWhitespace }) { return nil }
        if (scheme == "http" && port == 80) || (scheme == "https" && port == 443) { port = nil }
        return ParsedUrl(scheme: scheme, host: host, port: port, path: path, query: query, fragment: fragment)
    }

    static func isHttp(_ raw: String?) -> Bool { parse(raw) != nil }

    /// Resolves `href` against `base`: absolute, protocol-relative, root-relative, relative, ?query and #frag.
    static func resolve(_ base: String, _ href: String) -> String? {
        let h = href.trimmingCharacters(in: .whitespacesAndNewlines)
        if h.isEmpty { return nil }
        if let p = parse(h) { return p.string }
        if let colon = h.firstIndex(of: ":") {
            let firstSep = h.firstIndex(where: { $0 == "/" || $0 == "?" || $0 == "#" }) ?? h.endIndex
            if colon < firstSep { return nil } // some other scheme (mailto:, javascript:, tel:)
        }
        guard let b = parse(base) else { return nil }
        let raw: String
        if h.hasPrefix("//") {
            raw = "\(b.scheme):\(h)"
        } else if h.hasPrefix("/") {
            raw = b.origin + h
        } else if h.hasPrefix("?") {
            raw = b.origin + b.path + h
        } else if h.hasPrefix("#") {
            raw = b.withoutFragment + h
        } else {
            let dir = b.path.lastIndex(of: "/").map { String(b.path[..<$0]) } ?? ""
            raw = b.origin + dir + "/" + h
        }
        guard var p = parse(raw) else { return nil }
        p.path = normalizePath(p.path)
        return p.string
    }

    private static func normalizePath(_ path: String) -> String {
        var out: [String] = []
        let parts = path.components(separatedBy: "/")
        for (i, p) in parts.enumerated() {
            let last = i == parts.count - 1
            switch p {
            case ".": if last { out.append("") }
            case "..":
                if out.count > 1 { out.removeLast() }
                if last { out.append("") }
            default: out.append(p)
            }
        }
        let joined = out.joined(separator: "/")
        return joined.hasPrefix("/") ? joined : "/" + joined
    }

    /// Lower-case host with a leading "www." removed, or nil when the URL is not http(s).
    static func bareHost(_ url: String) -> String? {
        guard let h = parse(url)?.host else { return nil }
        return h.hasPrefix("www.") ? String(h.dropFirst(4)) : h
    }

    /// Registrable-ish site: last two labels, three for common two-level suffixes such as co.uk.
    static func siteOf(_ host: String) -> String {
        var h = host.lowercased()
        if h.hasPrefix("www.") { h = String(h.dropFirst(4)) }
        let parts = h.split(separator: ".", omittingEmptySubsequences: true).map(String.init)
        if parts.count <= 2 { return parts.joined(separator: ".") }
        let secondLast = parts[parts.count - 2]
        let twoLevel = parts.last!.count == 2 && ["co", "com", "org", "net", "gov", "ac", "edu"].contains(secondLast)
        return parts.suffix(twoLevel ? 3 : 2).joined(separator: ".")
    }

    /// True when `host` equals `domain` or is one of its subdomains.
    static func hostMatches(_ host: String, _ domain: String) -> Bool {
        let h = host.lowercased()
        let d = domain.lowercased()
        return h == d || h.hasSuffix("." + d)
    }

    static func queryParam(_ url: String, _ name: String) -> String? {
        guard let q = parse(url)?.query else { return nil }
        for pair in q.components(separatedBy: "&") {
            let k = pair.firstIndex(of: "=").map { String(pair[..<$0]) } ?? pair
            if decode(k) == name {
                let v = pair.firstIndex(of: "=").map { String(pair[pair.index(after: $0)...]) } ?? ""
                return decode(v)
            }
        }
        return nil
    }

    /// application/x-www-form-urlencoded style encoding (spaces become '+').
    static func encode(_ text: String) -> String {
        let hex = Array("0123456789ABCDEF")
        var out = ""
        for b in Array(text.utf8) {
            let ch = Character(UnicodeScalar(b))
            if (b >= 0x61 && b <= 0x7a) || (b >= 0x41 && b <= 0x5a) || (b >= 0x30 && b <= 0x39) || "-_.~".contains(ch) {
                out.append(ch)
            } else if b == 0x20 {
                out.append("+")
            } else {
                out.append("%")
                out.append(hex[Int(b >> 4)])
                out.append(hex[Int(b & 0xf)])
            }
        }
        return out
    }

    static func decode(_ text: String) -> String {
        var bytes: [UInt8] = []
        let chars = Array(text)
        var i = 0
        while i < chars.count {
            let c = chars[i]
            if c == "%", i + 2 <= chars.count - 1, let v = UInt8(String(chars[i + 1...i + 2]), radix: 16) {
                bytes.append(v)
                i += 3
                continue
            }
            if c == "+" { bytes.append(0x20) } else { bytes.append(contentsOf: Array(String(c).utf8)) }
            i += 1
        }
        return String(decoding: bytes, as: UTF8.self)
    }
}
