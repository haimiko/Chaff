package app.chaff.android

import android.content.res.AssetManager
import java.io.BufferedInputStream
import java.net.InetAddress
import java.net.ServerSocket
import java.net.Socket
import java.util.concurrent.ConcurrentLinkedQueue
import java.util.concurrent.Executors

/**
 * The level 1 fixture server, ported from the shared fixture-server.js to run inside the test:
 * "path" mode only (phones cannot remap DNS), so a request for made-up host H and path P arrives
 * as /t/H/P. Pages come from androidTest assets fixture/site (the shared fixture, copied as is) and
 * fixture/extra (Android-only pages for the linked-account guard and the ad reader).
 */
class FixtureServer(private val assets: AssetManager) : AutoCloseable {
    data class Hit(val host: String, val path: String, val method: String)

    val requests = ConcurrentLinkedQueue<Hit>()
    private val socket = ServerSocket(0, 50, InetAddress.getByName("127.0.0.1"))
    private val pool = Executors.newCachedThreadPool()
    val port: Int get() = socket.localPort
    val base: String get() = "http://127.0.0.1:$port"
    /**
     * Made-up tracker hosts are reached on "localhost", a different origin from the site's
     * 127.0.0.1, so tracker requests stay cross-origin (third-party) as they are on the web and
     * on desktop, where each fake host has its own origin.
     */
    val trackerBase: String get() = "http://localhost:$port"

    /** A port nothing listens on (taken and released at once), so connections to it are refused. */
    private val refusedPort: Int = ServerSocket(0, 1, InetAddress.getByName("127.0.0.1")).use { it.localPort }

    init {
        pool.execute {
            while (!socket.isClosed) {
                val s = runCatching { socket.accept() }.getOrNull() ?: break
                pool.execute { runCatching { handle(s) } ; runCatching { s.close() } }
            }
        }
    }

    override fun close() {
        runCatching { socket.close() }
        pool.shutdownNow()
    }

    private fun asset(path: String): String = assets.open(path).bufferedReader().use { it.readText() }

    private fun fill(html: String): String = Regex("""\{\{T:([a-z0-9.-]+)\}\}""").replace(html) { "$trackerBase/t/${it.groupValues[1]}" }

    private fun handle(s: Socket) {
        val input = BufferedInputStream(s.getInputStream())
        val head = StringBuilder()
        while (!head.endsWith("\r\n\r\n")) {
            val c = input.read()
            if (c < 0) return
            head.append(c.toChar())
        }
        val lines = head.split("\r\n")
        val (method, target) = lines[0].split(' ').let { it[0] to it[1] }
        val len = lines.firstOrNull { it.startsWith("Content-Length:", true) }?.substringAfter(':')?.trim()?.toIntOrNull() ?: 0
        repeat(len) { input.read() }
        var host = SITE_HOST
        var p = target
        Regex("""^/t/([a-z0-9.-]+\.test)(/.*)?$""").find(target)?.let { host = it.groupValues[1]; p = it.groupValues[2].ifEmpty { "/" } }
        requests.add(Hit(host, p, method))
        val pathname = p.substringBefore('?')
        val (status, type, body) = route(host, pathname)
        val out = s.getOutputStream()
        out.write(
            ("HTTP/1.1 $status ${if (status == 200) "OK" else "Error"}\r\nContent-Type: $type\r\nContent-Length: ${body.size}\r\n" +
                "Cache-Control: no-store\r\nAccess-Control-Allow-Origin: *\r\nConnection: close\r\n\r\n").toByteArray(),
        )
        out.write(body)
        out.flush()
    }

    private fun html(text: String) = Triple(200, "text/html; charset=utf-8", text.toByteArray())

    private fun route(host: String, pathname: String): Triple<Int, String, ByteArray> {
        if (host == SITE_HOST) {
            when (pathname) {
                "/", "/index.html" -> return html(fill(asset("fixture/site/index.html")))
                "/page2.html", "/page3.html" -> return html(fill(asset("fixture/site${pathname}")))
                "/challenge" -> return html(asset("fixture/site/challenge.html"))
                "/broken" -> return Triple(500, "text/plain", "fixture error".toByteArray())
                "/local.gif" -> return Triple(200, "image/gif", GIF)
                // A tracker that connects and one on a closed port (refused, as behind a DNS ad blocker).
                "/reach.html" -> return html(
                    "<!DOCTYPE html><html><head><title>reach</title></head><body><p>Reach test.</p>" +
                        "<img src=\"$trackerBase/t/tracker-a.test/ok.gif\"><img src=\"http://127.0.0.1:$refusedPort/t/broker-c.test/refused.gif\"></body></html>",
                )
                "/favicon.ico" -> return Triple(404, "text/plain", ByteArray(0))
            }
            if (pathname.startsWith("/linked/") || pathname.startsWith("/probe/")) {
                val name = pathname.removePrefix("/").replace('/', '-')
                return runCatching { html(fill(asset("fixture/extra/$name"))) }.getOrElse { html(STUB) }
            }
            return html(STUB)
        }
        if (pathname == "/frame.html") return html(fill(asset("fixture/site/frame.html")))
        if (pathname == "/probe-ad.html") return html(fill(asset("fixture/extra/probe-ad.html")))
        if (pathname.endsWith(".js")) return Triple(200, "application/javascript", JS.toByteArray())
        if (pathname.startsWith("/v1/")) return Triple(200, "application/json", "{\"ok\":true}".toByteArray())
        if (pathname.endsWith(".gif") || pathname == "/collect" || pathname == "/match") return Triple(200, "image/gif", GIF)
        return html(STUB)
    }

    companion object {
        const val SITE_HOST = "site.fixture.test"
        private val GIF = android.util.Base64.decode("R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7", android.util.Base64.DEFAULT)
        private const val JS = "/* fixture tracker tag */ window.__fixtureTag = (window.__fixtureTag || 0) + 1;\n"
        private const val STUB = "<!DOCTYPE html><html><head><meta charset=\"utf-8\"><title>stub</title></head><body>This page should never be requested.</body></html>"
    }
}
