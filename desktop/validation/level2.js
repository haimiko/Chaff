'use strict';
/*
 * Chaff validation, level 2: live persona sessions checked against an independent capture.
 *   npm run validate:live            (node validation/level2.js [persona-id ...] [--headed])
 *
 * For each of 3 personas, in a throwaway data folder (never %APPDATA%\Chaff):
 *   1. one normal noise session, while Playwright records a context-level HAR (a capture that does
 *      not go through the app's own request listener). The HAR is written to a temporary folder
 *      without bodies, read once and deleted; it is never kept.
 *   2. the persistent profile is reopened and its cookie store read: persistent third-party
 *      cookies set by classified trackers, with ID-like values, are the "tracker IDs". Values are
 *      hashed at once (sha256, 12 hex characters); raw values are never written anywhere.
 *   3. a next run (one site of the same persona, same profile), then the cookie store again: the
 *      tracker IDs must still be there with the same values.
 * Checks (VALIDATION.md level 2):
 *   - unique tracker domains, app vs HAR, agree within 10% for every session;
 *   - tracker ID cookies exist after the run and at least 80% persist with the same value;
 *   - at least one ID-sync call (one classified tracker calling another with an ID, by redirect or
 *     from the other's frame/script) is seen.
 * Output: validation/level2-windows-<date>.json (counts, domains, cookie names and domains with
 * hashed values; no cookie values, no IP addresses, no machine identifiers).
 * Search arrival and discovery are off during the run, so the app's count and the HAR cover the
 * same pages (the search-results page is not part of a site visit).
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const argv = process.argv.slice(2);
const MAIN = require.main === module;
// Data paths are resolved at call time, so a run gets its own throwaway folder (tests keep theirs).
const DATA = MAIN ? fs.mkdtempSync(path.join(os.tmpdir(), 'chaff-level2-')) : null;
if (MAIN) process.env.CHAFF_DATA_DIR = DATA;

const settings = require('../src/core/settings');
const roster = require('../src/engine/roster');
const session = require('../src/engine/session');
const trackers = require('../src/engine/trackers');
const { launchPersistent, closeContext } = require('../src/engine/browser');
const { dataDir } = require('../src/core/paths');

const DEFAULT_PERSONAS = ['sourdough-baker', 'pitmaster', 'fly-fisher'];
const AGREEMENT_MIN = 0.9;
const PERSIST_MIN = 0.8;
const MIN_ID_COOKIES = 3;
// ID-carrying parameter names seen in cookie/ID-sync calls (matched on the name only; values are never kept).
const ID_PARAM = /^(id|uid|gid|puid|tdid|cid|uuid|dpuuid|buyeruid|bidder_?uu?id|partner_?(u|device_)?id|external_?(user_)?u?id|user_?id|userid|ext_?uid|google_(gid|hm|push)|ttd_puid|cr_user_id|piggybackcookie|redir_?uid|dsp_?id|3pid|oxid|pn_id)$/i;
// Endpoints that exist for ID matching: a call to one of them from another tracker is a sync.
const SYNC_PATH = /(u?sync|match|setuid|getuid|usermatch|idsync|ecm3|\/cm\b|bounce|rtset|\/ibs:|imgsync|\/pixel\b)/i;

const hash = (v) => crypto.createHash('sha256').update(String(v)).digest('hex').slice(0, 12);
const hostOf = (u) => { try { return new URL(u).hostname.toLowerCase(); } catch { return ''; } };
const header = (entry, name) => {
  const h = (entry.request.headers || []).find((x) => x.name.toLowerCase() === name);
  return h ? h.value : '';
};

/** Tracker keys and sync calls from a HAR file. */
function readHar(file) {
  const har = JSON.parse(fs.readFileSync(file, 'utf8'));
  const entries = har.log.entries || [];
  const domains = new Set();
  let trackerRequests = 0;
  const byUrl = new Map();
  for (const e of entries) {
    const hit = trackers.classify(e.request.url);
    if (hit) { domains.add(hit.domain); trackerRequests++; }
    byUrl.set(e.request.url, e);
  }
  // Redirect sources: url -> the tracker entry that redirected there.
  const redirectedFrom = new Map();
  for (const e of entries) {
    const to = e.response && e.response.redirectURL;
    if (to) redirectedFrom.set(new URL(to, e.request.url).href, e);
  }
  const syncs = new Map(); // "from -> to" tracker key pair -> count
  let syncCalls = 0;
  for (const e of entries) {
    const to = trackers.classify(e.request.url);
    if (!to) continue;
    let u;
    try { u = new URL(e.request.url); } catch { continue; }
    const idParam = [...u.searchParams.entries()].some(([k, v]) => ID_PARAM.test(k) && v.length >= 6);
    if (!idParam && !SYNC_PATH.test(u.pathname)) continue;
    const src = redirectedFrom.get(u.href);
    const fromUrl = src ? src.request.url : header(e, 'referer');
    const from = fromUrl ? trackers.classify(fromUrl) : null;
    if (!from || from.domain === to.domain) continue;
    syncCalls++;
    const k = `${from.domain} -> ${to.domain}`;
    syncs.set(k, (syncs.get(k) || 0) + 1);
  }
  return {
    totalRequests: entries.length, trackerRequests, domains,
    syncCalls, syncPairs: [...syncs.entries()].sort((a, b) => b[1] - a[1]).slice(0, 20).map(([pair, count]) => ({ pair, count })),
  };
}

/** Persistent third-party tracker cookies with ID-like values, values hashed. */
async function trackerCookies(personaId, personaSites, headless) {
  const ctx = await launchPersistent(dataDir('profiles', personaId), { headless });
  try {
    const now = Date.now() / 1000;
    const out = [];
    for (const c of await ctx.cookies()) {
      const host = c.domain.replace(/^\./, '').toLowerCase();
      const hit = trackers.classifyHost(host);
      if (!hit) continue;
      if (personaSites.has(trackers.siteOf(host))) continue; // first-party on a visited site
      if (!(c.expires > now)) continue; // session cookies do not persist by design
      if (String(c.value).length < 8 || /^(true|false|null|undefined|\d{1,10})$/i.test(c.value)) continue;
      out.push({ name: c.name, domain: c.domain, tracker: hit.domain, category: hit.category, value: hash(c.value), expires: Math.round(c.expires) });
    }
    return out.sort((a, b) => (a.domain + a.name).localeCompare(b.domain + b.name));
  } finally {
    await closeContext(ctx);
  }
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
  const harDir = fs.mkdtempSync(path.join(os.tmpdir(), 'chaff-level2-har-'));
  const started = new Date();
  const sessions = [];
  const cookieChecks = [];
  let totalSyncs = 0;
  const allPairs = new Map();
  console.log(`level 2: ${personaIds.length} live sessions (${personaIds.join(', ')}), headless=${!headed}`);
  try {
    for (const id of personaIds) {
      const persona = roster.get(id);
      const harFile = path.join(harDir, `${id}.har`);
      const t0 = Date.now();
      console.log(`\n== ${persona.name}`);
      // eslint-disable-next-line no-await-in-loop
      const res = await session.runPersonaSession(persona, {
        settings: s, log: (l) => console.log(l), launch: { recordHar: { path: harFile, content: 'omit' } },
      });
      if (!fs.existsSync(harFile)) throw new Error(`${id}: the browser closed without writing its HAR`);
      const har = readHar(harFile);
      fs.rmSync(harFile, { force: true });
      const app = new Set(res.trackerDomains);
      const both = [...app].filter((d) => har.domains.has(d));
      const ag = agreement(app.size, har.domains.size);
      totalSyncs += har.syncCalls;
      for (const p of har.syncPairs) allPairs.set(p.pair, (allPairs.get(p.pair) || 0) + p.count);
      const row = {
        persona: id,
        seconds: Math.round((Date.now() - t0) / 1000),
        sitesPlanned: res.totalPages,
        sitesVisited: res.pagesVisited,
        pagesLoaded: res.pagesLoaded,
        challenges: res.challenges,
        app: { uniqueTrackerDomains: app.size, trackerDomainsFed: res.trackers },
        capture: { kind: 'context HAR (no bodies, deleted after reading)', totalRequests: har.totalRequests, trackerRequests: har.trackerRequests, uniqueTrackerDomains: har.domains.size },
        agreement: Math.round(ag * 1000) / 10,
        inBoth: both.length,
        appOnly: [...app].filter((d) => !har.domains.has(d)).sort(),
        captureOnly: [...har.domains].filter((d) => !app.has(d)).sort(),
        syncCalls: har.syncCalls,
        syncPairs: har.syncPairs,
        pass: res.pagesVisited > 0 && ag >= AGREEMENT_MIN,
      };
      sessions.push(row);
      console.log(`  app ${app.size} unique tracker domains, HAR ${har.domains.size} (agreement ${row.agreement}%), ${har.syncCalls} sync calls`);

      // Cookies after the run, then a next run on the same profile, then cookies again.
      const sites = new Set(roster.liveUrls(id).map((u) => trackers.siteOf(u)));
      // eslint-disable-next-line no-await-in-loop
      const before = await trackerCookies(id, sites, !headed);
      const nextUrl = roster.liveUrls(id)[0];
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
      });
      console.log(`  tracker ID cookies: ${before.length} after the run, ${kept.length} kept with the same value after the next run`);
    }
  } finally {
    fs.rmSync(harDir, { recursive: true, force: true, maxRetries: 5 });
  }

  const idCookies = cookieChecks.reduce((a, c) => a + c.idCookiesAfterRun, 0);
  const kept = cookieChecks.reduce((a, c) => a + c.persistedSameValue, 0);
  const checks = {
    trackerAgreement: { rule: `unique tracker domains, app vs HAR, within ${Math.round((1 - AGREEMENT_MIN) * 100)}% for every session`, pass: sessions.length > 0 && sessions.every((x) => x.pass) },
    cookiePersistence: { rule: `at least ${MIN_ID_COOKIES} third-party tracker ID cookies, at least ${PERSIST_MIN * 100}% kept with the same value into the next run`, idCookies, keptSameValue: kept, rate: idCookies ? Math.round((kept / idCookies) * 1000) / 10 : 0, pass: idCookies >= MIN_ID_COOKIES && kept / idCookies >= PERSIST_MIN },
    syncCalls: { rule: 'at least one ID-sync call between two classified trackers', count: totalSyncs, topPairs: [...allPairs.entries()].sort((a, b) => b[1] - a[1]).slice(0, 15).map(([pair, count]) => ({ pair, count })), pass: totalSyncs > 0 },
  };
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
    checks,
    pass: Object.values(checks).every((c) => c.pass),
    note: 'Cookie values are sha256-hashed (first 12 hex characters); the HAR files were deleted after reading. No IP addresses, cookie values or machine identifiers are stored.',
  };
  const out = path.join(__dirname, `level2-windows-${report.date}.json`);
  fs.writeFileSync(out, `${JSON.stringify(report, null, 2)}\n`);
  fs.rmSync(DATA, { recursive: true, force: true, maxRetries: 5 });
  console.log(`\nagreement: ${sessions.map((x) => `${x.persona} ${x.agreement}%`).join(', ')}`);
  console.log(`cookies: ${idCookies} tracker IDs, ${kept} kept; sync calls: ${totalSyncs}`);
  console.log(`report: validation/${path.basename(out)}`);
  console.log(report.pass ? 'LEVEL 2 PASS' : 'LEVEL 2 FAIL');
  process.exit(report.pass ? 0 : 1);
}

module.exports = { readHar, agreement, ID_PARAM, SYNC_PATH };

if (MAIN) main().catch((e) => { console.error(e); fs.rmSync(DATA, { recursive: true, force: true, maxRetries: 5 }); process.exit(2); });
