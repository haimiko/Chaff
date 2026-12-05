'use strict';
// Validation level 1 against the installed Firefox (WebDriver BiDi; Chaff downloads no browser).
// Firefox has no --host-resolver-rules: it reaches the made-up *.test hosts through the fixture
// server as its HTTP proxy. Both counters (Playwright request and response events, and the
// injected Resource Timing script from validation/shared/counter.js) must match the manifest.
// Skipped, with the reason, when Firefox is not installed or is older than Playwright needs.
const { wipe } = require('./setup');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const settings = require('../src/core/settings');
const stats = require('../src/core/stats');
const trackers = require('../src/engine/trackers');
const session = require('../src/engine/session');
const { launchPersistent, closeContext, pidsByCommandLine } = require('../src/engine/browser');
const { startFixtureServer } = require('../validation/shared/fixture-server');

const SHARED = path.join(__dirname, '..', 'validation', 'shared');
const manifest = JSON.parse(fs.readFileSync(path.join(SHARED, 'fixture-site', 'manifest.json'), 'utf8'));
const fixtureList = JSON.parse(fs.readFileSync(path.join(SHARED, 'fixture-trackers.json'), 'utf8'));
const SITE = `http://${manifest.site}`;

let srv; let ctx; let profile;
let unavailable = null;
const requests = []; // {url, frame}
const responses = [];
const counter2 = [];
const persona = { id: 'fixture', name: 'Fixture' };

function multiset(list) { const m = {}; for (const x of list) m[x] = (m[x] || 0) + 1; return m; }
const expectedUrls = () => Object.values(manifest.pages).flatMap((p) => p.trackers.map((t) => `http://${t.url}`));
const isTracker = (u) => !!trackers.classify(u);

test.before(async () => {
  wipe();
  trackers.useList(fixtureList);
  srv = await startFixtureServer({ mode: 'host' });
  profile = fs.mkdtempSync(path.join(os.tmpdir(), 'chaff-l1-firefox-'));
  const log = [];
  try {
    ctx = await launchPersistent(profile, {
      headless: true,
      browser: 'firefox',
      log: (l) => log.push(l),
      firefoxPrefs: {
        'network.proxy.type': 1,
        'network.proxy.http': '127.0.0.1',
        'network.proxy.http_port': srv.port,
        'network.proxy.no_proxies_on': '',
        'network.proxy.allow_hijacking_localhost': true,
        'dom.security.https_first': false,
        'dom.security.https_only_mode': false,
      },
    });
  } catch (e) {
    unavailable = String(e.message).split('\n')[0];
    return;
  }
  if (ctx.chaffEngine !== 'firefox') {
    unavailable = log.join(' ') || 'Firefox is not installed';
    await closeContext(ctx);
    ctx = null;
    return;
  }
  ctx.on('request', (r) => requests.push({ url: r.url(), frame: r.frame() ? r.frame().url() : '' }));
  ctx.on('response', (r) => responses.push(r.url()));
  await ctx.exposeBinding('__chaffReport', (_src, payload) => { counter2.push(payload); });
  await ctx.addInitScript({ path: path.join(SHARED, 'counter.js') });
});

test.after(async () => {
  await closeContext(ctx);
  if (srv) await srv.close();
  trackers.useList();
  fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5 });
});

test('level 1 (Firefox): a visit fires exactly the manifest\'s tracker requests, and both counters agree', async (t) => {
  if (unavailable) { t.skip(unavailable); return; }
  assert.ok((await pidsByCommandLine(profile)).length > 0, 'pidsByCommandLine finds firefox.exe by its profile');
  const s = { ...settings.get(), arriveViaSearch: false, discovery: false };
  const state = session.prepareContext(ctx);
  const log = [];
  const r = await session.visit(ctx, state, persona, `${SITE}${manifest.landing}`, { log: (l) => log.push(l), cancel: { requested: false }, settings: s });
  await new Promise((res) => setTimeout(res, 1500)); // let the last counter reports arrive
  assert.equal(r.ok, true, log.join('\n'));
  assert.equal(r.pagesLoaded, manifest.expected.pagesVisited, 'landing + 2 same-site hops');

  const want = multiset(expectedUrls());
  const c1 = requests.map((x) => x.url).filter(isTracker);
  const c2 = counter2.flatMap((p) => p.urls).filter(isTracker);
  assert.deepEqual(multiset(c1), want, 'request-event counter vs manifest');
  assert.deepEqual(multiset(c2), want, 'Resource Timing counter vs manifest');
  assert.deepEqual(multiset(responses.filter(isTracker)), want, 'every tracker request was answered');
  assert.equal(c1.length, manifest.expected.trackerRequests);

  const ps = stats.personaStats();
  assert.equal(ps.pagesVisitedAllTime, manifest.expected.pagesVisited);
  const fed = Object.values(manifest.expected.trackersFedPerPage).reduce((a, b) => a + b, 0);
  assert.equal(ps.trackersFedAllTime, fed, 'trackers fed = distinct tracker keys per page');
  assert.ok(fs.existsSync(path.join(profile, 'firefox', 'prefs.js')), 'the Firefox profile lives in its own folder inside the persona\'s');
});
