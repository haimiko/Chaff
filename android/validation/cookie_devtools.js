#!/usr/bin/env node
/*
 * Third-party cookie diagnostic for Chaff's WebView (debug builds), over the DevTools protocol.
 *
 * 1. On the device, hold a Chaff WebView open with debugging on:
 *      adb shell am instrument -w -e class app.chaff.android.CookieProbeTest#holdForDevtools \
 *        -e live true -e hold true app.chaff.android.test/androidx.test.runner.AndroidJUnitRunner
 * 2. Meanwhile, on the computer (Node 22+, adb on PATH or in $ADB):
 *      node cookie_devtools.js https://www.allrecipes.com/ https://www.independent.co.uk/
 *
 * For every response that tries to set a cookie, it prints the cookie NAME, the responding host,
 * whether it is third-party to the page, its attributes (SameSite, Secure, Partitioned) and, if
 * Chromium refused it, the exact block reasons. Then it lists the cookies stored in the profile
 * (name, domain, partitioned or not). Cookie values are never printed or stored.
 */
'use strict';
const { execFileSync } = require('child_process');

const ADB = process.env.ADB || 'adb';
const PORT = 9333;
const urls = process.argv.slice(2);
if (!urls.length) { console.error('usage: node cookie_devtools.js <url> [url...]'); process.exit(2); }

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const adb = (...a) => execFileSync(ADB, a, { encoding: 'utf8' });

// Approximate registrable domain (enough for a diagnostic): last two labels, three for ccSLDs.
function site(host) {
  const p = host.toLowerCase().split('.');
  const two = p.slice(-2).join('.');
  return /^(co|com|org|net|ac|gov)\.[a-z]{2}$/.test(two) ? p.slice(-3).join('.') : two;
}
function hostOf(u) { try { return new URL(u).hostname; } catch (e) { return ''; } }

function parseSetCookie(line) {
  const parts = line.split(';').map((s) => s.trim());
  const name = parts[0].split('=')[0];
  const attrs = {};
  for (const a of parts.slice(1)) {
    const [k, v] = a.split('=');
    const key = k.toLowerCase();
    if (key === 'samesite') attrs.sameSite = (v || '').toLowerCase();
    if (key === 'secure') attrs.secure = true;
    if (key === 'partitioned') attrs.partitioned = true;
    if (key === 'domain') attrs.domain = v;
  }
  return { name, ...attrs };
}

async function main() {
  // Find the WebView's DevTools socket and forward it.
  let sock = null;
  for (let i = 0; i < 60 && !sock; i++) {
    const m = adb('shell', 'cat', '/proc/net/unix').match(/@(webview_devtools_remote_\d+)/);
    if (m) sock = m[1]; else await sleep(1000);
  }
  if (!sock) throw new Error('no WebView DevTools socket: is holdForDevtools running?');
  adb('forward', `tcp:${PORT}`, `localabstract:${sock}`);
  let target = null;
  for (let i = 0; i < 30 && !target; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json();
      target = list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
    } catch (e) { /* not ready */ }
    if (!target) await sleep(1000);
  }
  if (!target) throw new Error('no page target');

  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  let id = 0;
  const pending = new Map();
  const reqUrl = new Map();
  const sets = []; // {host, page, name, attrs, blocked}
  const notSent = new Map(); // reason -> count
  let page = '';
  const responses = new Map(); // host -> count of responses
  const requested = new Map(); // host -> count of requests
  let attached = 0;
  const outcome = new Map(); // host -> {status/failure label -> count}
  const note = (url, label) => { const h = hostOf(url); const m = outcome.get(h) || {}; m[label] = (m[label] || 0) + 1; outcome.set(h, m); };
  ws.onmessage = (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg.result || msg.error); pending.delete(msg.id); return; }
    const p = msg.params || {};
    if (msg.method === 'Target.attachedToTarget') {
      // Frames and workers in other processes: watch their network too.
      const sid = p.sessionId;
      ws.send(JSON.stringify({ id: ++id, sessionId: sid, method: 'Network.enable' }));
      ws.send(JSON.stringify({ id: ++id, sessionId: sid, method: 'Target.setAutoAttach', params: { autoAttach: true, waitForDebuggerOnStart: false, flatten: true } }));
      ws.send(JSON.stringify({ id: ++id, sessionId: sid, method: 'Runtime.runIfWaitingForDebugger' }));
      attached++;
    }
    if (msg.method === 'Network.requestWillBeSent') { reqUrl.set(p.requestId, p.request.url); const h = hostOf(p.request.url); requested.set(h, (requested.get(h) || 0) + 1); }
    if (msg.method === 'Network.responseReceived') {
      const r = p.response || {};
      note(r.url, `${r.status}${r.fromDiskCache ? ' disk-cache' : ''}${r.fromServiceWorker ? ' sw' : ''}${r.fromPrefetchCache ? ' prefetch' : ''}`);
    }
    if (msg.method === 'Network.loadingFailed') note(reqUrl.get(p.requestId) || '', `failed ${p.errorText}${p.blockedReason ? ' ' + p.blockedReason : ''}${p.corsErrorStatus ? ' cors' : ''}`);
    if (msg.method === 'Network.requestWillBeSentExtraInfo') {
      for (const c of p.associatedCookies || []) for (const r of c.blockedReasons || []) notSent.set(r, (notSent.get(r) || 0) + 1);
    }
    if (msg.method === 'Network.responseReceivedExtraInfo') {
      const url = reqUrl.get(p.requestId) || '';
      responses.set(hostOf(url), (responses.get(hostOf(url)) || 0) + 1);
      const headers = p.headers || {};
      const raw = Object.entries(headers).filter(([k]) => k.toLowerCase() === 'set-cookie').map(([, v]) => v).join('\n');
      const blocked = new Map();
      for (const b of p.blockedCookies || []) {
        const name = (b.cookie && b.cookie.name) || (b.cookieLine || '').split('=')[0];
        blocked.set(name, b.blockedReasons || []);
      }
      for (const line of raw.split('\n').filter(Boolean)) {
        const c = parseSetCookie(line);
        sets.push({ host: hostOf(url), page, name: c.name, attrs: c, blocked: blocked.get(c.name) || [] });
      }
    }
  };
  const send = (method, params = {}) => new Promise((r) => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });

  await send('Network.enable');
  await send('Page.enable');
  await send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true });
  for (const u of urls) {
    page = u;
    await send('Page.navigate', { url: u });
    await sleep(25000);
  }
  const all = (await send('Network.getAllCookies')).cookies || [];
  ws.close();

  const pageSites = new Set(urls.map((u) => site(hostOf(u))));
  const third = sets.filter((s) => !pageSites.has(site(s.host)));
  const reasons = {};
  for (const s of third) for (const r of s.blocked.length ? s.blocked : ['(accepted)']) reasons[r] = (reasons[r] || 0) + 1;
  const attrs = { sameSiteNone: 0, secure: 0, partitioned: 0, noSameSite: 0 };
  for (const s of third) {
    if (s.attrs.sameSite === 'none') attrs.sameSiteNone++;
    if (!s.attrs.sameSite) attrs.noSameSite++;
    if (s.attrs.secure) attrs.secure++;
    if (s.attrs.partitioned) attrs.partitioned++;
  }
  const stored3p = all.filter((c) => !pageSites.has(site(c.domain.replace(/^\./, ''))));
  // Third-party hosts that answered but set no cookie (optionally narrowed to a tracker list).
  const setHosts = new Set(third.map((s) => site(s.host)));
  let trackerSites = null;
  if (process.env.TRACKERS) trackerSites = new Set(Object.keys(JSON.parse(require('fs').readFileSync(process.env.TRACKERS, 'utf8')).domains).map((k) => k.split('/')[0]));
  const isTracker = (h) => !trackerSites || [...trackerSites].some((t) => h === t || h.endsWith('.' + t));
  const trackerRequested = [...requested.entries()].filter(([h]) => h && !pageSites.has(site(h)) && isTracker(h)).length;
  const silent = [...responses.entries()].filter(([h]) => h && !pageSites.has(site(h)) && !setHosts.has(site(h)) && isTracker(h))
    .sort((a, b) => b[1] - a[1]).slice(0, 30).map(([h, n]) => `${h} (${n})`);
  const trackerOutcomes = Object.fromEntries([...outcome.entries()].filter(([h]) => h && !pageSites.has(site(h)) && isTracker(h)).map(([h, m]) => [h, m]));
  const out = {
    trackerOutcomes,
    attachedTargets: attached,
    trackerHostsRequested: trackerRequested,
    trackerHostsAnsweredWithoutSetCookie: silent,
    pages: urls,
    thirdPartySetCookies: third.length,
    thirdPartyAttributes: attrs,
    thirdPartyOutcome: reasons,
    cookiesNotSentReasons: Object.fromEntries(notSent),
    storedCookies: { total: all.length, thirdParty: stored3p.length, partitioned: all.filter((c) => c.partitionKey).length },
    examples: third.slice(0, 25).map((s) => ({ host: s.host, name: s.name, sameSite: s.attrs.sameSite || null, secure: !!s.attrs.secure, partitioned: !!s.attrs.partitioned, blocked: s.blocked })),
    storedThirdParty: stored3p.slice(0, 25).map((c) => ({ domain: c.domain, name: c.name, sameSite: c.sameSite || null, partitioned: !!c.partitionKey })),
  };
  console.log(JSON.stringify(out, null, 2));
  try { adb('forward', '--remove', `tcp:${PORT}`); } catch (e) { /* ignore */ }
}

main().catch((e) => { console.error(String(e && e.message || e)); process.exit(1); });
