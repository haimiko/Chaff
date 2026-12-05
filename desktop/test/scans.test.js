'use strict';
// price extraction tiers, scan signals (AI-pricer / price gap / Vary: Cookie), targets, analysis
const { wipe } = require('./setup');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const extract = require('../src/harness/extract');
const capture = require('../src/harness/capture');
const targets = require('../src/harness/targets');
const analyze = require('../src/harness/analyze');
const stats = require('../src/core/stats');
const store = require('../src/core/store');
const { dataDir } = require('../src/core/paths');

test.beforeEach(() => wipe());

const raw = (o) => ({ title: '', ldJson: [], bodyText: '', ...o });

test('extract: parsePrice and rendered text prices (skip unit prices, dedupe, max 5)', () => {
  assert.equal(extract.parsePrice('$1,299.99'), 1299.99);
  assert.equal(extract.parsePrice('free'), null);
  const r = extract.rendered('Now $19.99 was $24.99, $19.99 again, $0.35/oz, £5.00 €7.50 $1 $2 $3');
  assert.deepEqual(r.map((x) => x.text), ['$19.99', '$24.99', '£5.00', '€7.50', '$1.00']);
});

test('extract tier 1: JSON-LD offers filtered to items named like the page', () => {
  const ld = JSON.stringify({ '@graph': [{ '@type': 'Product', name: 'Walnut Bonsai Pot', offers: { price: '34.50' } }, { name: 'Unrelated Gift Card', offers: { price: '100' } }] });
  const res = extract.readPrices(raw({ title: 'Walnut Bonsai Pot | Shop', ldJson: [ld], bodyText: 'Price $34.50' }), []);
  assert.equal(res.tier, 'structured');
  assert.deepEqual(res.prices, ['$34.50']);
  assert.equal(res.cheapest, 34.5);
  assert.deepEqual(res.renderedCompare, [34.5]);
  const meta = extract.readPrices(raw({ title: 'Cast Iron Skillet', metaPrice: '12.00' }), []);
  assert.equal(meta.tier, 'structured');
  assert.equal(meta.cheapest, 12);
});

test('extract tiers 2-4: hydration JSON, captured XHR JSON, rendered text, none', () => {
  const next = JSON.stringify({ props: { pageProps: { product: { name: 'Tent', salePrice: 199, listPrice: 249 } } } });
  assert.equal(extract.readPrices(raw({ nextData: next }), []).tier, 'hydration');
  assert.equal(extract.readPrices(raw({}), [{ items: [{ title: 'Rod', price: 89.5 }] }]).tier, 'xhr');
  const r = extract.readPrices(raw({ bodyText: 'Only $45.00 today' }), []);
  assert.equal(r.tier, 'rendered');
  assert.equal(r.cheapest, 45);
  assert.deepEqual(extract.readPrices(raw({}), []).prices, []);
  assert.equal(extract.walkPrices({ price: 'abc', nested: { price: 0 } }).length, 0, 'non-numbers and zero ignored');
});

test('targets: travel searches dated ahead; listings get no price-gap check', () => {
  const tt = targets.travelTargets(new Date('2026-03-01T12:00:00Z'));
  assert.ok(tt.length >= 3);
  assert.ok(tt.every((t) => t.divergence === false && t.deep === false));
  assert.ok(tt.some((t) => t.url.includes('2026-04-15')), 'departure 45 days out');
  assert.equal(targets.isListing('https://www.target.com/s?searchTerm=dutch+oven'), true);
  assert.equal(targets.productTarget('https://www.target.com/s?searchTerm=x').divergence, false);
  assert.equal(targets.productTarget('https://shop.example.com/product/123').divergence, true);
  assert.equal(targets.productTarget('https://www.wayfair.com/x').deep, false);
});

const side = (o) => ({ pricesFound: [], trackers: [], cookieVaried: false, ...o });

test('signals: pricing tracker, Vary: Cookie, structured vs rendered mismatch', () => {
  const s = capture.signalsFor(side({ trackers: [{ domain: 'p.example', company: 'PriceCo', category: 'pricing' }], cookieVaried: true }), side({}), false);
  assert.deepEqual(s.signals, ['pricing_tracker', 'cookie_varies']);
  assert.deepEqual(s.pricingTrackers, ['PriceCo (p.example)']);
  const m = capture.signalsFor(side({ structuredVsRendered: { structuredPrice: '$10.00', renderedPrice: '$12.00' } }), side({}), true);
  assert.deepEqual(m.signals, ['structured_rendered_mismatch']);
  assert.deepEqual(capture.signalsFor(side({}), side({}), true).signals, []);
});

test('signals: price gap needs the divergence check, $1+ difference and matching price counts', () => {
  const a = side({ pricesFound: ['$20.00', '$30.00'] });
  assert.deepEqual(capture.signalsFor(a, side({ pricesFound: ['$22.00', '$30.00'] }), true).signals, ['price_gap']);
  const hi = capture.signalsFor(a, side({ pricesFound: ['$20.00', '$35.00'] }), true);
  assert.deepEqual([hi.agedPrice, hi.freshPrice], [30, 35]);
  assert.deepEqual(capture.signalsFor(a, side({ pricesFound: ['$20.50', '$30.00'] }), true).signals, [], 'under $1');
  assert.deepEqual(capture.signalsFor(a, side({ pricesFound: ['$25.00'] }), true).signals, [], 'different counts');
  assert.deepEqual(capture.signalsFor(a, side({ pricesFound: ['$29.00', '$40.00'] }), false).signals, [], 'listing pages skip the gap check');
  assert.deepEqual(capture.signalsFor(a, { error: 'timeout' }, true).signals, []);
});

test('structured vs rendered: only when no shown price matches and the gap is plausible', () => {
  assert.deepEqual(capture.structuredVsRendered({ cheapest: 10, renderedCompare: [12, 15] }, true), { structuredPrice: '$10.00', renderedPrice: '$12.00' });
  assert.equal(capture.structuredVsRendered({ cheapest: 10, renderedCompare: [10, 15] }, true), null);
  assert.equal(capture.structuredVsRendered({ cheapest: 100, renderedCompare: [5] }, true), null, 'too far apart: a different item');
  assert.equal(capture.structuredVsRendered({ cheapest: 10, renderedCompare: [12] }, false), null);
});

test('blocked pages and deep links', () => {
  assert.equal(capture.isBlocked('Just a moment...', '', false), true);
  assert.equal(capture.isBlocked('Shop', 'Please verify you are a human', false), true);
  assert.equal(capture.isBlocked('Shop', 'Please verify you are a human', true), false, 'a page with prices is not a challenge');
  const s = { _anchors: [
    { href: 'https://shop.example.com/product/1', rel: '', text: 'Rod $99', parent: '' },
    { href: 'https://shop.example.com/search?q=x', rel: '', text: '$5', parent: '' },
    { href: 'https://shop.example.com/cart', rel: '', text: '$5', parent: '' },
    { href: 'https://other.example.org/product/2', rel: '', text: '$5', parent: '' },
    { href: 'https://shop.example.com/rods/fly-rod-9ft', rel: '', text: 'Fly rod', parent: 'From $149' },
    { href: 'https://shop.example.com/about', rel: '', text: 'About us', parent: '' },
  ] };
  assert.deepEqual(capture.pickDeepLinks(s, 'https://shop.example.com/', 5).sort(), ['https://shop.example.com/product/1', 'https://shop.example.com/rods/fly-rod-9ft']);
});

test('scan persona: none until a persona has a profile; most-run first; precheck explains', async () => {
  assert.equal(capture.scanPersona(), null);
  assert.equal((await capture.precheck()).ok, false);
  fs.mkdirSync(path.join(dataDir('profiles', 'beekeeper'), 'Default'), { recursive: true });
  fs.mkdirSync(path.join(dataDir('profiles', 'stargazer'), 'Default'), { recursive: true });
  stats.recordPersonaRun('Amateur Astronomer');
  assert.equal(capture.scanPersona().id, 'stargazer');
  assert.equal(capture.scanPersona({ scan: { personaId: 'beekeeper' } }).id, 'beekeeper');
  assert.equal((await capture.precheck()).ok, true);
  assert.equal(typeof capture.copyProfile, 'undefined', 'the user profile is never copied');
});

function writeReport(name, ts, products) {
  fs.writeFileSync(path.join(dataDir('reports'), name), JSON.stringify({ timestamp: ts, mode: 'baseline', products }));
}

test('analysis: price trends, persistent gaps, aged-only trackers feed priority weighting', () => {
  const tr = (d, cat = 'advertising') => ({ domain: d, company: d, category: cat });
  writeReport('r1.json', '2026-01-01T00:00:00Z', [
    { label: 'Pot', url: 'https://s.example/p', aged: side({ pricesFound: ['$12.00'], trackers: [tr('a.example'), tr('both.example')] }), fresh: side({ pricesFound: ['$10.00'], trackers: [tr('both.example')] }) }]);
  writeReport('r2.json', '2026-01-02T00:00:00Z', [
    // an early-build report that still says "real"
    { label: 'Pot', url: 'https://s.example/p', real: side({ pricesFound: ['$13.00'], trackers: [tr('a.example')] }), fresh: side({ pricesFound: ['$10.00'] }) }]);
  fs.writeFileSync(path.join(dataDir('reports'), 'junk.json'), '{nope');
  const p = analyze.priceTrends();
  assert.equal(p.runCount, 2);
  const pot = p.products.find((x) => x.label === 'Pot');
  assert.equal(pot.latest.gap, 3);
  assert.equal(pot.persistence.persistent, true);
  assert.equal(pot.persistence.direction, 'aged-higher');
  assert.equal(pot.trends.aged, 'up');
  assert.equal(p.highlights[0].label, 'Pot');
  const t = analyze.trackerAnalysis();
  assert.deepEqual(t.agedOnlyTrackers.map((x) => x.domain), ['a.example']);
  assert.deepEqual(store.readJson('scans/priority-trackers.json', {}).domains, ['a.example']);
});
