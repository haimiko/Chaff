import Darwin
import Foundation
import Network

/// The level 1 fixture server, ported from the shared fixture-server.js to run inside the test:
/// "path" mode only (phones cannot remap DNS), so a request for made-up host H and path P arrives
/// as /t/H/P. Pages come from the test bundle's Fixture/site (the shared fixture, copied as is)
/// and Fixture/extra (pages for the linked-account guard and the ad reader). Listens on loopback only.
final class FixtureServer {
    struct Hit: Equatable { let host: String; let path: String; let method: String; let referer: String? }

    static let SITE_HOST = "site.fixture.test"
    private static let GIF = Data(base64Encoded: "R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7")!
    private static let JS = "/* fixture tracker tag */ window.__fixtureTag = (window.__fixtureTag || 0) + 1;\n"
    private static let STUB = "<!DOCTYPE html><html><head><meta charset=\"utf-8\"><title>stub</title></head><body>This page should never be requested.</body></html>"

    private let root: URL
    private let queue = DispatchQueue(label: "fixture-server")
    private let lock = NSLock()
    private var hits: [Hit] = []
    private var listener: NWListener!
    private(set) var port: UInt16 = 0
    /// A port nothing listens on, so connections to it are refused (as behind a DNS ad blocker).
    let refusedPort: UInt16

    var base: String { "http://127.0.0.1:\(port)" }
    /// Made-up tracker hosts are reached on "localhost", a different origin from the site's
    /// 127.0.0.1, so tracker requests stay cross-origin (third-party) as they are on the web.
    var trackerBase: String { "http://localhost:\(port)" }

    var requests: [Hit] { lock.lock(); defer { lock.unlock() }; return hits }

    init(root: URL) throws {
        self.root = root
        refusedPort = Self.freePort()
        let params = NWParameters.tcp
        params.requiredLocalEndpoint = .hostPort(host: .ipv4(.loopback), port: .any)
        listener = try NWListener(using: params)
        let ready = DispatchSemaphore(value: 0)
        listener.stateUpdateHandler = { st in
            switch st {
            case .ready, .failed, .cancelled: ready.signal()
            default: break
            }
        }
        listener.newConnectionHandler = { [weak self] c in self?.serve(c) }
        listener.start(queue: queue)
        _ = ready.wait(timeout: .now() + 5)
        port = listener.port?.rawValue ?? 0
        if port == 0 { throw NSError(domain: "FixtureServer", code: 1, userInfo: [NSLocalizedDescriptionKey: "could not listen"]) }
    }

    func close() { listener.cancel() }

    /// Takes a free loopback port and releases it at once.
    private static func freePort() -> UInt16 {
        let fd = socket(AF_INET, SOCK_STREAM, 0)
        defer { Darwin.close(fd) }
        var addr = sockaddr_in()
        addr.sin_family = sa_family_t(AF_INET)
        addr.sin_addr.s_addr = inet_addr("127.0.0.1")
        addr.sin_port = 0
        var len = socklen_t(MemoryLayout<sockaddr_in>.size)
        _ = withUnsafeMutablePointer(to: &addr) { $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { bind(fd, $0, len) } }
        _ = withUnsafeMutablePointer(to: &addr) { $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { getsockname(fd, $0, &len) } }
        return UInt16(bigEndian: addr.sin_port)
    }

    private func serve(_ c: NWConnection) {
        c.start(queue: queue)
        read(c, Data())
    }

    private func read(_ c: NWConnection, _ buf: Data) {
        c.receive(minimumIncompleteLength: 1, maximumLength: 65_536) { [weak self] data, _, done, err in
            guard let self else { c.cancel(); return }
            var b = buf
            if let d = data { b.append(d) }
            if let end = b.range(of: Data("\r\n\r\n".utf8)) {
                let head = String(decoding: b[..<end.lowerBound], as: UTF8.self)
                let lines = head.components(separatedBy: "\r\n")
                let len = lines.first { $0.lowercased().hasPrefix("content-length:") }
                    .flatMap { Int($0.split(separator: ":", maxSplits: 1)[1].trimmingCharacters(in: .whitespaces)) } ?? 0
                if b.count - end.upperBound < len && !done && err == nil { self.read(c, b); return }
                self.respond(c, lines)
            } else if done || err != nil {
                c.cancel()
            } else {
                self.read(c, b)
            }
        }
    }

    private func respond(_ c: NWConnection, _ lines: [String]) {
        let first = lines.first?.split(separator: " ").map(String.init) ?? []
        let method = first.first ?? "GET"
        let target = first.count > 1 ? first[1] : "/"
        let referer = lines.first { $0.lowercased().hasPrefix("referer:") }.map { String($0.dropFirst(8)).trimmingCharacters(in: .whitespaces) }
        var host = Self.SITE_HOST
        var path = target
        if let m = target.range(of: "^/t/([a-z0-9.-]+\\.test)(/.*)?$", options: .regularExpression), m.lowerBound == target.startIndex {
            let rest = target.dropFirst(3)
            let slash = rest.firstIndex(of: "/") ?? rest.endIndex
            host = String(rest[..<slash])
            path = slash == rest.endIndex ? "/" : String(rest[slash...])
        }
        lock.lock(); hits.append(Hit(host: host, path: path, method: method, referer: referer)); lock.unlock()
        let pathname = String(path.split(separator: "?", maxSplits: 1, omittingEmptySubsequences: false).first ?? "")
        let (status, type, body) = route(host, pathname)
        var head = "HTTP/1.1 \(status) \(status == 200 ? "OK" : "Error")\r\nContent-Type: \(type)\r\nContent-Length: \(body.count)\r\n"
        head += "Cache-Control: no-store\r\nAccess-Control-Allow-Origin: *\r\nConnection: close\r\n\r\n"
        var out = Data(head.utf8)
        out.append(body)
        c.send(content: out, completion: .contentProcessed { _ in c.cancel() })
    }

    private func asset(_ p: String) -> String? { try? String(contentsOf: root.appendingPathComponent(p), encoding: .utf8) }

    private func fill(_ html: String) -> String {
        var s = html
        while let r = s.range(of: "\\{\\{T:([a-z0-9.-]+)\\}\\}", options: .regularExpression) {
            let host = s[r].dropFirst(4).dropLast(2)
            s.replaceSubrange(r, with: "\(trackerBase)/t/\(host)")
        }
        return s
    }

    private func html(_ t: String) -> (Int, String, Data) { (200, "text/html; charset=utf-8", Data(t.utf8)) }

    private func route(_ host: String, _ pathname: String) -> (Int, String, Data) {
        if host == Self.SITE_HOST {
            switch pathname {
            case "/", "/index.html": return html(fill(asset("site/index.html") ?? ""))
            case "/page2.html", "/page3.html": return html(fill(asset("site" + pathname) ?? ""))
            case "/challenge": return html(asset("site/challenge.html") ?? "")
            case "/broken": return (500, "text/plain", Data("fixture error".utf8))
            case "/local.gif": return (200, "image/gif", Self.GIF)
            case "/reach.html":
                // A tracker that connects and one on a closed port (refused, as behind a DNS ad blocker).
                return html("<!DOCTYPE html><html><head><title>reach</title></head><body><p>Reach test.</p>" +
                            "<img src=\"\(trackerBase)/t/tracker-a.test/ok.gif\"><img src=\"http://127.0.0.1:\(refusedPort)/t/broker-c.test/refused.gif\"></body></html>")
            case "/frames.html":
                // Does WebKit list an iframe's own document in the parent's Resource Timing?
                return html("<!DOCTYPE html><html><head><title>frames</title></head><body><p>Frames test.</p>" +
                            "<iframe src=\"\(trackerBase)/t/ads.tracker-a.test/frame.html?p=frames\"></iframe></body></html>")
            case "/favicon.ico": return (404, "text/plain", Data())
            default: break
            }
            if pathname.hasPrefix("/linked/") || pathname.hasPrefix("/probe/") {
                let name = String(pathname.dropFirst()).replacingOccurrences(of: "/", with: "-")
                return html(asset("extra/" + name).map(fill) ?? Self.STUB)
            }
            return html(Self.STUB)
        }
        if pathname == "/frame.html" { return html(fill(asset("site/frame.html") ?? "")) }
        if pathname == "/probe-ad.html" { return html(fill(asset("extra/probe-ad.html") ?? "")) }
        if pathname.hasSuffix(".js") { return (200, "application/javascript", Data(Self.JS.utf8)) }
        if pathname.hasPrefix("/v1/") { return (200, "application/json", Data("{\"ok\":true}".utf8)) }
        if pathname.hasSuffix(".gif") || pathname == "/collect" || pathname == "/match" { return (200, "image/gif", Self.GIF) }
        return html(Self.STUB)
    }
}
