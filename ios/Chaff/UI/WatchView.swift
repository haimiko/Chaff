import SwiftUI
import WebKit

/// Shows the running session's own web view. Touches never reach it: watching must never steer
/// the persona's browsing.
struct WatchView: View {
    @EnvironmentObject var model: AppModel
    @EnvironmentObject var engine: ChaffEngine
    @EnvironmentObject var host: SessionHost
    let onClose: () -> Void

    var body: some View {
        let live = engine.live
        VStack(spacing: 0) {
            HStack {
                VStack(alignment: .leading) {
                    let p = live.personaId.flatMap { engine.catalog[$0] }
                    Text(live.running ? "\(p?.emoji ?? "") \(p?.name ?? "Starting")" : "No session running").fontWeight(.semibold)
                    if live.running {
                        Text("Step \(live.step)/\(live.steps) · \(live.pages) pages · \(live.trackers) tracker contacts · \(live.activity)")
                            .font(.caption).foregroundStyle(Palette.muted).lineLimit(1)
                    }
                }
                Spacer()
                if live.running { Button("Stop") { model.stop() }.buttonStyle(.bordered).disabled(live.stopping) }
                Button("Close", action: onClose)
            }
            .padding(12)
            ZStack {
                if let wv = host.webView {
                    HostedWebView(webView: wv).allowsHitTesting(false)
                } else {
                    VStack(spacing: 8) {
                        Text(live.running ? "Switching browser…" : "Nothing to watch right now.")
                        Hint("This is Chaff's own browser. It never sees Safari's tabs, cookies or history.")
                    }
                    .padding(24)
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        }
        .background(Palette.bg)
    }
}

/// Borrows the session's web view while the Watch screen is open, and parks it again afterwards.
private struct HostedWebView: UIViewRepresentable {
    let webView: WKWebView

    func makeUIView(context: Context) -> UIView {
        let box = UIView()
        box.clipsToBounds = true
        adopt(box)
        return box
    }

    func updateUIView(_ box: UIView, context: Context) { if webView.superview !== box { adopt(box) } }

    private func adopt(_ box: UIView) {
        webView.removeFromSuperview()
        webView.frame = box.bounds
        webView.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        box.addSubview(webView)
    }

    static func dismantleUIView(_ box: UIView, coordinator: ()) {
        for case let wv as WKWebView in box.subviews {
            MainActor.assumeIsolated {
                if SessionHost.shared.webView === wv { SessionHost.shared.park(wv) } else { wv.removeFromSuperview() }
            }
        }
    }
}
