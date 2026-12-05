'use strict';
// Edge's implicit sign-in: one merged --disable-features switch (Playwright's list plus
// msImplicitSignin), persona profiles that a browser signed in are started fresh, the linked
// profile is only flagged. The last test reads a real msedge command line (Windows, Edge installed).
const { dir: dataRoot, wipe } = require('./setup');
const test = require('node:test');
const assert = require('node:assert/strict');
const { execFile } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const browser = require('../src/engine/browser');
const platform = require('../src/core/platform');
const { dataDir } = require('../src/core/paths');

test.beforeEach(() => wipe());

// Built at run time so the source holds no e-mail address (see policy.test.js).
const FAKE_ACCOUNT = ['someone', 'example.test'].join('@');
function writeLocalState(dir, state) {
  fs.mkdirSync(path.join(dir, 'Default'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'Local State'), JSON.stringify(state));
  fs.writeFileSync(path.join(dir, 'Default', 'Preferences'), '{}');
}

test('Playwright\'s --disable-features list is read from the installed playwright-core', () => {
  const list = browser.playwrightDisabledFeatures();
  assert.ok(list.includes('msForceBrowserSignIn') && list.includes('HttpsUpgrades'), list.join(','));
  assert.ok(!list.includes('msImplicitSignin'), 'Playwright does not turn implicit sign-in off itself');
  const src = fs.readFileSync(path.join(path.dirname(require.resolve('playwright-core/package.json')), 'lib', 'coreBundle.js'), 'utf8');
  assert.deepEqual(browser.parseDisabledFeatures(src), list, 'parsed from the bundle, not the fallback');
  assert.deepEqual(browser.parseDisabledFeatures('disabledFeatures = [\n  // a comment, "NotThis"\n  "A",\n  "B"\n].filter(Boolean);'), ['A', 'B']);
  assert.equal(browser.parseDisabledFeatures('disabledFeatures = [\n  process.env.X ? "" : "A"\n].filter(Boolean);'), null, 'a conditional entry is not guessed at');
  assert.equal(browser.parseDisabledFeatures('nothing here'), null);
});

test('one --disable-features switch: Playwright\'s, the caller\'s and msImplicitSignin', () => {
  const pw = browser.playwrightDisabledFeatures();
  const r = browser.chromiumFeatureArgs(['--mute-audio', '--disable-features=HttpsUpgrades,FooBar', '--disable-features=Baz']);
  const switches = r.args.filter((a) => a.startsWith('--disable-features='));
  assert.equal(switches.length, 1);
  const names = switches[0].slice('--disable-features='.length).split(',');
  for (const f of [...pw, 'FooBar', 'Baz', 'msImplicitSignin']) assert.ok(names.includes(f), f);
  assert.equal(new Set(names).size, names.length, 'no duplicates');
  assert.ok(r.args.includes('--mute-audio'));
  assert.deepEqual(r.ignoreDefaultArgs, [`--disable-features=${pw.join(',')}`], 'Playwright\'s own switch is dropped');
});

test('signed-in check: Edge\'s implicit sign-in record or an account name on any profile', () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'chaff-ls-'));
  try {
    assert.equal(browser.browserSignedIn(d), false, 'no Local State');
    writeLocalState(d, { profiles: { edge_implicitly_signed_in: [] }, profile: { info_cache: { Default: { name: 'Person 1', user_name: '' } } } });
    assert.equal(browser.browserSignedIn(d), false);
    writeLocalState(d, { profiles: { edge_implicitly_signed_in: [{ edge_account_type: 1, id: 'x' }] } });
    assert.equal(browser.browserSignedIn(d), true);
    writeLocalState(d, { profile: { info_cache: { Default: { user_name: '' }, 'Profile 1': { user_name: FAKE_ACCOUNT } } } });
    assert.equal(browser.browserSignedIn(d), true, 'any profile in the folder');
    fs.writeFileSync(path.join(d, 'Local State'), '{not json');
    assert.equal(browser.browserSignedIn(d), false);
  } finally { fs.rmSync(d, { recursive: true, force: true }); }
});

test('a signed-in persona profile is deleted and started fresh; only the persona id is logged', () => {
  const d = dataDir('profiles', 'stargazer');
  writeLocalState(d, { profiles: { edge_implicitly_signed_in: [{ id: 'x' }] }, profile: { info_cache: { Default: { user_name: FAKE_ACCOUNT } } } });
  fs.mkdirSync(path.join(d, 'firefox'));
  fs.writeFileSync(path.join(d, 'firefox', 'prefs.js'), '');
  const logged = [];
  assert.equal(browser.startFreshIfSignedIn(d, (l) => logged.push(l)), true);
  assert.deepEqual(fs.readdirSync(d), ['firefox'], 'the Chromium profile is gone, the Firefox one kept');
  assert.equal(logged.length, 1);
  assert.match(logged[0], /"stargazer"/);
  const engineLog = fs.readFileSync(path.join(dataRoot, 'engine', 'engine.log'), 'utf8');
  for (const text of [logged[0], engineLog]) assert.ok(!text.includes(FAKE_ACCOUNT) && !text.includes('example.test'), 'the account is never logged');
  assert.equal(browser.startFreshIfSignedIn(d, (l) => logged.push(l)), false, 'a fresh profile is left alone');
});

test('the linked profile is only flagged, never reset', () => {
  const linked = require('../src/linked');
  const profile = require('../src/linked/profile');
  const d = profile.profileDir();
  assert.equal(linked.status().browserSignedIn, false);
  writeLocalState(d, { profiles: { edge_implicitly_signed_in: [{ id: 'x' }] } });
  assert.equal(linked.status().browserSignedIn, true);
  assert.ok(fs.existsSync(path.join(d, 'Local State')) && fs.existsSync(path.join(d, 'Default', 'Preferences')), 'untouched');
});

/** Command lines of the processes with `fragment` on them (Windows), read-only. */
function commandLines(fragment) {
  return new Promise((resolve) => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
      "$f=$env:CHAFF_FRAGMENT; Get-CimInstance Win32_Process -Filter \"Name='msedge.exe'\" | Where-Object { $_.CommandLine -and $_.CommandLine.Contains($f) } | ForEach-Object { $_.CommandLine }"],
    { env: { ...process.env, CHAFF_FRAGMENT: fragment }, windowsHide: true, timeout: 30000, maxBuffer: 8 * 1024 * 1024 },
    (err, out) => resolve(err ? [] : String(out).split(/\r?\n/).filter(Boolean)));
  });
}

const edgeInstalled = process.platform === 'win32'
  && platform.browserCandidates('msedge', { platform: 'win32' }).some((c) => c.channel === 'msedge' && fs.existsSync(c.exe));

test('a real msedge launch carries one --disable-features with Playwright\'s features and msImplicitSignin', { skip: !edgeInstalled && 'needs Microsoft Edge on Windows' }, async () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'chaff-edge-flags-'));
  let ctx;
  try {
    ctx = await browser.launchPersistent(d, { headless: true, browser: 'msedge', args: ['--disable-features=HttpsUpgrades,ChaffTestFeature'] });
    assert.equal(ctx.chaffChannel, 'msedge');
    const pids = await browser.pidsByCommandLine(d);
    assert.ok(pids.length > 0, 'pidsByCommandLine finds the Edge processes');
    const main = (await commandLines(d)).filter((c) => !/--type=/.test(c));
    assert.equal(main.length, 1, 'one browser process');
    const switches = main[0].match(/--disable-features=[^\s"]*/g) || [];
    assert.equal(switches.length, 1, `exactly one --disable-features switch (${switches.length})`);
    const names = switches[0].slice('--disable-features='.length).split(',');
    for (const f of [...browser.playwrightDisabledFeatures(), 'msImplicitSignin', 'ChaffTestFeature']) assert.ok(names.includes(f), `${f} is turned off`);
    assert.match(main[0], /--enable-features=/, 'Playwright\'s other switches are untouched');
  } finally {
    await browser.closeContext(ctx);
    fs.rmSync(d, { recursive: true, force: true, maxRetries: 5 });
  }
});
