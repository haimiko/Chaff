'use strict';
// plain all-time counters, streaks, flagged sites, reset; no points, ranks, unlocks, daily budgets or per-day counters
const { wipe } = require('./setup');
const test = require('node:test');
const assert = require('node:assert/strict');

const stats = require('../src/core/stats');
const store = require('../src/core/store');

test.beforeEach(() => wipe());

test('no points, ranks or unlocks: the stats module has none of them', () => {
  for (const k of ['points', 'rankFor', 'unlockStatus', 'RANKS', 'SCATTER_UNLOCK']) assert.equal(stats[k], undefined, k);
  stats.recordPersonaPages('Beekeeper', 3);
  stats.recordSiteScanned();
  stats.flagDomain('shop.example', { signals: ['price_gap'] });
  const sum = stats.summary();
  assert.ok(!('points' in sum) && !('rank' in sum));
  assert.equal(sum.persona.pagesVisitedAllTime, 3);
  assert.equal(sum.baseline.sitesScannedAllTime, 1);
  assert.equal(sum.flaggedCount, 1);
  assert.equal(typeof stats.recordSent, 'undefined', 'report sending was removed');
});

test('points, rank or unlock data stored by an older build is ignored on load', () => {
  store.writeJson('engine/persona-stats.json', { pagesVisitedAllTime: 12, sessionsAllTime: 2, points: 4321, rank: 'Smoke Screen', unlocks: { beekeeper: true }, totalPoints: 4321 });
  store.writeJson('scans/baseline-stats.json', { sitesScannedAllTime: 4, scanRunsAllTime: 1, activityDates: [], points: 40 });
  store.writeJson('settings.json', { background: { enabled: true }, points: 99, rank: 3, unlocked: ['beekeeper'], scatterUnlocked: true });
  const sum = stats.summary();
  assert.equal(sum.persona.pagesVisitedAllTime, 12);
  assert.equal(sum.persona.sessionsAllTime, 2);
  assert.equal(sum.baseline.sitesScannedAllTime, 4);
  assert.ok(!('points' in sum) && !('rank' in sum));
  const s = require('../src/core/settings').get();
  assert.equal(s.background.enabled, true);
  for (const k of ['points', 'rank', 'unlocked', 'scatterUnlocked']) assert.ok(!(k in s), k);
});

test('only pages actually visited are counted (0 pages counts nothing)', () => {
  stats.recordPersonaPages('Beekeeper', 0);
  stats.recordPersonaTrackers('Beekeeper', []);
  const ps = stats.personaStats();
  assert.equal(ps.pagesVisitedAllTime, 0);
  assert.equal(ps.trackersFedAllTime, 0);
  assert.deepEqual(ps.activatedPersonas, []);
});

test('persona stats: per-persona pages, trackers and runs, all time', () => {
  stats.recordPersonaPages('Stargazer', 2);
  stats.recordPersonaTrackers('Stargazer', ['doubleclick.net', 'criteo.com', 'doubleclick.net']);
  stats.recordPersonaRun('Stargazer');
  const ps = stats.personaStats();
  assert.equal(ps.personaPages.Stargazer, 2);
  assert.equal(ps.personaTrackers.Stargazer, 3);
  assert.equal(ps.trackerDomainsFed['doubleclick.net'], 2);
  assert.equal(ps.personaRunCounts.Stargazer, 1);
  assert.deepEqual([ps.pagesVisitedAllTime, ps.trackersFedAllTime, ps.sessionsAllTime], [2, 3, 1]);
  assert.ok(!('today' in ps), 'no per-day counters');
  const sum = stats.summary();
  assert.equal(sum.persona.streak, 1);
  assert.equal(sum.persona.topTrackers[0].domain, 'doubleclick.net');
});

test('no daily budgets: the stats module has no session caps', () => {
  for (const k of ['MANUAL_PER_DAY', 'chargeManual', 'manualStatus', 'chargeBackground', 'backgroundCountToday']) assert.equal(stats[k], undefined, k);
  for (let i = 0; i < 25; i++) stats.recordPersonaRun('Stargazer');
  assert.equal(stats.personaStats().sessionsAllTime, 25);
});

test('files from older builds with daily caps and today counters load without errors', () => {
  store.writeJson('engine/persona-stats.json', {
    pagesVisitedAllTime: 40, sessionsAllTime: 6, trackersFedAllTime: 90, personaPages: { Stargazer: 40 },
    today: { day: '2000-01-01', pages: 50, sessions: 4, trackers: 9, reach: { tried: 3 } }, points: 120, rank: 'x', unlocks: ['scatter'],
  });
  store.writeJson('engine/session-count.json', { day: '2000-01-01', count: 10 });
  store.writeJson('engine/background-run-count.json', { day: '2000-01-01', count: 3 });
  const ps = stats.personaStats();
  assert.equal(ps.pagesVisitedAllTime, 40);
  for (const k of ['today', 'points', 'rank', 'unlocks']) assert.ok(!(k in ps), k);
  assert.doesNotThrow(() => stats.summary());
  stats.recordPersonaPages('Stargazer', 2);
  const onDisk = store.readJson('engine/persona-stats.json', {});
  assert.equal(onDisk.pagesVisitedAllTime, 42);
  assert.ok(!('today' in onDisk) && !('points' in onDisk), 'the next write drops old fields');
  stats.resetAll();
  assert.deepEqual(store.readJson('engine/session-count.json', {}), {}, 'old budget files are emptied by a reset');
});

test('flagged sites are counted once (first reason kept)', () => {
  assert.equal(stats.flagDomain('a.example', { n: 1 }), true);
  assert.equal(stats.flagDomain('a.example', { n: 2 }), false);
  const sv = stats.surveillance();
  assert.deepEqual(sv.flaggedDomains, ['a.example']);
  assert.equal(sv.reasons['a.example'].n, 1);
});

test('scan streak and activity log', () => {
  stats.recordSiteScanned();
  stats.recordScanRun();
  assert.equal(stats.summary().baseline.streak, 1);
  assert.equal(stats.baselineStats().scanRunsAllTime, 1);
  for (let i = 0; i < 205; i++) stats.logActivity('persona', `t${i}`);
  const a = stats.activity(3);
  assert.deepEqual(a.map((x) => x.text), ['t204', 't203', 't202']);
  assert.equal(stats.activity(1000).length, 200, 'log is capped');
});

test('resetAll zeroes counters and keeps file shapes valid', () => {
  stats.recordPersonaPages('X', 5);
  stats.flagDomain('a.example', {});
  stats.logActivity('persona', 'x');
  stats.resetAll();
  assert.equal(stats.personaStats().pagesVisitedAllTime, 0);
  assert.equal(stats.surveillance().flaggedDomains.length, 0);
  assert.deepEqual(stats.activity(), []);
  stats.logActivity('persona', 'after reset');
  assert.equal(stats.activity().length, 1);
});
