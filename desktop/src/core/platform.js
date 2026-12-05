'use strict';
// What differs between Windows, macOS and Linux, in one place. Every function takes the platform
// name ('win32', 'darwin', 'linux') as a parameter that defaults to process.platform, so the
// branches can be unit-tested on any machine.
const fs = require('fs');
const os = require('os');
const path = require('path');

/**
 * Browser channel order for the browser setting: Edge first on Windows, Chrome first on macOS and
 * Linux. On Linux Chromium from the PATH comes last (see launchTargets). Firefox is not a channel
 * here: launchTargets adds it (after Edge and Chrome, or first when the setting asks for it); the
 * linked profile, the network log and the sign-in window use Edge or Chrome only.
 */
function channelOrder(pref, platform = process.platform) {
  if (pref === 'chrome') return ['chrome', 'msedge'];
  if (pref === 'msedge') return ['msedge', 'chrome'];
  return platform === 'win32' ? ['msedge', 'chrome'] : ['chrome', 'msedge'];
}

/** Is `file` an existing executable file? */
function isExecutable(file) {
  try {
    if (!fs.statSync(file).isFile()) return false;
    fs.accessSync(file, fs.constants.X_OK);
    return true;
  } catch { return false; }
}

/** The first of `names` found as an executable in the PATH (Linux and macOS), or null. */
function findOnPath(names, env = process.env, exists = isExecutable) {
  const dirs = String(env.PATH || '').split(':').filter(Boolean);
  for (const n of names) for (const d of dirs) { const f = path.posix.join(d, n); if (exists(f)) return f; }
  return null;
}

const CHROMIUM_NAMES = ['chromium', 'chromium-browser'];
const FIREFOX_NAMES = ['firefox', 'firefox-esr'];

/**
 * The installed Firefox, driven over WebDriver BiDi (Playwright's 'moz-firefox' channel; Chaff
 * never downloads a browser). Windows and macOS: Playwright finds it in the usual install folders.
 * Linux: Playwright only looks in /snap/bin, so the one on the PATH is handed over by its path.
 */
function firefoxTarget({ platform = process.platform, env = process.env, exists = isExecutable } = {}) {
  const t = { channel: 'moz-firefox', engine: 'firefox' };
  if (platform !== 'linux') return t;
  const exe = findOnPath(FIREFOX_NAMES, env, exists);
  return exe ? { ...t, executablePath: exe } : t;
}

/**
 * What to hand Playwright, in order: installed Chromium channels, then (Linux only) Chromium from
 * the PATH by its path, then Firefox. `pref` 'chromium' (a scan's fresh profile following an aged
 * one) puts Chromium first; 'firefox' puts Firefox first. `chromiumOnly` (the linked profile, the
 * network-log capture) leaves Firefox out.
 * @returns {{channel:string, engine:'chromium'|'firefox', executablePath?:string}[]}
 */
function launchTargets(pref, { platform = process.platform, env = process.env, exists = isExecutable, chromiumOnly = false } = {}) {
  let targets = channelOrder(pref, platform).map((channel) => ({ channel, engine: 'chromium' }));
  if (platform === 'linux') {
    const chromium = findOnPath(CHROMIUM_NAMES, env, exists);
    if (chromium) {
      const c = { channel: 'chromium', engine: 'chromium', executablePath: chromium };
      targets = pref === 'chromium' ? [c, ...targets] : [...targets, c];
    }
  }
  if (chromiumOnly) return targets;
  const fx = firefoxTarget({ platform, env, exists });
  return pref === 'firefox' ? [fx, ...targets] : [...targets, fx];
}

/** The error when no browser could be started. */
function noBrowserMessage(platform = process.platform, { chromiumOnly = false } = {}) {
  if (chromiumOnly) {
    if (platform === 'linux') return 'Could not start Google Chrome, Chromium or Microsoft Edge (Firefox cannot be used for this): install one of them.';
    return 'Could not start Microsoft Edge or Google Chrome (Firefox cannot be used for this): install one of them.';
  }
  if (platform === 'linux') return 'Could not start a browser: install Google Chrome, Chromium or Firefox (Microsoft Edge works too).';
  return 'Could not start Microsoft Edge, Google Chrome or Firefox: install one of them.';
}

const MAC_APPS = { chrome: 'Google Chrome.app', msedge: 'Microsoft Edge.app' };
const MAC_BINS = { chrome: 'Google Chrome', msedge: 'Microsoft Edge' };
const LINUX_FIXED = { chrome: ['/opt/google/chrome/chrome'], msedge: ['/opt/microsoft/msedge/msedge'], chromium: [] };
const LINUX_NAMES = { chrome: ['google-chrome-stable', 'google-chrome'], msedge: ['microsoft-edge-stable', 'microsoft-edge'], chromium: CHROMIUM_NAMES };

/**
 * Where the installed browsers would be, in the order the setting asks for. On macOS `app` is the
 * .app bundle (what `open -a` takes) and `exe` the binary inside it. On Linux the usual install
 * folders, then the PATH; Chromium last.
 * @returns {{channel:string, exe:string, app?:string}[]}
 */
function browserCandidates(choice = 'auto', { platform = process.platform, env = process.env, home = os.homedir() } = {}) {
  const order = channelOrder(choice, platform);
  if (platform === 'darwin') {
    const roots = ['/Applications', path.posix.join(home, 'Applications')];
    return order.flatMap((c) => roots.map((r) => {
      const app = path.posix.join(r, MAC_APPS[c]);
      return { channel: c, app, exe: path.posix.join(app, 'Contents', 'MacOS', MAC_BINS[c]) };
    }));
  }
  if (platform === 'linux') {
    const dirs = String(env.PATH || '').split(':').filter(Boolean);
    const all = choice === 'chromium' ? ['chromium', ...order] : [...order, 'chromium'];
    return all.flatMap((c) => [
      ...LINUX_FIXED[c].map((exe) => ({ channel: c, exe })),
      ...LINUX_NAMES[c].flatMap((n) => dirs.map((d) => ({ channel: c, exe: path.posix.join(d, n) }))),
    ]);
  }
  const roots = [env['ProgramFiles(x86)'], env.ProgramFiles, env.LOCALAPPDATA].filter(Boolean);
  const where = { msedge: ['Microsoft', 'Edge', 'Application', 'msedge.exe'], chrome: ['Google', 'Chrome', 'Application', 'chrome.exe'] };
  return order.flatMap((c) => roots.map((r) => ({ channel: c, exe: path.win32.join(r, ...where[c]) })));
}

/**
 * How to open the linked profile in the normal browser, with no automation attached. On macOS a
 * new instance of the app is started through `open` (-n new instance, -W wait until it quits), so
 * the profile window does not join a browser that is already running. Windows and Linux run the
 * browser binary with only the profile folder and the page.
 * @returns {{cmd:string, args:string[]}}
 */
function windowCommand(candidate, dir, url, platform = process.platform) {
  const args = [`--user-data-dir=${dir}`, EDGE_NO_IMPLICIT_SIGNIN, url];
  if (platform === 'darwin') return { cmd: 'open', args: ['-n', '-W', '-a', candidate.app, '--args', ...args] };
  return { cmd: candidate.exe, args };
}

/**
 * Edge signs a new profile in to the Microsoft account Windows is signed in with ("implicit
 * sign-in"). Every Edge launch turns that off; Chrome ignores the unknown feature name.
 */
const EDGE_NO_IMPLICIT_SIGNIN = '--disable-features=msImplicitSignin';

/** Chromium's profile lock: a file held open on Windows, a symlink to "<host>-<pid>" elsewhere. */
function lockName(platform = process.platform) { return platform === 'win32' ? 'lockfile' : 'SingletonLock'; }

/** The process id in a SingletonLock link target ("<hostname>-<pid>"), or 0. */
function lockPid(target) {
  const m = /-(\d+)$/.exec(String(target || ''));
  return m ? Number(m[1]) : 0;
}

/** `ps` arguments that list every process with its full command line. */
function psArgs(platform = process.platform) {
  return platform === 'darwin' ? ['-axww', '-o', 'pid=,command='] : ['-eww', '-o', 'pid=,args='];
}

const BROWSER_PROCESS = /(Google Chrome|Microsoft Edge|chromium|chrome-headless-shell|chrome|msedge|firefox)/i;
/**
 * Process ids from `ps` output (psArgs) whose command is a Chrome, Edge, Chromium or Firefox process with
 * `fragment` (a profile folder) on its command line.
 */
function parsePs(output, fragment) {
  if (!fragment) return [];
  const pids = [];
  for (const line of String(output || '').split('\n')) {
    const m = /^\s*(\d+)\s+(.*)$/.exec(line);
    if (!m) continue;
    const cmd = m[2];
    if (cmd.includes(fragment) && BROWSER_PROCESS.test(cmd)) pids.push(Number(m[1]));
  }
  return pids;
}

/** Login item settings: Windows passes --hidden; macOS opens the app hidden itself. (Linux: see autostart.) */
function loginItem(openAtLogin, { platform = process.platform, portable } = {}) {
  if (platform === 'darwin') return { openAtLogin: !!openAtLogin, openAsHidden: true };
  return { openAtLogin: !!openAtLogin, args: ['--hidden'], ...(portable ? { path: portable } : {}) };
}

/** One Exec= argument, quoted by the Desktop Entry rules when it needs it. */
function execArg(a) {
  const s = String(a).replace(/%/g, '%%');
  const quoted = /[\s"'\\<>~|&;$*?#()`]/.test(s) ? `"${s.replace(/(["`$\\])/g, '\\$1')}"` : s;
  return quoted.replace(/\\/g, '\\\\'); // string-value escaping of the .desktop file itself
}

/** The XDG autostart entry that starts Chaff hidden at login. */
function autostartEntry(exec) {
  return [
    '[Desktop Entry]',
    'Type=Application',
    'Name=Chaff',
    'Comment=Browsing noise in the background',
    `Exec=${[exec, '--hidden'].map(execArg).join(' ')}`,
    'Icon=chaff',
    'Terminal=false',
    'X-GNOME-Autostart-enabled=true',
    '',
  ].join('\n');
}

/** Where the autostart entry lives: $XDG_CONFIG_HOME/autostart (default ~/.config/autostart). */
function autostartPath({ env = process.env, home = os.homedir() } = {}) {
  return path.posix.join(env.XDG_CONFIG_HOME || path.posix.join(home, '.config'), 'autostart', 'chaff.desktop');
}

/**
 * Linux login item (Electron's setLoginItemSettings does nothing there): write or remove the XDG
 * autostart entry. `exec` is the AppImage file (APPIMAGE) or the installed binary.
 * @returns {string} the entry's path
 */
function autostart(enabled, { exec, env = process.env, home = os.homedir() } = {}) {
  const file = autostartPath({ env, home });
  if (enabled) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, autostartEntry(exec));
  } else {
    fs.rmSync(file, { force: true });
  }
  return file;
}

/** Start without showing the window: --hidden, or (macOS) opened as a login item. */
function startHidden(argv, wasOpenedAtLogin, platform = process.platform) {
  if (argv.includes('--hidden')) return true;
  return platform === 'darwin' && !!wasOpenedAtLogin;
}

/**
 * The tray image for a state. Windows: a coloured 16 px icon. macOS: a template image (black and
 * alpha only, which the menu bar tints for light and dark), one shape per state. Linux: the
 * coloured icon at the 22 px most panels use.
 */
function trayImage(state, platform = process.platform) {
  if (platform === 'darwin') {
    const name = state === 'idle' ? '' : state[0].toUpperCase() + state.slice(1);
    return { file: `tray${name}Template.png`, template: true, size: 0 };
  }
  return { file: `tray-${state}.png`, template: false, size: platform === 'linux' ? 22 : 16 };
}

/** dbus-send --print-reply output of NameHasOwner: true, false, or null when unreadable. */
function parseNameHasOwner(out) {
  const m = /boolean\s+(true|false)/.exec(String(out || ''));
  return m ? m[1] === 'true' : null;
}

/**
 * Linux: is the tray icon going to be invisible? Yes when creating it failed, or when no
 * StatusNotifier host is registered on a GNOME desktop (stock GNOME shows tray icons only with
 * the AppIndicator extension). Other desktops without a StatusNotifier host may still show an
 * old-style tray icon, so they are given the benefit of the doubt.
 */
function trayMissing({ platform = process.platform, created, watcher, desktop = '' }) {
  if (platform !== 'linux') return !created;
  if (!created) return true;
  return watcher === false && /gnome/i.test(String(desktop));
}

/** A Wayland session (where the system idle time may not be visible to apps). */
function isWayland(env = process.env, platform = process.platform) {
  return platform === 'linux' && (String(env.XDG_SESSION_TYPE || '').toLowerCase() === 'wayland' || !!env.WAYLAND_DISPLAY);
}

const IDLE_SAMPLES = 10;
/**
 * Background mode cannot see idle time: on Wayland the idle time stayed 0 for IDLE_SAMPLES
 * samples taken a minute or more apart.
 */
function idleBlind(samples, wayland) {
  return !!wayland && samples.length >= IDLE_SAMPLES && samples.slice(-IDLE_SAMPLES).every((s) => !s);
}

/** Words that name the operating system in the UI. */
function labels(platform = process.platform) {
  if (platform === 'darwin') {
    return {
      section: 'Mac',
      startAtLogin: 'Open Chaff when I log in to this Mac',
      startAtLoginNote: 'Starts quietly in the menu bar.',
      trayPlace: 'the menu bar',
      browserAuto: 'Google Chrome (then Edge, then Firefox)',
    };
  }
  if (platform === 'linux') {
    return {
      section: 'Linux',
      startAtLogin: 'Start Chaff when I log in',
      startAtLoginNote: 'Adds an entry to ~/.config/autostart; Chaff starts quietly in the system tray.',
      trayPlace: 'the system tray',
      browserAuto: 'Google Chrome (then Edge, Chromium, Firefox)',
    };
  }
  return {
    section: 'Windows',
    startAtLogin: 'Start Chaff when I sign in to Windows',
    startAtLoginNote: 'Starts quietly in the notification area.',
    trayPlace: 'the notification area',
    browserAuto: 'Microsoft Edge (then Chrome, then Firefox)',
  };
}

module.exports = {
  channelOrder, findOnPath, firefoxTarget, launchTargets, noBrowserMessage, EDGE_NO_IMPLICIT_SIGNIN, browserCandidates, windowCommand, lockName, lockPid, psArgs, parsePs,
  loginItem, autostartEntry, autostartPath, autostart, startHidden, trayImage, parseNameHasOwner, trayMissing, isWayland, idleBlind, IDLE_SAMPLES, labels,
};
