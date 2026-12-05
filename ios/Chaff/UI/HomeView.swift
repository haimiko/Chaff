import SwiftUI

struct HomeView: View {
    @EnvironmentObject var model: AppModel
    @EnvironmentObject var engine: ChaffEngine
    let onWatch: () -> Void
    let onPersonas: () -> Void

    var body: some View {
        let s = engine.state
        let live = engine.live
        let today = engine.today()
        let personasOn = Planner.eligible(engine.catalog, s).count
        let streak = Progress.streak(s.stats.activityDates, today)
        let day = s.stats.today.on(today)
        Screen {
            HStack(alignment: .top) {
                VStack(alignment: .leading) {
                    Text("Chaff").font(.largeTitle.weight(.black))
                    Hint("Browsing noise, so trackers profile someone who isn't you.")
                }
                Spacer()
                Text(streak > 0 ? "\(Fmt.plural(streak, "day")) streak" : "no streak yet").font(.caption).foregroundStyle(Palette.muted)
            }
            if personasOn == 0 {
                Card {
                    Text("All personas are off").fontWeight(.semibold).foregroundStyle(Palette.accent)
                    Hint("Sessions won't start until you turn on at least one persona.")
                    Button("Turn on a persona", action: onPersonas).buttonStyle(.borderedProminent)
                }
            }

            Card("Now") {
                if live.running {
                    let p = live.personaId.flatMap { engine.catalog[$0] }
                    Text("\(live.kind == .SCRAMBLE ? "Scrambling" : "Browsing as") \(p?.emoji ?? "") \(p?.name ?? "")").fontWeight(.semibold)
                    ProgressView(value: live.steps == 0 ? 0 : Double(live.step) / Double(live.steps)).tint(Palette.good)
                    Text("Step \(live.step) of \(live.steps) · \(Fmt.plural(live.pages, "page")) · \(live.trackers) tracker contacts").font(.footnote)
                    Text(live.activity).font(.footnote).foregroundStyle(Palette.muted).lineLimit(1)
                    if let u = live.currentUrl { Text(u).font(.caption).foregroundStyle(Palette.muted).lineLimit(1) }
                    HStack {
                        Button("Watch", action: onWatch).buttonStyle(.borderedProminent)
                        Button(live.stopping ? "Stopping…" : "Stop") { model.stop() }.buttonStyle(.bordered).disabled(live.stopping)
                    }
                    Hint(s.settings.keepScreenOn
                         ? "Keep Chaff open: the screen stays on while the session runs. iOS pauses web pages of apps that are not on screen."
                         : "Keep Chaff open until the session ends. iOS pauses web pages of apps that are not on screen.")
                } else {
                    ToggleRow(title: "Background mode",
                              sub: s.settings.backgroundEnabled
                                ? (model.schedulerStatus.isEmpty ? "Scheduling…" : model.schedulerStatus)
                                : "Off. Turn on to run \(s.settings.intensity.runsPerDay) sessions a day at random times while Chaff is open.",
                              isOn: s.settings.backgroundEnabled) { model.setBackground($0) }
                    let left = Ledger.manualRemaining(s, today)
                    HStack {
                        Button("Run a session now") { model.runNow() }.buttonStyle(.borderedProminent).disabled(left <= 0 || personasOn == 0 || model.busy)
                        Hint("\(Fmt.plural(left, "manual session")) left today")
                    }
                }
            }

            Card("Today") {
                StatRow(("\(day.sessions)", "sessions"), ("\(day.pages)", "pages"), ("\(day.trackers)", "tracker contacts"))
                Hint("All time: \(Fmt.plural(s.stats.sessions, "session")), \(Fmt.plural(s.stats.pages, "page")), \(s.stats.trackers) tracker contacts fed.")
            }

            Card("Scramble") {
                Hint("Mixes two sites from every persona that is on into one shuffled run, each in its own profile. Each persona used costs one manual session.")
                let blocker = engine.scrambleBlocker()
                Button("Scramble everything") { model.scramble() }.buttonStyle(.borderedProminent).disabled(blocker != nil || model.busy)
                if let b = blocker, !live.running { Hint(b) }
            }

            Card("Personas") {
                Hint("\(personasOn) of \(engine.catalog.personas.count) personas on. You choose which ones run; only those that are on take part in sessions.")
                Button("Choose personas", action: onPersonas).buttonStyle(.bordered)
            }

            if !s.log.isEmpty {
                Card("Recent") {
                    ForEach(Array(s.log.suffix(6).reversed().enumerated()), id: \.offset) { _, e in
                        Text("\(Fmt.time(e.at))  \(e.text)").font(.caption).foregroundStyle(Palette.muted).lineLimit(2)
                    }
                }
            }
        }
    }
}
