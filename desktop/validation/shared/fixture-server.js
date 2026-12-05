'use strict';
/*
 * Chaff validation: the level 1 fixture server. Plain Node (http module only), no dependencies.
 *
 * Two ways to reach the made-up tracker hosts:
 *   mode 'host' (desktop): the browser resolves every *.test host to this server (Chromium
 *     --host-resolver-rules, or Firefox using this server as its HTTP proxy); the Host header or
 *     the full URL on the request line says which host was asked for.
 *   mode 'path' (mobile): the app loads http://<server>/index.html and tracker requests come in as
 *     /t/<host>/<path>, matched by a test-only rule in the app.
 * Pages are written with {{T:host}} placeholders, filled in per mode.
 *
 *   const { startFixtureServer } = require('./fixture-server');
 *   const srv = await startFixtureServer({ mode: 'host' });   // srv.port, srv.requests, srv.close()
 *   node fixture-server.js [port] [host|path]                 // run standalone
 */
const http = require('http');
const fs = require('fs');
const path = require('path');

const SITE_DIR = path.join(__dirname, 'fixture-site');
const SITE_HOST = 'site.fixture.test';
const GIF = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64');
const JS = '/* fixture tracker tag */ window.__fixtureTag = (window.__fixtureTag || 0) + 1;\n';
const STUB = '<!DOCTYPE html><html><head><meta charset="utf-8"><title>stub</title></head><body>This page should never be requested.</body></html>';

function fill(html, mode, base) {
  return html.replace(/\{\{T:([a-z0-9.-]+)\}\}/g, (_m, host) => (mode === 'path' ? `${base}/t/${host}` : `http://${host}`));
}

function startFixtureServer({ mode = 'host', port = 0, bind = '127.0.0.1' } = {}) {
  const requests = []; // {host, path, method}
  const server = http.createServer((req, res) => {
    let host = String(req.headers.host || '').replace(/:\d+$/, '').toLowerCase();
    let p = req.url || '/';
    // Firefox reaches *.test through this server as an HTTP proxy: the request line holds the full URL.
    if (/^http:\/\//i.test(p)) { const u = new URL(p); host = u.hostname.toLowerCase(); p = u.pathname + u.search; }
    const m = /^\/t\/([a-z0-9.-]+\.test)(\/.*)?$/.exec(p);
    if (m) { host = m[1]; p = m[2] || '/'; }
    if (!host.endsWith('.test')) host = SITE_HOST; // the server's own address (path mode)
    requests.push({ host, path: p, method: req.method });
    const base = mode === 'path' ? `http://${req.headers.host}` : '';
    const send = (status, type, body, extra = {}) => {
      res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store', 'Access-Control-Allow-Origin': '*', ...extra });
      res.end(body);
    };
    const pathname = p.split('?')[0];
    if (host === SITE_HOST) {
      if (pathname === '/' || pathname === '/index.html') return send(200, 'text/html; charset=utf-8', fill(fs.readFileSync(path.join(SITE_DIR, 'index.html'), 'utf8'), mode, base));
      if (pathname === '/page2.html' || pathname === '/page3.html') return send(200, 'text/html; charset=utf-8', fill(fs.readFileSync(path.join(SITE_DIR, pathname.slice(1)), 'utf8'), mode, base));
      if (pathname === '/challenge') return send(200, 'text/html; charset=utf-8', fs.readFileSync(path.join(SITE_DIR, 'challenge.html')));
      if (pathname === '/broken') return send(500, 'text/plain', 'fixture error');
      if (pathname === '/local.gif') return send(200, 'image/gif', GIF);
      if (pathname === '/favicon.ico') return send(404, 'text/plain', '');
      return send(200, 'text/html; charset=utf-8', STUB);
    }
    // Tracker and other made-up hosts.
    if (pathname === '/frame.html') return send(200, 'text/html; charset=utf-8', fill(fs.readFileSync(path.join(SITE_DIR, 'frame.html'), 'utf8'), mode, base));
    if (pathname.endsWith('.js')) return send(200, 'application/javascript', JS);
    if (pathname.startsWith('/v1/')) return send(200, 'application/json', '{"ok":true}');
    if (pathname.endsWith('.gif') || pathname === '/collect' || pathname === '/match') return send(200, 'image/gif', GIF);
    return send(200, 'text/html; charset=utf-8', STUB);
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, bind, () => {
      resolve({ port: server.address().port, mode, requests, siteHost: SITE_HOST, close: () => new Promise((r) => server.close(() => r())) });
    });
  });
}

module.exports = { startFixtureServer, SITE_HOST };

if (require.main === module) {
  const port = Number(process.argv[2]) || 8123;
  const mode = process.argv[3] === 'path' ? 'path' : 'host';
  startFixtureServer({ mode, port, bind: mode === 'path' ? '0.0.0.0' : '127.0.0.1' }).then((s) => {
    console.log(`fixture server on port ${s.port} (${mode} mode)`);
  });
}
