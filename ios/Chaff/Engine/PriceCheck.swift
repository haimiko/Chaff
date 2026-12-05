import Foundation

/// "Price check": does a site show this browser different prices once trackers know it? The same
/// product page is read in a persona's aged noise profile and in a brand-new empty profile, seconds
/// apart, on the same network, and the prices and trackers are compared. It never uses the user's
/// own browser or accounts, saves no screenshots, HAR files or cookies, and makes no IP lookup.
enum PriceCheck {
    static let MAX_URLS = 20

    static let SIGNAL_PRICING_TRACKER = "pricing_tracker"
    static let SIGNAL_PRICE_GAP = "price_gap"
    static let SIGNAL_MISMATCH = "structured_rendered_mismatch"

    /// Raw candidates as page.js `prices()` returns them.
    struct Raw: Equatable {
        var title: String
        var structured: [Named]
        var hydration: [Named]
        var rendered: [Double]
        var text: String
    }

    struct Named: Equatable {
        var name: String
        var price: Double
    }

    static func parseRaw(_ text: String?) -> Raw? {
        guard let o = JSON.object(text) else { return nil }
        func items(_ key: String) -> [Named] {
            ((o[key] as? [Any]) ?? []).compactMap { el in
                guard let e = el as? [String: Any], let p = number(e["price"]) else { return nil }
                return Named(name: (e["name"] as? String) ?? "", price: p)
            }
        }
        return Raw(
            title: (o["title"] as? String) ?? "",
            structured: items("structured"),
            hydration: items("hydration"),
            rendered: ((o["rendered"] as? [Any]) ?? []).compactMap { number($0) },
            text: (o["text"] as? String) ?? ""
        )
    }

    private static func number(_ v: Any?) -> Double? {
        if let n = v as? NSNumber, CFGetTypeID(n) != CFBooleanGetTypeID() { return n.doubleValue }
        if let s = v as? String { return Double(s) }
        return nil
    }

    private static func words(_ s: String) -> Set<String> {
        Set(s.lowercased().split(whereSeparator: { !(($0 >= "a" && $0 <= "z") || ($0 >= "0" && $0 <= "9")) })
            .map(String.init)
            .filter { $0.count >= 4 && $0.contains(where: { $0.isLetter }) })
    }

    /// Structured data first (named items must share a 4+ letter word with the title, when there is
    /// a title), then hydration JSON, then prices in the visible text. Up to 5 distinct prices.
    static func pickPrices(_ raw: Raw) -> (source: String, prices: [Double]) {
        let titleWords = words(raw.title)
        var structured = raw.structured
        if !titleWords.isEmpty && structured.contains(where: { !$0.name.trimmingCharacters(in: .whitespaces).isEmpty }) {
            structured = structured.filter {
                !$0.name.trimmingCharacters(in: .whitespaces).isEmpty && !words($0.name).isDisjoint(with: titleWords)
            }
        }
        func distinct(_ l: [Double]) -> [Double] {
            var out: [Double] = []
            for v in l.map(round2) where !out.contains(v) { out.append(v) }
            return Array(out.prefix(5))
        }
        if !structured.isEmpty { return ("structured", distinct(structured.map { $0.price })) }
        if !raw.hydration.isEmpty { return ("hydration", distinct(raw.hydration.map { $0.price })) }
        if !raw.rendered.isEmpty { return ("text", distinct(raw.rendered)) }
        return ("", [])
    }

    /// Builds one side's result from the page reading and the requests made while loading it.
    static func side(_ raw: Raw?, _ requests: [String], _ trackerList: TrackerList, error: String? = nil) -> PriceSide {
        var seen = Set<String>()
        let hits = requests.compactMap { trackerList.classify($0) }.filter { seen.insert($0.domain).inserted }
        let trackers = hits.map { $0.domain }
        let pricing = hits.filter { $0.category == "pricing" }.map { $0.domain }
        guard let raw = raw else {
            return PriceSide(trackers: trackers, pricingTrackers: pricing, error: error ?? "page could not be read")
        }
        let picked = pickPrices(raw)
        let blocked = Challenge.isChallenge(raw.title, picked.prices.isEmpty ? raw.text : nil)
        var rendered: [Double] = []
        for v in raw.rendered.map(round2) where !rendered.contains(v) { rendered.append(v) }
        return PriceSide(
            title: String(raw.title.prefix(120)),
            source: blocked ? "" : picked.source,
            prices: blocked ? [] : picked.prices,
            rendered: Array(rendered.prefix(5)),
            trackers: trackers,
            pricingTrackers: pricing,
            blocked: blocked,
            error: error
        )
    }

    /// Structured price that the visible text does not show (only when the page has both).
    static func mismatch(_ s: PriceSide) -> (Double, Double)? {
        guard s.source == "structured", let structured = s.prices.min(), let rendered = s.rendered.min() else { return nil }
        if s.rendered.contains(where: { abs($0 - structured) <= 0.01 }) { return nil }
        return abs(rendered - structured) >= 1.0 && rendered / structured >= 0.2 ? (structured, rendered) : nil
    }

    static func signals(_ noise: PriceSide, _ fresh: PriceSide) -> [String] {
        var out: [String] = []
        if !noise.pricingTrackers.isEmpty || !fresh.pricingTrackers.isEmpty { out.append(SIGNAL_PRICING_TRACKER) }
        if !noise.prices.isEmpty && noise.prices.count == fresh.prices.count {
            if abs(noise.prices.min()! - fresh.prices.min()!) >= 1.0 || abs(noise.prices.max()! - fresh.prices.max()!) >= 1.0 {
                out.append(SIGNAL_PRICE_GAP)
            }
        }
        if mismatch(noise) != nil || mismatch(fresh) != nil { out.append(SIGNAL_MISMATCH) }
        return out
    }

    /// Records a finished comparison: history (last 100), flagged domains (first reason kept), the count.
    static func record(_ s: ChaffState, _ r: PriceCheckRecord) -> ChaffState {
        var next = s
        let domain = Urls.bareHost(r.url) ?? r.url
        if !r.signals.isEmpty && s.flaggedDomains[domain] == nil { next.flaggedDomains[domain] = r.signals.joined(separator: ", ") }
        next.priceChecks = Array((s.priceChecks + [r]).suffix(100))
        next.stats.priceChecks += 1
        return next
    }

    /// Noise-minus-fresh gap in the cheapest price, or nil when either side has no price.
    static func gap(_ r: PriceCheckRecord) -> Double? {
        guard let n = r.noise.prices.min(), let f = r.fresh.prices.min() else { return nil }
        return round2(n - f)
    }

    struct Trend: Equatable {
        let url: String
        let readings: Int
        let latestGap: Double?
        let persistent: Bool
        let noiseHigher: Bool
    }

    /// Per URL: a gap is persistent when at least two readings with data show |gap| >= $1, in the
    /// same direction, and they are at least 60% of the readings with data.
    static func trends(_ records: [PriceCheckRecord]) -> [Trend] {
        var order: [String] = []
        var groups: [String: [PriceCheckRecord]] = [:]
        for r in records {
            if groups[r.url] == nil { order.append(r.url) }
            groups[r.url, default: []].append(r)
        }
        let out = order.map { url -> Trend in
            let rs = groups[url]!
            let gaps = rs.compactMap { gap($0) }
            let significant = gaps.filter { abs($0) >= 1.0 }
            let up = significant.filter { $0 > 0 }.count
            let down = significant.count - up
            let majority = max(up, down)
            return Trend(url: url, readings: rs.count, latestGap: gaps.last,
                         persistent: gaps.count >= 2 && majority >= 2 && Double(majority) / Double(gaps.count) >= 0.6,
                         noiseHigher: up >= down)
        }
        return out.enumerated().sorted { a, b in
            if a.element.persistent != b.element.persistent { return a.element.persistent }
            let ga = abs(a.element.latestGap ?? 0), gb = abs(b.element.latestGap ?? 0)
            if ga != gb { return ga > gb }
            return a.offset < b.offset
        }.map { $0.element }
    }

    /// Only http(s) URLs, deduplicated, at most `MAX_URLS`.
    static func cleanUrls(_ input: String) -> [String] {
        var out: [String] = []
        for part in input.split(whereSeparator: { $0.isWhitespace }) {
            if let u = Urls.parse(String(part))?.string, !out.contains(u) { out.append(u) }
            if out.count >= MAX_URLS { break }
        }
        return out
    }

    /// Rounds to cents, half to even (as Kotlin's round does on Android).
    static func round2(_ v: Double) -> Double { (v * 100).rounded(.toNearestOrEven) / 100 }
}

struct PriceSide: Codable, Equatable {
    var title = ""
    /// Which tier the prices came from: structured, hydration or text.
    var source = ""
    var prices: [Double] = []
    var rendered: [Double] = []
    var trackers: [String] = []
    var pricingTrackers: [String] = []
    var blocked = false
    var error: String? = nil

    init(title: String = "", source: String = "", prices: [Double] = [], rendered: [Double] = [], trackers: [String] = [],
         pricingTrackers: [String] = [], blocked: Bool = false, error: String? = nil) {
        self.title = title; self.source = source; self.prices = prices; self.rendered = rendered
        self.trackers = trackers; self.pricingTrackers = pricingTrackers; self.blocked = blocked; self.error = error
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        title = c.value(.title, ""); source = c.value(.source, ""); prices = c.value(.prices, [])
        rendered = c.value(.rendered, []); trackers = c.value(.trackers, []); pricingTrackers = c.value(.pricingTrackers, [])
        blocked = c.value(.blocked, false)
        error = (try? c.decodeIfPresent(String.self, forKey: .error)) ?? nil
    }
}

struct PriceCheckRecord: Codable, Equatable {
    var at: Int
    var url: String
    var personaId: String
    var noise: PriceSide
    var fresh: PriceSide
    var signals: [String] = []
}

extension PriceCheckRecord {
    /// Missing fields take their defaults (older or hand-written state files).
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        at = c.value(.at, 0); url = c.value(.url, ""); personaId = c.value(.personaId, "")
        noise = c.value(.noise, PriceSide()); fresh = c.value(.fresh, PriceSide()); signals = c.value(.signals, [])
    }
}
