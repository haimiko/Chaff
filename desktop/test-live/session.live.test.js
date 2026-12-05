'use strict';
// Live integration test (needs Microsoft Edge or Google Chrome and an internet connection):
// a real, short persona session against live sites, headless, in a throwaway data folder.
//   npm run test:live
const fs = require('fs');
const os = require('os');
const path = require('path');

const data = fs.mkdtempSync(path.join(os.tmpdir(), 'chaff-live-'));
process.env.CHAFF_DATA_DIR = data;

const test = require('node:test');
const assert = require('node:assert/strict');
const settings = require('../src/core/settings');
const stats = require('../src/core/stats');
const roster = require('../src/engine/roster');
const session = require('../src/engine/session');
const { launchPersistent, closeContext } = require('../src/engine/browser');
const { siteOf } = require('../src/engine/trackers');

test.after(() => { fs.rmSync(data, { recursive: true, force: true, maxRetries: 5 }); });

test('a real persona session visits live sites and credits only what it loaded', async () => {
  const s = settings.set({ showBrowser: false, discovery: true, browser: 'msedge' });
  const persona = roster.get('sourdough-baker');
  const lines = [];
  const res = await session.runPersonaSession(persona, { settings: s, log: (l) => { lines.push(l); console.log(l); } });
  assert.equal(res.ok, true, res.error);
  assert.ok(res.pagesVisited >= 1, 'at least one site loaded');
  assert.ok(res.trackers > 0, 'trackers were fed');
  const ps = stats.personaStats();
  assert.equal(ps.pagesVisitedAllTime, res.pagesLoaded, 'points/stats match pages actually loaded');
  assert.equal(stats.points().fromPersonaPages, 10 * res.pagesLoaded);
  assert.equal(ps.personaRunCounts[persona.name], 1);
  const failures = lines.filter((l) => /✗/.test(l)).length;
  const h = roster.health(persona.id);
  assert.equal(h.live.filter((u) => u.failures).length + h.removed.length, failures, 'each failed landing is one strike');
  assert.ok(fs.existsSync(path.join(data, 'profiles', persona.id)), 'persona profile persisted');
});

test('arriving through a real search gives a genuine referrer (or falls back cleanly)', async () => {
  const s = settings.get();
  const ctx = await launchPersistent(path.join(data, 'profiles', 'search-check'), { headless: true, browser: 'msedge' });
  try {
    const page = ctx.pages()[0] || await ctx.newPage();
    const target = 'https://www.theperfectloaf.com/';
    const log = [];
    const ok = await session.arriveViaSearch(page, target, { log: (l) => log.push(l), settings: s });
    console.log(`search arrival: ${ok ? 'arrived' : 'no usable result (engine degraded or showed a bot check)'}; ${log.join(' | ')}`);
    if (ok) {
      assert.equal(siteOf(new URL(page.url()).hostname), 'theperfectloaf.com');
      const ref = await page.evaluate(() => document.referrer);
      assert.match(ref, /^https:\/\/(www\.)?(bing\.com|duckduckgo\.com)\//, `referrer was ${ref}`);
    } else {
      assert.equal(typeof ok, 'boolean');
    }
  } finally {
    await closeContext(ctx);
  }
});
