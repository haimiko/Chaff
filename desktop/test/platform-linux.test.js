'use strict';
// Linux branches of src/core/platform.js and the code that uses them, tested on any OS by passing
// the platform name or by mocking process.platform.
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
  try { return fn(); } finally { Object.defineProperty(process, 'platform', REAL); }
}
const only = (set) => (f) => set.has(f);

test('linux channel order: Chrome, then Edge; the setting wins', () => {
  assert.deepEqual(platform.channelOrder('auto', 'linux'), ['chrome', 'msedge']);
  assert.deepEqual(platform.channelOrder('msedge', 'linux'), ['msedge', 'chrome']);
  assert.deepEqual(asPlatform('linux', () => browser.channelOrder('auto')), ['chrome', 'msedge']);
  assert.deepEqual(platform.channelOrder('auto', 'win32'), ['msedge', 'chrome'], 'Windows unchanged');
});

test('linux launch targets: Chromium from the PATH after Edge and Chrome, by its path, then Firefox; never by path on Windows or macOS', () => {
  const env = { PATH: '/usr/local/bin:/usr/bin:/snap/bin' };
  assert.equal(platform.findOnPath(['chromium', 'chromium-browser'], env, only(new Set(['/snap/bin/chromium', '/usr/bin/chromium-browser']))), '/snap/bin/chromium', 'names in order, then PATH order');
  assert.equal(platform.findOnPath(['chromium'], env, only(new Set())), null);
  assert.equal(platform.findOnPath(['chromium'], {}, () => true), null, 'no PATH');

  const exists = only(new Set(['/usr/bin/chromium-browser', '/usr/bin/firefox']));
  const chromium = { channel: 'chromium', engine: 'chromium', executablePath: '/usr/bin/chromium-browser' };
  const fx = { channel: 'moz-firefox', engine: 'firefox', executablePath: '/usr/bin/firefox' };
  assert.deepEqual(platform.launchTargets('auto', { platform: 'linux', env, exists }),
    [{ channel: 'chrome', engine: 'chromium' }, { channel: 'msedge', engine: 'chromium' }, chromium, fx]);
  assert.deepEqual(platform.launchTargets('chromium', { platform: 'linux', env, exists })[0], chromium, 'a scan follows the aged profile\'s browser');
  assert.deepEqual(platform.launchTargets('firefox', { platform: 'linux', env, exists })[0], fx, 'Firefox first when picked');
  assert.deepEqual(platform.launchTargets('auto', { platform: 'linux', env, exists, chromiumOnly: true }).map((t) => t.engine), ['chromium', 'chromium', 'chromium']);
  assert.deepEqual(platform.launchTargets('firefox', { platform: 'linux', env, exists, chromiumOnly: true })[0].channel, 'chrome', 'linked profile and network log never use Firefox');
  assert.deepEqual(platform.launchTargets('auto', { platform: 'linux', env, exists: () => false }),
    [{ channel: 'chrome', engine: 'chromium' }, { channel: 'msedge', engine: 'chromium' }, { channel: 'moz-firefox', engine: 'firefox' }], 'no Firefox on the PATH: Playwright still looks in /snap/bin');
  assert.equal(platform.firefoxTarget({ platform: 'linux', env, exists: only(new Set(['/snap/bin/firefox-esr'])) }).executablePath, '/snap/bin/firefox-esr');
  for (const p of ['win32', 'darwin']) {
    const t = platform.launchTargets('auto', { platform: p, env, exists: () => true });
    assert.ok(t.every((x) => !x.executablePath), p);
    assert.deepEqual(t[t.length - 1], { channel: 'moz-firefox', engine: 'firefox' }, `${p}: Firefox last, found by Playwright`);
  }
  assert.match(platform.noBrowserMessage('linux'), /install Google Chrome, Chromium or Firefox/);
  assert.equal(platform.noBrowserMessage('win32'), 'Could not start Microsoft Edge, Google Chrome or Firefox: install one of them.');
  assert.match(platform.noBrowserMessage('win32', { chromiumOnly: true }), /Firefox cannot be used for this/);
});

test('linux browser candidates and the sign-in window: the binary with only the profile folder', () => {
  const env = { PATH: '/usr/bin:/snap/bin' };
  const c = platform.browserCandidates('auto', { platform: 'linux', env });
  const exes = c.map((x) => x.exe);
  assert.equal(exes[0], '/opt/google/chrome/chrome');
  assert.ok(exes.indexOf('/usr/bin/google-chrome-stable') < exes.indexOf('/opt/microsoft/msedge/msedge'), 'Chrome before Edge');
  assert.ok(exes.indexOf('/usr/bin/microsoft-edge') < exes.indexOf('/usr/bin/chromium'), 'Edge before Chromium');
  assert.deepEqual(c.slice(-4).map((x) => x.exe), ['/usr/bin/chromium', '/snap/bin/chromium', '/usr/bin/chromium-browser', '/snap/bin/chromium-browser']);
  assert.equal(platform.browserCandidates('chromium', { platform: 'linux', env })[0].channel, 'chromium');
  assert.equal(platform.browserCandidates('msedge', { platform: 'linux', env })[0].exe, '/opt/microsoft/msedge/msedge');

  const dir = '/data/linked/profile';
  assert.deepEqual(platform.windowCommand({ exe: '/usr/bin/chromium' }, dir, 'https://accounts.example.test/', 'linux'),
    { cmd: '/usr/bin/chromium', args: [`--user-data-dir=${dir}`, '--disable-features=msImplicitSignin', 'https://accounts.example.test/'] });
  assert.equal(platform.lockName('linux'), 'SingletonLock');
});

test('linux profile: browserExe finds Chromium in the PATH when Chrome and Edge are missing', { skip: process.platform === 'win32' && 'PATH uses ":" only on Linux and macOS' }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chaff-path-'));
  try {
    const bin = path.join(dir, 'chromium-browser');
    fs.writeFileSync(bin, '#!/bin/sh\n');
    fs.chmodSync(bin, 0o755);
    const found = profile.browserExe('auto', { PATH: dir }, 'linux');
    // A real Chrome or Edge in /opt wins when the machine running the test has one.
    if (!fs.existsSync('/opt/google/chrome/chrome') && !fs.existsSync('/opt/microsoft/msedge/msedge')) assert.equal(found, bin);
    assert.equal(platform.findOnPath(['chromium', 'chromium-browser'], { PATH: dir }), bin);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('linux process lookup: ps -eww output, Chrome and Chromium, any case', () => {
  assert.deepEqual(platform.psArgs('linux'), ['-eww', '-o', 'pid=,args=']);
  assert.deepEqual(platform.psArgs('darwin'), ['-axww', '-o', 'pid=,command='], 'macOS unchanged');
  const dir = '/srv/chaff/profiles/beekeeper';
  const out = [
    ` 2001 /opt/google/chrome/chrome --user-data-dir=${dir} --no-first-run`,
    ` 2002 /opt/google/chrome/chrome --type=renderer --user-data-dir=${dir}`,
    ` 2003 /usr/lib/chromium/chromium --user-data-dir=${dir}`,
    ` 2004 /snap/chromium/1234/usr/lib/chromium-browser/chrome --user-data-dir=${dir}`,
    ` 2005 /usr/bin/vim ${dir}/notes`,
    ` 2006 /opt/google/chrome/chrome --user-data-dir=/srv/elsewhere`,
  ].join('\n');
  assert.deepEqual(platform.parsePs(out, dir), [2001, 2002, 2003, 2004]);
});

test('linux login item: an XDG autostart entry, quoted, written and removed', () => {
  assert.equal(platform.autostartPath({ env: {}, home: '/srv/u' }), '/srv/u/.config/autostart/chaff.desktop');
  assert.equal(platform.autostartPath({ env: { XDG_CONFIG_HOME: '/srv/cfg' }, home: '/srv/u' }), '/srv/cfg/autostart/chaff.desktop');
  const plain = platform.autostartEntry('/opt/Chaff/chaff');
  assert.match(plain, /^\[Desktop Entry\]\n/);
  assert.match(plain, /\nType=Application\n/);
  assert.match(plain, /\nExec=\/opt\/Chaff\/chaff --hidden\n/);
  assert.match(plain, /\nX-GNOME-Autostart-enabled=true\n/);
  assert.match(platform.autostartEntry('/srv/apps/Chaff 0.1.0.AppImage'), /\nExec="\/srv\/apps\/Chaff 0\.1\.0\.AppImage" --hidden\n/);
  assert.ok(platform.autostartEntry('/srv/a$b/100%/chaff').includes('Exec="/srv/a\\\\$b/100%%/chaff" --hidden'), '$ escaped (twice: Exec rule, then string value); % doubled');

  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'chaff-home-'));
  try {
    const file = platform.autostart(true, { exec: '/opt/Chaff/chaff', env: {}, home });
    assert.ok(fs.readFileSync(file, 'utf8').includes('Exec=/opt/Chaff/chaff --hidden'));
    assert.equal(platform.autostart(false, { exec: '/opt/Chaff/chaff', env: {}, home }), file);
    assert.ok(!fs.existsSync(file), 'removed when switched off');
    platform.autostart(false, { env: {}, home }); // removing twice is fine
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
  assert.equal(platform.startHidden(['chaff', '--hidden'], false, 'linux'), true);
  assert.equal(platform.startHidden(['chaff'], true, 'linux'), false, 'the macOS login flag means nothing on Linux');
});

test('linux tray: coloured 22 px icon; a GNOME desktop without a StatusNotifier host has no tray', () => {
  const t = platform.trayImage('working', 'linux');
  assert.deepEqual(t, { file: 'tray-working.png', template: false, size: 22 });
  assert.ok(fs.existsSync(path.join(ASSETS, t.file)));
  assert.deepEqual(platform.trayImage('working', 'win32'), { file: 'tray-working.png', template: false, size: 16 }, 'Windows unchanged');

  assert.equal(platform.parseNameHasOwner('method return time=1.2 sender=org.freedesktop.DBus -> destination=:1.9 serial=3 reply_serial=2\n   boolean true\n'), true);
  assert.equal(platform.parseNameHasOwner('   boolean false\n'), false);
  assert.equal(platform.parseNameHasOwner(''), null);

  const m = (o) => platform.trayMissing({ platform: 'linux', ...o });
  assert.equal(m({ created: true, watcher: false, desktop: 'ubuntu:GNOME' }), true, 'stock GNOME');
  assert.equal(m({ created: true, watcher: true, desktop: 'ubuntu:GNOME' }), false, 'GNOME with the AppIndicator extension');
  assert.equal(m({ created: true, watcher: false, desktop: 'XFCE' }), false, 'XFCE may show an old-style tray icon');
  assert.equal(m({ created: true, watcher: null, desktop: 'GNOME' }), false, 'unknown: assume it works');
  assert.equal(m({ created: false, watcher: true, desktop: 'KDE' }), true, 'creating it failed');
  assert.equal(platform.trayMissing({ platform: 'win32', created: true }), false);
});

test('linux idle: Wayland detection and "idle time always 0" means background mode is blind', () => {
  assert.equal(platform.isWayland({ XDG_SESSION_TYPE: 'wayland' }, 'linux'), true);
  assert.equal(platform.isWayland({ WAYLAND_DISPLAY: 'wayland-0' }, 'linux'), true);
  assert.equal(platform.isWayland({ XDG_SESSION_TYPE: 'x11', DISPLAY: ':0' }, 'linux'), false);
  assert.equal(platform.isWayland({ XDG_SESSION_TYPE: 'wayland' }, 'win32'), false);
  const zeros = Array(platform.IDLE_SAMPLES).fill(0);
  assert.equal(platform.idleBlind(zeros, true), true);
  assert.equal(platform.idleBlind(zeros.slice(1), true), false, 'not enough samples yet');
  assert.equal(platform.idleBlind([...zeros.slice(1), 140], true), false, 'idle time moved: it works');
  assert.equal(platform.idleBlind([300, ...zeros], true), true, 'only the last samples count');
  assert.equal(platform.idleBlind(zeros, false), false, 'X11 reports 0 while you work; never blind');
});

test('linux UI wording', () => {
  const l = platform.labels('linux');
  assert.equal(l.section, 'Linux');
  assert.match(l.startAtLogin, /log in/);
  assert.match(l.startAtLoginNote, /autostart/);
  assert.match(l.trayPlace, /system tray/);
  assert.match(l.browserAuto, /Chromium.*Firefox/);
  assert.equal(platform.labels('win32').section, 'Windows');
  assert.equal(platform.labels('darwin').section, 'Mac');
});
