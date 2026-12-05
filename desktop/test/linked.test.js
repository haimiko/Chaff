'use strict';
// Linked accounts: allow/deny rules, path blocking, the rate limiter, pause triggers, cookie-presence
// detection, state, and the fences that keep the linked profile out of captures. No browser, no
// network, and no real account anywhere.
const { wipe } = require('./setup');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const rules = require('../src/linked/rules');
const limiter = require('../src/linked/limiter');
const detect = require('../src/linked/detect');
const state = require('../src/linked/state');
const run = require('../src/linked/run');
const profile = require('../src/linked/profile');
const settings = require('../src/core/settings');
const roster = require('../src/engine/roster');
const { launchPersistent } = require('../src/engine/browser');

const nav = (url, method = 'GET') => ({ url, method, isNavigation: true, isMainFrame: true });
const frame = (url) => ({ url, method: 'GET', isNavigation: true, isMainFrame: false });
const res = (url, method = 'GET') => ({ url, method, isNavigation: false });
const allow = (req, ctx) => rules.decide(req, ctx).allow;

test.beforeEach(() => wipe());

test('rules: YouTube video pages only, and only while Google is linked and active', () => {
  const g = { active: ['google'] };
  assert.equal(allow(nav('https://www.youtube.com/watch?v=abcdefghijk'), g), true);
  assert.equal(allow(nav('https://www.youtube.com/watch?v=abcdefghijk'), { active: [] }), false);
  assert.equal(allow(nav('https://www.youtube.com/'), g), false, 'home page');
  assert.equal(allow(nav('https://www.youtube.com/results?search_query=bees'), g), false, 'YouTube search');
  assert.equal(allow(nav('https://www.youtube.com/watch?v=abcdefghijk&list=PL123'), g), false, 'playlist (autoplay chain)');
  assert.equal(allow(nav('https://www.youtube.com/feed/subscriptions'), g), false);
  assert.equal(allow(nav('https://mail.google.com/mail/u/0/'), g), false);
  assert.equal(allow(nav('https://www.google.com/'), g), false);
});

test('rules: Google search is off unless the person turned it on (and Google is active)', () => {
  const q = nav('https://www.google.com/search?q=sourdough+starter');
  assert.equal(allow(q, { active: ['google'] }), false);
  assert.equal(allow(q, { active: ['google'], searchAllowed: true }), true);
  assert.equal(allow(q, { active: ['microsoft'], searchAllowed: true }), false);
});

test('rules: other providers\' own sites are never opened; their pixels on other sites pass', () => {
  const all = { active: ['meta', 'tiktok', 'microsoft', 'linkedin', 'x', 'pinterest'] };
  for (const u of ['https://www.facebook.com/', 'https://www.instagram.com/', 'https://www.tiktok.com/@someone', 'https://www.bing.com/search?q=x',
    'https://www.linkedin.com/feed/', 'https://x.com/home', 'https://www.pinterest.com/', 'https://www.msn.com/']) {
    assert.equal(allow(nav(u), all), false, u);
  }
  assert.equal(allow(res('https://www.facebook.com/tr?id=123&ev=PageView'), all), true, 'Meta pixel');
  assert.equal(allow(res('https://connect.facebook.net/en_US/fbevents.js'), all), true);
  assert.equal(allow(res('https://bat.bing.com/action/0?ti=1'), all), true, 'Microsoft UET');
  assert.equal(allow(res('https://analytics.tiktok.com/i18n/pixel/events.js'), all), true);
  assert.equal(allow(frame('https://www.youtube.com/embed/abcdefghijk'), { active: ['google'] }), true, 'video embed in a persona site');
});

test('rules: no form posts, no ad clicks, no account pages or account actions', () => {
  const ctx = { active: ['google', 'amazon'] };
  assert.equal(allow(nav('https://www.example.org/search', 'POST'), ctx), false, 'POST navigation');
  assert.equal(allow({ ...frame('https://www.example.org/form'), method: 'POST' }, ctx), false, 'POST into a frame');
  for (const u of ['https://www.googleadservices.com/pagead/aclk?sa=L&adurl=https%3A%2F%2Fshop.example%2F', 'https://adclick.g.doubleclick.net/pcs/click?x=1',
    'https://www.google.com/aclk?sa=l', 'https://www.bing.com/aclk?ld=1']) {
    assert.equal(allow(res(u), ctx), false, u);
    assert.equal(allow(nav(u), ctx), false, u);
  }
  for (const u of ['https://accounts.google.com/', 'https://myaccount.google.com/', 'https://www.example.org/account/settings', 'https://shop.example/cart',
    'https://shop.example/checkout/step1', 'https://www.example.org/logout', 'https://www.example.org/messages/inbox', 'https://www.amazon.com/gp/buy/spc/handlers/display.html']) {
    assert.equal(allow(nav(u), ctx), false, u);
  }
  assert.equal(allow(res('https://www.example.org/user/logout?next=/'), ctx), false, 'sign-out even as a background request');
  assert.equal(allow(res('https://www.youtube.com/youtubei/v1/like/like', 'POST'), ctx), false);
  assert.equal(allow(res('https://www.youtube.com/youtubei/v1/subscription/subscribe', 'POST'), ctx), false);
  assert.equal(allow(res('https://www.youtube.com/youtubei/v1/player', 'POST'), ctx), true, 'playing the video');
  assert.equal(allow(res('https://shop.example/api/cart/add', 'POST'), ctx), false);
  assert.equal(allow(res('https://stats.example/collect', 'POST'), ctx), true, 'analytics beacons are the point');
  // Reading pages with ordinary words stays allowed.
  assert.equal(allow(nav('https://blog.example/post/how-to-wire-a-juniper'), ctx), true);
  assert.equal(allow(nav('https://blog.example/2026/comments-policy'), ctx), true);
});

test('rules: Amazon product pages only (when Amazon is linked), tracking codes stripped', () => {
  assert.equal(allow(nav('https://www.amazon.com/dp/B000123456'), { active: ['amazon'] }), true);
  assert.equal(allow(nav('https://www.amazon.com/Some-Name/dp/B000123456'), { active: ['amazon'] }), true);
  assert.equal(allow(nav('https://www.amazon.com/dp/B000123456?tag=aff-20'), { active: ['amazon'] }), false, 'affiliate code left on');
  assert.equal(allow(nav('https://www.amazon.com/dp/B000123456'), { active: ['google'] }), false);
  assert.equal(allow(nav('https://www.amazon.com/s?k=banneton'), { active: ['amazon'] }), false);
  assert.equal(rules.cleanProductUrl('https://www.amazon.com/Banneton-Basket/dp/B07ABCDEFG/ref=sr_1_3?tag=x-20&th=1'), 'https://www.amazon.com/dp/B07ABCDEFG');
  assert.equal(rules.cleanProductUrl('https://www.amazon.com/s?k=x'), null);
});

test('rules: clean YouTube addresses from links and embeds', () => {
  assert.equal(rules.cleanWatchUrl('https://www.youtube.com/embed/abcdefghijk?rel=0'), 'https://www.youtube.com/watch?v=abcdefghijk');
  assert.equal(rules.cleanWatchUrl('https://youtu.be/abcdefghijk?t=30'), 'https://www.youtube.com/watch?v=abcdefghijk');
  assert.equal(rules.cleanWatchUrl('https://www.youtube.com/watch?v=abcdefghijk&list=PL1&index=2'), 'https://www.youtube.com/watch?v=abcdefghijk');
  assert.equal(rules.cleanWatchUrl('https://www.youtube-nocookie.com/embed/abcdefghijk'), 'https://www.youtube.com/watch?v=abcdefghijk');
  assert.equal(rules.cleanWatchUrl('https://www.youtube.com/@channel'), null);
  assert.equal(rules.cleanWatchUrl('https://example.org/watch?v=abcdefghijk'), null);
});

test('limiter: daily cap (default 4, max 8), hours 08-23, 45 minutes apart, 30 minutes from anonymous sessions', () => {
  const at = (h, m = 0) => { const d = new Date(2026, 11, 4, h, m); return d; };
  assert.equal(limiter.canStart({ now: at(7, 59) }).ok, false);
  assert.equal(limiter.canStart({ now: at(8, 0) }).ok, true);
  assert.equal(limiter.canStart({ now: at(22, 59) }).ok, true);
  assert.equal(limiter.canStart({ now: at(23, 0) }).ok, false);
  const four = [at(8), at(9), at(10), at(11)].map((d) => d.toISOString());
  assert.equal(limiter.canStart({ now: at(15), sessions: four }).ok, false);
  assert.equal(limiter.canStart({ now: at(15), sessions: four, perDay: 5 }).ok, true);
  const eight = [8, 9, 10, 11, 12, 13, 14, 15].map((h) => at(h).toISOString());
  assert.equal(limiter.canStart({ now: at(20), sessions: eight, perDay: 20 }).ok, false, 'never more than 8');
  assert.equal(limiter.clampPerDay(20), 8);
  assert.equal(limiter.clampPerDay(0), 4);
  assert.equal(limiter.canStart({ now: at(12, 44), sessions: [at(12).toISOString()] }).ok, false);
  assert.equal(limiter.canStart({ now: at(12, 44), sessions: [at(12).toISOString()] }).waitMinutes, 1);
  assert.equal(limiter.canStart({ now: at(12, 45), sessions: [at(12).toISOString()] }).ok, true);
  assert.equal(limiter.canStart({ now: at(12, 29), lastAnonAt: at(12).toISOString() }).ok, false);
  assert.equal(limiter.canStart({ now: at(12, 30), lastAnonAt: at(12).toISOString() }).ok, true);
  assert.equal(limiter.anonymousMayStart({ now: at(12, 10), lastLinkedAt: at(12).toISOString() }), false);
  assert.equal(limiter.anonymousMayStart({ now: at(12, 31), lastLinkedAt: at(12).toISOString() }), true);
  const yesterday = new Date(2026, 11, 3, 12).toISOString();
  assert.equal(limiter.searchesLeft({ now: at(12), searches: [yesterday, yesterday, yesterday] }), 3);
  assert.equal(limiter.searchesLeft({ now: at(12), searches: [at(9), at(10)].map((d) => d.toISOString()) }), 1);
  assert.equal(limiter.searchesLeft({ now: at(12), searches: [at(9), at(10), at(11), at(11, 30)].map((d) => d.toISOString()) }), 0);
});

test('detect: signed in = login cookie present; values never come out', () => {
  const secret = 'test-only-not-a-real-session-value';
  const cookies = [
    { name: 'SID', domain: '.google.com', value: secret, expires: -1 },
    { name: '__Secure-1PSID', domain: '.google.com', value: secret, expires: Date.now() / 1000 + 3600 },
    { name: 'SID', domain: '.example.org', value: secret, expires: -1 },
    { name: 'c_user', domain: '.facebook.com', value: secret, expires: 1 },
  ];
  const g = detect.signedIn(cookies, 'google');
  assert.equal(g.signedIn, true);
  assert.deepEqual(g.present, ['google.com:SID', 'google.com:__Secure-1PSID']);
  assert.equal(JSON.stringify(g).includes(secret), false, 'no cookie value in the result');
  assert.equal(detect.signedIn(cookies, 'meta').signedIn, false, 'expired cookie');
  assert.equal(detect.signedIn([{ name: 'SID', domain: 'google.com.evil.example', value: 'x', expires: -1 }], 'google').signedIn, false);
  assert.equal(detect.signedIn([], 'tiktok').signedIn, false);
});

test('detect: pause triggers (429, challenge pages, sign-out) only for linked, active providers', () => {
  assert.deepEqual(detect.responseTrigger('https://www.youtube.com/youtubei/v1/player', 429, ['google']).provider, 'google');
  assert.equal(detect.responseTrigger('https://www.youtube.com/youtubei/v1/player', 429, ['meta']), null);
  assert.equal(detect.responseTrigger('https://www.some-blog.example/', 429, ['google']), null, 'a persona site\'s 429 is a strike, not a pause');
  assert.match(detect.responseTrigger('https://www.google.com/sorry/index?continue=x', 200, ['google']).reason, /unusual-traffic/);
  assert.equal(detect.responseTrigger('https://www.facebook.com/checkpoint/1501092823525282/', 200, ['meta']).provider, 'meta');
  assert.equal(detect.pageTrigger('https://www.youtube.com/watch?v=abcdefghijk', 'YouTube', 'Sign in to confirm you\u2019re not a bot', ['google']).provider, 'google');
  assert.equal(detect.pageTrigger('https://www.youtube.com/watch?v=abcdefghijk', 'Bees', 'A video about bees', ['google']), null);
  assert.equal(detect.pageTrigger('https://www.some-blog.example/', 'x', 'unusual traffic', ['google']), null);
  assert.equal(detect.signOutTrigger('google', { signedIn: true }, { signedIn: false }).provider, 'google');
  assert.equal(detect.signOutTrigger('google', { signedIn: true }, { signedIn: true }), null);
  assert.equal(detect.signOutTrigger('google', { signedIn: false }, { signedIn: false }), null);
});

test('state: consent, then sign-in, then on; pause takes it out until resumed by hand', () => {
  assert.deepEqual(state.activeIds(), []);
  assert.equal(state.setEnabled('google', true).ok, false, 'no consent yet');
  state.setConsent('google', true);
  assert.equal(state.setEnabled('google', true).ok, false, 'not linked yet');
  state.setSignedIn('google', false);
  assert.equal(state.provider('google').linkedAt, null);
  state.setSignedIn('google', true);
  assert.ok(state.provider('google').linkedAt);
  assert.deepEqual(state.activeIds(), ['google']);
  state.pause('google', 'Google showed an unusual-traffic check');
  assert.deepEqual(state.activeIds(), []);
  assert.equal(state.setEnabled('google', true).ok, false, 'paused');
  state.resume('google');
  assert.deepEqual(state.activeIds(), ['google']);
  state.setConsent('google', false);
  assert.deepEqual(state.activeIds(), [], 'withdrawing consent switches it off');
  state.setConsent('google', true);
  state.setEnabled('google', true);
  state.unlink('google');
  assert.deepEqual(state.activeIds(), []);
  assert.throws(() => state.setConsent('../../evil', true));
});

test('state: per-provider activity log (capped) and the manual ad-interest checks', () => {
  for (let i = 0; i < state.LOG_MAX + 5; i++) state.logActivity('google', { persona: 'Backyard Beekeeper', pages: i, sites: ['beeculture.com'], result: 'ok' });
  const rows = state.activity('google', 1000);
  assert.equal(rows.length, state.LOG_MAX);
  assert.equal(rows[0].pages, state.LOG_MAX + 4, 'newest first');
  assert.deepEqual(state.activity('nope'), []);
  assert.equal(state.saveCheck('google', 'day7', 'Beekeeping, Gardening').ok, true);
  assert.equal(state.saveCheck('google', 'day99', 'x').ok, false);
  assert.equal(state.load().checks.google.day7.note, 'Beekeeping, Gardening');
});

test('linked sessions refuse sensitive personas and run only with an active provider', () => {
  const sensitive = roster.all().filter((p) => p.sensitive);
  assert.equal(sensitive.length, 3);
  for (const p of sensitive) assert.match(run.precheck(p, settings.get()).error, /sensitive/);
  const baker = roster.get('sourdough-baker');
  assert.match(run.precheck(baker, settings.get()).error, /No linked account/);
  state.setConsent('google', true);
  state.setSignedIn('google', true);
  const r = run.precheck(baker, settings.get(), new Date(2026, 11, 4, 12));
  assert.equal(r.ok, true);
  assert.equal(run.precheck(baker, settings.get(), new Date(2026, 11, 4, 3)).ok, false, 'night');
  const pick = require('../src/linked').choosePersona([...sensitive, baker]);
  assert.equal(pick.id, 'sourdough-baker');
});

test('settings: linked defaults and limits', () => {
  assert.deepEqual(settings.get().linked, { sessionsPerDay: 4, googleSearch: false, auto: true });
  assert.equal(settings.set({ linked: { sessionsPerDay: 50 } }).linked.sessionsPerDay, 8);
  assert.equal(settings.set({ linked: { sessionsPerDay: 0 } }).linked.sessionsPerDay, 1);
});

test('the linked profile never goes to captures, and opens only through the guard', async () => {
  const dir = profile.profileDir();
  assert.equal(profile.isLinkedPath(dir), true);
  assert.equal(profile.isLinkedPath(path.join(path.dirname(path.dirname(dir)), 'profiles', 'beekeeper')), false);
  await assert.rejects(launchPersistent(dir, { headless: true, linked: true, netLog: path.join(dir, 'x.json') }), /never captured/);
  await assert.rejects(launchPersistent(dir, { headless: true }), /only through the linked-session guard/);
  await assert.rejects(launchPersistent(path.join(dir, '..', '..', 'profiles', 'x'), { headless: true, linked: true }), /Not the linked-account profile/);
  // The sign-in window gets the profile and the page and nothing else (no automation switches).
  assert.deepEqual(profile.windowArgs('C:/data/linked/profile', 'https://accounts.google.com/'), ['--user-data-dir=C:/data/linked/profile', '--disable-features=msImplicitSignin', 'https://accounts.google.com/']);
});

test('policy: linked-account code never types, fills, or handles passwords', () => {
  const dir = path.join(__dirname, '..', 'src', 'linked');
  for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.js'))) {
    const src = fs.readFileSync(path.join(dir, f), 'utf8').split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n');
    if (f === 'guard.js') continue; // defines the refusals for these methods
    assert.doesNotMatch(src, /\.(fill|type|press|insertText|setInputFiles)\s*\(/, f);
    assert.doesNotMatch(src, /type=.?password|\bpassword\s*[:=]|\.password\b|passcode|\b(otp|totp)\b/i, f);
    assert.doesNotMatch(src, /remote-debugging|--enable-automation/i, f);
  }
});
