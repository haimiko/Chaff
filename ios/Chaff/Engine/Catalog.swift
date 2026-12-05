import Foundation

struct Persona: Codable, Equatable, Hashable, Identifiable {
    var id: String
    var name: String
    var emoji: String = ""
    var blurb: String = ""
    /// The persona's public pages ("urls" in the shared catalogue).
    var sites: [String] = []
    var searches: [String] = []
    /// Health, pregnancy, money and similar themes: never on by default.
    var sensitive: Bool = false
    /// On after a fresh install.
    var defaultOn: Bool = false

    enum CodingKeys: String, CodingKey {
        case id, name, emoji, blurb, searches, sensitive, defaultOn
        case sites = "urls"
    }

    init(id: String, name: String, emoji: String = "", blurb: String = "",
         sites: [String] = [], searches: [String] = [], sensitive: Bool = false, defaultOn: Bool = false) {
        self.id = id; self.name = name; self.emoji = emoji; self.blurb = blurb
        self.sites = sites; self.searches = searches; self.sensitive = sensitive; self.defaultOn = defaultOn
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        name = try c.decode(String.self, forKey: .name)
        emoji = c.value(.emoji, "")
        blurb = c.value(.blurb, "")
        sites = c.value(.sites, [])
        searches = c.value(.searches, [])
        sensitive = c.value(.sensitive, false)
        defaultOn = c.value(.defaultOn, false)
    }

    func with(_ f: (inout Persona) -> Void) -> Persona { var p = self; f(&p); return p }
}

/// The built-in persona roster: personas.json, a copy of the repository's shared/personas.json
/// (schema version 3; the desktop-only "icon" field is ignored). Shipped lists are read-only.
final class Catalog {
    let personas: [Persona]
    private let byId: [String: Persona]

    init(_ personas: [Persona]) {
        self.personas = personas
        var m: [String: Persona] = [:]
        for p in personas where m[p.id] == nil { m[p.id] = p }
        byId = m
    }

    subscript(id: String) -> Persona? { byId[id] }

    private struct File: Decodable { let personas: [Persona] }

    static func parse(_ text: String) throws -> Catalog {
        Catalog(try JSONDecoder().decode(File.self, from: Data(text.utf8)).personas)
    }
}

struct TrackerHit: Equatable, Hashable {
    let domain: String
    let company: String
    let category: String
}

struct TrackerCategory: Equatable {
    let id: String
    let label: String
    let description: String
}

/// Classifies request URLs against trackers.json. A key is either a host suffix ("doubleclick.net"
/// matches "stats.g.doubleclick.net") or a host + path prefix ("facebook.com/tr").
final class TrackerList {
    private let hostRules: [String: (String, String)]
    private let pathRules: [(host: String, path: String, info: (String, String))]
    let categories: [String: TrackerCategory]

    init(hostRules: [String: (String, String)], pathRules: [(host: String, path: String, info: (String, String))], categories: [String: TrackerCategory]) {
        self.hostRules = hostRules
        self.pathRules = pathRules
        self.categories = categories
    }

    var size: Int { hostRules.count + pathRules.count }

    func classify(_ url: String) -> TrackerHit? {
        guard let u = Urls.parse(url) else { return nil }
        let host = u.host
        for r in pathRules where Urls.hostMatches(host, r.host) && u.path.hasPrefix(r.path) {
            return TrackerHit(domain: r.host + r.path, company: r.info.0, category: r.info.1)
        }
        let parts = host.components(separatedBy: ".")
        if parts.count >= 2 {
            for i in 0..<(parts.count - 1) {
                let suffix = parts[i...].joined(separator: ".")
                if let info = hostRules[suffix] { return TrackerHit(domain: suffix, company: info.0, category: info.1) }
            }
        }
        return nil
    }

    /// True when `host` belongs to a listed tracker domain (path rules ignored).
    func isTrackerHost(_ host: String) -> Bool { classify("https://\(host)/") != nil }

    static func parse(_ text: String) throws -> TrackerList {
        guard let root = try JSONSerialization.jsonObject(with: Data(text.utf8)) as? [String: Any] else {
            throw NSError(domain: "Chaff", code: 1, userInfo: [NSLocalizedDescriptionKey: "trackers: not an object"])
        }
        var cats: [String: TrackerCategory] = [:]
        for (id, v) in (root["categories"] as? [String: Any]) ?? [:] {
            let o = v as? [String: Any] ?? [:]
            cats[id] = TrackerCategory(id: id, label: (o["label"] as? String) ?? id, description: (o["description"] as? String) ?? "")
        }
        var hosts: [String: (String, String)] = [:]
        var paths: [(host: String, path: String, info: (String, String))] = []
        // Sorted keys keep path-rule order stable from run to run.
        let domains = (root["domains"] as? [String: Any]) ?? [:]
        for key in domains.keys.sorted() {
            guard let arr = domains[key] as? [Any], arr.count >= 2,
                  let company = arr[0] as? String, let category = arr[1] as? String else { continue }
            let k = key.lowercased()
            if let slash = k.firstIndex(of: "/") {
                paths.append((String(k[..<slash]), String(k[slash...]), (company, category)))
            } else {
                hosts[k] = (company, category)
            }
        }
        return TrackerList(hostRules: hosts, pathRules: paths, categories: cats)
    }
}

// MARK: - Codable helpers

extension KeyedDecodingContainer {
    /// The value for `key`, or `fallback` when it is missing or has the wrong type, so older or
    /// partly damaged files still load (the Kotlin engine's ignoreUnknownKeys + defaults).
    func value<T: Decodable>(_ key: Key, _ fallback: T) -> T {
        ((try? decodeIfPresent(T.self, forKey: key)) ?? nil) ?? fallback
    }
}
