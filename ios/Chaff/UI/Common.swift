import SwiftUI

enum Palette {
    static let ink = Color(red: 0xEC / 255, green: 0xF0 / 255, blue: 0xE8 / 255)
    static let accent = Color(red: 0xFF / 255, green: 0xB0 / 255, blue: 0x3B / 255)
    static let bg = Color(red: 0x18 / 255, green: 0x21 / 255, blue: 0x26 / 255)
    static let surface1 = Color(red: 0x21 / 255, green: 0x2C / 255, blue: 0x32 / 255)
    static let surface2 = Color(red: 0x2A / 255, green: 0x37 / 255, blue: 0x3E / 255)
    static let muted = Color(red: 0x9A / 255, green: 0xA7 / 255, blue: 0xA6 / 255)
    static let good = Color(red: 0x4C / 255, green: 0xC9 / 255, blue: 0x78 / 255)
    static let bad = Color(red: 0xE6 / 255, green: 0x50 / 255, blue: 0x46 / 255)
}

/// A rounded card with an optional title, like the other Chaff apps.
struct Card<Content: View>: View {
    var title: String?
    @ViewBuilder var content: Content

    init(_ title: String? = nil, @ViewBuilder content: () -> Content) {
        self.title = title
        self.content = content()
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            if let title { Text(title).font(.headline) }
            content
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(16)
        .background(Palette.surface1, in: RoundedRectangle(cornerRadius: 16))
    }
}

struct Hint: View {
    let text: String
    init(_ text: String) { self.text = text }
    var body: some View { Text(text).font(.footnote).foregroundStyle(Palette.muted).fixedSize(horizontal: false, vertical: true) }
}

struct StatRow: View {
    let items: [(String, String)]
    init(_ items: (String, String)...) { self.items = items }
    var body: some View {
        HStack {
            ForEach(items.indices, id: \.self) { i in
                VStack {
                    Text(items[i].0).font(.title2.bold())
                    Text(items[i].1).font(.caption).foregroundStyle(Palette.muted)
                }
                .frame(maxWidth: .infinity)
            }
        }
    }
}

/// A switch with a title and an optional explanation.
struct ToggleRow: View {
    let title: String
    var sub: String? = nil
    let isOn: Bool
    let onChange: (Bool) -> Void

    var body: some View {
        Toggle(isOn: Binding(get: { isOn }, set: { onChange($0) })) {
            VStack(alignment: .leading, spacing: 2) {
                Text(title)
                if let sub { Hint(sub) }
            }
        }
        .tint(Palette.accent)
    }
}

/// A scrolling screen of cards.
struct Screen<Content: View>: View {
    @ViewBuilder var content: Content
    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 12) { content }
                .padding(16)
        }
        .background(Palette.bg)
    }
}

enum Fmt {
    static func plural(_ n: Int, _ one: String, _ many: String? = nil) -> String { "\(n) \(n == 1 ? one : (many ?? one + "s"))" }

    static func time(_ ms: Int) -> String {
        let f = DateFormatter()
        f.timeStyle = .short
        f.dateStyle = .none
        return f.string(from: Date(timeIntervalSince1970: Double(ms) / 1000))
    }

    static func dateTime(_ ms: Int) -> String {
        let f = DateFormatter()
        f.setLocalizedDateFormatFromTemplate("d MMM HH:mm")
        return f.string(from: Date(timeIntervalSince1970: Double(ms) / 1000))
    }

    static func money(_ v: Double) -> String { String(format: "%.2f", v) }

    /// A wait in plain words: "45 minutes", "1.5 hours", "8 hours" (hours rounded to the half hour).
    static func gap(_ minutes: Double) -> String {
        if minutes < 90 { return plural(Int(minutes.rounded()), "minute") }
        let halves = (minutes / 30).rounded()
        let hours = halves / 2
        return hours == hours.rounded() ? "\(Int(hours)) hours" : String(format: "%.1f hours", hours)
    }
}

/// What this phone's network lets through to trackers, in plain words.
struct NetworkReachCard: View {
    let reach: TrackerReach
    let always: Bool

    var body: some View {
        let summary = reach.summary()
        if always || (summary != nil && reach.unreachableShare >= 0.10) {
            Card("This phone's network") {
                Hint(summary ?? "Not measured yet: run a session first.")
                if !reach.blocked.isEmpty {
                    Hint("Most often blocked: " + reach.blocked.sorted { $0.value > $1.value }.prefix(6).map { $0.key }.joined(separator: ", "))
                }
                if always {
                    Hint("On iOS, Chaff sees a page's requests through the browser's own timing records. Those cannot always tell a request that was refused from one that was answered, so a tracker blocked by your network may still be counted here. WebKit also limits third-party cookies in app browsers unless you allow cross-website tracking for Chaff in the iOS Settings app.")
                }
            }
        }
    }
}
