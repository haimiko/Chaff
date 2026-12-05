import SwiftUI
import WebKit

/// The person signs in to `provider` themselves, in a visible web view on the linked profile.
/// Chaff does nothing on this screen: no automation, no autofill, no reading of the page or the
/// form. On Done, only the presence of the provider's login cookie is checked.
struct LinkedSignInView: View {
    @EnvironmentObject var engine: ChaffEngine
    @Environment(\.dismiss) private var dismiss
    let provider: Provider

    var body: some View {
        VStack(spacing: 0) {
            HStack {
                Text("Sign in to \(provider.label) yourself. Chaff does not see what you type.").font(.footnote)
                Spacer()
                Button("Done") { finish() }.buttonStyle(.borderedProminent)
                Button("Cancel") { finish() }
            }
            .padding(10)
            SignInWebView(url: provider.signInUrl)
        }
        .interactiveDismissDisabled()
    }

    private func finish() {
        Task {
            let ok = await Profiles.signedIn([provider])[provider] == true
            engine.update { $0.with { $0.linked = $0.linked.with(provider) { var x = $0; x.enabled = ok; x.pausedReason = nil; return x } } }
            engine.log(ok ? "Linked accounts: \(provider.label) linked" : "Linked accounts: \(provider.label) sign-in not completed")
            dismiss()
        }
    }
}

/// A plain, visible web view on the linked data store. Only http(s) navigations; pop-ups open in place.
struct SignInWebView: UIViewRepresentable {
    let url: String

    @MainActor final class Coordinator: NSObject, WKNavigationDelegate, WKUIDelegate {
        func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                     decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
            let scheme = action.request.url?.scheme?.lowercased() ?? ""
            decisionHandler(scheme == "http" || scheme == "https" || scheme == "about" ? .allow : .cancel)
        }

        func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
                     for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
            // Sign-in flows that open a window continue in this one.
            if action.targetFrame == nil { webView.load(action.request) }
            return nil
        }
    }

    func makeCoordinator() -> Coordinator { Coordinator() }

    func makeUIView(context: Context) -> WKWebView {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = ChaffStores.store(.named(Profiles.LINKED))
        let wv = WKWebView(frame: .zero, configuration: config)
        wv.navigationDelegate = context.coordinator
        wv.uiDelegate = context.coordinator
        if let u = URL(string: url) { wv.load(URLRequest(url: u)) }
        return wv
    }

    func updateUIView(_ uiView: WKWebView, context: Context) {}

    static func dismantleUIView(_ uiView: WKWebView, coordinator: Coordinator) { uiView.stopLoading() }
}
