'use strict';
// Tracker reach against a local fixture, in Edge (or Chrome), no internet: a tracker host that
// refuses connections and one whose name does not resolve (what a DNS ad filter or firewall does)
// must never be credited: not in the visit's trackers, stats, points, per-persona observations or
// top trackers. They are counted as blocked. The Resource Timing counter, reconciled with failed
// requests, must agree.
const { wipe } = require('./setup');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');

const settings = require('../src/core/settings');
const stats = require('../src/core/stats');
const trackers = require('../src/engine/trackers');
const roster = require('../src/engine/roster');
const reach = require('../src/engine/reach');
const session = require('../src/engine/session');
const { launchPersistent, closeContext } = require('../src/engine/browser');

const SHARED = path.join(__dirname, '..', 'validation', 'shared');
const base = JSON.parse(fs.readFileSync(path.join(SHARED, 'fixture-trackers.json'), 'utf8'));
// Test-only: two more made-up tracker hosts for this file.
const list = { ...base, domains: { ...base.domains, 'tracker-e.test': ['Tracker E', 'advertising'], 'tracker-f.test': ['Tracker F', 'data_broker'] } };

const GIF = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64');
const PAGES = {
  '/': `<!DOCTYPE html><html><head><title>Reach fixture</title></head><body><h1>Reach</h1>
    <img src="http://ads.tracker-a.test/ok.gif" alt="">
    <img src="http://dead.tracker-e.test/px.gif" alt="">
    <img src="http://gone.tracker-f.test/sync?uid=abcdef123456" alt="">
    <script src="http://dead.tracker-e.test/tag.js"></script>
    <p><a href="/two.html">More</a></p></body></html>`,
  '/two.html': `<!DOCTYPE html><html><head><title>Reach two</title></head><body><h1>Two</h1>
    <img src="http://px.tracker-b.test/collect?x=1" alt="">
    <img src="http://dead.tracker-e.test/px2.gif" alt="">
    <p>The end.</p></body></html>`,
};
const SITE = 'http://reach.fixture.test';
const persona = { id: 'reach-fixture', name: 'Reach Fixture' };

let srv; let port; let ctx; let profile;
const served = [];
const failed = [];
const counter = [];

test.before(async () => {
  wipe();
  trackers.useList(list);
  srv = http.createServer((req, res) => {
    const host = String(req.headers.host || '').replace(/:\d+$/, '');
    served.push(`${host}${req.url}`);
    const page = host === 'reach.fixture.test' && PAGES[req.url.split('?')[0]];
    if (page) { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(page); return; }
    res.writeHead(200, { 'Content-Type': 'image/gif', 'Cache-Control': 'no-store' }); res.end(GIF);
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  port = srv.address().port;
  profile = fs.mkdtempSync(path.join(os.tmpdir(), 'chaff-reach-profile-'));
  ctx = await launchPersistent(profile, {
    headless: true,
    args: [
      `--host-resolver-rules=MAP dead.tracker-e.test 127.0.0.1:1, MAP gone.tracker-f.test ~NOTFOUND, MAP *.test 127.0.0.1:${port}`,
      '--disable-features=HttpsUpgrades,HttpsFirstBalancedModeAutoEnable',
    ],
  });
  ctx.on('requestfailed', (r) => failed.push(r.url()));
  await ctx.exposeBinding('__chaffReport', (_src, payload) => { counter.push(payload); });
  await ctx.addInitScript({ path: path.join(SHARED, 'counter.js') });
});

test.after(async () => {
  await closeContext(ctx);
  await new Promise((r) => srv.close(r));
  trackers.useList();
  fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5 });
});

test('a refused and an unresolved tracker host are counted as blocked and never credited', async () => {
  const s = { ...settings.get(), arriveViaSearch: false, discovery: false };
  const state = session.prepareContext(ctx);
  const log = [];
  const r = await session.visit(ctx, state, persona, `${SITE}/`, { log: (l) => log.push(l), cancel: { requested: false }, settings: s });
  await new Promise((res) => setTimeout(res, 800));
  assert.equal(r.ok, true, log.join('\n'));
  assert.equal(r.pagesLoaded, 2, 'landing + the one same-site link');

  // The visit: only the trackers that answered.
  assert.deepEqual([...new Set(r.trackers)].sort(), ['px.tracker-b.test/collect', 'tracker-a.test']);
  assert.ok(!r.trackers.some((d) => /tracker-[ef]/.test(d)));
  assert.equal(r.reach.connected, 2);
  assert.equal(r.reach.blocked, 4, 'refused img + script + img on page two, unresolved sync');
  assert.deepEqual(r.reach.blockedDomains.sort(), ['tracker-e.test', 'tracker-f.test']);
  assert.match(log.join('\n'), /4 of 6 tracker requests blocked by the network/);
  assert.ok(!served.some((x) => /tracker-[ef]/.test(x)), 'nothing reached the fixture for the blocked hosts');

  // Stats, points, observations and top trackers.
  const ps = stats.personaStats();
  assert.deepEqual(Object.keys(ps.trackerDomainsFed).sort(), ['px.tracker-b.test/collect', 'tracker-a.test']);
  assert.equal(ps.trackersFedAllTime, 2);
  assert.equal(ps.personaTrackers['Reach Fixture'], 2);
  assert.deepEqual(ps.reach, { tried: 6, connected: 2, blocked: 4, other: 0 });
  assert.ok(!stats.summary().persona.topTrackers.some((t) => /tracker-[ef]/.test(t.domain)));
  assert.equal(stats.points().fromPersonaPages, 20, 'points come from the 2 pages, nothing from blocked trackers');
  const obs = roster.observations()[persona.id] || {};
  assert.deepEqual(obs[`${SITE}/`], ['tracker-a.test'], 'landing-page observation holds only the tracker that answered');

  // The Resource Timing counter sees entries for the failed loads too; reconciled, it agrees.
  const raw = counter.flatMap((p) => p.urls).filter((u) => trackers.classify(u));
  assert.ok(raw.some((u) => u.includes('tracker-e.test')), 'failed loads leave Resource Timing entries');
  const kept = reach.reconcile(counter, failed).filter((u) => trackers.classify(u));
  assert.deepEqual(kept.sort(), ['http://ads.tracker-a.test/ok.gif', 'http://px.tracker-b.test/collect?x=1']);
});
