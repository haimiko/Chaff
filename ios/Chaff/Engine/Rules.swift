import Foundation

/// Random numbers for the engine: the system generator in the app, a seeded SplitMix64 in tests.
final class Rng {
    private var state: UInt64
    private let seeded: Bool

    init(seed: UInt64) { state = seed; seeded = true }
    private init() { state = 0; seeded = false }
    static func system() -> Rng { Rng() }

    func nextUInt64() -> UInt64 {
        if !seeded { return UInt64.random(in: UInt64.min...UInt64.max) }
        state &+= 0x9E37_79B9_7F4A_7C15
        var z = state
        z = (z ^ (z >> 30)) &* 0xBF58_476D_1CE4_E5B9
        z = (z ^ (z >> 27)) &* 0x94D0_49BB_1331_11EB
        return z ^ (z >> 31)
    }

    /// Uniform in [0, 1).
    func nextDouble() -> Double { Double(nextUInt64() >> 11) * (1.0 / 9_007_199_254_740_992.0) }

    /// Uniform in 0..<n (n > 0).
    func nextInt(_ n: Int) -> Int {
        precondition(n > 0)
        return Int(nextUInt64() % UInt64(n))
    }

    func shuffled<T>(_ items: [T]) -> [T] {
        var a = items
        if a.count < 2 { return a }
        for i in stride(from: a.count - 1, to: 0, by: -1) { a.swapAt(i, nextInt(i + 1)) }
        return a
    }
}

/// Which followed links are safe, and which pages are bot challenges. Shared by every platform.
enum LinkRules {
    private static let blockedSegments: Set<String> = [
        "ad", "ads", "sponsored", "affiliate", "affiliates", "cart", "checkout", "basket", "login", "log-in",
        "signin", "sign-in", "signup", "sign-up", "register", "account", "my-account", "subscribe", "donate",
        "logout", "password", "sspa", "download", "downloads",
    ]
    private static let blockedSubstrings = [
        "advert", "sponsor", "affiliate", "doubleclick", "partner", "utm_source", "clickid", "gclid", "fbclid",
    ]
    private static let fileExtensions: Set<String> = [
        "pdf", "zip", "exe", "apk", "dmg", "msi", "mp3", "mp4", "mov", "avi", "jpg", "jpeg", "png", "gif", "webp",
        "svg", "doc", "docx", "xls", "xlsx", "ppt", "pptx", "rar", "7z", "gz", "tar", "iso", "ics",
    ]

    /// A link may be followed only when it stays on the same host, is not the current page, is not
    /// marked sponsored/nofollow, and does not look like an ad, sign-in, shop checkout or file download.
    static func isSafeInternalLink(_ currentUrl: String, _ href: String, rel: String? = nil) -> Bool {
        guard let cur = Urls.parse(currentUrl), let t = Urls.parse(href) else { return false }
        if t.host != cur.host { return false }
        if t.withoutFragment == cur.withoutFragment { return false }
        let relTokens = (rel ?? "").lowercased().split(whereSeparator: { $0 == " " || $0 == "\t" }).map(String.init)
        if relTokens.contains("sponsored") || relTokens.contains("nofollow") || relTokens.contains("ugc") { return false }
        let path = t.path.lowercased()
        let segments = path.split(separator: "/").map(String.init)
        if segments.contains(where: { blockedSegments.contains($0) }) { return false }
        let query = t.query.lowercased()
        if blockedSubstrings.contains(where: { path.contains($0) || query.contains($0) }) { return false }
        if let last = segments.last, let dot = last.lastIndex(of: ".") {
            let ext = String(last[last.index(after: dot)...])
            if fileExtensions.contains(ext) { return false }
        }
        return true
    }
}

enum Challenge {
    private static let phrases = [
        "access denied", "are you a human", "are you a robot", "verify you are human", "verifying you are human",
        "unusual traffic", "enable javascript and cookies", "robot check", "just a moment", "attention required",
        "client challenge", "press and hold", "press & hold", "captcha", "type the characters you see",
        "not a robot", "security check", "request blocked", "pardon our interruption", "checking your browser",
        "one more step", "bot detection",
    ]

    /// True when the page looks like a bot check. Chaff never tries to get past one: the visit is
    /// abandoned and the site takes a strike, so repeatedly challenged sites drop out of rotation.
    static func isChallenge(_ title: String?, _ bodyStart: String?) -> Bool {
        let t = (title ?? "").lowercased()
        if phrases.contains(where: { t.contains($0) }) { return true }
        let b = String((bodyStart ?? "").prefix(2000)).lowercased()
        return b.count < 2000 && phrases.contains(where: { b.contains($0) })
    }
}

/// Weighted random picking. Items with weight <= 0 are never picked.
enum Weighted {
    static func pickIndex(_ weights: [Double], _ rng: Rng) -> Int? {
        let ws = weights.map { max(0.0, $0) }
        let total = ws.reduce(0, +)
        if total <= 0 { return nil }
        var r = rng.nextDouble() * total
        for (i, w) in ws.enumerated() where w > 0 {
            r -= w
            if r < 0 { return i }
        }
        return ws.lastIndex(where: { $0 > 0 })
    }

    static func pick<T>(_ items: [T], _ weight: (T) -> Double, _ rng: Rng) -> T? {
        pickIndex(items.map(weight), rng).map { items[$0] }
    }

    /// Full ordering by repeated weighted picks without replacement (heavier items tend to come first).
    static func shuffle<T>(_ items: [T], _ weight: (T) -> Double, _ rng: Rng) -> [T] {
        var pool = items
        var out: [T] = []
        out.reserveCapacity(items.count)
        while !pool.isEmpty {
            guard let i = pickIndex(pool.map { max(weight($0), 1e-9) }, rng) else { break }
            out.append(pool.remove(at: i))
        }
        return out
    }
}
