'use strict';
// Electron launch check: starts the app on a throwaway data folder, loads every window, fails on
// any console error or page error, and calls every IPC channel the preload exposes (each must
// answer). Dialogs and "open folder" calls are stubbed so nothing pops up; activities that would
// open a browser are called in a state where they refuse (and answer with a reason).
//   node scripts/app-check.js [--exe <path to Chaff.exe>]
const fs = require('fs');
const os = require('os');
const path = require('path');
const { _electron: electron } = require('playwright-core');

const ROOT = path.join(__dirname, '..');
const argv = process.argv.slice(2);
const exeArg = argv.includes('--exe') ? argv[argv.indexOf('--exe') + 1] : null;

const PAGES = ['index.html', 'settings.html', 'baseline.html', 'catch.html', 'analysis.html', 'progress.html', 'validation.html', 'linked.html', 'privacy.html', 'about.html'];

function preloadChannels() {
  const src = fs.readFileSync(path.join(ROOT, 'src', 'preload.js'), 'utf8');
  return [...src.matchAll(/call\('([a-z0-9:-]+)'\)/g)].map((m) => m[1]);
}

// Arguments per channel (everything else is called with none).
const ARGS = {
  'persona:run': ['no-such-persona'],
  'persona:health': ['beekeeper'],
  'persona:add-url': ['beekeeper', 'https://app-check.example/'],
  'persona:set-enabled': ['beekeeper', false],
  'scan:run': [{ mode: 'baseline', save: false }],
  'analyze:open-report': ['not-a-report.json'],
  'stats:activity': [5],
  'settings:set': [{ showBrowser: false }],
  'validation:run-now': ['probe'],
  'validation:set-tally': [{ baseline: { fishing: 1 }, noise: {} }],
  // Linked accounts: no consent is given, so nothing opens a browser or touches a profile.
  'linked:consent': ['google', false],
  'linked:open': ['google', 'signin'],
  'linked:set-enabled': ['google', false],
  'linked:resume': ['google'],
  'linked:wipe': ['google'],
  'linked:save-check': ['google', 'before', 'app check'],
  'linked:activity': ['google'],
};

(async () => {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'chaff-appcheck-'));
  const exe = exeArg || require('electron'); // eslint-disable-line global-require
  const app = await electron.launch({
    executablePath: exe,
    // --no-sandbox only with --no-sandbox here: a Linux container cannot give Electron its sandbox
    // (no setuid helper, no user namespaces). The app itself never turns the sandbox off.
    args: [...(argv.includes('--no-sandbox') ? ['--no-sandbox'] : []), ...(exeArg ? [] : [ROOT])],
    env: { ...process.env, CHAFF_DATA_DIR: data },
    timeout: 60000,
  });
  const problems = [];
  let windows = 0;
  let answered = 0;
  try {
    // No dialogs, no Explorer windows, no external browser during the check.
    await app.evaluate(({ dialog, shell }) => {
      dialog.showMessageBox = async () => ({ response: 1 });
      shell.openPath = async () => '';
      shell.openExternal = async () => {};
    });
    const win = await app.firstWindow({ timeout: 60000 });
    const errors = [];
    win.on('console', (m) => { if (m.type() === 'error') errors.push(`${win.url().split('/').pop()}: ${m.text()}`); });
    win.on('pageerror', (e) => errors.push(`${win.url().split('/').pop()}: ${e.message}`));
    for (const p of PAGES) {
      await win.evaluate((page) => { location.href = page; }, p);
      await win.waitForURL(new RegExp(`${p.replace('.', '\\.')}`), { timeout: 20000 });
      await win.waitForLoadState('load');
      await win.waitForTimeout(1500);
      const ok = await win.evaluate(() => !!document.querySelector('#topbar') && document.querySelectorAll('section, .card').length > 0);
      if (!ok) problems.push(`${p}: page did not render`);
      else windows++;
    }
    problems.push(...errors);
    const st = await win.evaluate(() => window.chaff.app.state());
    if (!st.trayReady) problems.push('tray icon was not created');
    else console.log('tray: created');

    // Make the activity channels refuse instead of opening a browser: every persona switched off.
    const offCount = await win.evaluate(async () => {
      const { personas } = await window.chaff.persona.list();
      await window.chaff.settings.set({ personaEnabled: Object.fromEntries(personas.map((p) => [p.id, false])) });
      return (await window.chaff.persona.list()).onCount;
    });
    if (offCount !== 0) problems.push(`${offCount} persona(s) still on after switching all off`);
    const refused = await win.evaluate(() => window.chaff.background.runNow());
    if (!refused || refused.ok || !/turn on at least one persona/i.test(refused.error || '')) problems.push(`background session with every persona off: ${JSON.stringify(refused)}`);
    else console.log('all personas off: sessions refused');
    const channels = preloadChannels();
    for (const ch of channels) {
      const [group, name] = ch.split(':');
      const method = name.replace(/-([a-z])/g, (_m, c) => c.toUpperCase());
      const args = ARGS[ch] || [];
      // eslint-disable-next-line no-await-in-loop
      const res = await win.evaluate(async ({ g, m, a }) => {
        const map = { app: 'app', persona: 'persona', scatter: 'scatter', background: 'background', scan: 'scan', analyze: 'analyze', stats: 'stats', settings: 'settings', updates: 'updates', validation: 'validation', linked: 'linked' };
        const fn = window.chaff[map[g]] && window.chaff[map[g]][m];
        if (typeof fn !== 'function') return { missing: true };
        try { return { value: await fn(...a) }; } catch (e) { return { threw: String(e.message || e) }; }
      }, { g: group, m: method, a: args });
      if (res.missing) problems.push(`${ch}: not exposed as window.chaff.${group}.${method}`);
      else if (res.threw) problems.push(`${ch}: threw ${res.threw}`);
      else if (res.value === undefined) problems.push(`${ch}: no answer`);
      else answered++;
      if (res.value && res.value.started) problems.push(`${ch}: started an activity during the check`);
    }
    console.log(`channels: ${answered}/${channels.length} answered`);
  } finally {
    await app.close().catch(() => {});
    fs.rmSync(data, { recursive: true, force: true, maxRetries: 5 });
  }
  console.log(`windows: ${windows}/${PAGES.length} rendered`);
  if (problems.length) { console.log('PROBLEMS:'); for (const p of problems) console.log(`  - ${p}`); console.log('APP CHECK FAILED'); process.exit(1); }
  console.log('APP CHECK OK');
})().catch((e) => { console.error(e); process.exit(2); });
