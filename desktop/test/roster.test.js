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
const catalogue = require('../src/engine/personas.json');
const { personas } = catalogue;
const DEFAULT_ON = ['chess-regular', 'fly-fisher', 'plant-parent', 'sourdough-baker', 'stargazer', 'suburban-homeowner'];

test.beforeEach(() => wipe());

test('personas.json: schema v3, unique ids/names, valid urls, glyphs exist, no unlock or device fields', () => {
  assert.equal(catalogue.version, 3);
  assert.equal(personas.length, 30);
  const ids = new Set(); const names = new Set();
  const commonJs = fs.readFileSync(path.join(__dirname, '..', 'src', 'ui', 'common.js'), 'utf8');
  for (const p of personas) {
    assert.match(p.id, /^[a-z0-9-]+$/);
    assert.ok(!ids.has(p.id) && !names.has(p.name), `duplicate ${p.id}`);
    ids.add(p.id); names.add(p.name);
    assert.ok(p.urls.length >= 10, `${p.id} has too few sites`);
    for (const u of p.urls) assert.equal(new URL(u).protocol, 'https:');
    assert.ok(p.searches.length >= 3);
    assert.deepEqual(Object.keys(p).sort(), ['blurb', 'defaultOn', 'emoji', 'icon', 'id', 'name', 'searches', 'sensitive', 'urls'], `${p.id} keys`);
    assert.equal(typeof p.sensitive, 'boolean');
    assert.equal(typeof p.defaultOn, 'boolean');
    assert.ok(!(p.sensitive && p.defaultOn), `${p.id}: a sensitive persona is never on by default`);
    assert.ok(new RegExp(`\\n\\s+${p.icon}: '`).test(commonJs), `glyph ${p.icon} missing for ${p.id}`);
    for (const k of ['viewport', 'userAgent', 'platform']) assert.ok(!(k in p), `${p.id} must not carry ${k}`);
  }
  assert.deepEqual(personas.filter((p) => p.defaultOn).map((p) => p.id).sort(), DEFAULT_ON);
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

test('eligible: exactly the personas switched on; fresh install = the six defaultOn ones', () => {
  const on = (p) => settings.personaOn(p);
  assert.deepEqual(roster.eligible(on).map((p) => p.id).sort(), DEFAULT_ON);
  settings.set({ personaEnabled: { 'gut-health': true, 'sourdough-baker': false, birder: true } });
  const ids = roster.eligible(on).map((p) => p.id);
  assert.ok(ids.includes('gut-health') && ids.includes('birder'));
  assert.ok(!ids.includes('sourdough-baker'));
  settings.set({ personaEnabled: Object.fromEntries(personas.map((p) => [p.id, false])) });
  assert.deepEqual(roster.eligible(on), [], 'every persona off: nothing may run');
});

test('persona switches: fresh install gets the defaults, an existing install keeps its choices', () => {
  // Fresh: nothing stored, nothing run.
  let added = settings.settlePersonaChoices(personas, () => false);
  assert.equal(Object.keys(added).length, 30);
  assert.deepEqual(Object.entries(settings.get().personaEnabled).filter(([, v]) => v).map(([k]) => k).sort(), DEFAULT_ON);
  assert.deepEqual(settings.settlePersonaChoices(personas, () => true), {}, 'settling again changes nothing');

  // Existing install from the points era: beekeeper and gut-health switched on by hand, sourdough-baker
  // switched off, opera-buff ran (it was in use), day-trader ran once while on and then was left alone.
  wipe();
  settings.set({ personaEnabled: { beekeeper: true, 'gut-health': true, 'sourdough-baker': false } });
  const ran = new Set(['opera-buff', 'beekeeper', 'day-trader']);
  added = settings.settlePersonaChoices(personas, (p) => ran.has(p.id));
  const s = settings.get();
  const isOn = (id) => settings.personaOn(personas.find((p) => p.id === id), s);
  assert.equal(isOn('beekeeper'), true, 'own choice kept');
  assert.equal(isOn('gut-health'), true, 'own choice kept, sensitive too');
  assert.equal(isOn('sourdough-baker'), false, 'own choice kept over defaultOn');
  assert.equal(isOn('opera-buff'), true, 'a persona the install was running keeps running');
  assert.equal(isOn('day-trader'), false, 'a sensitive persona is never switched on for the user');
  for (const id of ['birder', 'bike-tourer', 'woodworker', 'quilter']) assert.equal(isOn(id), false, `${id} is new: off`);
  for (const id of ['stargazer', 'plant-parent', 'chess-regular', 'fly-fisher']) assert.equal(isOn(id), true, `${id} is defaultOn`);
  assert.ok(!('beekeeper' in added) && !('sourdough-baker' in added));
});

test('a persona added to the catalogue later starts off unless defaultOn', () => {
  const later = [{ id: 'new-one', sensitive: false, defaultOn: false }, { id: 'new-two', sensitive: false, defaultOn: true }, { id: 'new-sens', sensitive: true, defaultOn: true }];
  assert.deepEqual(settings.missingChoices(later, {}, () => false), { 'new-one': false, 'new-two': true, 'new-sens': false });
  for (const p of later) assert.equal(settings.personaOn(p), p.id === 'new-two');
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
