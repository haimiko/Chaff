'use strict';
// points, ranks, unlocks, streaks, daily budgets, flagged sites, reset
const { wipe } = require('./setup');
const test = require('node:test');
const assert = require('node:assert/strict');

const stats = require('../src/core/stats');
const store = require('../src/core/store');

test.beforeEach(() => wipe());

test('points: 10/page, 10/site scanned, 250/caught site, 2/tracker sighting; nothing for sending reports', () => {
  stats.recordPersonaPages('Beekeeper', 3);
  stats.recordSiteScanned();
  stats.recordSiteScanned();
  stats.addTrackersSeen(7);
  stats.flagDomain('shop.example', { signals: ['price_gap'] });
  const p = stats.points();
  assert.equal(p.fromPersonaPages, 30);
  assert.equal(p.fromScans, 20);
  assert.equal(p.fromTrackers, 14);
  assert.equal(p.fromSurveillance, 250);
  assert.equal(p.total, 314);
  assert.ok(!('fromReports' in p));
  assert.equal(typeof stats.recordSent, 'undefined', 'report sending was removed');
});

test('points are only credited for pages actually visited (0 pages credits nothing)', () => {
  stats.recordPersonaPages('Beekeeper', 0);
  stats.recordPersonaTrackers('Beekeeper', []);
  const ps = stats.personaStats();
  assert.equal(ps.pagesVisitedAllTime, 0);
  assert.deepEqual(ps.activatedPersonas, []);
  assert.equal(stats.points().total, 0);
});

test('persona stats: per-persona pages, trackers, runs and today counters', () => {
  stats.recordPersonaPages('Stargazer', 2);
  stats.recordPersonaTrackers('Stargazer', ['doubleclick.net', 'criteo.com', 'doubleclick.net']);
  stats.recordPersonaRun('Stargazer');
  const ps = stats.personaStats();
  assert.equal(ps.personaPages.Stargazer, 2);
  assert.equal(ps.personaTrackers.Stargazer, 3);
  assert.equal(ps.trackerDomainsFed['doubleclick.net'], 2);
  assert.equal(ps.personaRunCounts.Stargazer, 1);
  assert.deepEqual([ps.today.pages, ps.today.trackers, ps.today.sessions], [2, 3, 1]);
  const sum = stats.summary();
  assert.equal(sum.persona.streak, 1);
  assert.equal(sum.persona.topTrackers[0].domain, 'doubleclick.net');
});

test('today counters roll over on a new day', () => {
  store.writeJson('engine/persona-stats.json', { ...stats.personaStats(), today: { day: '2000-01-01', pages: 50, sessions: 4, trackers: 9 } });
  assert.equal(stats.personaStats().today.pages, 0);
});

test('ranks: thresholds and progress', () => {
  assert.equal(stats.rankFor(0).title, 'Static');
  assert.equal(stats.rankFor(1499).title, 'Static');
  assert.equal(stats.rankFor(1500).title, 'Background Hum');
  assert.equal(stats.rankFor(3750).title, 'Smoke Screen');
  assert.equal(stats.rankFor(7500).title, 'Decoy Flock');
  assert.equal(stats.rankFor(15000).title, 'Chaff Cloud');
  const top = stats.rankFor(99999);
  assert.equal(top.title, 'Signal Lost');
  assert.equal(top.maxed, true);
  assert.equal(stats.rankFor(750).progress, 50);
});

test('unlocks: personas and the Scatter by points', () => {
  const personas = [{ id: 'a', unlock: 0 }, { id: 'b', unlock: 100 }];
  let u = stats.unlockStatus(personas);
  assert.equal(u.personas.a.unlocked, true);
  assert.equal(u.personas.b.unlocked, false);
  assert.equal(u.scatterUnlocked, false);
  stats.recordPersonaPages('X', 1000); // 10,000 points
  u = stats.unlockStatus(personas);
  assert.equal(u.personas.b.unlocked, true);
  assert.equal(u.scatterUnlocked, true);
  assert.equal(stats.SCATTER_UNLOCK, 10000);
});

test('daily budgets: manual sessions capped at 10, background counted', () => {
  for (let i = 0; i < 10; i++) assert.equal(stats.chargeManual(), true);
  assert.equal(stats.chargeManual(), false);
  assert.equal(stats.manualStatus().remaining, 0);
  assert.equal(stats.backgroundCountToday(), 0);
  stats.chargeBackground();
  stats.chargeBackground();
  assert.equal(stats.backgroundCountToday(), 2);
  store.writeJson('engine/session-count.json', { day: '2000-01-01', count: 10 });
  assert.equal(stats.manualStatus().remaining, 10, 'yesterday\'s count does not carry over');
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
  assert.equal(stats.points().total, 0);
  assert.deepEqual(stats.activity(), []);
  stats.logActivity('persona', 'after reset');
  assert.equal(stats.activity().length, 1);
});
