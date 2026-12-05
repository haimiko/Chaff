'use strict';
// Tracker reach: only answered tracker requests are credited; requests the network stopped are
// counted as blocked. Unit tests for the maths, the recorder, stats and the level 2 verdict.
const { wipe } = require('./setup');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { EventEmitter } = require('events');

const trackers = require('../src/engine/trackers');
const reach = require('../src/engine/reach');
const stats = require('../src/core/stats');
const { verdict, FIRST_PARTY_ID } = require('../validation/level2');

const fixtureList = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'validation', 'shared', 'fixture-trackers.json'), 'utf8'));
test.before(() => trackers.useList(fixtureList));
test.after(() => trackers.useList());

test('outcomeOf: network blocks vs page moving on vs other failures', () => {
  for (const e of ['net::ERR_ADDRESS_INVALID', 'net::ERR_CONNECTION_REFUSED', 'net::ERR_NAME_NOT_RESOLVED', 'net::ERR_TIMED_OUT', 'net::ERR_CONNECTION_TIMED_OUT', 'net::ERR_BLOCKED_BY_CLIENT']) {
    assert.equal(reach.outcomeOf(e), 'blocked', e);
  }
  assert.equal(reach.outcomeOf('net::ERR_ABORTED'), 'aborted');
  assert.equal(reach.outcomeOf('net::ERR_ACCESS_DENIED'), 'failed', "Chaff's own linked-session guard is not the network");
  assert.equal(reach.outcomeOf('net::ERR_HTTP2_PROTOCOL_ERROR'), 'failed');
  assert.equal(reach.outcomeOf(undefined), 'failed');
});

test('tally: credits only answered trackers, counts blocked ones apart', () => {
  const t = reach.tally([
    { url: 'http://site.fixture.test/index.html', outcome: 'ok' }, // not a tracker
    { url: 'http://cdn.tracker-a.test/tag.js', outcome: 'ok' },
    { url: 'http://ads.tracker-a.test/x.gif', outcome: 'blocked' }, // same key, one answered: still fed
    { url: 'http://sync.broker-c.test/match?uid=1', outcome: 'blocked' },
    { url: 'http://sync.broker-c.test/match?uid=2', outcome: 'blocked' },
    { url: 'http://api.tracker-d.test/v1/e', outcome: 'aborted' },
    { url: 'http://px.tracker-b.test/collect', outcome: 'pending' },
  ]);
  assert.deepEqual(t.fed, ['tracker-a.test']);
  assert.deepEqual(t.blockedDomains, ['broker-c.test']);
  assert.equal(t.tried, 5);
  assert.equal(t.connected, 1);
  assert.equal(t.blocked, 3);
  assert.equal(t.other, 1);
  assert.equal(t.pending, 1, 'still running when read: neither credited nor tried');
});

test('add, summary and message: shares, the "mostly blocked" threshold and plain wording', () => {
  const sum = reach.add({ tried: 10, connected: 2, blocked: 8, other: 0 }, { tried: 10, connected: 2, blocked: 7, other: 1 });
  assert.deepEqual(sum, { tried: 20, connected: 4, blocked: 15, other: 1 });
  const s = reach.summary(sum);
  assert.equal(s.blockedShare, 0.789); // 15 / (4 + 15)
  assert.equal(s.reachedShare, 0.211);
  assert.equal(s.mostlyBlocked, true);
  assert.match(reach.message(sum), /blocking 79% of tracker requests/);
  assert.match(reach.message(sum), /can't reach trackers here/);
  assert.equal(reach.summary({ tried: 6, connected: 0, blocked: 6, other: 0 }).mostlyBlocked, false, 'too few requests to judge');
  assert.equal(reach.message({ tried: 6, connected: 0, blocked: 6, other: 0 }), '');
  assert.equal(reach.message({ tried: 100, connected: 95, blocked: 5, other: 0 }), '', 'a few blocked requests are not worth a warning');
  assert.match(reach.message({ tried: 100, connected: 70, blocked: 30, other: 0 }), /blocks 30%/);
  assert.equal(reach.summary(null).tried, 0);
  assert.equal(reach.short({ tried: 10, connected: 4, blocked: 6, other: 0 }), '4 of 10 tracker requests reached, 6 blocked by the network');
  assert.equal(reach.short({ tried: 0 }), 'no tracker requests');
});

// A stand-in for a Playwright context: request objects with url() and failure().
function fakeReq(url) { return { url: () => url, failure: () => null }; }
test('recorder: follows request events; a response wins over a later failure', () => {
  const ctx = new EventEmitter();
  const rec = reach.recorder(ctx);
  const a = fakeReq('http://cdn.tracker-a.test/tag.js');
  const c = fakeReq('http://sync.broker-c.test/match');
  const d = fakeReq('http://api.tracker-d.test/v1/e');
  const b = fakeReq('http://px.tracker-b.test/collect');
  for (const r of [a, c, d, b]) ctx.emit('request', r);
  ctx.emit('response', { request: () => a });
  ctx.emit('requestfailed', Object.assign(a, { failure: () => ({ errorText: 'net::ERR_ABORTED' }) })); // after its response
  ctx.emit('requestfailed', Object.assign(c, { failure: () => ({ errorText: 'net::ERR_ADDRESS_INVALID' }) }));
  ctx.emit('requestfinished', d);
  // b never finishes before the read
  const t = rec.take();
  assert.deepEqual(t.fed.sort(), ['api.tracker-d.test', 'tracker-a.test']);
  assert.deepEqual(t.blockedDomains, ['broker-c.test']);
  assert.equal(t.pending, 1);
  assert.equal(rec.take().tried, 0, 'take() empties the bucket');
  ctx.emit('response', { request: () => b }); // late answer belongs to the earlier bucket
  assert.equal(rec.take().tried, 0);
});

test('reconcile: Resource Timing reports minus failed requests', () => {
  const payloads = [
    { urls: ['http://a.test/1', 'http://dead.test/p', 'http://dead.test/p'], answered: [null, null, null] },
    { urls: ['http://ok.test/q', 'http://dead.test/p'], answered: [true, true] }, // a visible answer is kept
  ];
  assert.deepEqual(reach.reconcile(payloads, ['http://dead.test/p', 'http://dead.test/p', 'http://dead.test/p']), ['http://a.test/1', 'http://ok.test/q', 'http://dead.test/p']);
  assert.deepEqual(reach.reconcile([{ urls: ['http://x.test/'] }], []), ['http://x.test/']);
});

test('stats: reach is kept overall and per persona; the summary carries the message', () => {
  wipe();
  stats.recordReach('Fixture', { tried: 10, connected: 2, blocked: 8, other: 0 });
  stats.recordReach('Fixture', { tried: 5, connected: 1, blocked: 4, other: 0 });
  stats.recordReach('Other', { tried: 0, connected: 0, blocked: 0, other: 0 }); // nothing tried: ignored
  const p = stats.personaStats();
  assert.deepEqual(p.reach, { tried: 15, connected: 3, blocked: 12, other: 0 });
  assert.ok(!('today' in p));
  assert.deepEqual(Object.keys(stats.summary().reach).sort(), ['message', 'overall']);
  assert.deepEqual(Object.keys(p.personaReach), ['Fixture']);
  const s = stats.summary();
  assert.equal(s.reach.overall.mostlyBlocked, true);
  assert.match(s.reach.message, /blocking 80%/);
  // Blocked requests credit nothing: the fed counters only move with recordPersonaTrackers.
  assert.equal(p.trackersFedAllTime, 0);
  assert.equal(p.pagesVisitedAllTime, 0);
});

test('level 2 verdict: cookie and sync checks become inconclusive when the network blocks most trackers', () => {
  const checks = () => ({ trackerAgreement: { pass: true }, cookiePersistence: { pass: false }, syncCalls: { pass: false } });
  // 70% of tracker requests stopped: both failing checks are excused, agreement passed.
  let c = checks();
  assert.equal(verdict(c, { connected: 30, blocked: 70, blockedBy: { ADDRESS_INVALID: 70 } }), 'inconclusive');
  assert.equal(c.cookiePersistence.inconclusive, true);
  assert.match(c.syncCalls.reason, /stopped 70 of 100 tracker requests \(70%; ADDRESS_INVALID 70\)/);
  // An open network: failures stay failures.
  c = checks();
  assert.equal(verdict(c, { connected: 90, blocked: 10, blockedBy: {} }), 'fail');
  assert.equal(c.cookiePersistence.inconclusive, undefined);
  // Only the sync requests were filtered: the sync check alone is excused.
  c = { ...checks(), cookiePersistence: { pass: true } };
  assert.equal(verdict(c, { connected: 90, blocked: 10, blockedBy: {} }, { syncAttempts: 10, syncBlocked: { ADDRESS_INVALID: 9 } }), 'inconclusive');
  assert.match(c.syncCalls.reason, /9 of 10 ID-sync requests/);
  // Agreement is never excused.
  c = { ...checks(), trackerAgreement: { pass: false } };
  assert.equal(verdict(c, { connected: 10, blocked: 90, blockedBy: {} }), 'fail');
  // All pass.
  assert.equal(verdict({ a: { pass: true }, b: { pass: true } }, { connected: 1, blocked: 0 }), 'pass');
});

test('level 2: first-party tracker ID cookie names', () => {
  for (const n of ['_ga', '_ga_ABC123', '_gid', '_gcl_au', '_fbp', '_uetvid', '__gads', 'cto_bundle', '_hjSessionUser_123', 'AMCV_ABC%40AdobeOrg', '_pk_id.1.abcd']) assert.ok(FIRST_PARTY_ID.test(n), n);
  for (const n of ['session', 'cart', 'PHPSESSID', '_ga_lower', 'consent']) assert.ok(!FIRST_PARTY_ID.test(n), n);
});
