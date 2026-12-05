'use strict';
// Updates from the project's GitHub releases. Nothing is downloaded or installed unless the user
// clicks: an automatic check (off by default, Settings > Updates) only tells the user a new
// version exists; "Check for updates" in the menu always works. Installed copies only: the
// portable exe cannot replace itself, and macOS only installs updates into a code-signed app (the
// Mac build is unsigned), so both are pointed to the releases page instead. On Linux only an AppImage
// updates itself; a .deb install is left to the package manager.
const { app, dialog, shell, Notification } = require('electron');
const settingsStore = require('./settings');
const { appendLine } = require('./store');

const OWNER = 'haimiko';
const REPO = 'Chaff';
const RELEASES_URL = `https://github.com/${OWNER}/${REPO}/releases`;
const CHECK_EVERY_MS = 6 * 3600000;

let updater = null;
let timer = null;
let first = null;
let state = { status: 'idle', version: null, error: null }; // idle | checking | available | downloading | downloaded | none | error
let onChange = () => {};
const log = (m) => appendLine('update.log', m);

function isPortable() { return !!process.env.PORTABLE_EXECUTABLE_FILE; }
/** Can this copy download and install an update itself? */
function selfUpdates(platform = process.platform, env = process.env) {
  if (platform === 'linux') return !!env.APPIMAGE;
  return !isPortable() && platform !== 'darwin';
}
function setState(patch) { state = { ...state, ...patch }; onChange(state); }

function getUpdater() {
  if (!app.isPackaged) return null;
  if (!updater) {
    // eslint-disable-next-line global-require
    updater = require('electron-updater').autoUpdater;
    updater.autoDownload = false;
    updater.autoInstallOnAppQuit = false;
    updater.allowPrerelease = false;
    updater.setFeedURL({ provider: 'github', owner: OWNER, repo: REPO });
    updater.on('error', (e) => { log(`error: ${e.message}`); setState({ status: 'error', error: String(e.message).split('\n')[0] }); });
    updater.on('update-available', (i) => { log(`update available: ${i.version}`); setState({ status: 'available', version: i.version, error: null }); });
    updater.on('update-not-available', () => { log('up to date'); setState({ status: 'none', error: null }); });
    updater.on('download-progress', (p) => setState({ status: 'downloading', percent: Math.round(p.percent || 0) }));
    updater.on('update-downloaded', async (i) => {
      log(`downloaded ${i.version}`);
      setState({ status: 'downloaded', version: i.version });
      const r = await dialog.showMessageBox({ type: 'info', buttons: ['Restart and install', 'Later'], defaultId: 0, cancelId: 1, message: `Chaff ${i.version} is ready to install.`, detail: 'Chaff will close, install the update and start again.' });
      if (r.response === 0) updater.quitAndInstall();
    });
  }
  return updater;
}

/** Ask the user whether to download and install a version that is available. */
async function offer(version) {
  if (!selfUpdates()) {
    const why = isPortable() ? 'The portable version cannot update itself.' : process.platform === 'linux' ? 'Chaff was installed as a package, so your package manager updates it.' : 'This Mac build is not code-signed, so it cannot update itself.';
    const r = await dialog.showMessageBox({ type: 'info', buttons: ['Open releases page', 'Later'], defaultId: 0, cancelId: 1, message: `Chaff ${version} is available.`, detail: `${why} Download the new version from the releases page.` });
    if (r.response === 0) shell.openExternal(RELEASES_URL);
    return { ok: true, opened: r.response === 0 };
  }
  const r = await dialog.showMessageBox({ type: 'info', buttons: ['Download and install', 'Later'], defaultId: 0, cancelId: 1, message: `Chaff ${version} is available (you have ${app.getVersion()}).`, detail: 'Download it now? You choose when to restart and install.' });
  if (r.response === 0) return download();
  return { ok: true, later: true };
}

async function download() {
  const u = getUpdater();
  if (!u || state.status !== 'available' || !selfUpdates()) return { ok: false };
  setState({ status: 'downloading', percent: 0 });
  try { await u.downloadUpdate(); return { ok: true }; } catch (e) { setState({ status: 'error', error: e.message }); return { ok: false, error: e.message }; }
}

/** @param {boolean} manual a user click: answer with a dialog either way */
async function check(manual) {
  const u = getUpdater();
  if (!u) {
    if (manual) await dialog.showMessageBox({ type: 'info', message: 'Update check', detail: 'Updates only work in an installed copy of Chaff.' });
    return state;
  }
  setState({ status: 'checking', error: null });
  try {
    const r = await u.checkForUpdates();
    const v = r && r.updateInfo ? r.updateInfo.version : null;
    const newer = v && v !== app.getVersion() && state.status === 'available';
    if (newer) {
      if (manual) await offer(v);
      else if (Notification.isSupported()) {
        const n = new Notification({ title: 'Chaff update available', body: `Version ${v} is available. ${selfUpdates() ? 'Click to download and install.' : 'Click to open the releases page.'}` });
        n.on('click', () => offer(v));
        n.show();
      }
    } else if (manual) {
      await dialog.showMessageBox({ type: 'info', message: `Chaff is up to date (version ${app.getVersion()}).` });
    }
  } catch (e) {
    log(`check failed: ${e.message}`);
    setState({ status: 'error', error: String(e.message).split('\n')[0] });
    if (manual) await dialog.showMessageBox({ type: 'error', message: 'Update check failed', detail: String(e.message).split('\n')[0] });
  }
  return state;
}

/** Start or stop the automatic check to match the setting. */
function start(changed) {
  if (changed) onChange = changed;
  stop();
  if (!settingsStore.get().updates.autoCheck || !app.isPackaged) return;
  first = setTimeout(() => check(false), 60000);
  timer = setInterval(() => check(false), CHECK_EVERY_MS);
}
function stop() { clearTimeout(first); clearInterval(timer); first = null; timer = null; }
function status() { return { ...state, current: app.getVersion(), portable: !selfUpdates(), packaged: app.isPackaged, autoCheck: settingsStore.get().updates.autoCheck }; }

/** The UI's install button: only meaningful once a check found a newer version. */
function offerFound() {
  if (state.status !== 'available' || !state.version) return Promise.resolve({ ok: false, error: 'No new version has been found yet: check first.' });
  return offer(state.version);
}

module.exports = { start, stop, check, download, offer: offerFound, status, selfUpdates, RELEASES_URL };
