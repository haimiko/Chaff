'use strict';
// Launches the installed Microsoft Edge (or Google Chrome) through Playwright with a persistent,
// dedicated profile folder. No stealth: Playwright's defaults are left alone (navigator.webdriver
// stays true, the real user agent is sent), so sites that refuse automation can say so.
const { execFile } = require('child_process');
const fs = require('fs');
const path = require('path');
const { dataDir } = require('../core/paths');
const platform = require('../core/platform');

/** The linked-account profile (real signed-in sessions) lives under <data>/linked. */
function isLinkedDir(dir) {
  const a = path.resolve(dir).toLowerCase();
  const b = path.resolve(dataDir('linked')).toLowerCase();
  return a === b || a.startsWith(b + path.sep);
}

/** Edge first on Windows, Chrome first on macOS and Linux, unless the setting names one. */
function channelOrder(pref, os = process.platform) { return platform.channelOrder(pref, os); }

const NOT_INSTALLED = /Executable doesn't exist|is not found|not installed|Chromium distribution|ENOENT/i;

/**
 * @param {string} userDataDir
 * A normal desktop window size is used; nothing about the device is altered.
 * @param {{headless?:boolean, browser?:string, args?:string[], netLog?:string, linked?:boolean}} opts
 *   netLog: validation only. A file path for Chromium's own network log (an independent capture,
 *     default capture mode, which leaves out cookies and credentials). The caller reads it once and
 *     deletes it. Refused for the linked profile, which is never captured.
 *   linked: the linked-account profile. Must be set exactly when the folder is that profile:
 *     service workers are blocked (so every request passes the network guard) and audio is muted.
 */
async function launchPersistent(userDataDir, opts = {}) {
  // Required lazily so the UI can load even if playwright-core is broken.
  const { chromium } = require('playwright-core'); // eslint-disable-line global-require
  const linkedDir = isLinkedDir(userDataDir);
  if (linkedDir && (opts.netLog || opts.recordHar)) throw new Error('The linked-account profile is never captured.');
  if (linkedDir !== !!opts.linked) throw new Error(linkedDir ? 'The linked-account profile opens only through the linked-session guard.' : 'Not the linked-account profile.');
  fs.mkdirSync(userDataDir, { recursive: true });
  const headless = !!opts.headless;
  const [w, h] = [1366, 768];
  const args = [...(opts.args || [])];
  const launchOpts = { headless, acceptDownloads: false, timeout: 60000, args };
  if (opts.recordHar) throw new Error('HAR recording is not used; pass netLog for a validation capture.');
  if (linkedDir) { launchOpts.serviceWorkers = 'block'; args.push('--mute-audio'); }
  if (opts.netLog) {
    args.push(`--log-net-log=${opts.netLog}`, '--net-log-capture-mode=Default');
    // With service workers blocked, the app's request listener and the network log see the same requests.
    launchOpts.serviceWorkers = 'block';
  }
  if (headless) launchOpts.viewport = { width: w, height: h };
  else { launchOpts.viewport = null; args.push(`--window-size=${w},${h + 90}`); }
  let last;
  // Installed channels in the setting's order; on Linux then Chromium from the PATH, by its path.
  for (const target of platform.launchTargets(opts.browser)) {
    const { channel } = target;
    const how = target.executablePath ? { executablePath: target.executablePath } : { channel };
    try {
      const ctx = await chromium.launchPersistentContext(userDataDir, { ...launchOpts, ...how });
      ctx.chaffChannel = channel;
      ctx.chaffDir = userDataDir;
      if (typeof opts.onClosed === 'function') ctx.chaffOnClosed = opts.onClosed; // validation diagnostics
      return ctx;
    } catch (e) {
      last = e;
      if (!NOT_INSTALLED.test(e.message || '')) throw e;
    }
  }
  throw new Error(`${platform.noBrowserMessage()} (${String(last && last.message).split('\n')[0]})`);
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
 * Process ids of Edge / Chrome processes whose command line contains `fragment` (read-only).
 * Windows: a CIM query for msedge.exe / chrome.exe. macOS: `ps`.
 */
async function pidsByCommandLine(fragment) {
  if (!fragment) return [];
  if (process.platform !== 'win32') return platform.parsePs(await psList(), fragment);
  const out = await psWithEnv(
    "$f=$env:CHAFF_FRAGMENT; Get-CimInstance Win32_Process -Filter \"Name='msedge.exe' OR Name='chrome.exe'\" | Where-Object { $_.CommandLine -and $_.CommandLine.Contains($f) } | ForEach-Object { $_.ProcessId }",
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

module.exports = { launchPersistent, closeContext, killByCommandLine, pidsByCommandLine, channelOrder, isLinkedDir };
