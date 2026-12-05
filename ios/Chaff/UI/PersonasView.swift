import SwiftUI

struct PersonasView: View {
    @EnvironmentObject var engine: ChaffEngine
    @EnvironmentObject var switches: PersonaSwitches
    @State private var open: Persona?

    private func runColor(_ runs: Int) -> Color {
        switch runs {
        case 0: return Palette.surface1
        case 1: return Color(red: 0x1E / 255, green: 0x5E / 255, blue: 0x5A / 255)
        case 2: return Color(red: 0x6B / 255, green: 0x54 / 255, blue: 0x20 / 255)
        default: return Color(red: 0x7A / 255, green: 0x3E / 255, blue: 0x22 / 255)
        }
    }

    var body: some View {
        let s = engine.state
        let live = engine.live
        let onCount = engine.catalog.personas.filter { s.settings.isOn($0) }.count
        ScrollView {
            VStack(alignment: .leading, spacing: 10) {
                Text("Personas").font(.title.bold())
                Hint("Each persona browses in its own profile with its own cookies. Switch on the ones you want to run; tap one to run it now, change how often it comes up, or look after its sites.")
                if onCount == 0 {
                    Text("All personas are off, so no sessions will start. Turn on at least one.").font(.footnote).foregroundStyle(Palette.accent)
                } else {
                    Hint("\(onCount) of \(engine.catalog.personas.count) on.")
                }
                LazyVGrid(columns: [GridItem(.adaptive(minimum: 150), spacing: 10)], spacing: 10) {
                    ForEach(engine.catalog.personas) { p in
                        let d = s.persona(p.id)
                        let on = s.settings.isOn(p)
                        let running = live.running && live.personaId == p.id
                        VStack(alignment: .leading, spacing: 2) {
                            HStack {
                                Text(p.emoji).font(.largeTitle)
                                Spacer()
                                Toggle("", isOn: Binding(get: { on }, set: { switches.set(p, $0 ? .NORMAL : .OFF) }))
                                    .labelsHidden()
                                    .accessibilityLabel("\(p.name) on")
                            }
                            Text(p.name).fontWeight(.semibold).lineLimit(1)
                            Text(running ? "Running now" : !on ? "Off · \(Fmt.plural(d.runs, "run"))" : Fmt.plural(d.runs, "run"))
                                .font(.caption).foregroundStyle(running ? Palette.good : Palette.muted)
                            if p.sensitive { Text("Sensitive").font(.caption2).foregroundStyle(Palette.accent) }
                        }
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(12)
                        .background(runColor(d.runs), in: RoundedRectangle(cornerRadius: 14))
                        .contentShape(RoundedRectangle(cornerRadius: 14))
                        .onTapGesture { open = p }
                    }
                }
            }
            .padding(16)
        }
        .background(Palette.bg)
        .sheet(item: $open) { p in PersonaSheet(persona: p).environmentObject(switches) }
        .personaSwitchNote(switches, active: open == nil)
    }
}

/// Persona on/off and weight changes. Turning on a sensitive persona that is off asks first.
@MainActor
final class PersonaSwitches: ObservableObject {
    static let SENSITIVE_NOTE = "This persona's theme (health, pregnancy or money) is one ad networks treat as sensitive. What it browses ends up in ad profiles tied to your network, and ads on that theme may follow you on this phone. You can turn it off again at any time."

    @Published var pending: (Persona, PersonaWeight)?
    private let engine: ChaffEngine
    private let changed: () -> Void

    init(_ engine: ChaffEngine, changed: @escaping () -> Void = {}) { self.engine = engine; self.changed = changed }

    func set(_ p: Persona, _ w: PersonaWeight) {
        if engine.needsSensitiveNote(p, w) { pending = (p, w) } else { save(p, w) }
    }

    func confirm() {
        if let (p, w) = pending { save(p, w) }
        pending = nil
    }

    private func save(_ p: Persona, _ w: PersonaWeight) {
        engine.setWeight(p.id, w)
        changed()
    }
}

extension View {
    /// The note shown before a sensitive persona is turned on. `active`: false while a sheet on top shows its own.
    func personaSwitchNote(_ switches: PersonaSwitches, active: Bool = true) -> some View {
        modifier(PersonaSwitchNote(switches: switches, active: active))
    }
}

private struct PersonaSwitchNote: ViewModifier {
    @ObservedObject var switches: PersonaSwitches
    let active: Bool

    func body(content: Content) -> some View {
        content.alert(switches.pending.map { "Turn on \($0.0.name)?" } ?? "",
                      isPresented: Binding(get: { active && switches.pending != nil }, set: { if !$0 { switches.pending = nil } })) {
            Button("Turn on") { switches.confirm() }
            Button("Cancel", role: .cancel) { switches.pending = nil }
        } message: {
            Text(PersonaSwitches.SENSITIVE_NOTE)
        }
    }
}

struct PersonaSheet: View {
    @EnvironmentObject var model: AppModel
    @EnvironmentObject var engine: ChaffEngine
    @EnvironmentObject var switches: PersonaSwitches
    @Environment(\.dismiss) private var dismiss
    let persona: Persona
    @State private var url = ""
    @State private var addMsg: String?

    var body: some View {
        let p = persona
        let s = engine.state
        let d = s.persona(p.id)
        let sites = Ledger.liveSites(p, d)
        let live = engine.live
        let running = live.running && live.personaId == p.id
        let blocker = engine.manualBlocker(p.id)
        Screen {
            Text("\(p.emoji)  \(p.name)").font(.title2.bold())
            Hint(p.blurb)
            if p.sensitive {
                Hint("Sensitive persona: its theme (health, pregnancy, money) ends up in ad profiles tied to your network, and those categories can follow you around. It is never on unless you switch it on.")
            }
            let on = s.settings.isOn(p)
            Toggle(on ? "On" : "Off", isOn: Binding(get: { on }, set: { switches.set(p, $0 ? .NORMAL : .OFF) }))
                .fontWeight(.semibold)
            Text("\(Fmt.plural(d.runs, "run")) · \(Fmt.plural(d.pages, "page")) · \(d.trackers) tracker contacts").font(.footnote)
            if running {
                Button("Stop") { model.stop() }.buttonStyle(.bordered)
            } else {
                Button("Run \(p.name)") { model.runPersona(p.id); dismiss() }.buttonStyle(.borderedProminent).disabled(blocker != nil || model.busy)
                if let b = blocker { Hint(b) }
            }
            Text("How often in background sessions").fontWeight(.semibold)
            Picker("How often", selection: Binding(
                get: { s.settings.weightOf(p) },
                set: { w in switches.set(p, w) })) {
                ForEach(PersonaWeight.allCases, id: \.self) { Text($0.label).tag($0) }
            }
            .pickerStyle(.segmented)
            Text("Sites (\(sites.count))").fontWeight(.semibold)
            ForEach(sites, id: \.self) { site in
                HStack {
                    Text(Urls.bareHost(site) ?? site).font(.footnote).lineLimit(1)
                    Spacer()
                    if let n = d.failures[site], n > 0 {
                        Text("\(n)/\(Ledger.STRIKES_TO_REMOVE) failures").font(.caption).foregroundStyle(Palette.bad)
                    } else if d.added.contains(site) {
                        Text("added").font(.caption).foregroundStyle(Palette.good)
                    }
                }
            }
            if !d.removed.isEmpty {
                Hint("Out of rotation after repeated failures or bot checks: " + d.removed.map { Urls.bareHost($0) ?? $0 }.joined(separator: ", "))
            }
            if d.removedSinceAdd >= Ledger.REMOVED_BEFORE_ADD_PROMPT {
                Text("\(p.name) lost \(d.removedSinceAdd) sites to dead links or bot checks. Add one to keep it varied.").font(.footnote).foregroundStyle(Palette.accent)
            }
            TextField("Add a site (https://…)", text: $url)
                .textInputAutocapitalization(.never).autocorrectionDisabled().keyboardType(.URL)
                .textFieldStyle(.roundedBorder)
                .onChange(of: url) { _, _ in addMsg = nil }
            HStack {
                Button("Add site") {
                    let err = engine.addSite(p.id, url)
                    addMsg = err ?? "Added!"
                    if err == nil { url = "" }
                }
                .buttonStyle(.bordered)
                .disabled(url.trimmingCharacters(in: .whitespaces).isEmpty)
                if let m = addMsg { Text(m).font(.footnote).foregroundStyle(m == "Added!" ? Palette.good : Palette.bad) }
            }
        }
        .presentationDetents([.large])
        .personaSwitchNote(switches)
    }
}
