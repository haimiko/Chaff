'use strict';
// store, dates, paths, settings (persistence and migration)
const { dir, wipe } = require('./setup');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const paths = require('../src/core/paths');
const store = require('../src/core/store');
const dates = require('../src/core/dates');
const settings = require('../src/core/settings');

test.beforeEach(() => wipe());

test('paths: data root comes from CHAFF_DATA_DIR and sub-folders are created', () => {
  assert.equal(paths.dataRoot(), path.resolve(dir));
  const p = paths.dataPath('a', 'b', 'c.json');
  assert.ok(fs.existsSync(path.dirname(p)));
  assert.ok(fs.statSync(paths.dataDir('x', 'y')).isDirectory());
  assert.equal(paths.APP_NAME, 'Chaff');
});

test('store: missing and corrupt files read as defaults (copies, not shared)', () => {
  const d = { a: 1, list: [] };
  const r1 = store.readJson('nope.json', d);
  assert.deepEqual(r1, d);
  r1.list.push(1);
  assert.deepEqual(d.list, [], 'defaults must not be mutated');
  fs.writeFileSync(paths.dataPath('bad.json'), '{not json');
  assert.deepEqual(store.readJson('bad.json', d), { a: 1, list: [] });
  fs.writeFileSync(paths.dataPath('arr.json'), '[1,2]');
  assert.deepEqual(store.readJson('arr.json', { x: 1 }), { x: 1 }, 'array where an object is expected reads as defaults');
});

test('store: write is atomic (no temp file left) and merges with defaults on read', () => {
  store.writeJson('sub/v.json', { b: 2 });
  const files = fs.readdirSync(paths.dataDir('sub'));
  assert.deepEqual(files, ['v.json']);
  assert.deepEqual(store.readJson('sub/v.json', { a: 1 }), { a: 1, b: 2 });
});

test('store: updateJson mutates or replaces; appendLine timestamps lines', () => {
  store.updateJson('u.json', { n: 0 }, (s) => { s.n += 2; });
  store.updateJson('u.json', { n: 0 }, (s) => ({ n: s.n * 10 }));
  assert.equal(store.readJson('u.json', {}).n, 20);
  store.appendLine('logs/x.log', 'hello');
  const line = fs.readFileSync(paths.dataPath('logs', 'x.log'), 'utf8');
  assert.match(line, /^\d{4}-\d{2}-\d{2}T[\d:.]+Z hello\n$/);
});

test('dates: dayKey is the local date; addDate dedupes', () => {
  assert.equal(dates.dayKey(new Date(2026, 0, 5, 23, 30)), '2026-01-05');
  const l = dates.addDate([], new Date(2026, 1, 1));
  dates.addDate(l, new Date(2026, 1, 1, 18));
  assert.deepEqual(l, ['2026-02-01']);
});

test('dates: streak counts back from today, or from yesterday if today is empty', () => {
  const day = (n) => { const d = new Date(); d.setHours(12); d.setDate(d.getDate() - n); return dates.dayKey(d); };
  assert.equal(dates.streak([]), 0);
  assert.equal(dates.streak([day(0), day(1), day(2)]), 3);
  assert.equal(dates.streak([day(1), day(2)]), 2, 'yesterday still counts before today has activity');
  assert.equal(dates.streak([day(0), day(2)]), 1, 'a gap ends the streak');
  assert.equal(dates.streak([day(2), day(3)]), 0);
});

test('settings: defaults are safe (everything that reaches out is off)', () => {
  const s = settings.get();
  assert.equal(s.background.enabled, false);
  assert.equal(s.updates.autoCheck, false);
  assert.equal(s.validation.probeEnabled, false);
  assert.equal(s.startWithWindows, false);
  assert.deepEqual(s.personaEnabled, {});
  for (const k of ['syntheticReferrers', 'reporting']) assert.ok(!(k in s), `${k} must not exist`);
  assert.ok(!('profileDir' in s.scan) && !('ipLookup' in s.scan));
});

test('settings: set persists known keys only, with type checks and clamping', () => {
  settings.set({ background: { enabled: true, runsPerDay: 7, activeHours: { start: 99, end: -3 } }, bogus: 1, browser: 'opera', showBrowser: 'yes' });
  const s = settings.get();
  assert.equal(s.background.enabled, true);
  assert.ok(!('runsPerDay' in s.background), 'there is no daily session number');
  assert.equal(s.background.activeHours.start, 23);
  assert.equal(s.background.activeHours.end, 0);
  assert.equal(s.browser, 'auto', 'an unknown browser falls back to auto');
  assert.equal(s.showBrowser, true, 'wrong type ignored');
  assert.ok(!('bogus' in s));
  const onDisk = JSON.parse(fs.readFileSync(paths.dataPath('settings.json'), 'utf8'));
  assert.ok(!('bogus' in onDisk));
  for (const b of settings.BROWSERS) { settings.set({ browser: b }); assert.equal(settings.get().browser, b); }
  assert.deepEqual(settings.BROWSERS, ['auto', 'msedge', 'chrome', 'firefox']);
});

test('settings: persona switches accept booleans for safe ids only', () => {
  settings.set({ personaEnabled: { 'gut-health': true, 'fly-fisher': false, 'Bad Id!': true, x: 'yes' } });
  const s = settings.get();
  assert.deepEqual(s.personaEnabled, { 'gut-health': true, 'fly-fisher': false });
  assert.equal(settings.personaOn({ id: 'gut-health', sensitive: true }, s), true);
  assert.equal(settings.personaOn({ id: 'day-trader', sensitive: true }, s), false, 'sensitive personas default to off');
  assert.equal(settings.personaOn({ id: 'beekeeper', defaultOn: false }, s), false, 'others default to their defaultOn');
  assert.equal(settings.personaOn({ id: 'stargazer', defaultOn: true }, s), true, 'others default to their defaultOn');
  assert.equal(settings.personaOn({ id: 'day-trader', sensitive: true, defaultOn: true }, s), false, 'sensitive personas are never on by default');
  assert.equal(settings.personaOn({ id: 'fly-fisher' }, s), false);
});

test('settings: files from older builds are migrated (removed features dropped)', () => {
  fs.writeFileSync(paths.dataPath('settings.json'), JSON.stringify({
    syntheticReferrers: true, reporting: { endpoint: 'https://x.example', secret: 's' },
    scan: { profileDir: 'somewhere', profileName: 'Default', ipLookup: true }, updates: { enabled: true, feedUrl: 'https://feed.example' },
    background: { enabled: true, runsPerDay: 10 },
  }));
  const s = settings.get();
  assert.equal(s.background.enabled, true);
  assert.ok(!('runsPerDay' in s.background), 'the old daily session number is dropped');
  assert.equal(s.updates.autoCheck, true, 'old "updates on" carries over as auto-check');
  assert.ok(!('feedUrl' in s.updates));
  assert.deepEqual(s.scan, { personaId: '' });
  settings.set({ showBrowser: false });
  const onDisk = JSON.parse(fs.readFileSync(paths.dataPath('settings.json'), 'utf8'));
  assert.ok(!('reporting' in onDisk) && !('syntheticReferrers' in onDisk), 'saving rewrites the file without removed keys');
  assert.ok(!('runsPerDay' in onDisk.background));
});

test('settings: the file is data, never executed', () => {
  fs.writeFileSync(paths.dataPath('settings.json'), 'module.exports = (() => { throw new Error("executed") })()');
  assert.doesNotThrow(() => settings.get());
  assert.equal(settings.get().background.enabled, false);
});
