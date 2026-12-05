'use strict';
// tracker classification, safe-link rules, challenge detection, search helpers, scheduler
const { wipe } = require('./setup');
const test = require('node:test');
const assert = require('node:assert/strict');

const trackers = require('../src/engine/trackers');
const session = require('../src/engine/session');
const settings = require('../src/core/settings');
const stats = require('../src/core/stats');
const { createScheduler, inActiveHours, IDLE_SECONDS, GAP_MINUTES } = require('../src/engine/scheduler');

test.beforeEach(() => wipe());

test('trackers: host suffix and host+path rules, case-insensitive', () => {
  assert.deepEqual(trackers.classify('https://stats.g.doubleclick.net/x'), { domain: 'doubleclick.net', company: 'Google', category: 'advertising' });
  assert.equal(trackers.classify('https://WWW.Google-Analytics.com/collect').category, 'analytics');
  assert.equal(trackers.classify('https://example.com/'), null);
  assert.equal(trackers.classify('not a url'), null);
  assert.equal(trackers.classify('data:text/plain,hi'), null);
  const fb = trackers.classify('https://www.facebook.com/tr?id=1');
  assert.ok(fb, 'facebook pixel path rule');
  assert.equal(trackers.classify('https://www.facebook.com/some-page'), trackers.classifyHost('www.facebook.com'));
});

test('trackers: classifyAll dedupes by tracker key; categories are described', () => {
  const all = trackers.classifyAll(['https://a.doubleclick.net/1', 'https://b.doubleclick.net/2', 'https://www.google-analytics.com/g', 'https://x.example/']);
  assert.equal(all.length, 2);
  assert.ok(trackers.categories.pricing, 'pricing category drives the scan signal');
  for (const [k, c] of Object.entries(trackers.categories)) { assert.ok(c.label && c.description, k); }
  assert.ok(trackers.totalDomains > 150);
  assert.equal(trackers.categoryInfo('nope').label, 'nope');
});

test('trackers: siteOf handles www and two-level public suffixes', () => {
  assert.equal(trackers.siteOf('www.shop.example.com'), 'example.com');
  assert.equal(trackers.siteOf('https://news.bbc.co.uk/x'), 'bbc.co.uk');
  assert.equal(trackers.siteOf('thomann.de'), 'thomann.de');
});

test('safe links: same host, no ads/sponsored/nofollow, no account or cart paths, no files', () => {
  const cur = 'https://www.example.com/articles/one';
  const ok = (href, rel = '') => session.isSafeLink(href, rel, cur);
  assert.equal(ok('https://www.example.com/articles/two'), true);
  assert.equal(ok('https://www.example.com/articles/one'), false, 'the same page');
  assert.equal(ok('https://other.example.org/x'), false, 'off-site');
  assert.equal(ok('https://shop.example.com/x'), false, 'other sub-domain');
  assert.equal(ok('javascript:alert(1)'), false);
  assert.equal(ok('mailto:a@b.c'), false);
  assert.equal(ok('https://www.example.com/x', 'nofollow'), false);
  assert.equal(ok('https://www.example.com/x', 'Sponsored noopener'), false);
  for (const p of ['/logout', '/login', '/cart', '/checkout/step1', '/account/settings', '/ads/123', '/sign-in', '/subscribe']) assert.equal(ok(`https://www.example.com${p}`), false, p);
  for (const p of ['/report.pdf', '/setup.exe', '/a.ZIP', '/sheet.xlsx']) assert.equal(ok(`https://www.example.com${p}`), false, p);
  assert.equal(ok('https://www.example.com/x?utm_source=feed'), false);
  assert.equal(ok('https://www.example.com/partners'), false);
});

test('challenge detection patterns: real challenges yes, a reCAPTCHA footer no', () => {
  const title = (t) => session.CHALLENGE.some((re) => re.test(t));
  const body = (t) => session.CHALLENGE_BODY.some((re) => re.test(t));
  assert.ok(title('Just a moment...'));
  assert.ok(title('Access Denied'));
  assert.ok(title('Attention Required! | Cloudflare'));
  assert.ok(!title('Moog Music Inc.'));
  assert.ok(body('Press & Hold to confirm you are a human'));
  assert.ok(body('Please verify you are a human'));
  assert.ok(!body('This site is protected by reCAPTCHA and the Google Privacy Policy applies.'));
});

test('search helpers: arrival query, Bing link decoding, relevance, same-document', () => {
  assert.equal(session.arrivalQuery('https://www.orvis.com/fly-fishing-rods'), 'orvis.com');
  assert.equal(session.arrivalQuery('nope'), null);
  const real = 'https://www.example.com/page?a=1';
  const enc = Buffer.from(real).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  assert.equal(session.decodeBingLink(`https://www.bing.com/ck/a?!&&p=abc&u=a1${enc}&ntb=1`), real);
  assert.equal(session.decodeBingLink('https://plain.example/x'), 'https://plain.example/x');
  assert.equal(session.relevant('juniper bonsai wiring', 'How to wire a juniper bonsai'), true);
  assert.equal(session.relevant('juniper bonsai wiring', 'Juniper Networks routers'), false);
  assert.equal(session.sameDoc('https://a.example/x/', 'https://a.example/x'), true);
  assert.equal(session.sameDoc('https://a.example/x?q=1', 'https://a.example/x'), false);
});

test('engine never sets a referer, user agent or device by hand', () => {
  const fs = require('fs');
  const path = require('path');
  // Code only: comments that explain what is NOT done are allowed to name it.
  const src = (f) => fs.readFileSync(path.join(__dirname, '..', 'src', 'engine', f), 'utf8').replace(/^\s*(\/\/|\*|\/\*).*$/gm, '');
  for (const f of ['session.js', 'browser.js']) {
    const s = src(f);
    assert.ok(!/referer\s*:/i.test(s), `${f} sets a referer`);
    assert.ok(!/userAgent|deviceScaleFactor|isMobile|extraHTTPHeaders|AutomationControlled|navigator\.(webdriver|platform)/.test(s), `${f} spoofs something`);
  }
  assert.equal(typeof session.syntheticReferrer, 'undefined');
});

test('scheduler: active hours, including windows that wrap midnight', () => {
  const at = (h) => new Date(2026, 0, 1, h, 30);
  assert.equal(inActiveHours({ enabled: false }, at(3)), true);
  assert.equal(inActiveHours({ enabled: true, start: 8, end: 23 }, at(7)), false);
  assert.equal(inActiveHours({ enabled: true, start: 8, end: 23 }, at(8)), true);
  assert.equal(inActiveHours({ enabled: true, start: 22, end: 6 }, at(23)), true);
  assert.equal(inActiveHours({ enabled: true, start: 22, end: 6 }, at(12)), false);
  assert.equal(IDLE_SECONDS, 120);
});

test('scheduler: idle schedules a session 5-40 min later; coming back cancels it; no daily limit', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'] });
  settings.set({ background: { enabled: true } });
  let idle = 0;
  const busy = false;
  const started = [];
  const sch = createScheduler({ getIdleSeconds: () => idle, isBusy: () => busy, startSession: async () => { started.push(Date.now()); } });
  sch.start();
  t.mock.timers.tick(60 * 60000);
  assert.equal(started.length, 0, 'never runs while the user is active');
  idle = 200;
  t.mock.timers.tick(5000);
  assert.ok(sch.status().nextAt, 'a session is pending once idle');
  idle = 0;
  t.mock.timers.tick(5000);
  assert.equal(sch.status().nextAt, null, 'user came back: cancelled');
  idle = 200;
  for (let i = 0; i < 12 * 60 * 3; i++) t.mock.timers.tick(5000); // 3 hours of 5 s ticks
  assert.ok(started.length >= 4, `sessions keep coming while away (${started.length} in 3 hours)`);
  for (let i = 1; i < started.length; i++) {
    const gap = (started[i] - started[i - 1]) / 60000;
    assert.ok(gap >= GAP_MINUTES[0] && gap <= GAP_MINUTES[1] + 0.1, `gap ${gap.toFixed(1)} min`);
  }
  sch.stop();
});

test('scheduler: a whole day away at the shortest gap is never capped', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  t.mock.method(Math, 'random', () => 0);
  settings.set({ background: { enabled: true } });
  let n = 0;
  const sch = createScheduler({ getIdleSeconds: () => 999, isBusy: () => false, startSession: async () => { n++; } });
  sch.start();
  for (let i = 0; i < 12 * 60 * 24; i++) t.mock.timers.tick(5000);
  sch.stop();
  assert.ok(n > 250, `${n} sessions in 24 hours, one every 5 minutes`);
  assert.deepEqual(Object.keys(sch.status()).sort(), ['activeHours', 'enabled', 'idle', 'inActiveHours', 'nextAt']);
});

test('scheduler: background mode off or another activity running means no session', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  settings.set({ background: { enabled: false } });
  let started = 0;
  const busy = { v: false };
  const sch = createScheduler({ getIdleSeconds: () => 999, isBusy: () => busy.v, startSession: async () => { started++; } });
  sch.start();
  for (let i = 0; i < 1000; i++) t.mock.timers.tick(5000);
  assert.equal(started, 0);
  settings.set({ background: { enabled: true } });
  busy.v = true;
  for (let i = 0; i < 1000; i++) t.mock.timers.tick(5000);
  assert.equal(started, 0, 'busy blocks it');
  busy.v = false;
  for (let i = 0; i < 500; i++) t.mock.timers.tick(5000); // > 40 min, the longest gap
  assert.ok(started >= 1);
  sch.stop();
});

test('wait() returns early when a stop is requested', async () => {
  const cancel = { requested: false };
  const t0 = Date.now();
  setTimeout(() => { cancel.requested = true; }, 100);
  await session.wait(10000, cancel);
  assert.ok(Date.now() - t0 < 1500);
});

test('dwell scrolls by whole pixels (Firefox rejects a fractional wheel delta)', async () => {
  const { dwell } = require('../src/engine/session');
  const deltas = [];
  const page = { mouse: { wheel: async (x, y) => { deltas.push(x, y); } } };
  await dwell(page, null, 3, 3);
  assert.ok(deltas.length > 0, 'dwell scrolled at least once');
  for (const d of deltas) assert.ok(Number.isInteger(d), `wheel delta ${d} is a whole number`);
});
