'use strict';
// persona data, URL health (3 strikes), overrides, discovery adds, eligibility, priority weighting
const { wipe } = require('./setup');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const roster = require('../src/engine/roster');
const priority = require('../src/engine/priority');
const store = require('../src/core/store');
const settings = require('../src/core/settings');
const { personas } = require('../src/engine/personas.json');

test.beforeEach(() => wipe());

test('personas.json: unique ids/names, valid urls, glyphs exist, no device fields', () => {
  const ids = new Set(); const names = new Set();
  const commonJs = fs.readFileSync(path.join(__dirname, '..', 'src', 'ui', 'common.js'), 'utf8');
  for (const p of personas) {
    assert.match(p.id, /^[a-z0-9-]+$/);
    assert.ok(!ids.has(p.id) && !names.has(p.name), `duplicate ${p.id}`);
    ids.add(p.id); names.add(p.name);
    assert.ok(p.urls.length >= 10, `${p.id} has too few sites`);
    for (const u of p.urls) assert.equal(new URL(u).protocol, 'https:');
    assert.ok(p.searches.length >= 3);
    assert.ok(Number.isInteger(p.unlock) && p.unlock >= 0);
    assert.ok(new RegExp(`\\n\\s+${p.icon}: '`).test(commonJs), `glyph ${p.icon} missing for ${p.id}`);
    for (const k of ['viewport', 'userAgent', 'platform']) assert.ok(!(k in p), `${p.id} must not carry ${k}`);
  }
  assert.ok(personas.filter((p) => p.unlock === 0).length >= 2, 'at least two starters so background mode has a choice');
});

test('sensitive personas exist, are flagged and are off by default', () => {
  const sens = personas.filter((p) => p.sensitive);
  assert.deepEqual(sens.map((p) => p.id).sort(), ['day-trader', 'gut-health', 'parent-to-be']);
  const s = settings.get();
  for (const p of sens) assert.equal(settings.personaOn(p, s), false);
  assert.ok(!personas.some((p) => /north oaks/i.test(`${p.name} ${p.blurb}`)));
});

test('liveUrls: shipped minus removed plus added', () => {
  const id = 'beekeeper';
  const shipped = roster.get(id).urls;
  assert.deepEqual(roster.liveUrls(id), shipped);
  roster.removeUrl(id, shipped[0]);
  roster.addUrl(id, 'https://new-bee-site.example/');
  const live = roster.liveUrls(id);
  assert.ok(!live.includes(shipped[0]));
  assert.equal(live[live.length - 1], 'https://new-bee-site.example/');
  assert.equal(roster.get('Backyard Beekeeper').id, id, 'lookup by name works');
  assert.equal(roster.get('nobody'), null);
});

test('addUrl: duplicates refused; list capped at 50 with oldest added evicted', () => {
  const id = 'stargazer';
  assert.equal(roster.addUrl(id, roster.get(id).urls[0]), null);
  const base = roster.liveUrls(id).length;
  let evicted = [];
  for (let i = 0; i < 60; i++) {
    const r = roster.addUrl(id, `https://site${i}.example/`);
    evicted = evicted.concat(r.evicted);
  }
  assert.equal(roster.liveUrls(id).length, roster.MAX_URLS);
  assert.ok(evicted.length >= 60 - (roster.MAX_URLS - base));
});

test('health: 3 strikes in a row remove a URL; a success resets the count', () => {
  const id = 'fly-fisher';
  const url = roster.get(id).urls[1];
  assert.deepEqual(roster.recordFailure(id, url, 'HTTP 500'), { removed: false, count: 1 });
  roster.recordSuccess(id, url);
  assert.equal(roster.recordFailure(id, url, 'x').count, 1, 'success reset the strikes');
  roster.recordFailure(id, url, 'x');
  const third = roster.recordFailure(id, url, 'bot challenge shown');
  assert.deepEqual(third, { removed: true, count: 3 });
  assert.ok(!roster.liveUrls(id).includes(url));
  const h = roster.health(id);
  assert.ok(h.removed.includes(url));
  assert.equal(h.removedLog.at(-1).reason, 'bot challenge shown');
  assert.equal(roster.removedCount(id), 1);
});

test('removed-since-add: 2 removals ask for a new site; adding one clears it', () => {
  const id = 'chess-regular';
  for (const url of roster.get(id).urls.slice(0, 2)) for (let i = 0; i < 3; i++) roster.recordFailure(id, url, 'x');
  assert.equal(roster.health(id).removedSinceAdd, 2);
  roster.addUrl(id, 'https://chess-new.example/');
  assert.equal(roster.removedCount(id), 0);
});

test('allSites covers shipped and added sites (discovery never reuses one)', () => {
  roster.addUrl('beekeeper', 'https://sub.unique-bees.example/x');
  const all = roster.allSites();
  assert.ok(all.has('unique-bees.example'));
  assert.ok(all.has('wikipedia.org'));
});

test('eligible: honours unlock points and the on/off switches', () => {
  const on = (p) => settings.personaOn(p);
  assert.deepEqual(roster.eligible(0, on).map((p) => p.id).sort(), ['sourdough-baker', 'suburban-homeowner']);
  const all = roster.eligible(1e9, on);
  assert.ok(!all.some((p) => p.sensitive), 'sensitive personas stay out until switched on');
  settings.set({ personaEnabled: { 'gut-health': true, 'sourdough-baker': false } });
  const ids = roster.eligible(1e9, on).map((p) => p.id);
  assert.ok(ids.includes('gut-health'));
  assert.ok(!ids.includes('sourdough-baker'));
  assert.ok(!roster.eligible(0, on).some((p) => p.id === 'gut-health'), 'switched on but still locked');
});

test('priority: weight = 1 + min(overlap with priority trackers, 5)', () => {
  store.writeJson('scans/priority-trackers.json', { domains: ['a.example', 'b.example', 'c.example', 'd.example', 'e.example', 'f.example', 'g.example'] });
  roster.recordObservation('beekeeper', 'https://u1', ['a.example', 'b.example', 'zzz']);
  roster.recordObservation('beekeeper', 'https://u2', ['b.example', 'c.example']);
  roster.recordObservation('opera-buff', 'https://u3', ['a.example', 'b.example', 'c.example', 'd.example', 'e.example', 'f.example', 'g.example']);
  assert.equal(priority.personaPriorityDetail('beekeeper').weight, 4);
  assert.deepEqual(priority.personaPriorityDetail('beekeeper').overlapDomains.sort(), ['a.example', 'b.example', 'c.example']);
  assert.equal(priority.personaPriorityDetail('opera-buff').weight, 6, 'capped at 6');
  assert.equal(priority.personaPriorityDetail('stargazer').weight, 1);
  assert.equal(priority.allWeights()[0].id, 'opera-buff');
});

test('priority: sessions pick 5-8 distinct live URLs (all of them if fewer)', () => {
  for (let i = 0; i < 30; i++) {
    const urls = priority.pickSessionUrls('beekeeper');
    assert.ok(urls.length >= 5 && urls.length <= 8);
    assert.equal(new Set(urls).size, urls.length);
    for (const u of urls) assert.ok(roster.liveUrls('beekeeper').includes(u));
  }
  assert.equal(priority.pickSessionUrls('x', ['https://a', 'https://b']).length, 2);
});

test('priority: pickPersona only ever returns one of the candidates, weighted', () => {
  const cands = roster.all().filter((p) => ['sourdough-baker', 'suburban-homeowner'].includes(p.id));
  for (let i = 0; i < 50; i++) assert.ok(cands.includes(priority.pickPersona(cands)));
  const items = ['heavy', 'light'];
  let heavy = 0;
  for (let i = 0; i < 4000; i++) if (priority.weightedPick(items, (x) => (x === 'heavy' ? 9 : 1)) === 'heavy') heavy++;
  assert.ok(heavy > 3400 && heavy < 3800, `weighted pick off: ${heavy}`);
  assert.equal(priority.weightedPick([], () => 1), null);
  const sh = priority.weightedShuffle([1, 2, 3, 4], () => 1);
  assert.deepEqual(sh.slice().sort(), [1, 2, 3, 4]);
});
