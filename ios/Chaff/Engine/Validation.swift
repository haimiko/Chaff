import Foundation

/// Shared pieces of tracker-noise validation (VALIDATION.md levels 1-3): counting, ID-sync
/// detection, counter agreement, ad landing domains and the retargeting probe statistics.
/// Reports never hold cookie values (hashed by the platform), IP addresses or device identifiers.
enum Validation {
    /// Same rules as the desktop and Android builds, so results compare across platforms.
    static let ID_PARAM = try! NSRegularExpression(
        pattern: "^(id|uid|gid|puid|tdid|cid|uuid|buyeruid|bidder_?uid|partner_?u?id|external_?u?id|user_?id|ext_?uid|google_gid|google_push|redir_?uid|dsp_?id)$",
        options: [.caseInsensitive])
    static let AGREEMENT_MIN = 0.9
    static let PERSIST_MIN = 0.8
    static let MIN_ID_COOKIES = 3

    private static func matches(_ re: NSRegularExpression, _ s: String) -> Bool {
        re.firstMatch(in: s, range: NSRange(s.startIndex..., in: s)) != nil
    }

    private static let pathScheme = try! NSRegularExpression(pattern: "^/t/([a-z0-9.-]+\\.test)(/.*)?$")

    /// Level 1 on phones: fake tracker hosts are reached through the fixture's own address as
    /// `/t/<host>/<path>`. Turns such a URL back into `http://<host>/<path>`; other URLs unchanged.
    static func unwrapPathScheme(_ url: String) -> String {
        guard let u = Urls.parse(url) else { return url }
        let p = u.path
        guard let m = pathScheme.firstMatch(in: p, range: NSRange(p.startIndex..., in: p)),
              let hostRange = Range(m.range(at: 1), in: p) else { return url }
        var rest = "/"
        if let r = Range(m.range(at: 2), in: p), !p[r].isEmpty { rest = String(p[r]) }
        if !u.query.isEmpty { rest += "?" + u.query }
        return "http://\(p[hostRange])\(rest)"
    }

    struct Tally: Equatable {
        let total: Int
        let byKey: [String: Int]
        let byCategory: [String: Int]
    }

    /// Every tracker request (not deduplicated), by tracker key and by category.
    static func tally(_ urls: [String], _ trackers: TrackerList) -> Tally {
        let hits = urls.compactMap { trackers.classify($0) }
        var byKey: [String: Int] = [:]
        var byCat: [String: Int] = [:]
        for h in hits { byKey[h.domain, default: 0] += 1; byCat[h.category, default: 0] += 1 }
        return Tally(total: hits.count, byKey: byKey, byCategory: byCat)
    }

    /// A request and where it came from: its Referer, or the frame that made it.
    struct Req: Equatable {
        let url: String
        let from: String?
    }

    /// ID-sync calls: a request to one classified tracker, made from another tracker's page or
    /// frame, carrying an ID-like parameter (6+ characters). Returns "from -> to" key pairs.
    static func syncPairs(_ reqs: [Req], _ trackers: TrackerList) -> [String] {
        reqs.compactMap { r in
            guard let to = trackers.classify(r.url), let fromUrl = r.from, let from = trackers.classify(fromUrl) else { return nil }
            if from.domain == to.domain { return nil }
            guard let q = Urls.parse(r.url)?.query else { return nil }
            let idParam = q.components(separatedBy: "&").contains { kv in
                let k = kv.firstIndex(of: "=").map { String(kv[..<$0]) } ?? kv
                let v = Urls.decode(kv.firstIndex(of: "=").map { String(kv[kv.index(after: $0)...]) } ?? "")
                return matches(ID_PARAM, k) && v.count >= 6
            }
            return idParam ? "\(from.domain) -> \(to.domain)" : nil
        }
    }

    /// 1 - |a-b| / max(a, b): 1.0 when both counters saw the same number of tracker domains.
    static func agreement(_ a: Int, _ b: Int) -> Double { a == 0 && b == 0 ? 1.0 : 1.0 - Double(abs(a - b)) / Double(max(a, b)) }

    static func pct(_ x: Double) -> Double { (x * 1000).rounded(.toNearestOrEven) / 10 }

    private static let notId = try! NSRegularExpression(pattern: "^(true|false|null|undefined|\\d{1,10})$", options: [.caseInsensitive])

    /// A cookie value is ID-like when it is long and not a flag or small number.
    static func isIdLike(_ value: String) -> Bool { value.count >= 8 && !matches(notId, value) }

    /// counter.js reports minus requests that never connected: a failed load can leave a Resource
    /// Timing entry that looks like an answered one. Each failed URL removes one report of that URL
    /// not marked surely answered (the same rule as the desktop and Android builds).
    static func reconcile(_ reports: [FrameReport], _ failedUrls: [String]) -> [String] {
        var left: [String: Int] = [:]
        for u in failedUrls { left[u, default: 0] += 1 }
        var out: [String] = []
        for r in reports {
            for (i, u) in r.urls.enumerated() {
                let sure = i < r.answered.count && r.answered[i] == true
                let n = left[u] ?? 0
                if !sure && n > 0 { left[u] = n - 1 } else { out.append(u) }
            }
        }
        return out
    }

    /// `urls` minus `failedUrls`, one for one.
    static func connected(_ urls: [String], _ failedUrls: [String]) -> [String] {
        var left: [String: Int] = [:]
        for u in failedUrls { left[u, default: 0] += 1 }
        return urls.filter { u in
            let n = left[u] ?? 0
            if n > 0 { left[u] = n - 1; return false }
            return true
        }
    }

    // MARK: first-party tracker IDs

    /// First-party cookies that trackers' scripts set on the site's own domain to keep a stable ID
    /// where third-party cookies do not reach. Name prefix -> who reads it.
    static let FIRST_PARTY_IDS: [(String, String)] = [
        ("_ga", "Google Analytics"), ("_gid", "Google Analytics"), ("_gcl_", "Google Ads"), ("__gads", "Google Ad Manager"),
        ("__gpi", "Google Ad Manager"), ("_fbp", "Meta"), ("_ttp", "TikTok"), ("_pin_unauth", "Pinterest"),
        ("_uetvid", "Microsoft Ads"), ("_uetsid", "Microsoft Ads"), ("_clck", "Microsoft Clarity"), ("__qca", "Quantcast"),
        ("_scid", "Snap"), ("_rdt_uuid", "Reddit"), ("_lc2_fpi", "LinkedIn"), ("cto_bundle", "Criteo"),
        ("_lr_env", "LiveRamp"), ("panoramaId", "Lotame"), ("_cc_id", "Lotame"), ("id5id", "ID5"),
        ("_pubcid", "SharedID (Prebid)"), ("sharedid", "SharedID (Prebid)"), ("_hjSessionUser", "Hotjar"),
        ("ajs_anonymous_id", "Segment"), ("_parsely_visitor", "Parse.ly"), ("permutive-id", "Permutive"),
    ]

    static func firstPartyIdOwner(_ cookieName: String) -> String? {
        FIRST_PARTY_IDS.first { cookieName.hasPrefix($0.0) }?.1
    }

    /// The parts of a cookie value that trackers send on as an ID (e.g. _ga "GA1.1.123.456" -> "123.456").
    static func idForms(_ name: String, _ value: String) -> [String] {
        let v = value.trimmingCharacters(in: CharacterSet(charactersIn: "\""))
        var out: [String] = []
        if name.hasPrefix("_ga") || name.hasPrefix("_gcl_") {
            let tail = v.components(separatedBy: ".").suffix(2).joined(separator: ".")
            if tail.count >= 8 { out.append(tail) }
        }
        if isIdLike(v) && !out.contains(v) { out.append(v) }
        return out
    }

    /// True when one of the cookie's ID forms appears in `url` (raw or URL-decoded).
    static func carriesId(_ url: String, _ forms: [String]) -> Bool {
        let decoded = Urls.decode(url)
        return forms.contains { $0.count >= 8 && (url.contains($0) || decoded.contains($0)) }
    }

    // MARK: level 3: retargeting probe

    private static let landingParams = ["adurl", "url", "u", "dest", "ds_dest_url", "redirect", "rurl", "clickurl", "lp", "landing"]

    /// The advertiser's domain behind an ad link, read from the link itself: the destination
    /// carried in the click URL (adurl=, url=...), or the link's own host when it is not an ad
    /// server. Never requested: fetching an ad's click URL would register a click.
    static func landingDomain(_ href: String, _ trackers: TrackerList) -> String? {
        guard let u = Urls.parse(href) else { return nil }
        for k in landingParams {
            guard let v = Urls.queryParam(href, k), let dest = Urls.parse(v) else { continue }
            if !trackers.isTrackerHost(dest.host) { return Urls.siteOf(dest.host) }
        }
        return trackers.isTrackerHost(u.host) ? nil : Urls.siteOf(u.host)
    }

    /// Sites that show up in ad slots without being the advertiser: ad platforms' own "why this
    /// ad" / ad-choices pages and content-recommendation networks' hosting domains.
    static let AD_INTERMEDIARIES: Set<String> = [
        "google.com", "adssettings.google.com", "taboola.com", "tblcontent.com", "outbrain.com",
        "aboutads.info", "youradchoices.com", "youronlinechoices.com", "adchoices.com", "criteo.com",
    ]

    /// The advertiser behind an ad link seen on `pageUrl`: its landing domain, unless that is the
    /// publisher itself (house promos in ad slots) or an ad intermediary.
    static func advertiserOf(_ href: String, _ pageUrl: String, _ trackers: TrackerList) -> String? {
        guard let d = landingDomain(href, trackers) else { return nil }
        let publisher = Urls.parse(pageUrl).map { Urls.siteOf($0.host) }
        if d == publisher || AD_INTERMEDIARIES.contains(d) { return nil }
        return d
    }

    /// Interest of an advertiser domain: the table first, then keywords in the domain name.
    static func interestOf(_ domain: String, _ cfg: ProbeConfig) -> String? {
        if let i = cfg.advertisers[domain] { return i }
        for key in cfg.keywords.keys.sorted() where cfg.keywords[key]!.contains(where: { domain.contains($0) }) { return key }
        return nil
    }

    /// One-sided two-proportion z-test: are seeded-interest ads more frequent in the noise profile
    /// than in control? Returns z (0 when either side has no ads).
    static func twoProportionZ(_ hits1: Int, _ n1: Int, _ hits2: Int, _ n2: Int) -> Double {
        if n1 == 0 || n2 == 0 { return 0 }
        let p1 = Double(hits1) / Double(n1)
        let p2 = Double(hits2) / Double(n2)
        let p = Double(hits1 + hits2) / Double(n1 + n2)
        let se = (p * (1 - p) * (1.0 / Double(n1) + 1.0 / Double(n2))).squareRoot()
        return se == 0 ? 0 : (p1 - p2) / se
    }

    static let Z_PASS = 1.645 // one-sided, 5%
    static let MIN_DAYS = 3

    /// Adds one probe cycle's observations to the running tally.
    static func addCycle(_ s: ProbeState, _ cycle: ProbeCycle) -> ProbeState {
        var next = s
        next.cycles = Array((s.cycles + [cycle]).suffix(60))
        return next
    }

    struct Verdict: Equatable {
        let days: Int
        let noiseAds: Int
        let noiseMatched: Int
        let controlAds: Int
        let controlMatched: Int
        let z: Double
        let perInterest: [String: [Int]]
        let pass: Bool?
    }

    /// The running result; pass is nil until `MIN_DAYS` days of probes exist.
    static func verdict(_ s: ProbeState, _ seededInterests: Set<String>, msPerDay: Int = 86_400_000) -> Verdict {
        let cycles = s.cycles
        let days = cycles.isEmpty ? 0 : (cycles.last!.at - cycles.first!.at) / msPerDay + 1
        let noise = cycles.flatMap { $0.noise.map { $0.interest } }
        let control = cycles.flatMap { $0.control.map { $0.interest } }
        let nm = noise.filter { $0 != nil && seededInterests.contains($0!) }.count
        let cm = control.filter { $0 != nil && seededInterests.contains($0!) }.count
        let z = twoProportionZ(nm, noise.count, cm, control.count)
        var per: [String: [Int]] = [:]
        for i in seededInterests { per[i] = [noise.filter { $0 == i }.count, control.filter { $0 == i }.count] }
        return Verdict(days: days, noiseAds: noise.count, noiseMatched: nm, controlAds: control.count, controlMatched: cm,
                       z: (z * 100).rounded(.toNearestOrEven) / 100, perInterest: per, pass: days < MIN_DAYS ? nil : z >= Z_PASS)
    }
}

/// Level 3 configuration (validation/probes.json): what to seed, where to look, how to label ads.
struct ProbeConfig: Codable, Equatable {
    /// Persona id -> product pages on retailers that retarget.
    var seeds: [String: [String]] = [:]
    /// Ad-carrying pages both profiles load on each probe.
    var probes: [String] = []
    /// Advertiser registrable domain -> interest.
    var advertisers: [String: String] = [:]
    /// Interest -> words that mark an advertiser domain as that interest.
    var keywords: [String: [String]] = [:]
    /// Persona id -> the interest its noise should produce.
    var personaInterest: [String: String] = [:]

    init(seeds: [String: [String]] = [:], probes: [String] = [], advertisers: [String: String] = [:],
         keywords: [String: [String]] = [:], personaInterest: [String: String] = [:]) {
        self.seeds = seeds; self.probes = probes; self.advertisers = advertisers; self.keywords = keywords; self.personaInterest = personaInterest
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        seeds = c.value(.seeds, [:]); probes = c.value(.probes, []); advertisers = c.value(.advertisers, [:])
        keywords = c.value(.keywords, [:]); personaInterest = c.value(.personaInterest, [:])
    }

    static func parse(_ text: String) throws -> ProbeConfig { try JSONDecoder().decode(ProbeConfig.self, from: Data(text.utf8)) }
}

struct AdSeen: Codable, Equatable {
    var domain: String
    var interest: String? = nil
}

struct ProbeCycle: Codable, Equatable {
    var at: Int
    var noise: [AdSeen] = []
    var control: [AdSeen] = []
    var pages = 0
}

struct ProbeState: Codable, Equatable {
    var startedAt = 0
    var seededPersonas: [String] = []
    var seedVisits = 0
    var lastSeedDay = ""
    var cycles: [ProbeCycle] = []
    /// iOS: when the last probe cycle ran (the app runs one at most every 12 hours).
    var lastCycleAt = 0

    init(startedAt: Int = 0, seededPersonas: [String] = [], seedVisits: Int = 0, lastSeedDay: String = "", cycles: [ProbeCycle] = [], lastCycleAt: Int = 0) {
        self.startedAt = startedAt; self.seededPersonas = seededPersonas; self.seedVisits = seedVisits
        self.lastSeedDay = lastSeedDay; self.cycles = cycles; self.lastCycleAt = lastCycleAt
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        startedAt = c.value(.startedAt, 0); seededPersonas = c.value(.seededPersonas, []); seedVisits = c.value(.seedVisits, 0)
        lastSeedDay = c.value(.lastSeedDay, ""); cycles = c.value(.cycles, []); lastCycleAt = c.value(.lastCycleAt, 0)
    }
}
