'use strict';
// Launches the installed Microsoft Edge, Google Chrome or Firefox through Playwright with a
// persistent, dedicated profile folder. No stealth: Playwright's defaults are left alone
// (navigator.webdriver stays true, the real user agent is sent), so sites that refuse automation
// can say so. Chaff downloads no browser: Firefox is the installed one, driven over WebDriver BiDi.
const { execFile } = require('child_process');
const fs = require('fs');
const path = require('path');
const { dataDir } = require('../core/paths');
const { appendLine } = require('../core/store');
const platform = require('../core/platform');

/** The linked-account profile (real signed-in sessions) lives under <data>/linked. */
function isLinkedDir(dir) {
  const a = path.resolve(dir).toLowerCase();
  const b = path.resolve(dataDir('linked')).toLowerCase();
  return a === b || a.startsWith(b + path.sep);
}

/** Edge first on Windows, Chrome first on macOS and Linux, unless the setting names one. */
function channelOrder(pref, os = process.platform) { return platform.channelOrder(pref, os); }

const NOT_INSTALLED = /Executable doesn't exist|is not found|not installed|Chromium distribution|Firefox distribution|ENOENT/i;

/**
 * A persona's Firefox profile is a folder inside its Chromium profile folder: the two browsers
 * cannot share one, and deleting the persona's profile deletes both.
 */
const FIREFOX_SUBDIR = 'firefox';
function firefoxDir(userDataDir) { return path.join(userDataDir, FIREFOX_SUBDIR); }

/** The Firefox version the installed playwright-core is built against (its browsers.json), or null. */
function playwrightFirefoxVersion() {
  try {
    const file = path.join(path.dirname(require.resolve('playwright-core/package.json')), 'browsers.json');
    const fx = JSON.parse(fs.readFileSync(file, 'utf8')).browsers.find((b) => b.name === 'firefox');
    return fx && fx.browserVersion ? parseInt(fx.browserVersion, 10) || null : null;
  } catch { return null; }
}

// An installed Firefox older than Playwright's WebDriver BiDi code expects refuses a command.
const FIREFOX_TOO_OLD = /Protocol error \([\w.]+\): unknown command/;
function firefoxTooOldMessage() {
  const v = playwrightFirefoxVersion();
  return `The installed Firefox is too old for this version of Chaff${v ? ` (it needs Firefox ${v} or later)` : ''}.`;
}

// ---- Edge implicit sign-in ----

// Playwright 1.65's own --disable-features list, used when the installed playwright-core cannot be read.
const PW_DISABLED_FALLBACK = [
  'AvoidUnnecessaryBeforeUnloadCheckSync', 'DestroyProfileOnBrowserClose', 'HttpsUpgrades', 'HttpsFirstBalancedModeAutoEnable',
  'LensOverlay', 'MediaRouter', 'PaintHolding', 'ThirdPartyStoragePartitioning', 'AvoidCorsURLLoaderRestartOnRedirect',
  'TcpPortRandomizationWin', 'OptimizationHints', 'NetworkTimeServiceQuerying', 'AimEnabled', 'PreconnectToSearch',
  'msForceBrowserSignIn', 'msEdgeUpdateLaunchServicesPreferredVersion',
];

/**
 * The feature names in playwright-core's `disabledFeatures = [ ... ].filter(Boolean)` source, or
 * null when it is not a plain list of string literals (comments allowed).
 */
function parseDisabledFeatures(src) {
  const m = /\bdisabledFeatures\s*=\s*\[([\s\S]*?)\]\.filter\(Boolean\)/.exec(String(src || ''));
  if (!m) return null;
  const body = m[1].split('\n').map((l) => l.replace(/^\s*\/\/.*$/, '')).join('\n');
  if (body.replace(/"[A-Za-z0-9_]+"/g, '').replace(/[\s,]/g, '') !== '') return null;
  const list = [...body.matchAll(/"([A-Za-z0-9_]+)"/g)].map((x) => x[1]);
  return list.length ? list : null;
}

let pwDisabled = null;
/** The --disable-features list Playwright passes to Chromium, read from the installed playwright-core. */
function playwrightDisabledFeatures() {
  if (pwDisabled) return pwDisabled;
  pwDisabled = PW_DISABLED_FALLBACK;
  try {
    const file = path.join(path.dirname(require.resolve('playwright-core/package.json')), 'lib', 'coreBundle.js');
    pwDisabled = parseDisabledFeatures(fs.readFileSync(file, 'utf8')) || PW_DISABLED_FALLBACK;
  } catch { /* keep the fallback */ }
  return pwDisabled;
}

/**
 * Chromium keeps only the last --disable-features switch. Playwright's own one is dropped
 * (ignoreDefaultArgs) and a single switch carries Playwright's features, the caller's and
 * msImplicitSignin, so Edge never signs a profile in to the Windows account by itself.
 * @returns {{args:string[], ignoreDefaultArgs:string[]}}
 */
function chromiumFeatureArgs(callerArgs = []) {
  const pw = playwrightDisabledFeatures();
  const extra = [];
  const rest = [];
  for (const a of callerArgs) {
    const m = /^--disable-features=(.*)$/.exec(a);
    if (m) extra.push(...m[1].split(',').map((x) => x.trim()).filter(Boolean));
    else rest.push(a);
  }
  const all = [...new Set([...pw, ...extra, 'msImplicitSignin'])];
  return { args: [...rest, `--disable-features=${all.join(',')}`], ignoreDefaultArgs: [`--disable-features=${pw.join(',')}`] };
}

/**
 * Has Edge or Chrome signed this profile folder in to an account? Read from its Local State:
 * Edge's implicit sign-in record, or an account name on any profile. Nothing is read out.
 */
function browserSignedIn(dir) {
  let ls;
  try { ls = JSON.parse(fs.readFileSync(path.join(dir, 'Local State'), 'utf8')); } catch { return false; }
  if (!ls || typeof ls !== 'object') return false;
  const nonEmpty = (v) => (Array.isArray(v) ? v.length > 0 : !!v && typeof v === 'object' && Object.keys(v).length > 0);
  if (nonEmpty(ls.profiles && ls.profiles.edge_implicitly_signed_in) || nonEmpty(ls['profiles.edge_implicitly_signed_in'])) return true;
  const cache = ls.profile && ls.profile.info_cache;
  if (cache && typeof cache === 'object') {
    for (const p of Object.values(cache)) if (p && typeof p.user_name === 'string' && p.user_name.trim()) return true;
  }
  return false;
}

/** Delete a Chromium profile's contents (the persona's Firefox profile is kept). */
function resetChromiumProfile(dir) {
  for (const name of fs.readdirSync(dir)) {
    if (name === FIREFOX_SUBDIR) continue;
    fs.rmSync(path.join(dir, name), { recursive: true, force: true, maxRetries: 5 });
  }
}

/**
 * A persona profile that a browser signed in to an account is started fresh. Only the folder's
 * name (the persona id) is logged, never the account. The linked profile is never touched here.
 */
function startFreshIfSignedIn(userDataDir, log) {
  if (!browserSignedIn(userDataDir)) return false;
  resetChromiumProfile(userDataDir);
  const line = `Profile "${path.basename(userDataDir)}" had been signed in to a browser account: it was deleted and started fresh.`;
  appendLine('engine/engine.log', line);
  if (typeof log === 'function') log(line);
  return true;
}

/**
 * Firefox launch options. Chromium switches (`args`) have no Firefox meaning and are not passed;
 * a caller that needs Firefox settings gives `firefoxPrefs` instead. Firefox has no
 * --window-size outside headless mode, so a visible Firefox window opens at Firefox's own size.
 * Blocking service workers (the linked profile and the network log) is Chromium-only and never
 * reaches here; the pref below is the Firefox equivalent should a caller ask for it.
 */
function firefoxLaunchOptions(base, opts, size) {
  const prefs = { ...(opts.firefoxPrefs || {}) };
  if (base.serviceWorkers === 'block') prefs['dom.serviceWorkers.enabled'] = false;
  return {
    headless: base.headless, acceptDownloads: false, timeout: base.timeout,
    viewport: base.headless ? size : null, firefoxUserPrefs: prefs,
  };
}

/**
 * @param {string} userDataDir
 * A normal desktop window size is used; nothing about the device is altered.
 * @param {{headless?:boolean, browser?:string, args?:string[], firefoxPrefs?:object, netLog?:string, linked?:boolean, log?:(line:string)=>void}} opts
 *   browser: the browser setting ('auto', 'msedge', 'chrome', 'firefox'), or a context's
 *     chaffChannel to follow it ('chromium' on Linux).
 *   args: Chromium switches (Edge, Chrome, Chromium only). firefoxPrefs: Firefox only.
 *   netLog: validation only. A file path for Chromium's own network log (an independent capture,
 *     default capture mode, which leaves out cookies and credentials). The caller reads it once and
 *     deletes it. Refused for the linked profile, which is never captured. Chromium only.
 *   linked: the linked-account profile. Must be set exactly when the folder is that profile:
 *     service workers are blocked (so every request passes the network guard) and audio is muted.
 *     Always Edge or Chrome.
 */
async function launchPersistent(userDataDir, opts = {}) {
  // Required lazily so the UI can load even if playwright-core is broken.
  const { chromium, firefox } = require('playwright-core'); // eslint-disable-line global-require
  const linkedDir = isLinkedDir(userDataDir);
  if (linkedDir && (opts.netLog || opts.recordHar)) throw new Error('The linked-account profile is never captured.');
  if (linkedDir !== !!opts.linked) throw new Error(linkedDir ? 'The linked-account profile opens only through the linked-session guard.' : 'Not the linked-account profile.');
  if (opts.recordHar) throw new Error('HAR recording is not used; pass netLog for a validation capture.');
  fs.mkdirSync(userDataDir, { recursive: true });
  // The linked profile is only flagged (linked status), never reset.
  if (!linkedDir) startFreshIfSignedIn(userDataDir, opts.log);
  const chromiumOnly = linkedDir || !!opts.netLog;
  const headless = !!opts.headless;
  const [w, h] = [1366, 768];
  const args = [...(opts.args || [])];
  const launchOpts = { headless, acceptDownloads: false, timeout: 60000 };
  if (linkedDir) { launchOpts.serviceWorkers = 'block'; args.push('--mute-audio'); }
  if (opts.netLog) {
    args.push(`--log-net-log=${opts.netLog}`, '--net-log-capture-mode=Default');
    // With service workers blocked, the app's request listener and the network log see the same requests.
    launchOpts.serviceWorkers = 'block';
  }
  if (headless) launchOpts.viewport = { width: w, height: h };
  else { launchOpts.viewport = null; args.push(`--window-size=${w},${h + 90}`); }
  const features = chromiumFeatureArgs(args);
  let last;
  // Installed browsers in the setting's order (see platform.launchTargets).
  for (const target of platform.launchTargets(opts.browser, { chromiumOnly })) {
    const how = target.executablePath ? { executablePath: target.executablePath } : {};
    try {
      let ctx;
      if (target.engine === 'firefox') {
        const dir = firefoxDir(userDataDir);
        fs.mkdirSync(dir, { recursive: true });
        ctx = await firefox.launchPersistentContext(dir, { ...firefoxLaunchOptions(launchOpts, opts, { width: w, height: h }), channel: target.channel, ...how });
        ctx.chaffChannel = 'firefox';
      } else {
        const chan = target.executablePath ? {} : { channel: target.channel };
        ctx = await chromium.launchPersistentContext(userDataDir, { ...launchOpts, args: features.args, ignoreDefaultArgs: features.ignoreDefaultArgs, ...chan, ...how });
        ctx.chaffChannel = target.channel;
      }
      ctx.chaffEngine = target.engine;
      ctx.chaffDir = userDataDir;
      if (typeof opts.onClosed === 'function') ctx.chaffOnClosed = opts.onClosed; // validation diagnostics
      return ctx;
    } catch (e) {
      last = e;
      if (target.engine === 'firefox' && FIREFOX_TOO_OLD.test(e.message || '')) {
        // Fall through to Edge or Chrome, saying why.
        last = new Error(firefoxTooOldMessage());
        appendLine('engine/engine.log', last.message);
        if (typeof opts.log === 'function') opts.log(`${last.message} Using Edge or Chrome instead.`);
        continue;
      }
      if (!NOT_INSTALLED.test(e.message || '')) throw e;
    }
  }
  throw new Error(`${platform.noBrowserMessage(process.platform, { chromiumOnly })} (${String(last && last.message).split('\n')[0]})`);
}

/** Runs a PowerShell snippet; the fragment is passed via an env var, never interpolated. */
function psWithEnv(script, env) {
  return new Promise((resolve) => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script],
      { env: { ...process.env, ...env }, windowsHide: true, timeout: 30000, maxBuffer: 8 * 1024 * 1024 },
      (err, stdout) => resolve(err ? '' : String(stdout)));
  });
}

/** Runs `ps` (macOS and Linux) and returns its output, or '' on error. */
function psList() {
  return new Promise((resolve) => {
    execFile('ps', platform.psArgs(), { timeout: 30000, maxBuffer: 16 * 1024 * 1024 },
      (err, stdout) => resolve(err ? '' : String(stdout)));
  });
}

/**
 * Process ids of Edge / Chrome / Firefox processes whose command line contains `fragment` (read-only).
 * Windows: a CIM query for msedge.exe / chrome.exe / firefox.exe. macOS and Linux: `ps`.
 */
async function pidsByCommandLine(fragment) {
  if (!fragment) return [];
  if (process.platform !== 'win32') return platform.parsePs(await psList(), fragment);
  const out = await psWithEnv(
    "$f=$env:CHAFF_FRAGMENT; Get-CimInstance Win32_Process -Filter \"Name='msedge.exe' OR Name='chrome.exe' OR Name='firefox.exe'\" | Where-Object { $_.CommandLine -and $_.CommandLine.Contains($f) } | ForEach-Object { $_.ProcessId }",
    { CHAFF_FRAGMENT: fragment },
  );
  return out.split(/\r?\n/).map((x) => Number(x.trim())).filter((n) => Number.isInteger(n) && n > 0);
}

/** Force-kill the browser processes that use one profile folder (process.kill on every platform). */
async function killByCommandLine(fragment) {
  for (const pid of await pidsByCommandLine(fragment)) {
    try { process.kill(pid, 'SIGKILL'); } catch { /* already gone */ }
  }
}

/** Close a context, force-killing its processes if it hangs. */
async function closeContext(ctx, timeoutMs = 20000) {
  if (!ctx) return;
  let timer;
  const t0 = Date.now();
  let error = null;
  const timedOut = await Promise.race([
    ctx.close().then(() => false, (e) => { error = String(e && e.message ? e.message : e).split('\n')[0]; return false; }),
    new Promise((r) => { timer = setTimeout(() => r(true), timeoutMs); }),
  ]);
  clearTimeout(timer);
  if (timedOut) await killByCommandLine(ctx.chaffDir);
  if (typeof ctx.chaffOnClosed === 'function') ctx.chaffOnClosed({ ms: Date.now() - t0, timedOut, error });
}

module.exports = {
  launchPersistent, closeContext, killByCommandLine, pidsByCommandLine, channelOrder, isLinkedDir,
  firefoxDir, FIREFOX_SUBDIR, FIREFOX_TOO_OLD, playwrightFirefoxVersion, parseDisabledFeatures, playwrightDisabledFeatures, chromiumFeatureArgs, browserSignedIn, startFreshIfSignedIn, PW_DISABLED_FALLBACK,
};
