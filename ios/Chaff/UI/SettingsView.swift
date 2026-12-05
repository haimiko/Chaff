import SwiftUI

struct SettingsView: View {
    @EnvironmentObject var model: AppModel
    @EnvironmentObject var engine: ChaffEngine
    @Environment(\.openURL) private var openURL
    @State private var confirm: String?
    @State private var note: String?
    #if DEBUG
    @AppStorage("fastPacing") private var fast = false
    #endif

    private func set(_ f: @escaping (inout Settings) -> Void) {
        engine.update { $0.with { f(&$0.settings) } }
        model.settingsChanged()
    }

    var body: some View {
        let s = engine.state
        let st = s.settings
        let version = (Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String) ?? ""
        Screen {
            Text("Settings").font(.title.bold())

            Card("Background mode") {
                ToggleRow(title: "Run sessions automatically",
                          sub: "A random persona from the ones you switched on, at random times, while Chaff is open.",
                          isOn: st.backgroundEnabled) { model.setBackground($0) }
                Hint("iOS does not let apps browse on their own in the background. Sessions run while Chaff is on screen; leave it open (for example on a stand or charger) and it keeps to its schedule.")
                Text("Intensity").fontWeight(.semibold)
                Picker("Intensity", selection: Binding(get: { st.intensity }, set: { v in set { $0.intensity = v } })) {
                    ForEach(Intensity.allCases, id: \.self) { Text($0.label).tag($0) }
                }
                .pickerStyle(.segmented)
                Hint("A session about every \(Fmt.gap(Scheduler.averageGapMinutes(st))) on average, at random. There is no daily limit.")
                ToggleRow(title: "Only during active hours", sub: "\(st.activeStartHour):00 to \(st.activeEndHour):00", isOn: st.activeHoursEnabled) { v in set { $0.activeHoursEnabled = v } }
                if st.activeHoursEnabled {
                    Stepper("From \(st.activeStartHour):00", value: Binding(get: { st.activeStartHour }, set: { v in set { $0.activeStartHour = v } }), in: 0...23)
                    Stepper("Until \(st.activeEndHour):00", value: Binding(get: { st.activeEndHour }, set: { v in set { $0.activeEndHour = v } }), in: 1...24)
                }
                ToggleRow(title: "Only on Wi-Fi", sub: "Sessions use data; skip them on mobile, hotspot or Low Data Mode networks.", isOn: st.wifiOnly) { v in set { $0.wifiOnly = v } }
                ToggleRow(title: "Only while charging", isOn: st.chargingOnly) { v in set { $0.chargingOnly = v } }
                ToggleRow(title: "Keep the screen on while a session runs",
                          sub: "iOS pauses the pages of apps that are not on screen, so a session needs Chaff open. On by default.",
                          isOn: st.keepScreenOn) { v in set { $0.keepScreenOn = v } }
                ToggleRow(title: "Also run while charging in the background",
                          sub: "Lets iOS start a session (and the validation probe, if on) while the phone charges and Chaff is closed. iOS decides if and when; it may run rarely or not at all, and web pages may be paused there too. Off by default.",
                          isOn: st.chargingWindowEnabled) { v in set { $0.chargingWindowEnabled = v } }
            }

            Card("Browsing") {
                Text("Search engine").fontWeight(.semibold)
                Picker("Search engine", selection: Binding(get: { st.searchEngine }, set: { v in set { $0.searchEngine = v } })) {
                    ForEach(SearchEngine.allCases, id: \.self) { Text($0.label).tag($0) }
                }
                .pickerStyle(.segmented)
                ToggleRow(title: "Let personas discover new sites",
                          sub: "After a session, search for \"<one of its sites> alternatives\" and add one new site. Off by default.",
                          isOn: st.discoveryEnabled) { v in set { $0.discoveryEnabled = v } }
                Hint("Each persona has its own browser profile (cookies, storage, cache), kept apart from Safari and from the other personas.")
                Hint("WebKit limits third-party cookies in app browsers. To let trackers keep their IDs across sites in Chaff's profiles (as in a desktop browser), allow cross-website tracking for Chaff in the iOS Settings app. This affects only Chaff's own browser.")
                Button("Open Chaff in iOS Settings") { if let u = URL(string: UIApplication.openSettingsURLString) { openURL(u) } }
            }

            Card("Validation") {
                ToggleRow(title: "Retargeting probe, twice a day",
                          sub: "Validation level 3: compares the ads that persona profiles and a never-used control profile are shown. Off by default; details and results in Tools > Validation.",
                          isOn: st.probeEnabled) { v in set { $0.probeEnabled = v } }
            }

            Card("Data") {
                HStack {
                    Button("Clear noise profiles") { confirm = "profiles" }.buttonStyle(.bordered).disabled(engine.live.running)
                    Button("Reset stats") { confirm = "stats" }.buttonStyle(.bordered)
                }
                if let n = note { Hint(n) }
            }

            #if DEBUG
            Card("Developer (debug build)") {
                ToggleRow(title: "Fast pacing", sub: "Short dwells and gaps, for testing only.", isOn: fast) { v in
                    fast = v
                    engine.pacing = v ? .fast : .human
                }
                Button("Schedule a background session in 1 minute") {
                    engine.update { $0.with { $0.settings.backgroundEnabled = true; $0.nextSessionAt = engine.now() + 60_000 } }
                    model.reschedule()
                }
                .buttonStyle(.bordered)
            }
            #endif

            Card("Privacy") {
                Hint("Everything Chaff records stays on this phone. There are no accounts, no analytics and no update checks.\n\nWhat does leave the phone: the persona browsing itself. Chaff's own browser visits the personas' sites, follows a few links on them and searches \(st.searchEngine.label) for persona topics, from your network, with the cookies of that persona's profile. Those sites and their trackers see the visits; that is the point. With discovery on, it also searches for similar sites.\n\nChaff never logs in, fills forms, buys anything, clicks ads or downloads files, and does not try to get past bot checks: a site that challenges it is skipped and, after \(Ledger.STRIKES_TO_REMOVE) failures in a row, taken out of rotation. It does not disguise itself: sites see an ordinary iOS web view.")
            }
            Button("Report an issue") { openURL(AppModel.ISSUES_URL) }
            Hint("Opens the project's public issue page in Safari; the app sends nothing.")
            Text("Chaff \(version)").font(.caption).foregroundStyle(Palette.muted).padding(.bottom, 24)
        }
        .confirmationDialog(confirm == "profiles" ? "Clear noise profiles?" : "Reset stats?",
                            isPresented: Binding(get: { confirm != nil }, set: { if !$0 { confirm = nil } }), titleVisibility: .visible) {
            if confirm == "profiles" {
                Button("Clear", role: .destructive) {
                    Task {
                        let n = await Profiles.clearAll(engine.catalog.personas.map { $0.id } + Migration.RENAMED.keys.sorted())
                        engine.log("Noise profiles cleared")
                        note = "Cleared \(Fmt.plural(n, "persona profile"))."
                    }
                }
            } else {
                Button("Reset", role: .destructive) {
                    engine.update { Ledger.resetStats($0) }
                    note = "Stats reset."
                }
            }
        } message: {
            Text(confirm == "profiles"
                 ? "Deletes every persona's cookies, storage and cache. Trackers will meet them as strangers again."
                 : "Sets sessions, pages, tracker counts and the log back to zero. Your persona choices stay as they are.")
        }
    }
}
