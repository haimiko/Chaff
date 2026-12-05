'use strict';
// Validation level 2 helpers: reading a HAR (tracker keys, sync calls) and the agreement measure.
// The live run itself is `npm run validate:live`.
require('./setup');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const trackers = require('../src/engine/trackers');
const { readHar, agreement } = require('../validation/level2');

const fixtureList = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'validation', 'shared', 'fixture-trackers.json'), 'utf8'));

const entry = (url, { referer, redirectURL } = {}) => ({
  request: { url, headers: referer ? [{ name: 'Referer', value: referer }] : [] },
  response: { redirectURL: redirectURL || '' },
});

test.before(() => trackers.useList(fixtureList));
test.after(() => trackers.useList());

test('readHar: unique tracker keys, request counts and ID-sync calls', () => {
  const har = { log: { entries: [
    entry('http://site.fixture.test/index.html'),
    entry('http://cdn.tracker-a.test/tag.js', { referer: 'http://site.fixture.test/' }),
    // tracker-a redirects to broker-c with an ID: a sync by redirect
    entry('http://ads.tracker-a.test/cm?x=1', { redirectURL: 'http://sync.broker-c.test/match?uid=abcdef123456' }),
    entry('http://sync.broker-c.test/match?uid=abcdef123456'),
    // from tracker-a's frame to tracker-d with an ID parameter: a sync by referer
    entry('http://api.tracker-d.test/v1/event?buyeruid=zz99887766', { referer: 'http://ads.tracker-a.test/frame.html' }),
    // same tracker calling itself: not a sync
    entry('http://ads.tracker-a.test/pixel.gif?uid=abcdef123456', { referer: 'http://ads.tracker-a.test/frame.html' }),
    // short ID value and no sync path: not a sync
    entry('http://px.tracker-b.test/collect?id=7', { referer: 'http://ads.tracker-a.test/frame.html' }),
    // a call to an ID-matching endpoint from another tracker's frame: a sync, even without an ID parameter
    entry('http://sync.broker-c.test/match', { referer: 'http://ads.tracker-a.test/frame.html' }),
  ] } };
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'chaff-har-')), 'x.har');
  fs.writeFileSync(file, JSON.stringify(har));
  const r = readHar(file);
  assert.equal(r.totalRequests, 8);
  assert.equal(r.trackerRequests, 7);
  assert.deepEqual([...r.domains].sort(), ['api.tracker-d.test', 'broker-c.test', 'px.tracker-b.test/collect', 'tracker-a.test']);
  assert.equal(r.syncCalls, 3);
  assert.deepEqual(r.syncPairs, [{ pair: 'tracker-a.test -> broker-c.test', count: 2 }, { pair: 'tracker-a.test -> api.tracker-d.test', count: 1 }]);
  fs.rmSync(path.dirname(file), { recursive: true, force: true });
});

test('agreement: 1 - |a-b| / max(a,b)', () => {
  assert.equal(agreement(0, 0), 1);
  assert.equal(agreement(20, 20), 1);
  assert.equal(agreement(18, 20), 0.9);
  assert.ok(agreement(17, 20) < 0.9);
  assert.equal(agreement(0, 5), 0);
});
