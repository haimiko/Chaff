import CryptoKit
import Foundation
import UIKit
import WebKit

/// Where a browser keeps its cookies, storage and cache.
enum BrowserStore: Equatable {
    /// A named, persistent data store of Chaff's own (one per persona, the control and linked profiles).
    case named(String)
    /// A throwaway in-memory store, gone when the browser closes (price check "fresh" side).
    case ephemeral
}

/// How a [WebViewBrowser] is set up.
struct BrowserOptions {
    var store: BrowserStore
    /// Extra scripts injected at document start into every frame; they report through
    /// `window.ChaffBridge.report(jsonString)` (the ad reader). counter.js is always injected:
    /// on iOS it is the only way to see a page's subresource requests.
    var frameScripts: [String] = []
    /// Decides each navigation (url, method, isMainFrame); false cancels it (linked profile).
    var guardRule: ((String, String, Bool) -> Bool)? = nil
    /// Compiled content rules that block subresources (linked profile).
    var contentRules: WKContentRuleList? = nil
    /// Test-only rewrite of observed URLs (level 1 path scheme).
    var mapRequestUrl: (String) -> String = { $0 }
    /// Keeps every observed request for validation reports.
    var keepHistory = false
}

/// One observed request (validation only). `referer` is the page that made it.
struct SeenRequest: Equatable {
    var url: String
    var referer: String?
    var mainFrame: Bool
}

/// Chaff's own data stores, kept apart from Safari and from each other.
enum ChaffStores {
    static func identifier(_ name: String) -> UUID {
        // A stable UUID per profile name, so a persona finds its store again after a restart.
        var bytes = Array(SHA256.hash(data: Data(name.utf8)).prefix(16))
        bytes[6] = (bytes[6] & 0x0F) | 0x50 // name-based UUID layout
        bytes[8] = (bytes[8] & 0x3F) | 0x80
        return UUID(uuid: (bytes[0], bytes[1], bytes[2], bytes[3], bytes[4], bytes[5], bytes[6], bytes[7],
                           bytes[8], bytes[9], bytes[10], bytes[11], bytes[12], bytes[13], bytes[14], bytes[15]))
    }

    /// One store object per name while the app runs, so cookies written through one are read back
    /// through the same object (separate objects for one identifier do not see each other's writes at once).
    @MainActor private static var openStores: [String: WKWebsiteDataStore] = [:]

    @MainActor static func store(_ s: BrowserStore) -> WKWebsiteDataStore {
        switch s {
        case .named(let name):
            if let st = openStores[name] { return st }
            let st = WKWebsiteDataStore(forIdentifier: identifier(name))
            openStores[name] = st
            return st
        case .ephemeral: return .nonPersistent()
        }
    }

    /// Deletes one named store (all its cookies, storage and cache). No web view may be using it.
    @MainActor static func delete(_ name: String) async -> Bool {
        let id = identifier(name)
        openStores[name] = nil
        do { try await WKWebsiteDataStore.remove(forIdentifier: id); return true } catch {
            // Never created, or still held by a web view that is closing: empty it instead.
            let st = WKWebsiteDataStore(forIdentifier: id)
            await st.removeData(ofTypes: WKWebsiteDataStore.allWebsiteDataTypes(), modifiedSince: .distantPast)
            return false
        }
    }

    /// Cookies visible to `url` in a store: names, or name/value pairs that callers hash at once.
    @MainActor static func cookies(_ store: BrowserStore, _ url: String) async -> [HTTPCookie] {
        guard let u = URL(string: url), let host = u.host?.lowercased() else { return [] }
        let all = await ChaffStores.store(store).httpCookieStore.allCookies()
        return all.filter { c in
            let d = c.domain.lowercased()
            let bare = d.hasPrefix(".") ? String(d.dropFirst()) : d
            return host == bare || host.hasSuffix("." + bare)
        }
    }

    @MainActor static func cookieNames(_ store: BrowserStore, _ url: String) async -> [String] {
        await cookies(store, url).map { $0.name }
    }
}

/// The web view of the session that runs now, for the Watch screen. Pages only render (scroll
/// events, lazy loading, animation frames) in a web view that is in a window, so a session's web view
/// is parked full-size at the back of the app's window, covered by the app's own screens.
@MainActor
final class SessionHost: ObservableObject {
    static let shared = SessionHost()
    @Published private(set) var webView: WKWebView?

    func attach(_ wv: WKWebView) { webView = wv; park(wv) }

    func detach(_ wv: WKWebView) {
        if webView === wv { webView = nil }
        wv.removeFromSuperview()
    }

    /// Puts a web view back at the back of the key window (when the Watch screen lets it go).
    func park(_ wv: WKWebView) {
        guard let window = Self.keyWindow() else { return }
        wv.removeFromSuperview()
        wv.frame = window.bounds
        wv.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        wv.isUserInteractionEnabled = false
        window.insertSubview(wv, at: 0)
    }

    static func keyWindow() -> UIWindow? {
        let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
        return scenes.flatMap { $0.windows }.first { $0.isKeyWindow } ?? scenes.first?.windows.first
    }
}

/// Resumes a continuation once; later calls (a timeout after the answer) are ignored.
private final class ResumeOnce<T> {
    private var cont: CheckedContinuation<T, Never>?
    init(_ c: CheckedContinuation<T, Never>) { cont = c }
    func resume(_ v: T) { if let c = cont { cont = nil; c.resume(returning: v) } }
}

/// Weak link from WebKit's message handler table back to the browser (WebKit holds handlers strongly).
private final class WeakHandler: NSObject, WKScriptMessageHandler {
    weak var target: WebViewBrowser?
    init(_ t: WebViewBrowser) { target = t }
    func userContentController(_ ucc: WKUserContentController, didReceive message: WKScriptMessage) {
        MainActor.assumeIsolated { target?.receive(message) }
    }
}

/// A NoiseBrowser on WKWebView. It changes nothing about how WebKit identifies itself (no
/// user-agent or platform changes); Chaff's scripts run in their own script world, so pages
/// cannot see or tamper with them, and they only read the page and scroll it.
@MainActor
final class WebViewBrowser: NSObject, NoiseBrowser {
    static let LOAD_TIMEOUT_MS = 30_000
    static let CALL_TIMEOUT_MS = 8_000
    /// Chaff's scripts run here, apart from the page's own scripts.
    static let world = WKContentWorld.world(name: "chaff")

    /// `window.ChaffBridge.report(s)` for frame scripts, backed by the "chaff" message handler.
    static let bridgeShim =
        "(function(){if(window.ChaffBridge)return;window.ChaffBridge={report:function(s){try{window.webkit.messageHandlers.chaff.postMessage(String(s));}catch(e){}}};})();"

    /// Linked profile, belt and braces: forms are never submitted.
    static let noSubmit = LinkedRules.noSubmitScript

    let webView: WKWebView
    private let pageJs: String
    private let options: BrowserOptions
    private var requests: [String] = []
    private var frameReports: [FrameReport] = []
    /// Every request since creation (only with keepHistory).
    private(set) var history: [SeenRequest] = []
    /// Every frame report since creation (only with keepHistory; takeFrameReports drains its own copy).
    private(set) var reportHistory: [FrameReport] = []
    /// Navigations the guard refused.
    private(set) var blocked: [String] = []
    private var pending: CheckedContinuation<LoadResult, Never>?
    private var currentNav: WKNavigation?
    private var awaitingStart = false
    private var mainStatusError: String?
    private var dead = false
    private var closed = false

    init(options: BrowserOptions, pageJs: String, counterJs: String) {
        self.options = options
        self.pageJs = pageJs
        let config = WKWebViewConfiguration()
        config.websiteDataStore = ChaffStores.store(options.store)
        config.defaultWebpagePreferences.allowsContentJavaScript = true
        config.preferences.javaScriptCanOpenWindowsAutomatically = false
        config.mediaTypesRequiringUserActionForPlayback = .all // no autoplaying video eating data
        config.allowsInlineMediaPlayback = true
        config.dataDetectorTypes = []
        let ucc = config.userContentController
        let world = Self.world
        ucc.addUserScript(WKUserScript(source: Self.bridgeShim, injectionTime: .atDocumentStart, forMainFrameOnly: false, in: world))
        ucc.addUserScript(WKUserScript(source: counterJs, injectionTime: .atDocumentStart, forMainFrameOnly: false, in: world))
        for js in options.frameScripts {
            ucc.addUserScript(WKUserScript(source: js, injectionTime: .atDocumentStart, forMainFrameOnly: false, in: world))
        }
        if options.guardRule != nil {
            // In the page's own world, so the page's scripts cannot submit a form either.
            ucc.addUserScript(WKUserScript(source: Self.noSubmit, injectionTime: .atDocumentStart, forMainFrameOnly: false, in: .page))
        }
        if let rules = options.contentRules { ucc.add(rules) }
        let bounds = SessionHost.keyWindow()?.bounds ?? CGRect(x: 0, y: 0, width: 390, height: 844)
        webView = WKWebView(frame: bounds, configuration: config)
        super.init()
        ucc.add(WeakHandler(self), contentWorld: world, name: "chaff")
        webView.navigationDelegate = self
        webView.uiDelegate = self
        webView.allowsLinkPreview = false
        webView.allowsBackForwardNavigationGestures = false
        SessionHost.shared.attach(webView)
    }

    static func create(_ options: BrowserOptions) -> WebViewBrowser {
        let a = ChaffAssets.shared
        return WebViewBrowser(options: options, pageJs: a.pageJs, counterJs: a.counterJs)
    }

    // MARK: NoiseBrowser

    func load(_ url: String, referrer: String?) async -> LoadResult {
        if dead || closed { return LoadResult(ok: false, url: url, error: "browser process ended") }
        guard let u = URL(string: url) else { return LoadResult(ok: false, url: url, error: "bad address") }
        let scheme = u.scheme?.lowercased() ?? ""
        if scheme != "http" && scheme != "https" { return LoadResult(ok: false, url: url, error: "not a web page") }
        var req = URLRequest(url: u)
        if let r = referrer { req.setValue(r, forHTTPHeaderField: "Referer") }
        mainStatusError = nil
        let result: LoadResult = await withCheckedContinuation { cont in
            finish(nil) // a load still waiting is superseded
            pending = cont
            awaitingStart = true
            currentNav = webView.load(req)
            let token = currentNav
            Task { @MainActor [weak self] in
                try? await Task.sleep(nanoseconds: UInt64(Self.LOAD_TIMEOUT_MS) * 1_000_000)
                guard let self, self.currentNav === token else { return }
                self.finish(LoadResult(ok: false, url: url, error: "timed out"))
            }
        }
        if result.error != "timed out" { return result }
        // Slow pages (endless ad auctions) may never finish; if the document is there, use it.
        let info = JSON.object(await call("info", ""))
        if let text = info?["text"] as? String, !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            return LoadResult(ok: true, url: webView.url?.absoluteString ?? url)
        }
        webView.stopLoading()
        return result
    }

    func call(_ fn: String, _ arg: String) async -> String? {
        if dead || closed { return nil }
        let script = pageJs + "\n;JSON.stringify(window.__chaff." + fn + "(" + JSON.quote(arg) + "))"
        return await withCheckedContinuation { (cont: CheckedContinuation<String?, Never>) in
            let once = ResumeOnce(cont)
            webView.evaluateJavaScript(script, in: nil, in: Self.world) { result in
                switch result {
                case .success(let v): once.resume(v as? String)
                case .failure: once.resume(nil)
                }
            }
            Task { @MainActor in
                try? await Task.sleep(nanoseconds: UInt64(Self.CALL_TIMEOUT_MS) * 1_000_000)
                once.resume(nil)
            }
        }
    }

    func takeRequests() -> [String] { defer { requests = [] }; return requests }

    /// WebKit reports no failure events for subresources; counter.js already leaves out entries
    /// that certainly got no answer. See FEATURES.md.
    func takeFailedRequests() -> [String] { [] }

    func takeFrameReports() -> [FrameReport] { defer { frameReports = [] }; return frameReports }

    func close() async {
        if closed { return }
        closed = true
        finish(LoadResult(ok: false, url: webView.url?.absoluteString ?? "", error: "closed"))
        webView.stopLoading()
        webView.navigationDelegate = nil
        webView.uiDelegate = nil
        webView.configuration.userContentController.removeAllScriptMessageHandlers()
        webView.configuration.userContentController.removeAllUserScripts()
        SessionHost.shared.detach(webView)
    }

    // MARK: internals

    private func finish(_ r: LoadResult?) {
        guard let c = pending else { return }
        pending = nil
        if let r { c.resume(returning: r) } else { c.resume(returning: LoadResult(ok: false, url: "", error: "superseded")) }
    }

    private func map(_ u: String) -> String { options.mapRequestUrl(u) }

    fileprivate func receive(_ message: WKScriptMessage) {
        let origin = message.frameInfo.securityOrigin
        let fallback = "\(origin.protocol)://\(origin.host)\(origin.port > 0 ? ":\(origin.port)" : "")/"
        let obj: [String: Any]?
        if let s = message.body as? String { obj = JSON.object(s) } else { obj = message.body as? [String: Any] }
        guard let o = obj, let rep = Self.parseReport(o, fallback: fallback, map: map) else { return }
        frameReports.append(rep)
        if options.keepHistory { reportHistory.append(rep) }
        if rep.kind == "resources" {
            requests.append(contentsOf: rep.urls)
            if options.keepHistory { history.append(contentsOf: rep.urls.map { SeenRequest(url: $0, referer: rep.page, mainFrame: false) }) }
        }
    }

    /// counter.js sends {page, urls, answered}; adscan.js sends {kind: "ads", page, urls}.
    static func parseReport(_ o: [String: Any], fallback: String, map: (String) -> String = { $0 }) -> FrameReport? {
        guard let urls = o["urls"] as? [Any] else { return nil }
        let answered: [Bool?] = ((o["answered"] as? [Any]) ?? []).map { ($0 as? Bool) ?? ($0 as? NSNumber)?.boolValue }
        return FrameReport(kind: (o["kind"] as? String) ?? "resources", page: map((o["page"] as? String) ?? fallback),
                           urls: urls.compactMap { $0 as? String }.map(map), answered: answered)
    }
}

extension WebViewBrowser: WKNavigationDelegate, WKUIDelegate {
    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction, preferences: WKWebpagePreferences,
                 decisionHandler: @escaping (WKNavigationActionPolicy, WKWebpagePreferences) -> Void) {
        let raw = action.request.url?.absoluteString ?? ""
        let scheme = action.request.url?.scheme?.lowercased() ?? ""
        // No app links, mailto:, tel:, no downloads, no pop-up windows.
        if scheme != "http" && scheme != "https" && scheme != "about" { decisionHandler(.cancel, preferences); return }
        if action.shouldPerformDownload || action.targetFrame == nil { decisionHandler(.cancel, preferences); return }
        if scheme == "about" { decisionHandler(.allow, preferences); return }
        let main = action.targetFrame?.isMainFrame ?? true
        if let g = options.guardRule, !g(map(raw), action.request.httpMethod ?? "GET", main) {
            blocked.append(raw)
            decisionHandler(.cancel, preferences)
            return
        }
        if main {
            let u = map(raw)
            requests.append(u)
            if options.keepHistory {
                history.append(SeenRequest(url: u, referer: action.request.value(forHTTPHeaderField: "Referer").map(map), mainFrame: true))
            }
        }
        decisionHandler(.allow, preferences)
    }

    func webView(_ webView: WKWebView, decidePolicyFor response: WKNavigationResponse,
                 decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void) {
        if !response.canShowMIMEType { decisionHandler(.cancel); return } // never download
        if response.isForMainFrame, let http = response.response as? HTTPURLResponse, http.statusCode >= 400 {
            mainStatusError = "HTTP \(http.statusCode)"
        }
        decisionHandler(.allow)
    }

    func webView(_ webView: WKWebView, didStartProvisionalNavigation navigation: WKNavigation!) {
        if navigation === currentNav { awaitingStart = false }
    }

    func webView(_ webView: WKWebView, didCommit navigation: WKNavigation!) {
        awaitingStart = false
        if let e = mainStatusError {
            finish(LoadResult(ok: false, url: webView.url?.absoluteString ?? "", error: e))
        }
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        if awaitingStart { return }
        let url = webView.url?.absoluteString ?? ""
        if let e = mainStatusError { finish(LoadResult(ok: false, url: url, error: e)); return }
        if url.hasPrefix("http") { finish(LoadResult(ok: true, url: url)) }
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) { failed(error) }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        if navigation === currentNav { awaitingStart = false }
        failed(error)
    }

    private func failed(_ error: Error) {
        let ns = error as NSError
        // A navigation replaced by a newer one (a page redirecting itself): keep waiting.
        if ns.domain == NSURLErrorDomain && ns.code == NSURLErrorCancelled { return }
        if let e = mainStatusError { finish(LoadResult(ok: false, url: webView.url?.absoluteString ?? "", error: e)); return }
        let failing = (ns.userInfo[NSURLErrorFailingURLStringErrorKey] as? String) ?? webView.url?.absoluteString ?? ""
        let blockedByUs = ns.domain == "WebKitErrorDomain" && ns.code == 102 // policy cancelled (guard, download)
        finish(LoadResult(ok: false, url: failing, error: blockedByUs ? "blocked" : "\(ns.localizedDescription) (\(ns.code))"))
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        dead = true
        finish(LoadResult(ok: false, url: webView.url?.absoluteString ?? "", error: "browser process ended"))
    }

    // Pop-ups are dropped; dialogs are dismissed; camera, microphone and motion are denied.
    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
                 for navigationAction: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? { nil }

    func webView(_ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping () -> Void) { completionHandler() }

    func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (Bool) -> Void) { completionHandler(false) }

    func webView(_ webView: WKWebView, runJavaScriptTextInputPanelWithPrompt prompt: String, defaultText: String?,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (String?) -> Void) { completionHandler(nil) }

    func webView(_ webView: WKWebView, requestMediaCapturePermissionFor origin: WKSecurityOrigin, initiatedByFrame frame: WKFrameInfo,
                 type: WKMediaCaptureType, decisionHandler: @escaping (WKPermissionDecision) -> Void) { decisionHandler(.deny) }

    func webView(_ webView: WKWebView, requestDeviceOrientationAndMotionPermissionFor origin: WKSecurityOrigin, initiatedByFrame frame: WKFrameInfo,
                 decisionHandler: @escaping (WKPermissionDecision) -> Void) { decisionHandler(.deny) }
}
