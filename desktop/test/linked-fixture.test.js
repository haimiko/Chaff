'use strict';
// Linked profile, in a real browser (Edge or Chrome, headless) against a local fixture site:
// the guarded session cannot post forms, type, press keys or click anything but marked links,
// never requests blocked paths or providers' own pages, and is detected as "in use" while open.
// Sign-in is simulated with a made-up cookie added locally; no real account is involved and no
// request leaves the machine (every provider page is blocked before it is sent).
const { wipe } = require('./setup');
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');

const settings = require('../src/core/settings');
const session = require('../src/engine/session');
const { launchPersistent, closeContext } = require('../src/engine/browser');
const guard = require('../src/linked/guard');
const rules = require('../src/linked/rules');
const profile = require('../src/linked/profile');

const HOST = 'linked.fixture.test';
const SITE = `http://${HOST}`;
const PAGES = {
  '/index.html': `<!DOCTYPE html><html><head><title>Linked fixture</title></head><body>
<h1>Hives and honey</h1>
<p><a href="/page2.html">Spring inspection notes</a></p>
<p><a href="/account/settings">Your account</a> <a href="/aclk?adurl=http%3A%2F%2F${HOST}%2Fshop">Sponsored</a> <a href="/logout">Sign out</a></p>
<form id="f" method="post" action="/submit"><input id="q" name="q"><button id="b" type="submit">Send</button></form>
<script>
  setTimeout(function () {
    document.getElementById('f').submit();
    document.getElementById('f').requestSubmit && document.getElementById('f').requestSubmit();
    fetch('/api/cart/add', { method: 'POST', body: 'x' }).catch(function () {});
    fetch('/collect', { method: 'POST', body: 'beacon' }).catch(function () {});
  }, 300);
</script></body></html>`,
  '/page2.html': '<!DOCTYPE html><html><head><title>Page 2</title></head><body><p>Notes.</p><p><a href="/account/orders">Orders</a></p></body></html>',
};

let srv; const seen = [];
let ctx;
const persona = { id: 'fixture', name: 'Fixture' };

test.before(async () => {
  wipe();
  srv = http.createServer((req, res) => {
    seen.push({ method: req.method, path: req.url });
    const body = PAGES[req.url.split('?')[0]];
    res.writeHead(body ? 200 : 204, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(body || '');
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  ctx = await guard.openLinked(profile.profileDir(), {
    headless: true,
    active: ['google'],
    args: [`--host-resolver-rules=MAP *.test 127.0.0.1:${srv.address().port}`, '--disable-features=HttpsUpgrades,HttpsFirstBalancedModeAutoEnable'],
  });
});

test.after(async () => {
  if (ctx) await closeContext(ctx).catch(() => {});
  if (srv) await new Promise((r) => srv.close(r));
});

test('linked guard: the profile is in use while the guarded browser runs', async () => {
  assert.equal(await profile.inUse(profile.profileDir()), true);
});

test('linked guard: no form post, no blocked action, analytics beacons still pass', async () => {
  const page = ctx.pages()[0] || await ctx.newPage();
  await page.goto(`${SITE}/index.html`, { waitUntil: 'load' });
  await page.waitForTimeout(1500);
  assert.equal(seen.filter((r) => r.path === '/submit').length, 0, 'the auto-submitted form never posted');
  assert.equal(seen.filter((r) => r.path === '/api/cart/add').length, 0, 'POST to a cart action blocked');
  assert.equal(seen.filter((r) => r.path === '/collect' && r.method === 'POST').length, 1, 'a plain analytics POST is allowed');
});

test('linked guard: typing, keys, mouse clicks and clicks on anything but marked links are refused', async () => {
  const page = ctx.pages()[0];
  await assert.rejects(async () => page.fill('#q', 'hello'), guard.LinkedPolicyError);
  await assert.rejects(async () => page.type('#q', 'hello'), guard.LinkedPolicyError);
  await assert.rejects(async () => page.press('#q', 'Enter'), guard.LinkedPolicyError);
  await assert.rejects(async () => page.keyboard.type('hello'), guard.LinkedPolicyError);
  await assert.rejects(async () => page.keyboard.press('Enter'), guard.LinkedPolicyError);
  await assert.rejects(async () => page.mouse.click(10, 10), guard.LinkedPolicyError);
  await assert.rejects(async () => page.click('#b'), guard.LinkedPolicyError);
  await assert.rejects(async () => page.locator('#b'), guard.LinkedPolicyError);
  assert.equal(await page.$eval('#q', (i) => i.value), '', 'nothing was typed');
  await page.mouse.wheel(0, 300); // scrolling stays allowed
});

test('linked guard: clicking a marked link to a blocked path never reaches the server', async () => {
  const page = ctx.pages()[0];
  const links = await page.$$eval('a[href]', (as) => as.map((a, i) => { a.setAttribute('data-chaff-i', String(i)); return { i, href: a.href }; }));
  for (const bad of ['/account/settings', '/aclk', '/logout']) {
    const link = links.find((l) => new URL(l.href).pathname === bad);
    // eslint-disable-next-line no-await-in-loop
    await assert.rejects(session.followLink(page, link), /ERR_BLOCKED_BY_CLIENT|blocked/i, bad);
    assert.equal(seen.filter((r) => r.path.startsWith(bad)).length, 0, `${bad} never requested`);
  }
});

test('linked guard: a linked visit follows only safe same-site links', async () => {
  const st = session.prepareContext(ctx);
  const linkFilter = (href) => rules.decide({ url: href, method: 'GET', isNavigation: true, isMainFrame: true }, { active: ['google'] }).allow;
  const lines = [];
  const r = await session.visit(ctx, st, persona, `${SITE}/index.html`, { log: (l) => lines.push(l), cancel: { requested: false }, settings: { ...settings.get(), arriveViaSearch: false }, linkFilter });
  assert.equal(r.ok, true, lines.join(' | '));
  assert.ok(seen.some((x) => x.path === '/page2.html'), 'the article link was followed');
  for (const bad of ['/account', '/aclk', '/logout', '/submit']) assert.equal(seen.filter((x) => x.path.startsWith(bad)).length, 0, bad);
});

test('linked guard: provider pages that are not allow-listed are blocked before any request leaves', async () => {
  const page = ctx.pages()[0];
  for (const u of ['https://www.facebook.com/', 'https://www.google.com/search?q=bees', 'https://accounts.google.com/', 'https://www.youtube.com/feed/subscriptions']) {
    // eslint-disable-next-line no-await-in-loop
    await assert.rejects(page.goto(u, { timeout: 15000 }), /ERR_BLOCKED_BY_CLIENT/, u);
  }
  assert.ok(ctx.chaffBlocked.length >= 4);
});

test('linked profile: sign-in from cookie presence, "Sign out & wipe" clears it, then the window is free', async () => {
  // A made-up cookie standing in for a sign-in (set locally; nothing is sent anywhere).
  await ctx.addCookies([{ name: 'SID', value: 'fixture-not-a-session', domain: '.google.com', path: '/', expires: Math.floor(Date.now() / 1000) + 3600 }]);
  await closeContext(ctx);
  ctx = null;
  assert.equal(await profile.inUse(profile.profileDir()), false);
  const before = await profile.readSignIn(['google', 'meta']);
  assert.equal(before.google.signedIn, true);
  assert.equal(before.meta.signedIn, false);
  assert.equal(JSON.stringify(before).includes('fixture-not-a-session'), false);
  const w = await profile.wipeProvider('google');
  assert.equal(w.ok, true);
  assert.equal((await profile.readSignIn(['google'])).google.signedIn, false);
  await assert.rejects(launchPersistent(profile.profileDir(), { headless: true, linked: true, netLog: 'x.json' }), /never captured/);
  const all = await profile.wipeAll();
  assert.equal(all.ok, true);
});
