'use strict';
// Level 3 helpers: ad detection, destinations (never fetched), interests, the two-proportion test,
// study summary and verdicts, persona choice, level 4 tally, and the shipped lists.
const { wipe } = require('./setup');
const test = require('node:test');
const assert = require('node:assert/strict');

const ads = require('../src/validation/ads');
const probe = require('../src/validation/probe');
const store = require('../src/core/store');
const roster = require('../src/engine/roster');
const settings = require('../src/core/settings');
const probePages = require('../src/validation/probe-pages.json');
const seeds = require('../src/validation/retailer-seeds.json');
const interestMap = require('../src/validation/interest-map.json');

test.beforeEach(() => wipe());

const aclk = (dest) => `https://adclick.g.doubleclick.net/pcs/click?xai=abc&sig=x&adurl=${encodeURIComponent(dest)}`;

test('ad click URLs are recognised and destinations read from their parameters', () => {
  assert.equal(ads.isAdClickUrl(aclk('https://www.orvis.com/rods')), true);
  assert.equal(ads.isAdClickUrl('https://www.orvis.com/rods'), false);
  assert.equal(ads.destinationOf(aclk('https://www.orvis.com/rods')), 'https://www.orvis.com/rods');
  const nested = aclk(`https://ad.doubleclick.net/ddm/clk/1;2;3?url=${encodeURIComponent('https://www.traeger.com/grills')}`);
  assert.equal(ads.destinationOf(nested), 'https://www.traeger.com/grills', 'nested redirects unwrapped');
  assert.equal(ads.destinationOf('https://www.googleadservices.com/pagead/aclk?sa=L&ai=xyz'), null, 'unknown destination stays unknown (never fetched)');
  assert.equal(ads.displayDomain('Shop rods at www.Orvis.com today'), 'orvis.com');
});

test('adsFromLinks: click URLs and links inside ad frames; site self-promotion and duplicates skipped', () => {
  const pageHost = 'www.news.example';
  const links = [
    { href: aclk('https://www.orvis.com/rods'), text: 'Orvis', frameHost: 'tpc.googlesyndication.com', pageHost, frameId: 3 },
    { href: aclk('https://www.orvis.com/reels'), text: 'Orvis', frameHost: 'tpc.googlesyndication.com', pageHost, frameId: 3 },
    { href: 'https://www.weber.com/grills', text: 'Weber', frameHost: 'tpc.googlesyndication.com', pageHost, frameId: 4 },
    { href: 'https://www.news.example/subscribe', text: 'Subscribe', frameHost: 'securepubads.g.doubleclick.net', pageHost, frameId: 5 },
    { href: 'https://www.news.example/story', text: 'A story', frameHost: pageHost, pageHost, frameId: 0 },
    { href: 'https://www.googleadservices.com/pagead/aclk?sa=L&ai=1', text: 'Buy at www.betterbee.com', frameHost: pageHost, pageHost, frameId: 0 },
  ];
  const out = ads.adsFromLinks(links);
  assert.deepEqual(out.map((a) => [a.domain, a.interest]), [['orvis.com', 'fishing'], ['weber.com', 'grilling'], ['betterbee.com', 'beekeeping']]);
});

test('interests: domain table first, then keywords, else other/unknown', () => {
  assert.equal(ads.interestOf('www.highpointscientific.com'), 'astronomy');
  assert.equal(ads.interestOf('acme-telescopes.example'), 'astronomy');
  assert.equal(ads.interestOf('insurance.example', 'Cheap car insurance'), 'other');
  assert.equal(ads.interestOf(null, ''), 'unknown');
  const a = { domain: 'orvis.com', interest: 'fishing' };
  assert.equal(ads.matchesPersona(a, ads.personaInterests('fly-fisher'), new Set()), true);
  assert.equal(ads.matchesPersona({ domain: 'shop.example', interest: 'other' }, [], new Set(['shop.example'])), true, 'seeded retailer counts');
  assert.equal(ads.matchesPersona(a, ads.personaInterests('opera-buff'), new Set()), false);
});

test('two-proportion test: known values', () => {
  const r = ads.twoProportion(30, 100, 10, 100);
  assert.equal(r.p1, 0.3);
  assert.equal(r.p2, 0.1);
  assert.ok(Math.abs(r.z - 3.536) < 0.01, `z=${r.z}`);
  assert.ok(r.pValue < 0.001);
  assert.ok(ads.twoProportion(10, 100, 10, 100).pValue > 0.4);
  assert.equal(ads.twoProportion(1, 0, 1, 10), null);
  assert.ok(Math.abs(ads.normalCdf(1.6449) - 0.95) < 0.001);
});

function cycleOn(day, perProfile) {
  return { at: `${day}T10:00:00.000Z`, profiles: perProfile };
}
const mkAds = (n, domain, interest) => Array.from({ length: n }, () => ({ domain, interest, network: 'doubleclick.net' }));

test('summary: pass after 3+ days when noise sees significantly more on-topic ads', () => {
  const cycles = [];
  for (const d of ['2026-01-01', '2026-01-02', '2026-01-03']) {
    cycles.push(cycleOn(d, {
      control: { pages: 8, adFrames: 20, ads: [...mkAds(2, 'orvis.com', 'fishing'), ...mkAds(18, 'insure.example', 'other')] },
      'fly-fisher': { pages: 8, adFrames: 20, ads: [...mkAds(9, 'orvis.com', 'fishing'), ...mkAds(11, 'insure.example', 'other')] },
    }));
  }
  const state = { study: { startedAt: '2026-01-01T09:00:00Z', startDay: '2026-01-01', personas: ['fly-fisher'] }, cycles, seeds: [], lastSeedDay: '', lastSlot: '' };
  const s = probe.summarize(state);
  assert.equal(s.days, 3);
  assert.equal(s.verdict, 'pass');
  const p = s.personas[0];
  assert.deepEqual([p.noiseMatching, p.noiseAds, p.controlMatching, p.controlAds], [27, 60, 6, 60]);
  assert.equal(p.seededHits, 27, 'orvis.com is a seeded fly-fisher retailer');
  assert.equal(p.significant, true);
});

test('summary: running before day 3, fail or inconclusive by day 7, not started without a study', () => {
  assert.equal(probe.summarize({ study: null, cycles: [], seeds: [] }).verdict, 'not started');
  const st = (days, n) => ({
    study: { startedAt: 'x', startDay: '2026-01-01', personas: ['fly-fisher'] }, seeds: [],
    cycles: Array.from({ length: days }, (_, i) => cycleOn(`2026-01-0${i + 1}`, {
      control: { pages: 1, adFrames: 1, ads: mkAds(n, 'orvis.com', 'fishing') },
      'fly-fisher': { pages: 1, adFrames: 1, ads: mkAds(n, 'orvis.com', 'fishing') },
    })),
  });
  assert.equal(probe.summarize(st(2, 30)).verdict, 'running');
  assert.equal(probe.summarize(st(7, 30)).verdict, 'fail', 'equal rates: no effect');
  assert.equal(probe.summarize(st(7, 1)).verdict, 'inconclusive (too few ads)');
});

test('study personas: switched on, with seeds, most-run first, at most 3', () => {
  const on = (p) => settings.personaOn(p);
  const only = (ids) => (p) => ids.includes(p.id);
  assert.deepEqual(probe.choosePersonas(roster.eligible(only(['sourdough-baker', 'suburban-homeowner']))).sort(), ['sourdough-baker', 'suburban-homeowner']);
  assert.equal(probe.choosePersonas(roster.eligible(() => true)).length, 3);
  assert.ok(probe.choosePersonas(roster.eligible(on)).length <= 3);
  assert.deepEqual(probe.choosePersonas(roster.eligible(() => false)), []);
  assert.equal(probe.slotFor(new Date(2026, 0, 2, 9)), '2026-01-02-am');
  assert.equal(probe.slotFor(new Date(2026, 0, 2, 15)), '2026-01-02-pm');
});

test('level 4 tally sheet: non-negative whole numbers for known-looking keys only', () => {
  probe.setTally({ baseline: { fishing: '3', other: -2, 'Bad Key!': 4 }, noise: { fishing: 7.6 }, extra: { x: 1 } });
  assert.deepEqual(store.readJson('validation/level4-tally.json', {}), { baseline: { fishing: 3, other: 0 }, noise: { fishing: 8 } });
});

test('shipped validation lists: https, persona ids exist, interests mapped', () => {
  for (const p of probePages.pages) assert.equal(new URL(p.url).protocol, 'https:');
  assert.ok(probePages.pages.length >= 6);
  for (const [id, urls] of Object.entries(seeds.seeds)) {
    assert.ok(roster.get(id), `seed list for unknown persona ${id}`);
    assert.ok(!roster.get(id).sensitive, 'no seeds for sensitive personas');
    for (const u of urls) assert.equal(new URL(u).protocol, 'https:');
  }
  for (const p of roster.all()) assert.ok(interestMap.personaInterests[p.id], `no interests for ${p.id}`);
  const known = new Set(Object.keys(interestMap.keywords));
  for (const v of Object.values(interestMap.domains)) assert.ok(known.has(v), `domain interest ${v} has no keyword entry`);
  for (const list of Object.values(interestMap.personaInterests)) for (const v of list) assert.ok(known.has(v), `persona interest ${v} has no keyword entry`);
});

test('level 3: a tracker on the click path is a hop, never counted as the advertiser', () => {
  const page = 'www.news.example';
  const viaBroker = `https://adclick.g.doubleclick.net/aclk?adurl=${encodeURIComponent('https://aa.agkn.com/adscores/r.js?sid=1')}`;
  const [a] = ads.adsFromLinks([{ href: viaBroker, text: 'Hive kits on sale www.honeyhive-supply.com', frameHost: 'tpc.googlesyndication.com', pageHost: page, frameId: 1 }]);
  assert.equal(a.domain, 'honeyhive-supply.com', 'falls back to the display domain in the ad text');
  const [b] = ads.adsFromLinks([{ href: viaBroker, text: 'Learn more', frameHost: 'tpc.googlesyndication.com', pageHost: page, frameId: 2 }]);
  assert.equal(b.domain, null, 'unknown advertiser rather than the broker');
  const nested = `https://adclick.g.doubleclick.net/aclk?adurl=${encodeURIComponent(`https://aa.agkn.com/r?url=${encodeURIComponent('https://www.kelleybees.com/hives')}`)}`;
  const [c] = ads.adsFromLinks([{ href: nested, text: '', frameHost: 'tpc.googlesyndication.com', pageHost: page, frameId: 3 }]);
  assert.equal(c.domain, 'kelleybees.com');
  assert.equal(c.interest, 'beekeeping');
});
