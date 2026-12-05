import SwiftUI
import UIKit

final class AppDelegate: NSObject, UIApplicationDelegate {
    func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
        // Background task handlers must be registered before launch ends.
        if !RunEnvironment.isUnitTest { AppModel.registerBackgroundTasks() }
        return true
    }
}

enum RunEnvironment {
    /// True when the app only hosts the unit tests: no scheduling, no background requests.
    static var isUnitTest: Bool { ProcessInfo.processInfo.environment["XCTestConfigurationFilePath"] != nil }
}

@main
struct ChaffMain: App {
    @UIApplicationDelegateAdaptor(AppDelegate.self) var delegate
    @Environment(\.scenePhase) private var phase

    var body: some Scene {
        WindowGroup {
            if RunEnvironment.isUnitTest {
                Color.black.ignoresSafeArea()
            } else {
                RootView()
                    .environmentObject(AppModel.shared)
                    .environmentObject(AppModel.shared.engine)
                    .environmentObject(AppModel.shared.switches)
                    .environmentObject(SessionHost.shared)
                    .preferredColorScheme(.dark)
            }
        }
        .onChange(of: phase) { _, p in
            if RunEnvironment.isUnitTest { return }
            switch p {
            case .active: AppModel.shared.didBecomeActive()
            case .background: AppModel.shared.didEnterBackground()
            default: break
            }
        }
    }
}

struct RootView: View {
    @EnvironmentObject var model: AppModel
    @State private var tab = 0
    @State private var watching = false

    var body: some View {
        TabView(selection: $tab) {
            HomeView(onWatch: { watching = true }, onPersonas: { tab = 1 })
                .tabItem { Label("Home", systemImage: "house") }.tag(0)
            PersonasView()
                .tabItem { Label("Personas", systemImage: "person.3") }.tag(1)
            ActivityView()
                .tabItem { Label("Activity", systemImage: "chart.bar") }.tag(2)
            ToolsView()
                .tabItem { Label("Tools", systemImage: "wrench.and.screwdriver") }.tag(3)
            SettingsView()
                .tabItem { Label("Settings", systemImage: "gearshape") }.tag(4)
        }
        .tint(Palette.accent)
        .fullScreenCover(isPresented: $watching) { WatchView(onClose: { watching = false }) }
    }
}
