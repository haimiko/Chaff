'use strict';
/*
 * Chaff validation, level 2: live persona sessions checked against an independent capture.
 *   npm run validate:live            (node validation/level2.js [persona-id ...] [--headed])
 *
 * For each of 3 personas, in a throwaway data folder (never %APPDATA%\Chaff):
 *   1. one normal noise session, while the browser itself writes Chromium's network log
 *      (--log-net-log, default capture mode, which leaves out cookies and credentials). That capture
 *      does not go through Playwright or the app's request listener. It is written to a temporary
 *      folder, read once and deleted; it is never kept. (A Playwright HAR was tried first: on busy
 *      sites close() never finished and no HAR was written.)
 *   2. the persistent profile is reopened and its cookie store read: persistent third-party
 *      cookies set by classified trackers, with ID-like values, are the "tracker IDs". Values are
 *      hashed at once (sha256, 12 hex characters); raw values are never written anywhere.
 *   3. a next run (one site of the same persona, same profile), then the cookie store again: the
 *      tracker IDs must still be there with the same values.
 * Checks (VALIDATION.md level 2):
 *   - unique tracker domains that were reached (connected requests), app vs network log, agree
 *     within 10% for every session;
 *   - tracker ID cookies exist after the run and at least 80% persist with the same value;
 *   - at least one ID-sync call (one classified tracker calling another with an ID, by redirect or
 *     from a frame of the other) is seen.
 * Also reported: trackerReach (tracker requests tried, reached and stopped by the network, by
 * error) and firstPartyIds (tracker-set ID cookies on the persona's own sites, hashed). When the
 * network stops at least half of the tracker requests (a DNS ad filter, a firewall), a failing
 * cookie or sync check is "inconclusive" rather than failed, and the result says why. Exit code:
 * 0 pass, 1 fail, 3 inconclusive.
 * Output: validation/level2-windows-<date>.json (counts, domains, cookie names and domains with
 * hashed values; no cookie values, no IP addresses, no machine identifiers).
 * Search arrival and discovery are off during the run, so the app's count and the log cover the
 * same pages (the search-results page is not part of a site visit). Service workers are blocked in
 * these runs, so the app's listener and the log see the same requests.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const readline = require('readline');

const argv = process.argv.slice(2);
const MAIN = require.main === module;
// Data paths are resolved at call time, so a run gets its own throwaway folder (tests keep theirs).
const DATA = MAIN ? fs.mkdtempSync(path.join(os.tmpdir(), 'chaff-level2-')) : null;
if (MAIN) process.env.CHAFF_DATA_DIR = DATA;

const settings = require('../src/core/settings');
const roster = require('../src/engine/roster');
const session = require('../src/engine/session');
const reach = require('../src/engine/reach');
const trackers = require('../src/engine/trackers');
const { launchPersistent, closeContext } = require('../src/engine/browser');
const { dataDir } = require('../src/core/paths');

const DEFAULT_PERSONAS = ['sourdough-baker', 'suburban-homeowner', 'thru-hiker']; // ad-supported publisher sites, where ID syncing happens
const AGREEMENT_MIN = 0.9;
const PERSIST_MIN = 0.8;
const MIN_ID_COOKIES = 3;
// ID-carrying parameter names seen in cookie/ID-sync calls (matched on the name only; values are never kept).
const ID_PARAM = /^(id|uid|gid|puid|tdid|cid|uuid|dpuuid|buyeruid|bidder_?uu?id|partner_?(u|device_)?id|external_?(user_)?u?id|user_?id|userid|ext_?uid|google_(gid|hm|push)|ttd_puid|cr_user_id|piggybackcookie|redir_?uid|dsp_?id|3pid|oxid|pn_id)$/i;
// Endpoints that exist for ID matching: a call to one of them from another tracker is a sync.
const SYNC_PATH = /(u?sync|match|setuid|getuid|usermatch|idsync|ecm3|\/cm\b|bounce|rtset|\/ibs:|imgsync|\/pixel\b)/i;

const hash = (v) => crypto.createHash('sha256').update(String(v)).digest('hex').slice(0, 12);
const hostOf = (u) => { try { return new URL(u).hostname.toLowerCase(); } catch { return ''; } };

/**
 * The requests in a Chromium network log (--log-net-log). The file has a constants line, then one
 * event per line. Only two event types are read: URL_REQUEST_START_JOB (url, method, initiator
 * origin, request type; one per request and per redirect hop) and URL_REQUEST_REDIRECTED (a hop).
 * Requests the browser makes for itself (no initiator, not a page load) are left out, because the
 * app's page listener never sees them either. A request's network error (a negative net_error on
 * any later event of the same source) is kept, so blocking by the network can be told apart.
 * @returns {Promise<Array<{url:string, initiator:string, redirectedFrom:string|null, netError:number}>>}
 */
async function netLogRequests(file) {
  const rl = readline.createInterface({ input: fs.createReadStream(file, 'utf8'), crlfDelay: Infinity });
  let types = null;
  const out = [];
  const lastUrl = new Map(); // source id -> url of its latest job
  const lastReq = new Map(); // source id -> its latest request in `out`
  const redirected = new Map(); // source id -> url that just redirected
  for await (const line of rl) {
    if (!types) {
      if (line.startsWith('{"constants":')) {
        const c = JSON.parse(`${line.replace(/,\s*$/, '')}}`).constants.logEventTypes;
        types = { start: c.URL_REQUEST_START_JOB, redirect: c.URL_REQUEST_REDIRECTED };
      }
      continue;
    }
    if (!line.startsWith('{') || !(line.includes('"url"') || line.includes('"location"') || line.includes('"net_error"'))) continue;
    let e;
    try { e = JSON.parse(line.replace(/,\s*$/, '')); } catch { continue; }
    const src = e.source && e.source.id;
    if (e.params && e.params.net_error < 0 && lastReq.has(src)) {
      lastReq.get(src).netError = e.params.net_error;
    } else if (e.type === types.redirect) {
      if (lastUrl.has(src)) redirected.set(src, lastUrl.get(src));
    } else if (e.type === types.start && e.params && e.params.url) {
      const p = e.params;
      const from = redirected.get(src) || null;
      redirected.delete(src);
      lastUrl.set(src, p.url);
      if (!/^https?:/i.test(p.url)) continue;
      const initiator = p.initiator && p.initiator !== 'not an origin' ? p.initiator : '';
      if (!initiator && !from && p.request_type !== 'main frame') continue; // the browser's own traffic
      const req = { url: p.url, initiator, redirectedFrom: from, netError: 0 };
      out.push(req);
      lastReq.set(src, req);
    }
  }
  if (!types) throw new Error('not a Chromium network log');
  return out;
}

// Chromium errors that mean the network (DNS filter, firewall) or a blocker stopped a request. The
// same list as src/engine/reach.js, by error number (the network log has numbers, Playwright names).
const NET_BLOCK = new Map([
  [-7, 'TIMED_OUT'], [-20, 'BLOCKED_BY_CLIENT'], [-22, 'BLOCKED_BY_ADMINISTRATOR'], [-100, 'CONNECTION_CLOSED'], [-101, 'CONNECTION_RESET'],
  [-102, 'CONNECTION_REFUSED'], [-104, 'CONNECTION_FAILED'], [-105, 'NAME_NOT_RESOLVED'], [-106, 'INTERNET_DISCONNECTED'], [-108, 'ADDRESS_INVALID'],
  [-109, 'ADDRESS_UNREACHABLE'], [-111, 'TUNNEL_CONNECTION_FAILED'], [-118, 'CONNECTION_TIMED_OUT'], [-130, 'PROXY_CONNECTION_FAILED'],
  [-137, 'NAME_RESOLUTION_FAILED'], [-138, 'NETWORK_ACCESS_DENIED'],
]);

/**
 * Tracker keys, reach and ID-sync calls from a Chromium network log. `domains` holds only the
 * tracker keys that were reached (a request that ended without an error), like the app's credit;
 * `triedDomains` every tracker key that was asked for.
 */
async function readNetLog(file) {
  const requests = await netLogRequests(file);
  const domains = new Set();
  const triedDomains = new Set();
  let trackerRequests = 0;
  let trackerRequestsBlocked = 0;
  let trackerRequestsConnected = 0;
  const blockedBy = {}; // error name -> tracker requests
  const syncs = new Map(); // "from -> to" tracker key pair -> count
  let syncCalls = 0;
  // Calls to a tracker's ID-sync endpoint (or with an ID parameter) made by the page or another tracker.
  let syncAttempts = 0;
  const syncAttemptsBlocked = {}; // error name -> count
  for (const r of requests) {
    const to = trackers.classify(r.url);
    if (!to) continue;
    triedDomains.add(to.domain);
    trackerRequests++;
    const blocked = NET_BLOCK.get(r.netError);
    if (blocked) { trackerRequestsBlocked++; blockedBy[blocked] = (blockedBy[blocked] || 0) + 1; }
    if (!r.netError) { trackerRequestsConnected++; domains.add(to.domain); }
    let u;
    try { u = new URL(r.url); } catch { continue; }
    const idParam = [...u.searchParams.entries()].some(([k, v]) => ID_PARAM.test(k) && v.length >= 6);
    if (!idParam && !SYNC_PATH.test(u.pathname)) continue;
    // Who asked: the tracker that redirected here, else the origin of the frame that made the request.
    const from = r.redirectedFrom ? trackers.classify(r.redirectedFrom) : (r.initiator ? trackers.classifyHost(hostOf(r.initiator)) : null);
    if (from && from.domain === to.domain) continue;
    syncAttempts++;
    if (blocked) syncAttemptsBlocked[blocked] = (syncAttemptsBlocked[blocked] || 0) + 1;
    if (!from || blocked) continue;
    syncCalls++;
    const k = `${from.domain} -> ${to.domain}`;
    syncs.set(k, (syncs.get(k) || 0) + 1);
  }
  return {
    totalRequests: requests.length, trackerRequests, trackerRequestsBlocked, trackerRequestsConnected, blockedBy, domains, triedDomains,
    syncCalls, syncPairs: [...syncs.entries()].sort((a, b) => b[1] - a[1]).slice(0, 20).map(([pair, count]) => ({ pair, count })),
    syncAttempts, syncAttemptsBlocked,
  };
}

// First-party cookies that tracking scripts set on the site itself to hold a visitor ID (analytics
// and ad tags). They survive DNS filters that stop third-party trackers, so they are reported apart.
const FIRST_PARTY_ID = /^(_ga|_ga_[A-Z0-9]+|_gid|_gcl_au|_fbp|_uetvid|_uetsid|_pin_unauth|_ttp|_scid|ajs_anonymous_id|_hjSessionUser_\d+|_clck|__qca|_rdt_uuid|_derived_epik|_lc2_fpi|_cc_id|panoramaId|_pubcid|__gads|__gpi|cto_bundle|_parsely_visitor|_chartbeat2|s_ecid|AMCV_.+|kndctr_.+|_shopify_y|_cs_c|_cs_id|IR_gbd|li_fat_id|_tt_enable_cookie|_awl|_sp_id\..+|_pk_id\..+|_vwo_uuid)$/;
const idLike = (v) => String(v).length >= 8 && !/^(true|false|null|undefined|\d{1,10})$/i.test(v);

/**
 * Tracker ID cookies with values hashed. The array holds persistent cookies of classified trackers
 * on other sites (third-party); `.firstParty` holds tracker-set ID cookies on the persona's own sites.
 */
async function trackerCookies(personaId, personaSites, headless) {
  const ctx = await launchPersistent(dataDir('profiles', personaId), { headless });
  try {
    const now = Date.now() / 1000;
    const out = [];
    const firstParty = [];
    for (const c of await ctx.cookies()) {
      const host = c.domain.replace(/^\./, '').toLowerCase();
      if (!(c.expires > now) || !idLike(c.value)) continue; // session cookies do not persist by design
      if (personaSites.has(trackers.siteOf(host))) {
        if (FIRST_PARTY_ID.test(c.name)) firstParty.push({ name: c.name, domain: c.domain, site: trackers.siteOf(host), value: hash(c.value) });
        continue;
      }
      const hit = trackers.classifyHost(host);
      if (!hit) continue;
      out.push({ name: c.name, domain: c.domain, tracker: hit.domain, category: hit.category, value: hash(c.value), expires: Math.round(c.expires) });
    }
    const byKey = (a, b) => (a.domain + a.name).localeCompare(b.domain + b.name);
    out.sort(byKey);
    out.firstParty = firstParty.sort(byKey);
    return out;
  } finally {
    await closeContext(ctx);
  }
}

const share = (part, whole) => (whole ? Math.round((part / whole) * 1000) / 1000 : 0);
const MOSTLY_BLOCKED = 0.5; // share of tracker contacts stopped by the network that makes cookie/sync checks inconclusive
const SYNC_MOSTLY_BLOCKED = 0.8; // share of ID-sync requests stopped that does the same for the sync check alone

/**
 * Overall result from the checks: 'pass', 'fail' or 'inconclusive'. Cookie persistence and sync
 * calls depend on trackers being reachable: when the network stopped at least half of all tracker
 * requests (or 80% of the ID-sync requests), a failing cookie or sync check is marked inconclusive
 * with the reason instead of failed. Tracker agreement compares reached trackers on both sides and
 * is never excused. Mutates checks (inconclusive, reason).
 */
function verdict(checks, capture, { syncAttempts = 0, syncBlocked = {} } = {}) {
  const tried = capture.connected + capture.blocked;
  const netShare = share(capture.blocked, tried);
  const by = (m) => Object.entries(m).map(([k, v]) => `${k} ${v}`).join(', ');
  const netReason = `the network stopped ${capture.blocked} of ${tried} tracker requests (${Math.round(netShare * 100)}%; ${by(capture.blockedBy || {})}), so trackers could not set or match IDs. Run level 2 on an unfiltered connection to check this.`;
  const syncStopped = Object.values(syncBlocked).reduce((a, b) => a + b, 0);
  for (const name of ['cookiePersistence', 'syncCalls']) {
    const c = checks[name];
    if (!c || c.pass) continue;
    if (netShare >= MOSTLY_BLOCKED) { c.inconclusive = true; c.reason = netReason; } else if (name === 'syncCalls' && syncAttempts > 0 && syncStopped / syncAttempts >= SYNC_MOSTLY_BLOCKED) {
      c.inconclusive = true;
      c.reason = `${syncStopped} of ${syncAttempts} ID-sync requests were stopped before reaching the tracker (${by(syncBlocked)}): this network or machine filters ad-tech hosts. Run level 2 on an unfiltered connection to check this.`;
    }
  }
  const list = Object.values(checks);
  if (list.every((c) => c.pass)) return 'pass';
  if (list.some((c) => !c.pass && !c.inconclusive)) return 'fail';
  return 'inconclusive';
}

function agreement(a, b) {
  if (!a && !b) return 1;
  return 1 - Math.abs(a - b) / Math.max(a, b);
}

async function main() {
  const headed = argv.includes('--headed');
  const ids = argv.filter((a) => !a.startsWith('--') && roster.get(a));
  const personaIds = ids.length ? ids : DEFAULT_PERSONAS;
  const s = settings.set({ showBrowser: headed, arriveViaSearch: false, discovery: false });
  const logDir = fs.mkdtempSync(path.join(os.tmpdir(), 'chaff-level2-netlog-'));
  const started = new Date();
  const sessions = [];
  const cookieChecks = [];
  let totalSyncs = 0;
  let syncAttempts = 0;
  const syncBlocked = {};
  const allPairs = new Map();
  const capReach = { trackerRequests: 0, connected: 0, blocked: 0, blockedBy: {} };
  let appReach = null;
  console.log(`level 2: ${personaIds.length} live sessions (${personaIds.join(', ')}), headless=${!headed}`);
  try {
    for (const id of personaIds) {
      const persona = roster.get(id);
      const logFile = path.join(logDir, `${id}.json`);
      const t0 = Date.now();
      console.log(`\n== ${persona.name}`);
      // eslint-disable-next-line no-await-in-loop
      let closed = null;
      // eslint-disable-next-line no-await-in-loop
      const res = await session.runPersonaSession(persona, {
        settings: s, log: (l) => console.log(l), launch: { netLog: logFile, onClosed: (info) => { closed = info; } },
      });
      if (!fs.existsSync(logFile)) throw new Error(`${id}: the browser closed without writing its network log (${JSON.stringify(closed)})`);
      // eslint-disable-next-line no-await-in-loop
      const cap = await readNetLog(logFile);
      fs.rmSync(logFile, { force: true });
      const app = new Set(res.trackerDomains);
      const both = [...app].filter((d) => cap.domains.has(d));
      const ag = agreement(app.size, cap.domains.size);
      totalSyncs += cap.syncCalls;
      syncAttempts += cap.syncAttempts;
      for (const [k, v] of Object.entries(cap.syncAttemptsBlocked)) syncBlocked[k] = (syncBlocked[k] || 0) + v;
      for (const p of cap.syncPairs) allPairs.set(p.pair, (allPairs.get(p.pair) || 0) + p.count);
      capReach.trackerRequests += cap.trackerRequests;
      capReach.connected += cap.trackerRequestsConnected;
      capReach.blocked += cap.trackerRequestsBlocked;
      for (const [k, v] of Object.entries(cap.blockedBy)) capReach.blockedBy[k] = (capReach.blockedBy[k] || 0) + v;
      appReach = reach.add(appReach, res.reach);
      const row = {
        persona: id,
        seconds: Math.round((Date.now() - t0) / 1000),
        sitesPlanned: res.totalPages,
        sitesVisited: res.pagesVisited,
        pagesLoaded: res.pagesLoaded,
        challenges: res.challenges,
        // Both sides count only trackers that were reached (connected requests).
        app: { uniqueTrackerDomains: app.size, trackerDomainsFed: res.trackers, reach: reach.summary(res.reach) },
        capture: {
          kind: 'Chromium network log (--log-net-log, default capture mode: no cookies or credentials; deleted after reading)',
          totalRequests: cap.totalRequests,
          trackerRequests: cap.trackerRequests,
          trackerRequestsConnected: cap.trackerRequestsConnected,
          trackerRequestsStoppedByNetwork: cap.trackerRequestsBlocked,
          stoppedBy: cap.blockedBy,
          uniqueTrackerDomains: cap.domains.size,
          uniqueTrackerDomainsTried: cap.triedDomains.size,
        },
        agreement: Math.round(ag * 1000) / 10,
        inBoth: both.length,
        appOnly: [...app].filter((d) => !cap.domains.has(d)).sort(),
        captureOnly: [...cap.domains].filter((d) => !app.has(d)).sort(),
        syncCalls: cap.syncCalls,
        syncPairs: cap.syncPairs,
        syncAttempts: cap.syncAttempts,
        syncAttemptsBlockedByNetwork: cap.syncAttemptsBlocked,
        pass: res.pagesVisited > 0 && ag >= AGREEMENT_MIN,
      };
      sessions.push(row);
      console.log(`  reached tracker domains: app ${app.size}, network log ${cap.domains.size} (agreement ${row.agreement}%); ${cap.trackerRequestsBlocked} of ${cap.trackerRequests} tracker requests stopped by the network; ${cap.syncCalls} sync calls (${cap.syncAttempts} attempts)`);

      // Cookies after the run, then a next run on the same profile, then cookies again.
      const sites = new Set(roster.liveUrls(id).map((u) => trackers.siteOf(u)));
      // eslint-disable-next-line no-await-in-loop
      const before = await trackerCookies(id, sites, !headed);
      // The next run revisits the site of this session with the most trackers (it loaded, so it is not blocked).
      const best = [...(res.visited || [])].sort((a, b) => b.trackers - a.trackers)[0];
      const nextUrl = best ? best.url : roster.liveUrls(id)[0];
      let nextOk = false;
      if (nextUrl) {
        // eslint-disable-next-line no-await-in-loop
        const ctx = await launchPersistent(dataDir('profiles', id), { headless: !headed });
        try {
          const state = session.prepareContext(ctx);
          // eslint-disable-next-line no-await-in-loop
          const r = await session.visit(ctx, state, persona, nextUrl, { log: (l) => console.log(`  next run:${l}`), cancel: { requested: false }, settings: s });
          nextOk = r.ok;
        } finally {
          // eslint-disable-next-line no-await-in-loop
          await closeContext(ctx);
        }
      }
      // eslint-disable-next-line no-await-in-loop
      const after = await trackerCookies(id, sites, !headed);
      const key = (c) => `${c.domain}|${c.name}`;
      const afterMap = new Map(after.map((c) => [key(c), c]));
      const kept = before.filter((c) => afterMap.has(key(c)) && afterMap.get(key(c)).value === c.value);
      const changed = before.filter((c) => afterMap.has(key(c)) && afterMap.get(key(c)).value !== c.value);
      const gone = before.filter((c) => !afterMap.has(key(c)));
      const rate = before.length ? kept.length / before.length : 0;
      const fpAfter = new Map(after.firstParty.map((c) => [key(c), c]));
      const fpKept = before.firstParty.filter((c) => fpAfter.has(key(c)) && fpAfter.get(key(c)).value === c.value);
      cookieChecks.push({
        persona: id,
        nextRun: { site: nextUrl ? trackers.siteOf(nextUrl) : null, ok: nextOk },
        idCookiesAfterRun: before.length,
        idCookiesAfterNextRun: after.length,
        persistedSameValue: kept.length,
        valueChanged: changed.map((c) => ({ name: c.name, domain: c.domain })),
        missing: gone.map((c) => ({ name: c.name, domain: c.domain })),
        persistRate: Math.round(rate * 1000) / 10,
        cookies: before.map((c) => ({ name: c.name, domain: c.domain, tracker: c.tracker, category: c.category, valueSha256_12: c.value, sameAfterNextRun: kept.includes(c) })),
        firstPartyIds: {
          afterRun: before.firstParty.length,
          keptSameValue: fpKept.length,
          cookies: before.firstParty.map((c) => ({ name: c.name, site: c.site, valueSha256_12: c.value, sameAfterNextRun: fpKept.includes(c) })),
        },
      });
      console.log(`  tracker ID cookies: ${before.length} third-party after the run, ${kept.length} kept with the same value after the next run; first-party IDs ${before.firstParty.length}, ${fpKept.length} kept`);
    }
  } finally {
    fs.rmSync(logDir, { recursive: true, force: true, maxRetries: 5 });
  }

  const idCookies = cookieChecks.reduce((a, c) => a + c.idCookiesAfterRun, 0);
  const kept = cookieChecks.reduce((a, c) => a + c.persistedSameValue, 0);
  const checks = {
    trackerAgreement: { rule: `unique tracker domains, app vs network log, within ${Math.round((1 - AGREEMENT_MIN) * 100)}% for every session`, pass: sessions.length > 0 && sessions.every((x) => x.pass) },
    cookiePersistence: { rule: `at least ${MIN_ID_COOKIES} third-party tracker ID cookies, at least ${PERSIST_MIN * 100}% kept with the same value into the next run`, idCookies, keptSameValue: kept, rate: idCookies ? Math.round((kept / idCookies) * 1000) / 10 : 0, pass: idCookies >= MIN_ID_COOKIES && kept / idCookies >= PERSIST_MIN },
    syncCalls: {
      rule: 'at least one ID-sync call between two classified trackers',
      count: totalSyncs,
      topPairs: [...allPairs.entries()].sort((a, b) => b[1] - a[1]).slice(0, 15).map(([pair, count]) => ({ pair, count })),
      attempts: syncAttempts,
      attemptsBlockedByNetwork: syncBlocked,
      pass: totalSyncs > 0,
    },
  };
  const blockedTotal = Object.values(syncBlocked).reduce((a, b) => a + b, 0);
  const trackerReach = {
    capture: { ...capReach, blockedShare: share(capReach.blocked, capReach.connected + capReach.blocked) },
    app: reach.summary(appReach),
    message: reach.message({ tried: capReach.trackerRequests, connected: capReach.connected, blocked: capReach.blocked }),
  };
  const result = verdict(checks, trackerReach.capture, { syncAttempts, syncBlocked });
  const report = {
    level: 2,
    platform: 'windows',
    app: `Chaff ${require('../package.json').version}`,
    date: started.toISOString().slice(0, 10),
    startedUtc: started.toISOString(),
    finishedUtc: new Date().toISOString(),
    browser: 'Edge (Chrome fallback), headless, persistent throwaway profiles',
    settings: { arriveViaSearch: false, discovery: false },
    trackerList: { domains: trackers.totalDomains },
    sessions,
    cookies: cookieChecks,
    trackerReach,
    checks,
    result,
    pass: result === 'pass',
    note: 'Cookie values are sha256-hashed (first 12 hex characters); the network logs were deleted after reading. No IP addresses, cookie values or machine identifiers are stored.',
  };
  const out = path.join(__dirname, `level2-windows-${report.date}.json`);
  fs.writeFileSync(out, `${JSON.stringify(report, null, 2)}\n`);
  fs.rmSync(DATA, { recursive: true, force: true, maxRetries: 5 });
  console.log(`\nagreement: ${sessions.map((x) => `${x.persona} ${x.agreement}%`).join(', ')}`);
  console.log(`cookies: ${idCookies} tracker IDs, ${kept} kept; sync calls: ${totalSyncs} (${syncAttempts} attempts, ${blockedTotal} stopped by the network)`);
  console.log(`report: validation/${path.basename(out)}`);
  for (const [name, c] of Object.entries(checks)) console.log(`  ${name}: ${c.pass ? 'pass' : (c.inconclusive ? 'inconclusive' : 'FAIL')}${c.reason ? ` - ${c.reason}` : ''}`);
  if (trackerReach.message) console.log(`  ${trackerReach.message}`);
  console.log(`LEVEL 2 ${result.toUpperCase()}`);
  process.exit(result === 'pass' ? 0 : (result === 'inconclusive' ? 3 : 1));
}

module.exports = { readNetLog, netLogRequests, agreement, verdict, ID_PARAM, SYNC_PATH, FIRST_PARTY_ID };

if (MAIN) main().catch((e) => { console.error(e); fs.rmSync(DATA, { recursive: true, force: true, maxRetries: 5 }); process.exit(2); });
