'use strict';
// Validation level 2 helpers: reading a Chromium network log (tracker keys, sync calls) and the
// agreement measure. The live run itself is `npm run validate:live`.
require('./setup');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const trackers = require('../src/engine/trackers');
const { readNetLog, agreement } = require('../validation/level2');

const fixtureList = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'validation', 'shared', 'fixture-trackers.json'), 'utf8'));

// The shape Chromium writes: a constants line, then one event per line.
const START = 101;
const REDIRECT = 102;
const OTHER = 103;
function netLog(events) {
  const lines = [
    `{"constants":${JSON.stringify({ logEventTypes: { URL_REQUEST_START_JOB: START, URL_REQUEST_REDIRECTED: REDIRECT, SOCKET_BYTES_SENT: OTHER } })},`,
    '"events": [',
    ...events.map((e, i) => JSON.stringify(e) + (i < events.length - 1 ? ',' : '')),
    '],',
    '"polledData": {}',
    '}',
  ];
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'chaff-netlog-')), 'net.json');
  fs.writeFileSync(file, lines.join('\n'));
  return file;
}
let sid = 0;
const start = (url, initiator, type = 'other', id = ++sid) => ({ type: START, source: { id, type: 1 }, phase: 1, params: { url, initiator: initiator || 'not an origin', method: 'GET', request_type: type } });
const redirect = (id, location) => ({ type: REDIRECT, source: { id, type: 1 }, phase: 0, params: { location } });

test.before(() => trackers.useList(fixtureList));
test.after(() => trackers.useList());

test('readNetLog: unique tracker keys, request counts and ID-sync calls', async () => {
  const file = netLog([
    start('http://site.fixture.test/index.html', null, 'main frame'),
    // the browser's own traffic (no initiator, not a page load): left out
    start('http://cdn.tracker-a.test/browser-update', null, 'other'),
    { type: OTHER, source: { id: 999, type: 2 }, phase: 0, params: { url: 'http://cdn.tracker-a.test/ignored' } },
    start('http://cdn.tracker-a.test/tag.js', 'http://site.fixture.test'),
    // tracker-a redirects to broker-c with an ID: a sync by redirect (same source id, two jobs)
    start('http://ads.tracker-a.test/cm?x=1', 'http://site.fixture.test', 'other', 50),
    redirect(50, 'http://sync.broker-c.test/match?uid=abcdef123456'),
    start('http://sync.broker-c.test/match?uid=abcdef123456', 'http://site.fixture.test', 'other', 50),
    // from tracker-a's frame to tracker-d with an ID parameter: a sync by initiator
    start('http://api.tracker-d.test/v1/event?buyeruid=zz99887766', 'http://ads.tracker-a.test'),
    // same tracker calling itself: not a sync
    start('http://ads.tracker-a.test/pixel.gif?uid=abcdef123456', 'http://ads.tracker-a.test'),
    // short ID value and no sync path: not a sync
    start('http://px.tracker-b.test/collect?id=7', 'http://ads.tracker-a.test'),
    // a call to an ID-matching endpoint from another tracker's frame: a sync, even without an ID parameter
    start('http://sync.broker-c.test/match', 'http://ads.tracker-a.test'),
    // a data: URL never counts
    start('data:image/gif;base64,R0lGOD', 'http://site.fixture.test'),
  ]);
  const r = await readNetLog(file);
  assert.equal(r.totalRequests, 8);
  assert.equal(r.trackerRequests, 7);
  assert.deepEqual([...r.domains].sort(), ['api.tracker-d.test', 'broker-c.test', 'px.tracker-b.test/collect', 'tracker-a.test']);
  assert.equal(r.syncCalls, 3);
  assert.deepEqual(r.syncPairs, [{ pair: 'tracker-a.test -> broker-c.test', count: 2 }, { pair: 'tracker-a.test -> api.tracker-d.test', count: 1 }]);
  fs.rmSync(path.dirname(file), { recursive: true, force: true });
});

test('readNetLog: sync requests stopped by the network are attempts, not syncs', async () => {
  const file = netLog([
    start('http://site.fixture.test/index.html', null, 'main frame'),
    // the page's header-bidding code calls broker-c's sync endpoint; a DNS filter answers 0.0.0.0
    start('http://sync.broker-c.test/match?gdpr=0', 'http://site.fixture.test', 'other', 70),
    { type: OTHER, source: { id: 70, type: 1 }, phase: 2, params: { net_error: -108 } },
    // tracker-a's frame calls tracker-d with an ID, also stopped
    start('http://api.tracker-d.test/v1/event?buyeruid=zz99887766', 'http://ads.tracker-a.test', 'other', 71),
    { type: OTHER, source: { id: 71, type: 1 }, phase: 2, params: { net_error: -105 } },
    // a normal tracker request that failed for another reason is not counted as blocked
    start('http://cdn.tracker-a.test/tag.js', 'http://site.fixture.test', 'other', 72),
    { type: OTHER, source: { id: 72, type: 1 }, phase: 2, params: { net_error: -2 } },
  ]);
  const r = await readNetLog(file);
  assert.equal(r.syncCalls, 0);
  assert.equal(r.syncAttempts, 2);
  assert.deepEqual(r.syncAttemptsBlocked, { ADDRESS_INVALID: 1, NAME_NOT_RESOLVED: 1 });
  assert.equal(r.trackerRequestsBlocked, 2);
  fs.rmSync(path.dirname(file), { recursive: true, force: true });
});

test('readNetLog: refuses a file that is not a network log', async () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'chaff-netlog-')), 'x.json');
  fs.writeFileSync(file, '{"log":{"entries":[]}}');
  await assert.rejects(readNetLog(file), /not a Chromium network log/);
  fs.rmSync(path.dirname(file), { recursive: true, force: true });
});

test('agreement: 1 - |a-b| / max(a,b)', () => {
  assert.equal(agreement(0, 0), 1);
  assert.equal(agreement(20, 20), 1);
  assert.equal(agreement(18, 20), 0.9);
  assert.ok(agreement(17, 20) < 0.9);
  assert.equal(agreement(0, 5), 0);
});
