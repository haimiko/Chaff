'use strict';
// The linked browser profile: where it lives, whether a browser has it open, the sign-in window
// (the normal browser with nothing attached), the signed-in check and the wipes.
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { dataDir } = require('../core/paths');
const platform = require('../core/platform');
const { launchPersistent, closeContext, pidsByCommandLine } = require('../engine/browser');
const { providerById, catalog } = require('./rules');
const detect = require('./detect');

function profileDir() { return dataDir('linked', 'profile'); }

/** Is this folder the linked profile (or inside it)? Used to keep it out of scans and captures. */
function isLinkedPath(dir) {
  if (!dir) return false;
  const a = path.resolve(dir).toLowerCase();
  const b = path.resolve(dataDir('linked')).toLowerCase();
  return a === b || a.startsWith(b + path.sep);
}

/**
 * Is a browser using the profile right now? Chromium keeps <profile>/lockfile open while it runs
 * (Windows refuses a second open of it); a running process with the folder on its command line
 * counts too. Never automate the profile while its sign-in window is open.
 */
async function inUse(dir = profileDir()) {
  if (process.platform === 'win32') {
    const lock = path.join(dir, platform.lockName('win32'));
    if (fs.existsSync(lock)) {
      try {
        fs.rmSync(lock); // succeeds only when no browser holds it (a stale lock from a crash is cleared)
      } catch {
        return true;
      }
    }
  } else {
    // macOS: SingletonLock is a symlink to "<host>-<pid>"; a live pid means the profile is open.
    let target = null;
    try { target = fs.readlinkSync(path.join(dir, platform.lockName(process.platform))); } catch { /* no lock */ }
    const pid = platform.lockPid(target);
    if (pid) {
      try { process.kill(pid, 0); return true; } catch (e) { if (e.code === 'EPERM') return true; }
    }
  }
  try { return (await pidsByCommandLine(dir)).length > 0; } catch { return false; }
}

/** Installed Edge / Chrome, in the order the browser setting asks for (Chrome first on macOS). */
function browserCandidate(choice = 'auto', env = process.env, os = process.platform) {
  return platform.browserCandidates(choice, { platform: os, env }).find((c) => fs.existsSync(c.app || c.exe)) || null;
}
function browserExe(choice = 'auto', env = process.env, os = process.platform) {
  const c = browserCandidate(choice, env, os);
  return c ? c.exe : null;
}

/** Command-line arguments for the sign-in window: the profile folder, no implicit Edge sign-in, the page. */
function windowArgs(dir, url) { return [`--user-data-dir=${dir}`, platform.EDGE_NO_IMPLICIT_SIGNIN, url]; }

/**
 * Open the linked profile in the normal browser, with no automation attached (no Playwright, no
 * DevTools port), at the provider's sign-in page or another page the person wants to look at.
 * @returns {Promise<{ok:boolean, error?:string, closed?:Promise<void>}>} closed resolves when the window is gone
 */
async function openWindow(url, { browser = 'auto' } = {}) {
  const dir = profileDir();
  if (await inUse(dir)) return { ok: false, error: 'The linked browser profile is already open. Close that window first.' };
  const found = browserCandidate(browser);
  if (!found) {
    const need = { darwin: 'Google Chrome or Microsoft Edge is needed.', linux: 'Install Google Chrome or Chromium (Microsoft Edge works too).' };
    return { ok: false, error: need[process.platform] || 'Microsoft Edge or Google Chrome is needed.' };
  }
  const { cmd, args } = platform.windowCommand(found, dir, url);
  const child = spawn(cmd, args, { detached: false, stdio: 'ignore', windowsHide: false });
  const closed = new Promise((resolve) => {
    child.once('exit', async () => {
      // The first process can hand over to the browser it starts; wait until nothing holds the profile.
      for (let i = 0; i < 7200 && await inUse(dir); i++) await new Promise((r) => setTimeout(r, 1000));
      resolve();
    });
    child.once('error', () => resolve());
  });
  return { ok: true, closed };
}

/** Read which providers are signed in, from cookie presence (values are never read out). */
async function readSignIn(ids, { browser = 'auto' } = {}) {
  const dir = profileDir();
  if (!fs.readdirSync(dir).length) return Object.fromEntries(ids.map((id) => [id, { signedIn: false, present: [] }]));
  if (await inUse(dir)) throw new Error('The linked browser profile is open in a window.');
  const ctx = await launchPersistent(dir, { headless: true, browser, linked: true });
  try {
    const cookies = await ctx.cookies();
    return Object.fromEntries(ids.map((id) => [id, detect.signedIn(cookies, id)]));
  } finally {
    await closeContext(ctx);
  }
}

/** Domain matcher for one provider's cookies. */
function cookieDomainRe(p) {
  const esc = p.cookieDomains.map((d) => d.replace(/[.]/g, '[.]')).join('|');
  return new RegExp(`(^|[.])(${esc})$`, 'i');
}

/** "Sign out & wipe": clear the provider's cookies and site storage from the linked profile. */
async function wipeProvider(id, { browser = 'auto' } = {}) {
  const p = providerById(id);
  if (!p) return { ok: false, error: 'unknown provider' };
  const dir = profileDir();
  if (!fs.readdirSync(dir).length) return { ok: true, nothing: true };
  if (await inUse(dir)) return { ok: false, error: 'Close the linked browser window first.' };
  const ctx = await launchPersistent(dir, { headless: true, browser, linked: true });
  try {
    await ctx.clearCookies({ domain: cookieDomainRe(p) });
    const page = ctx.pages()[0] || await ctx.newPage();
    const cdp = await ctx.newCDPSession(page);
    for (const origin of p.origins) {
      // eslint-disable-next-line no-await-in-loop
      await cdp.send('Storage.clearDataForOrigin', { origin, storageTypes: 'all' }).catch(() => {});
    }
    const left = detect.signedIn(await ctx.cookies(), id);
    return { ok: !left.signedIn };
  } finally {
    await closeContext(ctx);
  }
}

/** "Wipe all linked accounts": delete the whole linked profile folder. */
async function wipeAll() {
  const dir = path.join(dataDir('linked'), 'profile');
  if (fs.existsSync(dir) && await inUse(dir)) return { ok: false, error: 'Close the linked browser window first.' };
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  return { ok: true };
}

module.exports = { profileDir, isLinkedPath, inUse, browserExe, windowArgs, openWindow, readSignIn, wipeProvider, wipeAll, cookieDomainRe, catalog };
