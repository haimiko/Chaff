import Foundation

/// Optional linked accounts (LINKED-ACCOUNTS.md). The user signs in to their own ad-platform
/// accounts, by hand, in Chaff's separate "linked" browser profile; persona noise browsed in that
/// profile then reaches those accounts through the providers' pixels on third-party pages.
/// The app never types, reads or stores credentials, never loads the providers' own sites (except
/// Amazon product pages when Amazon is on), never clicks, submits or posts, and pauses a provider on
/// any sign-out, challenge or rate limit.
enum Provider: String, CaseIterable, Codable, Identifiable {
    case GOOGLE, MICROSOFT, TIKTOK, X, LINKEDIN, PINTEREST, AMAZON, META

    var id: String { rawValue }

    var label: String {
        switch self {
        case .GOOGLE: return "Google"
        case .MICROSOFT: return "Microsoft"
        case .TIKTOK: return "TikTok"
        case .X: return "X"
        case .LINKEDIN: return "LinkedIn"
        case .PINTEREST: return "Pinterest"
        case .AMAZON: return "Amazon"
        case .META: return "Meta (Facebook / Instagram)"
        }
    }

    /// Registrable domains that belong to the provider (its own sites; never browsed by automation).
    var domains: [String] {
        switch self {
        case .GOOGLE: return ["google.com", "youtube.com", "doubleclick.net", "googleadservices.com", "googlesyndication.com", "gstatic.com"]
        case .MICROSOFT: return ["microsoft.com", "live.com", "bing.com", "msn.com", "clarity.ms", "bat.bing.com"]
        case .TIKTOK: return ["tiktok.com", "tiktokcdn.com", "tiktokv.com"]
        case .X: return ["x.com", "twitter.com", "t.co", "twimg.com", "ads-twitter.com"]
        case .LINKEDIN: return ["linkedin.com", "licdn.com"]
        case .PINTEREST: return ["pinterest.com", "pinimg.com"]
        case .AMAZON: return ["amazon.com", "amazon-adsystem.com", "media-amazon.com"]
        case .META: return ["facebook.com", "facebook.net", "instagram.com", "fbcdn.net"]
        }
    }

    /// Where the user signs in, in the visible linked web view.
    var signInUrl: String {
        switch self {
        case .GOOGLE: return "https://accounts.google.com/"
        case .MICROSOFT: return "https://login.live.com/"
        case .TIKTOK: return "https://www.tiktok.com/login"
        case .X: return "https://x.com/i/flow/login"
        case .LINKEDIN: return "https://www.linkedin.com/login"
        case .PINTEREST: return "https://www.pinterest.com/login/"
        case .AMAZON: return "https://www.amazon.com/ap/signin"
        case .META: return "https://m.facebook.com/login/"
        }
    }

    /// Host whose cookies show the signed-in state.
    var cookieUrl: String {
        switch self {
        case .GOOGLE: return "https://www.google.com/"
        case .MICROSOFT: return "https://login.live.com/"
        case .TIKTOK: return "https://www.tiktok.com/"
        case .X: return "https://x.com/"
        case .LINKEDIN: return "https://www.linkedin.com/"
        case .PINTEREST: return "https://www.pinterest.com/"
        case .AMAZON: return "https://www.amazon.com/"
        case .META: return "https://www.facebook.com/"
        }
    }

    /// Cookie names that mean "signed in" (presence only; values are never read into logs).
    var loginCookies: [String] {
        switch self {
        case .GOOGLE: return ["SID", "__Secure-1PSID"]
        case .MICROSOFT: return ["MSPAuth", "MSPProf"]
        case .TIKTOK: return ["sessionid", "sessionid_ss"]
        case .X: return ["auth_token"]
        case .LINKEDIN: return ["li_at"]
        case .PINTEREST: return ["_pinterest_sess"]
        case .AMAZON: return ["at-main", "sess-at-main"]
        case .META: return ["c_user", "xs"]
        }
    }

    /// Where the user can look at what the provider inferred (opened in their own browser).
    var adPreferencesUrl: String {
        switch self {
        case .GOOGLE: return "https://myadcenter.google.com/"
        case .MICROSOFT: return "https://account.microsoft.com/privacy/ad-settings"
        case .TIKTOK: return "https://www.tiktok.com/setting/ads"
        case .X: return "https://x.com/settings/your_twitter_data/twitter_interests"
        case .LINKEDIN: return "https://www.linkedin.com/mypreferences/d/categories/ads"
        case .PINTEREST: return "https://www.pinterest.com/settings/privacy"
        case .AMAZON: return "https://www.amazon.com/adprefs"
        case .META: return "https://accountscenter.facebook.com/ad_preferences"
        }
    }

    /// False when the provider blocks sign-in inside embedded web views.
    var worksOnPhones: Bool { self != .GOOGLE }

    /// Accounts with payment methods or strict automation bans: an extra warning, off by default.
    var extraWarning: Bool { self == .AMAZON || self == .META }

    var risk: String {
        switch self {
        case .GOOGLE: return "Google blocks sign-in inside apps' web views, so it cannot be linked on a phone."
        case .MICROSOFT: return "Low to moderate. Severe if this is also your Windows, Outlook or OneDrive account."
        case .AMAZON: return "High: the account holds payment methods and Amazon's bot checks are strict. Use a secondary account."
        case .META: return "Highest: Meta's terms ban automated use and it restricts accounts for suspected automation. Use a secondary account only."
        default: return "Low to moderate."
        }
    }

    var value: String {
        switch self {
        case .GOOGLE: return "Highest reach (DoubleClick, YouTube)."
        case .MICROSOFT: return "Bing and Clarity tags are common on third-party sites."
        case .TIKTOK: return "TikTok Pixel; Ads settings list partner-shared activity."
        case .X: return "X pixel on some sites."
        case .LINKEDIN: return "LinkedIn Insight tag, common on business sites."
        case .PINTEREST: return "Pinterest tag on shopping and craft sites."
        case .AMAZON: return "Product-page visits feed recommendations and Amazon's ad network strongly."
        case .META: return "Meta Pixel is on a large share of sites."
        }
    }

    func owns(_ host: String) -> Bool { domains.contains { Urls.hostMatches(host, $0) } }

    static func byName(_ name: String) -> Provider? { Provider(rawValue: name) }
}

/// Network-layer rules for the linked profile. Pure functions, so every platform applies the same ones.
enum LinkedRules {
    static let DEFAULT_SESSIONS_PER_DAY = 4
    static let MAX_SESSIONS_PER_DAY = 8
    static let START_HOUR = 8
    static let END_HOUR = 23
    static let MIN_GAP_MS = 45 * 60_000
    /// Gap after an anonymous session before a linked one, so the two never run back to back.
    static let ANON_GAP_MS = 15 * 60_000

    static let blockedSegments: [String] = [
        "account", "accounts", "settings", "preferences", "profile", "payment", "payments", "billing", "wallet",
        "cart", "basket", "checkout", "order", "orders", "buy", "purchase", "subscribe", "subscription",
        "messages", "message", "messaging", "inbox", "chat", "compose", "post", "share", "tweet", "follow", "like",
        "comment", "reply", "signout", "sign-out", "logout", "log-out", "logoff", "delete", "remove", "unsubscribe",
        "login", "signin", "sign-in", "register", "signup", "join", "ap", "aclk",
    ]
    static let adClick = ["/aclk", "/pagead/aclk", "/pagead/conversion", "/clk", "/click"]

    enum Verdict: String, Equatable {
        case ALLOW, BLOCK_METHOD, BLOCK_PATH, BLOCK_AD_CLICK, BLOCK_PROVIDER_SITE
    }

    /// Decides one request made in the linked profile.
    /// - Non-GET navigations (form posts) are blocked.
    /// - Ad-click URLs are blocked everywhere.
    /// - Navigations to account, payment, cart, messaging, posting, follow/like, sign-out, delete
    ///   paths are blocked on every site; on providers' own domains every request to them is.
    /// - Main-frame navigations to providers' own sites are blocked, except Amazon product pages
    ///   when Amazon is linked.
    static func check(_ url: String, _ method: String, _ isMainFrame: Bool, _ linked: Set<Provider>) -> Verdict {
        guard let u = Urls.parse(url) else { return .BLOCK_PATH }
        let path = u.path.lowercased()
        if isMainFrame && method.uppercased() != "GET" { return .BLOCK_METHOD }
        if adClick.contains(where: { path == $0 || path.hasPrefix($0 + "/") || path.hasPrefix($0 + "?") }) ||
            (Urls.hostMatches(u.host, "googleadservices.com") && path.hasPrefix("/pagead/")) {
            return .BLOCK_AD_CLICK
        }
        let segments = path.split(separator: "/").map(String.init)
        let owner = Provider.allCases.first { $0.owns(u.host) }
        let badPath = segments.contains { blockedSegments.contains($0) }
        if badPath && (isMainFrame || owner != nil) { return .BLOCK_PATH }
        if isMainFrame, let owner = owner {
            let amazonProduct = owner == .AMAZON && linked.contains(.AMAZON) && (path.contains("/dp/") || path.hasPrefix("/gp/product/"))
            if !amazonProduct { return .BLOCK_PROVIDER_SITE }
        }
        return .ALLOW
    }

    /// Signed in when any of the provider's login cookies is present (names only; values never read into logs).
    static func signedIn(_ p: Provider, _ cookieNames: [String]) -> Bool { p.loginCookies.contains { cookieNames.contains($0) } }

    /// Why a linked session may not start now, or nil.
    static func blocker(_ s: LinkedState, _ now: Int, _ localHour: Int, _ today: String, _ lastAnonymousEndAt: Int) -> String? {
        let active = s.activeProviders()
        if active.isEmpty { return "No linked account is active" }
        if localHour < START_HOUR || localHour >= END_HOUR { return "Linked sessions run between \(START_HOUR):00 and \(END_HOUR):00" }
        if s.today.on(today).count >= min(MAX_SESSIONS_PER_DAY, max(1, s.sessionsPerDay)) { return "Today's \(s.sessionsPerDay) linked sessions are done" }
        if s.lastSessionAt > 0 && now - s.lastSessionAt < MIN_GAP_MS { return "At least 45 minutes between linked sessions" }
        if lastAnonymousEndAt > 0 && now - lastAnonymousEndAt < ANON_GAP_MS { return "Waiting a while after the last anonymous session" }
        return nil
    }

    enum PauseReason: String, Equatable {
        case SIGNED_OUT, CHALLENGE, RATE_LIMITED
        var text: String {
            switch self {
            case .SIGNED_OUT: return "signed out unexpectedly"
            case .CHALLENGE: return "showed a challenge or unusual-activity page"
            case .RATE_LIMITED: return "answered HTTP 429 (too many requests)"
            }
        }
    }

    /// After a linked session: which providers to pause. Signed out (cookie gone), a challenge page
    /// on the provider's own domain, or an HTTP 429 from it.
    static func pauseTriggers(_ active: Set<Provider>, _ signedInAfter: [Provider: Bool],
                              challengedHosts: [String], rateLimitedHosts: [String]) -> [Provider: PauseReason] {
        var out: [Provider: PauseReason] = [:]
        for p in Provider.allCases where active.contains(p) {
            if signedInAfter[p] == false {
                out[p] = .SIGNED_OUT
            } else if challengedHosts.contains(where: { p.owns($0) }) {
                out[p] = .CHALLENGE
            } else if rateLimitedHosts.contains(where: { p.owns($0) }) {
                out[p] = .RATE_LIMITED
            }
        }
        return out
    }

    /// Personas allowed on the linked profile: never sensitive ones.
    static func personaAllowed(_ p: Persona) -> Bool { !p.sensitive }

    static func recordSession(_ s: LinkedState, _ now: Int, _ today: String, _ entry: LinkedLogEntry) -> LinkedState {
        var next = s
        var d = s.today.on(today)
        d.count += 1
        next.today = d
        next.lastSessionAt = now
        next.log = Array((s.log + [entry]).suffix(200))
        return next
    }

    // MARK: - iOS content blocker

    /// WKWebView offers no per-request hook, so on iOS the subresource half of `check` (ad-click
    /// URLs anywhere; account, payment, posting... paths on the providers' own domains) is compiled
    /// into a WebKit content-blocker rule list. Navigations are checked with `check` itself.
    /// WebKit's URL filters have no alternation, hence one rule per pattern.
    static func contentRules() -> [[String: Any]] {
        func block(_ filter: String) -> [String: Any] { ["trigger": ["url-filter": filter], "action": ["type": "block"]] }
        func esc(_ s: String) -> String {
            var out = ""
            for ch in s {
                if ".+*?^$()[]{}|\\".contains(ch) { out.append("\\") }
                out.append(ch)
            }
            return out
        }
        var rules: [[String: Any]] = []
        let anyHost = "^https?://[^/]+"
        for p in adClick {
            rules.append(block(anyHost + esc(p) + "$"))
            rules.append(block(anyHost + esc(p) + "[/?#]"))
        }
        rules.append(block("^https?://([^/]*\\.)?googleadservices\\.com(:[0-9]+)?/pagead/"))
        var domains: [String] = []
        for p in Provider.allCases { for d in p.domains where !domains.contains(d) { domains.append(d) } }
        for d in domains {
            let host = "^https?://([^/]*\\.)?" + esc(d) + "(:[0-9]+)?(/[^?#]*)?/"
            for seg in blockedSegments {
                rules.append(block(host + esc(seg) + "$"))
                rules.append(block(host + esc(seg) + "[/?#]"))
            }
        }
        return rules
    }

    static func contentRulesJSON() -> String {
        let data = (try? JSONSerialization.data(withJSONObject: contentRules(), options: [.sortedKeys])) ?? Data("[]".utf8)
        return String(decoding: data, as: UTF8.self)
    }

    /// Stops a page's own scripts from submitting forms in the linked profile (belt and braces:
    /// non-GET navigations are refused as well).
    static let noSubmitScript =
        "document.addEventListener('submit',function(e){e.preventDefault();e.stopImmediatePropagation();},true);" +
        "try{HTMLFormElement.prototype.submit=function(){};HTMLFormElement.prototype.requestSubmit=function(){};}catch(e){}"
}

struct ProviderState: Codable, Equatable {
    /// The user ticked the consent screen.
    var consented = false
    /// Linked and switched on.
    var enabled = false
    /// Set when paused automatically; the user re-enables by hand.
    var pausedReason: String? = nil
    var pausedAt = 0

    init(consented: Bool = false, enabled: Bool = false, pausedReason: String? = nil, pausedAt: Int = 0) {
        self.consented = consented; self.enabled = enabled; self.pausedReason = pausedReason; self.pausedAt = pausedAt
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        consented = c.value(.consented, false); enabled = c.value(.enabled, false)
        pausedReason = (try? c.decodeIfPresent(String.self, forKey: .pausedReason)) ?? nil
        pausedAt = c.value(.pausedAt, 0)
    }
}

struct LinkedLogEntry: Codable, Equatable {
    var at: Int
    var personaId: String
    var providers: [String]
    var domains: [String]
    var pages: Int
    var note: String = ""
}

extension LinkedLogEntry {
    /// Missing fields take their defaults (older or hand-written state files).
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        at = c.value(.at, 0); personaId = c.value(.personaId, ""); providers = c.value(.providers, [])
        domains = c.value(.domains, []); pages = c.value(.pages, 0); note = c.value(.note, "")
    }
}

struct LinkedState: Codable, Equatable {
    var providers: [String: ProviderState] = [:]
    var sessionsPerDay = LinkedRules.DEFAULT_SESSIONS_PER_DAY
    var today = DayCount()
    var lastSessionAt = 0
    var log: [LinkedLogEntry] = []

    init() {}

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        providers = c.value(.providers, [:])
        sessionsPerDay = c.value(.sessionsPerDay, LinkedRules.DEFAULT_SESSIONS_PER_DAY)
        today = c.value(.today, DayCount())
        lastSessionAt = c.value(.lastSessionAt, 0)
        log = c.value(.log, [])
    }

    func provider(_ p: Provider) -> ProviderState { providers[p.rawValue] ?? ProviderState() }

    func with(_ p: Provider, _ f: (ProviderState) -> ProviderState) -> LinkedState {
        var next = self
        next.providers[p.rawValue] = f(provider(p))
        return next
    }

    /// Enabled, not paused, and usable on this platform.
    func activeProviders() -> Set<Provider> {
        Set(Provider.allCases.filter {
            let st = provider($0)
            return $0.worksOnPhones && st.consented && st.enabled && st.pausedReason == nil
        })
    }
}
