'use strict';
// Launches the installed Microsoft Edge (or Google Chrome) through Playwright with a persistent,
// dedicated profile folder. No stealth: Playwright's defaults are left alone (navigator.webdriver
// stays true, the real user agent is sent), so sites that refuse automation can say so.
const { execFile } = require('child_process');
const fs = require('fs');

function channelOrder(pref) {
  if (pref === 'chrome') return ['chrome', 'msedge'];
  return ['msedge', 'chrome'];
}

const NOT_INSTALLED = /Executable doesn't exist|is not found|not installed|Chromium distribution|ENOENT/i;

/**
 * @param {string} userDataDir
 * A normal desktop window size is used; nothing about the device is altered.
 * @param {{headless?:boolean, browser?:string, args?:string[], recordHar?:object}} opts
 *   recordHar: validation only (an independent capture, written to a temporary file and deleted)
 */
async function launchPersistent(userDataDir, opts = {}) {
  // Required lazily so the UI can load even if playwright-core is broken.
  const { chromium } = require('playwright-core'); // eslint-disable-line global-require
  fs.mkdirSync(userDataDir, { recursive: true });
  const headless = !!opts.headless;
  const [w, h] = [1366, 768];
  const args = [...(opts.args || [])];
  const launchOpts = { headless, acceptDownloads: false, timeout: 60000, args };
  if (opts.recordHar) launchOpts.recordHar = opts.recordHar;
  if (headless) launchOpts.viewport = { width: w, height: h };
  else { launchOpts.viewport = null; args.push(`--window-size=${w},${h + 90}`); }
  let last;
  for (const channel of channelOrder(opts.browser)) {
    try {
      const ctx = await chromium.launchPersistentContext(userDataDir, { ...launchOpts, channel });
      ctx.chaffChannel = channel;
      ctx.chaffDir = userDataDir;
      // Writing a HAR happens on close and can take a while on a busy session.
      if (opts.recordHar) ctx.chaffCloseTimeout = 180000;
      return ctx;
    } catch (e) {
      last = e;
      if (!NOT_INSTALLED.test(e.message || '')) throw e;
    }
  }
  throw new Error(`Could not start Microsoft Edge or Google Chrome: install one of them. (${String(last && last.message).split('\n')[0]})`);
}

/** Runs a PowerShell snippet; the fragment is passed via an env var, never interpolated. */
function psWithEnv(script, env) {
  return new Promise((resolve) => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script],
      { env: { ...process.env, ...env }, windowsHide: true, timeout: 30000, maxBuffer: 8 * 1024 * 1024 },
      (err, stdout) => resolve(err ? '' : String(stdout)));
  });
}

/** Process ids of msedge.exe / chrome.exe whose command line contains `fragment` (read-only CIM query). */
async function pidsByCommandLine(fragment) {
  if (process.platform !== 'win32' || !fragment) return [];
  const out = await psWithEnv(
    "$f=$env:CHAFF_FRAGMENT; Get-CimInstance Win32_Process -Filter \"Name='msedge.exe' OR Name='chrome.exe'\" | Where-Object { $_.CommandLine -and $_.CommandLine.Contains($f) } | ForEach-Object { $_.ProcessId }",
    { CHAFF_FRAGMENT: fragment },
  );
  return out.split(/\r?\n/).map((x) => Number(x.trim())).filter((n) => Number.isInteger(n) && n > 0);
}

/** Force-kill the browser processes that use one profile folder (process.kill, no wmic). */
async function killByCommandLine(fragment) {
  for (const pid of await pidsByCommandLine(fragment)) {
    try { process.kill(pid); } catch { /* already gone */ }
  }
}

/** Close a context, force-killing its processes if it hangs. */
async function closeContext(ctx, timeoutMs = 20000) {
  if (!ctx) return;
  if (ctx.chaffCloseTimeout) timeoutMs = Math.max(timeoutMs, ctx.chaffCloseTimeout);
  let timer;
  const timedOut = await Promise.race([
    ctx.close().then(() => false, () => false),
    new Promise((r) => { timer = setTimeout(() => r(true), timeoutMs); }),
  ]);
  clearTimeout(timer);
  if (timedOut) await killByCommandLine(ctx.chaffDir);
}

module.exports = { launchPersistent, closeContext, killByCommandLine, pidsByCommandLine, channelOrder };
