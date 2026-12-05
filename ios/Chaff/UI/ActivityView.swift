import SwiftUI

struct ActivityView: View {
    @EnvironmentObject var engine: ChaffEngine
    @State private var allLog = false

    var body: some View {
        let s = engine.state
        let today = engine.today()
        let top = s.stats.trackerDomains.sorted { $0.value != $1.value ? $0.value > $1.value : $0.key < $1.key }.prefix(12)
        let categories = s.stats.trackerCategories.sorted { $0.value > $1.value }
        Screen {
            Text("Activity").font(.title.bold())
            Card("All time") {
                StatRow(("\(s.stats.sessions)", "sessions"), ("\(s.stats.pages)", "pages"), ("\(s.stats.trackers)", "tracker contacts"))
                let streak = Progress.streak(s.stats.activityDates, today)
                Hint("Streak: \(streak == 0 ? "none yet" : Fmt.plural(streak, "day")). A tracker contact is one tracker domain that one page actually reached.")
            }
            NetworkReachCard(reach: s.reach, always: false)
            Card("By persona") {
                let used = engine.catalog.personas.filter { s.persona($0.id).runs > 0 || s.persona($0.id).pages > 0 }
                if used.isEmpty { Hint("Nothing yet. Run a session from Home or Personas.") }
                ForEach(used) { p in
                    let d = s.persona(p.id)
                    HStack {
                        Text("\(p.emoji) \(p.name)").font(.subheadline)
                        Spacer()
                        Text("\(Fmt.plural(d.runs, "run")) · \(d.pages) pg · \(d.trackers) tr").font(.footnote).foregroundStyle(Palette.muted)
                    }
                }
            }
            Card("Trackers fed most") {
                if top.isEmpty { Hint("No trackers seen yet.") }
                ForEach(Array(top), id: \.key) { domain, n in
                    let hit = engine.trackers.classify("https://\(domain)")
                    let cat = hit.flatMap { engine.trackers.categories[$0.category]?.label } ?? ""
                    HStack {
                        VStack(alignment: .leading) {
                            Text(domain).font(.subheadline).lineLimit(1)
                            Text([hit?.company, cat.isEmpty ? nil : cat].compactMap { $0 }.joined(separator: " · ")).font(.caption).foregroundStyle(Palette.muted)
                        }
                        Spacer()
                        Text(Fmt.plural(n, "page")).font(.footnote).foregroundStyle(Palette.accent)
                    }
                }
            }
            if !categories.isEmpty {
                Card("What kind of trackers") {
                    ForEach(categories, id: \.key) { id, n in
                        let c = engine.trackers.categories[id]
                        HStack {
                            Text(c?.label ?? id).fontWeight(.semibold).font(.subheadline)
                            Spacer()
                            Text("\(n)").font(.footnote).foregroundStyle(Palette.accent)
                        }
                        if let d = c?.description, !d.isEmpty { Hint(d) }
                    }
                }
            }
            HStack {
                Text("Log").font(.headline)
                Spacer()
                if s.log.count > 30 { Button(allLog ? "Show less" : "Show all \(s.log.count)") { allLog.toggle() } }
            }
            let log = Array(s.log.reversed().prefix(allLog ? s.log.count : 30))
            ForEach(Array(log.enumerated()), id: \.offset) { _, e in
                HStack(alignment: .top) {
                    Text(Fmt.time(e.at)).font(.caption).foregroundStyle(Palette.muted).frame(width: 64, alignment: .leading)
                    Text(e.text).font(.caption)
                }
            }
        }
    }
}
