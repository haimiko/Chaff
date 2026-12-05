'use strict';
// Chaff main process: single instance, tray, app menu, the one app window, the activity
// controller (one browsing activity at a time) and every IPC handler.
const path = require('path');
const fs = require('fs');
const { app, BrowserWindow, Tray, Menu, nativeImage, ipcMain, powerMonitor, shell, clipboard, dialog, Notification } = require('electron');

app.setName('Chaff');
if (process.env.CHAFF_DATA_DIR) app.setPath('userData', path.resolve(process.env.CHAFF_DATA_DIR));
if (process.platform === 'win32') app.setAppUserModelId('app.chaff.desktop');

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  // Loaded after the userData path is fixed: every module reads it lazily via core/paths.
  const { dataRoot, dataDir } = require('./core/paths');
  const { appendLine } = require('./core/store');
  const settingsStore = require('./core/settings');
  const stats = require('./core/stats');
  const updates = require('./core/updates');
  const roster = require('./engine/roster');
  const priority = require('./engine/priority');
  const session = require('./engine/session');
  const reach = require('./engine/reach');
  const { createScheduler } = require('./engine/scheduler');
  const capture = require('./harness/capture');
  const analyze = require('./harness/analyze');
  const validation = require('./validation/probe');
  const linked = require('./linked');
  const platform = require('./core/platform');
  const IS_MAC = process.platform === 'darwin';
  // macOS: no Dock icon while Chaff lives only in the menu bar.
  const dockHide = () => { if (IS_MAC && app.dock) app.dock.hide(); };
  const dockShow = () => { if (IS_MAC && app.dock) app.dock.show(); };
  const IS_LINUX = process.platform === 'linux';
  // Linux: a desktop that shows no tray icons (stock GNOME) keeps the window open instead.
  let trayMissing = false;
  // Linux on Wayland: the system idle time may stay 0, so background mode never sees you away.
  const WAYLAND = platform.isWayland();
  const idleSamples = [];
  let lastIdleSample = 0;
  function idleSeconds() {
    const v = powerMonitor.getSystemIdleTime();
    if (WAYLAND && Date.now() - lastIdleSample >= 60000) {
      lastIdleSample = Date.now();
      idleSamples.push(v);
      if (idleSamples.length > platform.IDLE_SAMPLES) idleSamples.shift();
    }
    return v;
  }
  const idleStatus = () => ({ wayland: WAYLAND, blind: platform.idleBlind(idleSamples, WAYLAND) });

  const ISSUES_URL = 'https://github.com/haimiko/Chaff/issues';
  const UI = path.join(__dirname, 'ui');
  const ASSETS = path.join(__dirname, '..', 'assets');
  const firstRun = !fs.existsSync(path.join(dataRoot(), 'settings.json'));

  let win = null;
  let tray = null;
  let quitting = false;
  let activity = null; // {kind, persona?, label, startedAt, progress:{current,total}, cancel}
  let lastResult = null;
  let lastReportPath = null;
  const logTail = [];

  // ---------- logging ----------
  function log(line) {
    const l = String(line);
    logTail.push(l);
    if (logTail.length > 400) logTail.splice(0, logTail.length - 400);
    appendLine('engine/engine.log', l);
    send('chaff:log', l);
  }
  function trimEngineLog() {
    try {
      const p = path.join(dataRoot(), 'engine', 'engine.log');
      if (fs.existsSync(p) && fs.statSync(p).size > 4 * 1024 * 1024) fs.writeFileSync(p, fs.readFileSync(p, 'utf8').slice(-1024 * 1024));
    } catch { /* ignore */ }
  }

  function send(channel, payload) {
    for (const w of BrowserWindow.getAllWindows()) if (!w.isDestroyed()) w.webContents.send(channel, payload);
  }

  // ---------- state ----------
  function publicActivity() {
    if (!activity) return null;
    const { cancel, ...rest } = activity;
    return { ...rest, stopping: cancel.requested };
  }
  function stateSnapshot() {
    return {
      version: app.getVersion(),
      activity: publicActivity(),
      lastResult,
      personasOn: eligibleNow().length,
      manual: stats.manualStatus(),
      background: scheduler.status(),
      updates: updates.status(),
      scanPersona: capture.scanPersona(),
      issuesUrl: ISSUES_URL,
      trayReady: !!tray && !trayMissing,
      trayMissing,
      idle: idleStatus(),
      dataFolder: dataRoot(),
    };
  }
  function pushState() { send('chaff:state', stateSnapshot()); refreshTray(); }

  /**
   * Starts one browsing activity in the background and returns at once. Completion is pushed as
   * chaff:done. Only one activity runs at a time.
   */
  function startActivity(kind, meta, fn) {
    if (activity) return { ok: false, error: `Busy: ${activity.label} is running. Stop it first.` };
    const cancel = { requested: false };
    activity = { kind, ...meta, startedAt: Date.now(), progress: { current: 0, total: 0 }, cancel };
    logTail.length = 0;
    pushState();
    const onProgress = (p) => { if (activity) { activity.progress = p; send('chaff:progress', { kind, ...p }); refreshTray(); } };
    (async () => {
      let result;
      try {
        result = await fn({ log, onProgress, cancel });
      } catch (e) {
        result = { ok: false, error: String(e && e.message ? e.message : e).split('\n')[0] };
        log(`Error: ${result.error}`);
      }
      lastResult = { kind, ...meta, result, finishedAt: Date.now() };
      // Anonymous and linked traffic never arrive back to back (see linked/limiter).
      if (['persona', 'background', 'scatter', 'validation'].includes(kind)) { try { linked.noteAnonymous(); } catch { /* ignore */ } }
      activity = null;
      send('chaff:done', lastResult);
      pushState();
      trimEngineLog();
    })();
    return { ok: true, started: true };
  }

  function stopActivity() {
    if (!activity) return { ok: false, error: 'Nothing is running.' };
    activity.cancel.requested = true;
    log('Stopping after the current page...');
    pushState();
    return { ok: true };
  }

  // ---------- persona runs ----------
  /** Personas a background session or the Scatter may use: the ones switched on. */
  function eligibleNow() {
    const s = settingsStore.get();
    return roster.eligible((p) => settingsStore.personaOn(p, s));
  }
  const NONE_ON = 'Every persona is switched off: turn on at least one persona.';

  function personaSummary(p, counts, weights, ps, s) {
    const live = roster.liveUrls(p.id);
    const h = roster.health(p.id);
    return {
      id: p.id, name: p.name, icon: p.icon, blurb: p.blurb, sensitive: !!p.sensitive, defaultOn: settingsStore.defaultOn(p), enabled: settingsStore.personaOn(p, s),
      runs: counts[p.name] || 0, pages: ps.personaPages[p.name] || 0,
      trackers: ps.personaTrackers[p.name] || 0, siteCount: live.length, weight: (weights.find((w) => w.id === p.id) || {}).weight || 1,
      strikes: h.live.filter((u) => u.failures).length, removed: h.removed.length, removedSinceAdd: h.removedSinceAdd,
      needsUrl: h.removedSinceAdd >= 2,
    };
  }

  /** " (the network blocks most trackers here)" when it does. */
  function reachNote(counts) { return reach.summary(counts).mostlyBlocked ? ' (the network blocks most trackers here)' : ''; }

  function personaSessionActivity(persona, mode) {
    const settings = settingsStore.get();
    return startActivity(mode, { persona: persona.name, personaId: persona.id, label: `${persona.name}${mode === 'background' ? ' (background)' : ''}` }, async ({ log: lg, onProgress, cancel }) => {
      lg(`${mode === 'background' ? 'Background session' : 'Session'} started: ${persona.name}`);
      const res = await session.runPersonaSession(persona, { settings, log: lg, onProgress, cancel, gaps: mode === 'persona' });
      const text = res.error ? `${persona.name}: ${res.error}`
        : `${persona.name} ${res.cancelled ? 'stopped after' : 'visited'} ${res.pagesVisited} of ${res.totalPages} site(s), ${res.pagesLoaded} page(s), ${res.trackers} tracker hit(s); ${reach.short(res.reach)}${reachNote(res.reach)}`;
      lg(text);
      stats.logActivity(mode, text, { persona: persona.name, pages: res.pagesLoaded, reach: reach.summary(res.reach) });
      return res;
    });
  }

  function runPersona(idOrName) {
    const p = roster.get(idOrName);
    if (!p) return { ok: false, error: 'Unknown persona.' };
    if (!settingsStore.personaOn(p)) return { ok: false, error: `${p.name} is switched off. Switch it on in its card first.` };
    if (activity) return { ok: false, error: `Busy: ${activity.label} is running.` };
    if (!stats.chargeManual()) return { ok: false, error: `Daily session cap (${stats.MANUAL_PER_DAY}) reached: try again tomorrow.` };
    return personaSessionActivity(p, 'persona');
  }

  function runBackgroundSession(trigger) {
    if (activity) return { ok: false, error: `Busy: ${activity.label} is running.` };
    if (!linked.anonymousMayStart()) { scheduler.log('skip: a linked session ended less than 30 minutes ago'); return { ok: false, error: 'A linked session ended less than 30 minutes ago; try again a little later.' }; }
    const pool = eligibleNow();
    if (!pool.length) { scheduler.log('every persona is switched off: nothing to run'); return { ok: false, error: NONE_ON }; }
    const p = priority.pickPersona(pool);
    stats.chargeBackground();
    scheduler.log(`starting persona session (${trigger}): ${p.name}`);
    return personaSessionActivity(p, 'background');
  }

  function runScatter() {
    if (activity) return { ok: false, error: `Busy: ${activity.label} is running.` };
    if (!eligibleNow().length) return { ok: false, error: NONE_ON };
    if (stats.manualStatus().remaining <= 0) return { ok: false, error: 'No daily sessions left: try again tomorrow.' };
    const settings = settingsStore.get();
    return startActivity('scatter', { label: 'The Scatter' }, async ({ log: lg, onProgress, cancel }) => {
      const res = await session.runScatter({ settings, log: lg, onProgress, cancel, chargeManual: stats.chargeManual, personas: eligibleNow() });
      const text = `The Scatter ${res.cancelled ? 'stopped after' : 'visited'} ${res.pagesVisited} of ${res.totalPages} page(s) across ${res.personasTouched.length} of ${res.totalPersonas} personas; ${reach.short(res.reach)}${reachNote(res.reach)}`;
      lg(text);
      stats.logActivity('scatter', text, { pages: res.pagesLoaded, reach: reach.summary(res.reach) });
      return { ...res, status: stats.manualStatus() };
    });
  }

  // ---------- scans ----------
  async function runScan({ mode, customUrls, save, personaId }) {
    const pre = await capture.precheck();
    if (!pre.ok) return pre;
    if (activity) return { ok: false, error: `Busy: ${activity.label} is running. Stop it first.` };
    const label = mode === 'catch' ? 'Catch price tricks' : 'Baseline scan';
    return startActivity('scan', { label, mode }, async ({ log: lg, onProgress, cancel }) => {
      const res = await capture.runScan({ mode, customUrls, save, personaId, log: lg, onProgress, cancel });
      if (res.outPath) lastReportPath = res.outPath;
      const text = `${label}: ${res.productsDone} site(s), ${res.captures} page pair(s)${res.flagged.length ? `, flagged ${[...new Set(res.flagged)].join(', ')}` : ''}${res.cancelled ? ' (stopped early)' : ''}`;
      stats.logActivity('scan', text);
      return res;
    });
  }

  // ---------- validation (level 3 retargeting probe) ----------
  function runValidation(what) {
    if (activity) return { ok: false, error: `Busy: ${activity.label} is running.` };
    const pre = validation.precheck(eligibleNow());
    if (!pre.ok) return pre;
    const label = what === 'seed' ? 'Validation: seeding' : what === 'probe' ? 'Validation: ad probe' : 'Validation: seed + probe';
    const settings = settingsStore.get();
    return startActivity('validation', { label }, async ({ log: lg, onProgress, cancel }) => {
      const res = await validation.runCycle(what, { settings, log: lg, onProgress, cancel, personas: eligibleNow() });
      stats.logActivity('validation', `${label}: ${res.summary || (res.error ? res.error : 'done')}`);
      return res;
    });
  }

  // ---------- linked accounts ----------
  function notify(title, body) {
    try { if (Notification.isSupported()) new Notification({ title, body, icon: path.join(ASSETS, 'icon.png') }).show(); } catch { /* ignore */ }
  }

  /** One linked session (a persona's sites on the profile where the person signed in). */
  function runLinked(personaId) {
    if (activity) return { ok: false, error: `Busy: ${activity.label} is running.` };
    const pool = eligibleNow();
    const persona = personaId ? pool.find((p) => p.id === personaId) : linked.choosePersona(pool);
    if (!persona) return { ok: false, error: personaId ? 'That persona is switched off.' : 'No persona can run on linked accounts.' };
    const settings = settingsStore.get();
    const pre = linked.precheck(persona, settings);
    if (!pre.ok) return pre;
    return startActivity('linked', { persona: persona.name, personaId: persona.id, label: `${persona.name} (linked accounts)` }, async ({ log: lg, onProgress, cancel }) => {
      const res = await linked.runLinkedSession(persona, { settings, log: lg, onProgress, cancel });
      const text = res.error ? `Linked session: ${res.error}` : `Linked session as ${persona.name}: ${res.pagesLoaded} page(s), ${res.videos} video(s), ${res.searches} search(es), ${res.blocked} request(s) blocked by the safety rules`;
      lg(text);
      stats.logActivity('linked', text, { persona: persona.name, pages: res.pagesLoaded || 0 });
      if (res.paused && res.paused.length) notify('Chaff paused a linked account', `${res.paused.join(', ')}: see Linked accounts. Resume it there when you have checked the account.`);
      return res;
    });
  }

  // ---------- scheduler ----------
  const scheduler = createScheduler({
    getIdleSeconds: () => idleSeconds(),
    isBusy: () => !!activity,
    startSession: async () => { runBackgroundSession('idle'); },
    onTick: () => refreshTray(),
  });

  // ---------- window ----------
  function createWindow(page) {
    win = new BrowserWindow({
      width: 940, height: 880, minWidth: 720, minHeight: 600, show: false, backgroundColor: '#101618',
      title: 'Chaff', icon: path.join(ASSETS, 'icon.png'), autoHideMenuBar: true,
      webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true },
    });
    win.webContents.setWindowOpenHandler(({ url }) => {
      if (/^https?:\/\//i.test(url)) shell.openExternal(url);
      return { action: 'deny' };
    });
    win.webContents.on('will-navigate', (e, url) => { if (!url.startsWith('file://')) { e.preventDefault(); if (/^https?:\/\//i.test(url)) shell.openExternal(url); } });
    win.on('close', (e) => {
      if (quitting) return;
      e.preventDefault();
      if (trayMissing) { win.minimize(); return; } // no tray icon to bring it back
      win.hide();
      dockHide();
    });
    win.on('closed', () => { win = null; });
    win.once('ready-to-show', () => win.show());
    loadPage(page || 'index.html');
  }

  function loadPage(page) {
    const [file, qs] = String(page).split('?');
    const query = Object.fromEntries(new URLSearchParams(qs || ''));
    win.loadFile(path.join(UI, file), { query });
  }

  function showWindow(page) {
    dockShow();
    if (!win) { createWindow(page); return; }
    if (page) loadPage(page);
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
  }

  // ---------- tray ----------
  const icons = {};
  function trayIcon(name) {
    if (!icons[name]) {
      // Windows: a coloured icon resized to 16 px. macOS: a template image (its @2x twin is loaded too).
      const t = platform.trayImage(name);
      const img = nativeImage.createFromPath(path.join(ASSETS, t.file));
      if (t.template) { img.setTemplateImage(true); icons[name] = img; } else icons[name] = img.isEmpty() ? img : img.resize({ width: t.size, height: t.size, quality: 'best' });
    }
    return icons[name];
  }
  function trayState() {
    const bg = settingsStore.get().background;
    if (activity) return activity.kind === 'background' ? 'running' : 'working';
    return bg.enabled ? 'idle' : 'paused';
  }
  function refreshTray() {
    if (!tray) return;
    const st = trayState();
    const bg = settingsStore.get().background;
    const prog = activity && activity.progress && activity.progress.total ? ` (${activity.progress.current}/${activity.progress.total})` : '';
    tray.setImage(trayIcon(st));
    tray.setToolTip(activity ? `Chaff: ${activity.label} running${prog}` : bg.enabled ? 'Chaff: background mode on, waiting for you to step away' : 'Chaff: background mode is off');
    const items = [{ label: 'Open Chaff', click: () => showWindow() }, { type: 'separator' }];
    if (activity) {
      items.push({ label: `Now running: ${activity.label}${prog}`, enabled: false });
      items.push({ label: activity.cancel.requested ? 'Stopping...' : 'Stop', enabled: !activity.cancel.requested, click: () => stopActivity() });
      items.push({ type: 'separator' });
    }
    items.push({ label: `Background mode is ${bg.enabled ? 'on' : 'off'}`, enabled: false });
    if (bg.enabled) items.push({ label: `Today: ${stats.backgroundCountToday()} of ${bg.runsPerDay} background sessions`, enabled: false });
    items.push({ label: bg.enabled ? 'Turn off background mode' : 'Turn on background mode', click: () => { settingsStore.set({ background: { enabled: !bg.enabled } }); if (bg.enabled) scheduler.cancelPending('turned off'); pushState(); } });
    items.push({ label: 'Run a session now', enabled: !activity, click: () => runBackgroundSession('tray') });
    items.push({ type: 'separator' }, { label: 'Check for updates', click: () => updates.check(true) });
    items.push({ type: 'separator' }, { label: 'Quit Chaff', click: () => { quitting = true; app.quit(); } });
    tray.setContextMenu(Menu.buildFromTemplate(items));
  }
  function createTray() {
    try {
      tray = new Tray(trayIcon(trayState()));
      tray.on('click', () => showWindow());
      refreshTray();
    } catch (e) {
      appendLine('engine/idle.log', `tray error: ${e.message}`);
    }
  }
  /** Linux: is a StatusNotifier host (what shows tray icons) on the session bus? true/false/null. */
  function statusNotifierHost() {
    return new Promise((resolve) => {
      require('child_process').execFile('dbus-send', ['--session', '--print-reply', '--dest=org.freedesktop.DBus', '/org/freedesktop/DBus', 'org.freedesktop.DBus.NameHasOwner', 'string:org.kde.StatusNotifierWatcher'],
        { timeout: 3000 }, (err, out) => resolve(err ? null : platform.parseNameHasOwner(out)));
    });
  }
  async function checkTray() {
    if (!IS_LINUX) { trayMissing = !tray; return; }
    const watcher = await statusNotifierHost();
    trayMissing = platform.trayMissing({ created: !!tray, watcher, desktop: process.env.XDG_CURRENT_DESKTOP });
    if (trayMissing) appendLine('engine/idle.log', `no tray on this desktop (${process.env.XDG_CURRENT_DESKTOP || 'unknown'}): keeping the window open`);
  }

  // ---------- app menu ----------
  function installMenu() {
    Menu.setApplicationMenu(Menu.buildFromTemplate([
      { label: 'Chaff', submenu: [
        { label: 'About Chaff', click: () => showWindow('about.html') },
        { type: 'separator' },
        { label: 'Check for updates', click: () => updates.check(true) },
        { label: 'Report an issue', click: () => shell.openExternal(ISSUES_URL) },
        { type: 'separator' },
        { label: 'Quit', accelerator: 'CmdOrCtrl+Q', click: () => { quitting = true; app.quit(); } },
      ] },
      { role: 'editMenu' },
      { label: 'Window', submenu: [{ label: 'Open Chaff', click: () => showWindow() }, { type: 'separator' }, { role: 'minimize' }, { role: 'togglefullscreen' }, { role: 'reload' }] },
    ]));
  }

  function applyLoginItem() {
    const s = settingsStore.get();
    if (!app.isPackaged) return;
    // The portable build runs from a temporary unpack folder; point the login item at the .exe itself.
    // macOS: a login item opened hidden (no arguments there). The setting keeps its old key name.
    const portable = process.env.PORTABLE_EXECUTABLE_FILE;
    // Linux: an XDG autostart entry (setLoginItemSettings does nothing there), pointing at the
    // AppImage file when running from one.
    if (IS_LINUX) {
      try { platform.autostart(s.startWithWindows, { exec: process.env.APPIMAGE || process.execPath }); } catch (e) { appendLine('engine/idle.log', `autostart error: ${e.message}`); }
      return;
    }
    app.setLoginItemSettings(platform.loginItem(s.startWithWindows, { portable }));
  }

  // ---------- IPC ----------
  function handle(channel, fn) {
    ipcMain.handle(channel, async (_e, ...args) => {
      try { return await fn(...args); } catch (e) { return { ok: false, error: String(e && e.message ? e.message : e) }; }
    });
  }

  function registerIpc() {
    handle('app:state', () => ({ ...stateSnapshot(), logTail: logTail.slice(-200) }));
    handle('app:stop', () => stopActivity());

    handle('persona:list', () => {
      const ps = stats.personaStats();
      const weights = priority.allWeights();
      const s = settingsStore.get();
      const list = roster.all().map((p) => personaSummary(p, ps.personaRunCounts, weights, ps, s));
      return { personas: list, onCount: list.filter((p) => p.enabled).length };
    });
    handle('persona:run', (id) => runPersona(id));
    handle('persona:set-enabled', (id, on) => {
      const p = roster.get(id);
      if (!p) return { ok: false, error: 'Unknown persona.' };
      settingsStore.set({ personaEnabled: { [p.id]: !!on } });
      pushState();
      return { ok: true, enabled: settingsStore.personaOn(p) };
    });
    handle('persona:health', (id) => {
      const p = roster.get(id);
      if (!p) return { ok: false, error: 'Unknown persona.' };
      return { ok: true, persona: { id: p.id, name: p.name, blurb: p.blurb, sensitive: !!p.sensitive, enabled: settingsStore.personaOn(p) }, ...roster.health(p.id), weight: priority.personaPriorityDetail(p.id) };
    });
    handle('persona:add-url', (id, url) => {
      const p = roster.get(id);
      if (!p) return { ok: false, error: 'Unknown persona.' };
      let u;
      try { u = new URL(String(url).trim()); } catch { return { ok: false, error: 'That is not a valid URL.' }; }
      if (u.protocol !== 'http:' && u.protocol !== 'https:') return { ok: false, error: 'Only http and https addresses work.' };
      const res = roster.addUrl(p.id, u.href);
      if (!res) return { ok: false, error: `${p.name} already has that site.` };
      return { ok: true, evicted: res.evicted };
    });

    handle('scatter:status', () => ({ ...stats.manualStatus(), personasOn: eligibleNow().length }));
    handle('scatter:run', () => runScatter());

    handle('background:run-now', () => runBackgroundSession('app'));
    handle('background:status', () => scheduler.status());

    handle('scan:defaults', () => ({ ...settingsStore.get().scan, personas: capture.agedPersonas(), current: capture.scanPersona(), builtInCount: require('./harness/targets').PRODUCTS.length + 5 }));
    handle('scan:precheck', () => capture.precheck());
    handle('scan:run', (opts) => runScan({ mode: opts && opts.mode === 'catch' ? 'catch' : 'baseline', customUrls: (opts && opts.customUrls) || [], save: !(opts && opts.save === false), personaId: opts && typeof opts.personaId === 'string' ? opts.personaId : '' }));
    handle('scan:copy-report', () => {
      const p = lastReportPath || (analyze.loadRuns().slice(-1)[0] || {}).outPath;
      if (!p || !fs.existsSync(p)) return { ok: false, error: 'No saved report yet.' };
      clipboard.writeText(fs.readFileSync(p, 'utf8'));
      return { ok: true, path: p };
    });

    handle('analyze:prices', () => analyze.priceTrends());
    handle('analyze:trackers', () => ({ ...analyze.trackerAnalysis(), personaWeights: priority.allWeights() }));
    handle('analyze:open-report', async (p) => {
      const dir = path.resolve(dataDir('reports'));
      const target = path.resolve(String(p || ''));
      const rel = path.relative(dir, target);
      if (!rel || rel.startsWith('..') || path.isAbsolute(rel) || !fs.existsSync(target)) return { ok: false, error: 'That report is not in the reports folder.' };
      const err = await shell.openPath(target);
      return err ? { ok: false, error: err } : { ok: true };
    });
    handle('analyze:open-reports-folder', async () => { await shell.openPath(dataDir('reports')); return { ok: true }; });

    handle('stats:summary', () => ({ ...stats.summary(), manual: stats.manualStatus(), background: scheduler.status() }));
    handle('stats:activity', (n) => stats.activity(Number(n) || 50));
    handle('stats:surveillance', () => {
      const sv = stats.surveillance();
      return { ...sv, count: sv.flaggedDomains.length };
    });

    handle('settings:get', () => ({ ...settingsStore.get(), dataFolder: dataRoot(), isPackaged: app.isPackaged, platform: process.platform, labels: platform.labels(), trayMissing, idle: idleStatus() }));
    handle('settings:set', (patch) => {
      const before = settingsStore.get();
      const s = settingsStore.set(patch || {});
      if (before.startWithWindows !== s.startWithWindows) applyLoginItem();
      if (JSON.stringify(before.updates) !== JSON.stringify(s.updates)) updates.start();
      if (before.validation.probeEnabled !== s.validation.probeEnabled) validation.reschedule();
      if (before.background.enabled && !s.background.enabled) scheduler.cancelPending('turned off');
      pushState();
      return s;
    });
    handle('settings:open-data-folder', async () => { await shell.openPath(dataRoot()); return { ok: true }; });
    handle('settings:clear-profiles', async () => {
      if (activity) return { ok: false, error: 'Stop the running activity first.' };
      const r = await dialog.showMessageBox(win, { type: 'warning', buttons: ['Delete browsing data', 'Cancel'], defaultId: 1, cancelId: 1, message: 'Delete every persona\'s browser profile?', detail: 'Their cookies, history and site data are erased (each persona starts over as a stranger). Sites and stats are kept. This cannot be undone.' });
      if (r.response !== 0) return { ok: false, cancelled: true };
      fs.rmSync(path.join(dataRoot(), 'profiles'), { recursive: true, force: true, maxRetries: 5 });
      return { ok: true };
    });
    handle('settings:reset-stats', async () => {
      if (activity) return { ok: false, error: 'Stop the running activity first.' };
      const r = await dialog.showMessageBox(win, { type: 'warning', buttons: ['Reset everything', 'Cancel'], defaultId: 1, cancelId: 1, message: 'Reset all stats?', detail: 'Streaks, counters and caught sites go back to zero. Saved scan reports and persona profiles are kept. This cannot be undone.' });
      if (r.response !== 0) return { ok: false, cancelled: true };
      stats.resetAll();
      pushState();
      return { ok: true };
    });

    handle('updates:status', () => updates.status());
    handle('updates:check', () => updates.check(true));
    handle('updates:download', () => updates.offer());

    handle('validation:status', () => validation.status());
    handle('validation:probe-list', () => validation.lists());
    handle('validation:run-now', (what) => runValidation(what === 'seed' ? 'seed' : what === 'probe' ? 'probe' : 'cycle'));
    handle('validation:reset', async () => {
      if (activity) return { ok: false, error: 'Stop the running activity first.' };
      const r = await dialog.showMessageBox(win, { type: 'warning', buttons: ['Start over', 'Cancel'], defaultId: 1, cancelId: 1, message: 'Discard this validation study?', detail: 'The probe tally and verdict are cleared. Reports already written stay in the data folder.' });
      if (r.response !== 0) return { ok: false, cancelled: true };
      return validation.reset();
    });
    handle('validation:set-tally', (t) => validation.setTally(t));

    handle('linked:status', () => ({ ...linked.status(), busy: activity ? activity.kind : null }));
    handle('linked:consent', (id, yes) => linked.setConsent(String(id), !!yes));
    handle('linked:open', async (id, what) => {
      if (activity && activity.kind === 'linked') return { ok: false, error: 'A linked session is running. Stop it first.' };
      return linked.openWindow(String(id), what === 'check' ? 'check' : 'signin', (result) => {
        send('chaff:linked', result);
        pushState();
      });
    });
    handle('linked:set-enabled', (id, yes) => linked.setEnabled(String(id), !!yes));
    handle('linked:resume', (id) => linked.resume(String(id)));
    handle('linked:wipe', async (id) => {
      if (activity && activity.kind === 'linked') return { ok: false, error: 'Stop the running linked session first.' };
      const p = linked.status().providers.find((x) => x.id === id);
      if (!p) return { ok: false, error: 'Unknown provider.' };
      const r = await dialog.showMessageBox(win, { type: 'warning', buttons: ['Sign out & wipe', 'Cancel'], defaultId: 1, cancelId: 1, message: `Sign out of ${p.name} and wipe it from the linked profile?`, detail: `Chaff deletes ${p.name}'s cookies and site data from its linked browser profile, so the profile is signed out there. Your account itself is not changed. The activity log is kept.` });
      if (r.response !== 0) return { ok: false, cancelled: true };
      return linked.wipe(String(id));
    });
    handle('linked:wipe-all', async () => {
      if (activity && activity.kind === 'linked') return { ok: false, error: 'Stop the running linked session first.' };
      const r = await dialog.showMessageBox(win, { type: 'warning', buttons: ['Wipe all linked accounts', 'Cancel'], defaultId: 1, cancelId: 1, message: 'Delete the whole linked browser profile?', detail: 'Every account signed in there is signed out on this computer and its cookies, history and site data are deleted. Your accounts themselves are not changed. This cannot be undone.' });
      if (r.response !== 0) return { ok: false, cancelled: true };
      return linked.wipeAll();
    });
    handle('linked:run-now', (personaId) => runLinked(typeof personaId === 'string' ? personaId : ''));
    handle('linked:save-check', (id, label, note) => linked.saveCheck(String(id), String(label), String(note || '')));
    handle('linked:activity', (id) => linked.activity(String(id)));
  }

  // ---------- lifecycle ----------
  app.on('second-instance', () => showWindow());
  app.on('window-all-closed', () => { /* keep running in the tray */ });
  app.on('activate', () => showWindow()); // macOS: Dock icon clicked
  let quitWait = false;
  app.on('before-quit', (e) => {
    quitting = true;
    scheduler.stop();
    updates.stop();
    validation.stop();
    linked.stop();
    // Let a running activity stop and close its browser first (at most ~25 s).
    if (activity && !quitWait) {
      quitWait = true;
      e.preventDefault();
      activity.cancel.requested = true;
      const until = Date.now() + 25000;
      const t = setInterval(() => { if (!activity || Date.now() > until) { clearInterval(t); app.quit(); } }, 300);
    }
  });

  app.whenReady().then(async () => {
    // Every persona gets a stored switch: personas an install has already run stay on, the rest
    // start at the catalogue's defaultOn (sensitive ones off). Choices the user made are kept.
    try {
      const ran = stats.personaStats().personaRunCounts || {};
      const added = settingsStore.settlePersonaChoices(roster.all(), (p) => (ran[p.name] || 0) > 0);
      if (Object.keys(added).length) log(`Persona switches set: ${Object.entries(added).filter(([, on]) => on).map(([id]) => id).join(', ') || 'none on'}`);
    } catch (e) { log(`Could not settle persona switches: ${e.message}`); }
    registerIpc();
    installMenu();
    createTray();
    await checkTray();
    scheduler.start();
    applyLoginItem();
    updates.start(() => pushState());
    validation.start({ isBusy: () => !!activity, run: (what) => runValidation(what), log: (l) => appendLine('validation/probe.log', l), getIdleSeconds: () => powerMonitor.getSystemIdleTime() });
    linked.start({ isBusy: () => (activity ? activity.kind : null), eligible: () => eligibleNow(), run: (p) => runLinked(p.id), getIdleSeconds: () => powerMonitor.getSystemIdleTime() });
    let atLogin = false;
    if (IS_MAC) { try { atLogin = !!app.getLoginItemSettings().wasOpenedAtLogin; } catch { /* unknown */ } }
    if (trayMissing || !platform.startHidden(process.argv, atLogin)) showWindow(firstRun ? 'settings.html?welcome=1' : 'index.html');
    else dockHide();
  });

  module.exports = { stateSnapshot };
}
