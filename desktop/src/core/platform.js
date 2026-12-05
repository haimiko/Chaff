'use strict';
// What differs between Windows and macOS, in one place. Every function takes the platform name
// ('win32', 'darwin', ...) as a parameter that defaults to process.platform, so the branches can
// be unit-tested on any machine.
const path = require('path');

/** Browser channel order for the browser setting: Edge first on Windows, Chrome first on macOS. */
function channelOrder(pref, platform = process.platform) {
  if (pref === 'chrome') return ['chrome', 'msedge'];
  if (pref === 'msedge') return ['msedge', 'chrome'];
  return platform === 'darwin' ? ['chrome', 'msedge'] : ['msedge', 'chrome'];
}

const MAC_APPS = { chrome: 'Google Chrome.app', msedge: 'Microsoft Edge.app' };
const MAC_BINS = { chrome: 'Google Chrome', msedge: 'Microsoft Edge' };

/**
 * Where the installed browsers would be, in the order the setting asks for. On macOS `app` is the
 * .app bundle (what `open -a` takes) and `exe` the binary inside it.
 * @returns {{channel:string, exe:string, app?:string}[]}
 */
function browserCandidates(choice = 'auto', { platform = process.platform, env = process.env, home = require('os').homedir() } = {}) {
  const order = channelOrder(choice, platform);
  if (platform === 'darwin') {
    const roots = ['/Applications', path.posix.join(home, 'Applications')];
    return order.flatMap((c) => roots.map((r) => {
      const app = path.posix.join(r, MAC_APPS[c]);
      return { channel: c, app, exe: path.posix.join(app, 'Contents', 'MacOS', MAC_BINS[c]) };
    }));
  }
  const roots = [env['ProgramFiles(x86)'], env.ProgramFiles, env.LOCALAPPDATA].filter(Boolean);
  const where = { msedge: ['Microsoft', 'Edge', 'Application', 'msedge.exe'], chrome: ['Google', 'Chrome', 'Application', 'chrome.exe'] };
  return order.flatMap((c) => roots.map((r) => ({ channel: c, exe: path.win32.join(r, ...where[c]) })));
}

/**
 * How to open the linked profile in the normal browser, with no automation attached. On macOS a
 * new instance of the app is started through `open` (-n new instance, -W wait until it quits), so
 * the profile window does not join a browser that is already running.
 * @returns {{cmd:string, args:string[]}}
 */
function windowCommand(candidate, dir, url, platform = process.platform) {
  const args = [`--user-data-dir=${dir}`, url];
  if (platform === 'darwin') return { cmd: 'open', args: ['-n', '-W', '-a', candidate.app, '--args', ...args] };
  return { cmd: candidate.exe, args };
}

/** Chromium's profile lock: a file held open on Windows, a symlink to "<host>-<pid>" elsewhere. */
function lockName(platform = process.platform) { return platform === 'win32' ? 'lockfile' : 'SingletonLock'; }

/** The process id in a SingletonLock link target ("<hostname>-<pid>"), or 0. */
function lockPid(target) {
  const m = /-(\d+)$/.exec(String(target || ''));
  return m ? Number(m[1]) : 0;
}

const BROWSER_PROCESS = /(Google Chrome|Microsoft Edge|Chromium|chrome-headless-shell|chrome|msedge)/;
/**
 * Process ids from `ps -axww -o pid=,command=` output whose command is a Chrome or Edge process
 * with `fragment` (a profile folder) on its command line.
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

/** Login item settings: Windows passes --hidden; macOS opens the app hidden itself. */
function loginItem(openAtLogin, { platform = process.platform, portable } = {}) {
  if (platform === 'darwin') return { openAtLogin: !!openAtLogin, openAsHidden: true };
  return { openAtLogin: !!openAtLogin, args: ['--hidden'], ...(portable ? { path: portable } : {}) };
}

/** Start without showing the window: --hidden, or (macOS) opened as a login item. */
function startHidden(argv, wasOpenedAtLogin, platform = process.platform) {
  if (argv.includes('--hidden')) return true;
  return platform === 'darwin' && !!wasOpenedAtLogin;
}

/**
 * The tray image for a state. Windows: a coloured 16 px icon. macOS: a template image (black and
 * alpha only, which the menu bar tints for light and dark), one shape per state.
 */
function trayImage(state, platform = process.platform) {
  if (platform === 'darwin') {
    const name = state === 'idle' ? '' : state[0].toUpperCase() + state.slice(1);
    return { file: `tray${name}Template.png`, template: true, size: 0 };
  }
  return { file: `tray-${state}.png`, template: false, size: 16 };
}

/** Words that name the operating system in the UI. */
function labels(platform = process.platform) {
  if (platform === 'darwin') {
    return {
      startAtLogin: 'Open Chaff when I log in to this Mac',
      startAtLoginNote: 'Starts quietly in the menu bar.',
      trayPlace: 'the menu bar',
      browserAuto: 'Google Chrome (Edge if Chrome is missing)',
    };
  }
  return {
    startAtLogin: 'Start Chaff when I sign in to Windows',
    startAtLoginNote: 'Starts quietly in the notification area.',
    trayPlace: 'the notification area',
    browserAuto: 'Microsoft Edge (Chrome if Edge is missing)',
  };
}

module.exports = { channelOrder, browserCandidates, windowCommand, lockName, lockPid, parsePs, loginItem, startHidden, trayImage, labels };
