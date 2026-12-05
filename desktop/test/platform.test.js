'use strict';
// Windows / macOS differences (src/core/platform.js and the code that uses it), tested on any OS by
// passing the platform name or by mocking process.platform.
require('./setup');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const platform = require('../src/core/platform');
const browser = require('../src/engine/browser');
const profile = require('../src/linked/profile');

const ASSETS = path.join(__dirname, '..', 'assets');
const REAL = Object.getOwnPropertyDescriptor(process, 'platform');
function asPlatform(p, fn) {
  Object.defineProperty(process, 'platform', { ...REAL, value: p });
  const restore = () => Object.defineProperty(process, 'platform', REAL);
  try {
    const r = fn();
    if (r && typeof r.then === 'function') return r.finally(restore);
    restore();
    return r;
  } catch (e) { restore(); throw e; }
}

test('channel order: Edge first on Windows, Chrome first on macOS, the setting wins', () => {
  assert.deepEqual(platform.channelOrder('auto', 'win32'), ['msedge', 'chrome']);
  assert.deepEqual(platform.channelOrder('auto', 'darwin'), ['chrome', 'msedge']);
  for (const p of ['win32', 'darwin']) {
    assert.deepEqual(platform.channelOrder('chrome', p), ['chrome', 'msedge']);
    assert.deepEqual(platform.channelOrder('msedge', p), ['msedge', 'chrome']);
  }
  assert.deepEqual(platform.channelOrder(undefined, 'win32'), ['msedge', 'chrome'], 'no setting behaves like auto');
  // engine/browser follows process.platform
  assert.deepEqual(asPlatform('darwin', () => browser.channelOrder('auto')), ['chrome', 'msedge']);
  assert.deepEqual(asPlatform('win32', () => browser.channelOrder('auto')), ['msedge', 'chrome']);
  assert.deepEqual(asPlatform('win32', () => browser.channelOrder()), ['msedge', 'chrome']);
});

test('browser candidates: Windows install folders, macOS app bundles', () => {
  const env = { 'ProgramFiles(x86)': 'C:\\PF86', ProgramFiles: 'C:\\PF', LOCALAPPDATA: 'C:\\Local' };
  const win = platform.browserCandidates('auto', { platform: 'win32', env });
  assert.deepEqual(win.map((c) => c.exe), [
    'C:\\PF86\\Microsoft\\Edge\\Application\\msedge.exe', 'C:\\PF\\Microsoft\\Edge\\Application\\msedge.exe', 'C:\\Local\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\PF86\\Google\\Chrome\\Application\\chrome.exe', 'C:\\PF\\Google\\Chrome\\Application\\chrome.exe', 'C:\\Local\\Google\\Chrome\\Application\\chrome.exe',
  ]);
  assert.equal(platform.browserCandidates('chrome', { platform: 'win32', env })[0].channel, 'chrome');

  const mac = platform.browserCandidates('auto', { platform: 'darwin', home: '/Volumes/Data' });
  assert.deepEqual(mac.map((c) => c.app), ['/Applications/Google Chrome.app', '/Volumes/Data/Applications/Google Chrome.app', '/Applications/Microsoft Edge.app', '/Volumes/Data/Applications/Microsoft Edge.app']);
  assert.equal(mac[0].exe, '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome');
  assert.equal(mac[2].exe, '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge');
  assert.equal(platform.browserCandidates('msedge', { platform: 'darwin', home: '/Volumes/Data' })[0].channel, 'msedge');
});

test('linked profile: browserExe finds the installed browser in the setting\'s order (Windows layout)', { skip: process.platform !== 'win32' && 'Windows paths exist only on Windows' }, () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'chaff-exe-'));
  const put = (...p) => { const f = path.join(root, ...p); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, ''); return f; };
  try {
    const env = { ProgramFiles: root };
    assert.equal(profile.browserExe('auto', env, 'win32'), null, 'nothing installed');
    const chrome = put('Google', 'Chrome', 'Application', 'chrome.exe');
    assert.equal(profile.browserExe('auto', env, 'win32'), chrome, 'Chrome when Edge is missing');
    const edge = put('Microsoft', 'Edge', 'Application', 'msedge.exe');
    assert.equal(profile.browserExe('auto', env, 'win32'), edge);
    assert.equal(profile.browserExe('chrome', env, 'win32'), chrome);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('sign-in window command: the exe on Windows, a new app instance through open on macOS', () => {
  const dir = '/data/linked/profile';
  const url = 'https://accounts.example.test/';
  const noSignin = '--disable-features=msImplicitSignin';
  assert.deepEqual(platform.windowCommand({ exe: 'C:\\PF\\msedge.exe' }, dir, url, 'win32'), { cmd: 'C:\\PF\\msedge.exe', args: [`--user-data-dir=${dir}`, noSignin, url] });
  assert.deepEqual(platform.windowCommand({ app: '/Applications/Google Chrome.app', exe: 'x' }, dir, url, 'darwin'),
    { cmd: 'open', args: ['-n', '-W', '-a', '/Applications/Google Chrome.app', '--args', `--user-data-dir=${dir}`, noSignin, url] });
  // Only the profile folder, Edge's implicit sign-in turned off, and the page: no automation or
  // debugging switches on either platform.
  for (const p of ['win32', 'darwin']) {
    const { args } = platform.windowCommand({ exe: 'e', app: 'a' }, dir, url, p);
    assert.ok(!args.some((a) => /remote-debugging|enable-automation|headless/.test(a)), p);
  }
  assert.deepEqual(profile.windowArgs(dir, url), [`--user-data-dir=${dir}`, noSignin, url]);
});

test('profile lock: lockfile on Windows, SingletonLock "<host>-<pid>" on macOS', () => {
  assert.equal(platform.lockName('win32'), 'lockfile');
  assert.equal(platform.lockName('darwin'), 'SingletonLock');
  assert.equal(platform.lockPid('my-mac.local-4321'), 4321);
  assert.equal(platform.lockPid('host-7'), 7);
  assert.equal(platform.lockPid(null), 0);
  assert.equal(platform.lockPid('garbage'), 0);
});

test('macOS inUse: a SingletonLock pointing at a live process means in use, a stale one does not', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chaff-lock-'));
  const lock = path.join(dir, 'SingletonLock');
  try {
    try { fs.symlinkSync(`somehost-${process.pid}`, lock); } catch (e) { t.skip(`cannot create a symlink here (${e.code})`); return; }
    assert.equal(await asPlatform('darwin', () => profile.inUse(dir)), true, 'this test process is alive');
    fs.unlinkSync(lock);
    fs.symlinkSync('somehost-2147483646', lock);
    assert.equal(await asPlatform('darwin', () => profile.inUse(dir)), false, 'stale lock from a crash');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('macOS process lookup: ps output filtered by profile folder and browser name', () => {
  const dir = '/Volumes/Data/Library/Application Support/Chaff/profiles/beekeeper';
  const out = [
    '  101 /Applications/Google Chrome.app/Contents/MacOS/Google Chrome --user-data-dir=' + dir + ' --no-first-run',
    '  102 /Applications/Google Chrome.app/Contents/Frameworks/Google Chrome Framework.framework/Helpers/Google Chrome Helper (Renderer).app/Contents/MacOS/Google Chrome Helper (Renderer) --type=renderer --user-data-dir=' + dir,
    '  103 /Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge --user-data-dir=' + dir + '-other',
    '  104 /usr/bin/grep ' + dir,
    '  105 /Applications/Google Chrome.app/Contents/MacOS/Google Chrome --user-data-dir=/elsewhere',
    '  106 /Applications/Firefox.app/Contents/MacOS/firefox --remote-debugging-port=0 --headless --profile ' + dir + '/firefox',
    'garbage line',
    '',
  ].join('\n');
  // 103 has the folder as a prefix of another one: still listed (same as the Windows CIM query), harmless for kill-on-hang.
  assert.deepEqual(platform.parsePs(out, dir), [101, 102, 103, 106]);
  assert.deepEqual(platform.parsePs(out, ''), []);
  assert.deepEqual(platform.parsePs('', dir), []);
});

test('login item: --hidden on Windows (portable path kept), opened hidden on macOS', () => {
  assert.deepEqual(platform.loginItem(true, { platform: 'win32' }), { openAtLogin: true, args: ['--hidden'] });
  assert.deepEqual(platform.loginItem(false, { platform: 'win32', portable: 'D:\\Chaff-Portable.exe' }), { openAtLogin: false, args: ['--hidden'], path: 'D:\\Chaff-Portable.exe' });
  assert.deepEqual(platform.loginItem(true, { platform: 'darwin', portable: 'ignored' }), { openAtLogin: true, openAsHidden: true });
  assert.equal(platform.startHidden(['electron', '.', '--hidden'], false, 'win32'), true);
  assert.equal(platform.startHidden(['Chaff'], true, 'win32'), false, 'the macOS flag means nothing on Windows');
  assert.equal(platform.startHidden(['Chaff'], true, 'darwin'), true);
  assert.equal(platform.startHidden(['Chaff'], false, 'darwin'), false);
});

test('tray images: coloured icons on Windows, black-and-alpha template images on macOS, all present', () => {
  for (const st of ['idle', 'running', 'working', 'paused']) {
    const w = platform.trayImage(st, 'win32');
    assert.equal(w.template, false);
    assert.equal(w.file, `tray-${st}.png`);
    const m = platform.trayImage(st, 'darwin');
    assert.equal(m.template, true);
    assert.match(m.file, /^tray[A-Za-z]*Template\.png$/);
    for (const f of [w.file, m.file, m.file.replace('.png', '@2x.png')]) assert.ok(fs.existsSync(path.join(ASSETS, f)), f);
    // A template image: every pixel is black (the menu bar tints it), shape carried by alpha only.
    const px = pngPixels(path.join(ASSETS, m.file));
    assert.equal(px.width, 16);
    assert.ok(px.rgba.some((v, i) => i % 4 === 3 && v > 0), 'not empty');
    for (let i = 0; i < px.rgba.length; i += 4) assert.ok(px.rgba[i] === 0 && px.rgba[i + 1] === 0 && px.rgba[i + 2] === 0, `${m.file} pixel ${i / 4} is not black`);
  }
  assert.equal(platform.trayImage('idle', 'darwin').file, 'trayTemplate.png');
});

test('UI wording follows the platform', () => {
  assert.match(platform.labels('win32').startAtLogin, /Windows/);
  assert.match(platform.labels('win32').browserAuto, /^Microsoft Edge.*Firefox/);
  assert.match(platform.labels('darwin').startAtLogin, /Mac/);
  assert.match(platform.labels('darwin').trayPlace, /menu bar/);
  assert.match(platform.labels('darwin').browserAuto, /^Google Chrome.*Firefox/);
});

// Minimal PNG reader for the 8-bit RGBA, unfiltered-or-filtered images make-icons.js writes.
function pngPixels(file) {
  const zlib = require('zlib'); // eslint-disable-line global-require
  const buf = fs.readFileSync(file);
  let off = 8; let width = 0; let height = 0; const idat = [];
  while (off < buf.length) {
    const len = buf.readUInt32BE(off); const type = buf.toString('ascii', off + 4, off + 8);
    const data = buf.subarray(off + 8, off + 8 + len);
    if (type === 'IHDR') { width = data.readUInt32BE(0); height = data.readUInt32BE(4); assert.equal(data[8], 8); assert.equal(data[9], 6); }
    if (type === 'IDAT') idat.push(data);
    off += 12 + len;
  }
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const stride = width * 4;
  const rgba = Buffer.alloc(width * height * 4);
  for (let y = 0; y < height; y++) {
    const f = raw[y * (stride + 1)];
    for (let x = 0; x < stride; x++) {
      const cur = raw[y * (stride + 1) + 1 + x];
      const a = x >= 4 ? rgba[y * stride + x - 4] : 0;
      const b = y ? rgba[(y - 1) * stride + x] : 0;
      const c = x >= 4 && y ? rgba[(y - 1) * stride + x - 4] : 0;
      let v = cur;
      if (f === 1) v = cur + a; else if (f === 2) v = cur + b; else if (f === 3) v = cur + ((a + b) >> 1);
      else if (f === 4) { const p = a + b - c; const pa = Math.abs(p - a); const pb = Math.abs(p - b); const pc = Math.abs(p - c); v = cur + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c); }
      rgba[y * stride + x] = v & 255;
    }
  }
  return { width, height, rgba };
}
