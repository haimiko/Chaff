'use strict';
// Validation level 1: the engine against the local fixture site, deterministic. Needs Edge or
// Chrome installed (no internet). Made-up *.test tracker hosts resolve to the fixture server via
// Chromium's --host-resolver-rules; a test-only tracker list classifies them. Two independent
// counters (Playwright request events, and the injected Resource Timing script from
// validation/shared/counter.js) must both match the manifest exactly.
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
const { launchPersistent, closeContext } = require('../src/engine/browser');
const { startFixtureServer } = require('../validation/shared/fixture-server');

const SHARED = path.join(__dirname, '..', 'validation', 'shared');
const manifest = JSON.parse(fs.readFileSync(path.join(SHARED, 'fixture-site', 'manifest.json'), 'utf8'));
const fixtureList = JSON.parse(fs.readFileSync(path.join(SHARED, 'fixture-trackers.json'), 'utf8'));
const SITE = `http://${manifest.site}`;

let srv; let ctx; let profile;
const counter1 = []; // {url, frame}
const counter2 = []; // {page, urls}
const persona = { id: 'fixture', name: 'Fixture' };

function multiset(list) { const m = {}; for (const x of list) m[x] = (m[x] || 0) + 1; return m; }
const expectedUrls = () => Object.values(manifest.pages).flatMap((p) => p.trackers.map((t) => `http://${t.url}`));
const isTracker = (u) => !!trackers.classify(u);
function countBy(urls, field) { const m = {}; for (const u of urls) { const c = trackers.classify(u); m[c[field]] = (m[c[field]] || 0) + 1; } return m; }

test.before(async () => {
  wipe();
  trackers.useList(fixtureList);
  srv = await startFixtureServer({ mode: 'host' });
  profile = fs.mkdtempSync(path.join(os.tmpdir(), 'chaff-l1-profile-'));
  ctx = await launchPersistent(profile, {
    headless: true,
    args: [`--host-resolver-rules=MAP *.test 127.0.0.1:${srv.port}`, '--disable-features=HttpsUpgrades,HttpsFirstBalancedModeAutoEnable'],
  });
  ctx.on('request', (r) => counter1.push({ url: r.url(), frame: r.frame() ? r.frame().url() : '' }));
  await ctx.exposeBinding('__chaffReport', (_src, payload) => { counter2.push(payload); });
  await ctx.addInitScript({ path: path.join(SHARED, 'counter.js') });
});

test.after(async () => {
  await closeContext(ctx);
  if (srv) await srv.close();
  trackers.useList();
  fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5 });
});

test('level 1: a visit fires exactly the manifest\'s tracker requests, and both counters agree', async () => {
  const s = { ...settings.get(), arriveViaSearch: false, discovery: false };
  const state = session.prepareContext(ctx);
  const log = [];
  const r = await session.visit(ctx, state, persona, `${SITE}${manifest.landing}`, { log: (l) => log.push(l), cancel: { requested: false }, settings: s });
  await new Promise((res) => setTimeout(res, 1000)); // let the last counter reports arrive
  assert.equal(r.ok, true, log.join('\n'));
  assert.equal(r.pagesLoaded, manifest.expected.pagesVisited, 'landing + 2 same-site hops');

  const want = multiset(expectedUrls());
  const c1 = counter1.map((x) => x.url).filter(isTracker);
  const c2 = counter2.flatMap((p) => p.urls).filter(isTracker);
  assert.deepEqual(multiset(c1), want, 'request-event counter vs manifest');
  assert.deepEqual(multiset(c2), want, 'Resource Timing counter vs manifest');
  assert.deepEqual(multiset(c1), multiset(c2), 'the two counters agree');
  assert.equal(c1.length, manifest.expected.trackerRequests);
  assert.deepEqual(countBy(c1, 'domain'), manifest.expected.byKey);
  assert.deepEqual(countBy(c1, 'category'), manifest.expected.byCategory);

  // Per page (counter 2 knows which document each request came from; frames map to their page).
  for (const [p, def] of Object.entries(manifest.pages)) {
    const frames = new Set(def.trackers.filter((t) => t.frame).map((t) => `http://${t.frame}`));
    const got = counter2.filter((x) => new URL(x.page).pathname === p || frames.has(x.page)).flatMap((x) => x.urls).filter(isTracker);
    assert.deepEqual(multiset(got), multiset(def.trackers.map((t) => `http://${t.url}`)), `page ${p}`);
    for (const nt of def.notTrackers) assert.ok(counter1.some((x) => x.url === `http://${nt}`), `${nt} was loaded (and is not counted as a tracker)`);
  }

  // ID sync: a request to one classified tracker carrying an ID, sent from another tracker's frame.
  const syncs = counter1.filter((x) => isTracker(x.url) && /[?&](id|uid|partner_uid|buyeruid)=/.test(x.url)
    && isTracker(x.frame) && trackers.classify(x.frame).domain !== trackers.classify(x.url).domain);
  assert.equal(syncs.length, manifest.expected.syncCalls);
});

test('level 1: safe-link rules, credits and stats match what was actually visited', () => {
  const seen = (pth) => srv.requests.some((q) => q.host === manifest.site && q.path === pth);
  assert.ok(seen('/page2.html') && seen('/page3.html'), 'same-site links followed');
  assert.equal(srv.requests.filter((q) => q.path === '/page2.html').length, 1);
  for (const bad of manifest.neverRequested) {
    const hit = srv.requests.find((q) => q.path === bad || q.host === bad);
    assert.equal(hit, undefined, `${bad} must never be requested`);
  }
  const ps = stats.personaStats();
  assert.equal(ps.pagesVisitedAllTime, manifest.expected.pagesVisited);
  assert.equal(ps.personaPages.Fixture, manifest.expected.pagesVisited);
  const fed = Object.values(manifest.expected.trackersFedPerPage).reduce((a, b) => a + b, 0);
  assert.equal(ps.personaTrackers.Fixture, fed, 'trackers fed = distinct tracker keys per page');
  assert.equal(ps.trackersFedAllTime, fed);
});

/** Pages and trackers credited so far: must not move for a page that fails or is a challenge. */
function credited() { const p = stats.personaStats(); return { pages: p.pagesVisitedAllTime, trackers: p.trackersFedAllTime }; }

test('level 1: an HTTP 500 page is a strike and credits nothing', async () => {
  const before = credited();
  const state = session.prepareContext(ctx);
  const log = [];
  const r = await session.visit(ctx, state, persona, `${SITE}/broken`, { log: (l) => log.push(l), cancel: { requested: false }, settings: { ...settings.get(), arriveViaSearch: false } });
  assert.equal(r.ok, false);
  assert.equal(r.pagesLoaded, 0);
  assert.match(r.error, /HTTP 500/);
  assert.match(log.join('\n'), /strike 1\/3/);
  assert.deepEqual(credited(), before);
});

test('level 1: a challenge page is skipped, never solved, and dropped after 3 strikes', async () => {
  const before = credited();
  const log = [];
  let last;
  for (let i = 0; i < 3; i++) {
    const state = session.prepareContext(ctx);
    // eslint-disable-next-line no-await-in-loop
    last = await session.visit(ctx, state, persona, `${SITE}/challenge`, { log: (l) => log.push(l), cancel: { requested: false }, settings: { ...settings.get(), arriveViaSearch: false } });
    assert.equal(last.ok, false);
    assert.equal(last.challenge, true);
  }
  assert.match(log.join('\n'), /removed from Fixture/);
  assert.ok(!srv.requests.some((q) => q.path.startsWith('/challenge/solve')), 'the challenge form was never submitted');
  assert.deepEqual(credited(), before, 'nothing credited for a challenge page');
});
