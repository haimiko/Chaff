'use strict';
// Validation level 3: the retargeting probe. A study compares two kinds of profile on the same
// machine, network and browser: "noise" (the persona profiles that normal sessions use) and
// "control" (a fresh profile that never browses as a persona). Once a day the study's personas
// view shop pages on retailers that retarget; twice a day every profile loads the same probe pages
// and the ads shown are recorded (looked at only: never clicked, click URLs never fetched).
// After 3-7 days, a two-proportion test says whether on-topic ads show up more often for noise.
// Off by default (Settings > Validation). Results stay in the data folder.
const fs = require('fs');
const path = require('path');
const { dataDir } = require('../core/paths');
const { readJson, writeJson } = require('../core/store');
const { dayKey } = require('../core/dates');
const settingsStore = require('../core/settings');
const stats = require('../core/stats');
const { launchPersistent, closeContext } = require('../engine/browser');
const { challengeCheck, wait, rand } = require('../engine/session');
const { siteOf } = require('../engine/trackers');
const ads = require('./ads');
const probePages = require('./probe-pages.json');
const retailerSeeds = require('./retailer-seeds.json');
const interestMap = require('./interest-map.json');

const F_STATE = 'validation/level3-state.json';
const F_TALLY = 'validation/level4-tally.json';
const MAX_PERSONAS = 3;
const MIN_DAYS = 3;
const MAX_DAYS = 7;
const MIN_ADS = 20;
const ALPHA = 0.05;
const TICK_MS = 60000;
const IDLE_SECONDS = 120;
const PLATFORM = 'windows';

const STATE_DEFAULTS = { study: null, cycles: [], seeds: [], lastSeedDay: '', lastSlot: '' };

function loadState() {
  const s = readJson(F_STATE, STATE_DEFAULTS);
  if (!Array.isArray(s.cycles)) s.cycles = [];
  if (!Array.isArray(s.seeds)) s.seeds = [];
  return s;
}
function saveState(s) { writeJson(F_STATE, s); }

function lists() {
  return { probePages: probePages.pages, seeds: retailerSeeds.seeds, personaInterests: interestMap.personaInterests };
}

function slotFor(d = new Date()) { return `${dayKey(d)}-${d.getHours() < 14 ? 'am' : 'pm'}`; }

/** Choose the study's personas: switched-on, unlocked ones with a seed list, most-used first. */
function choosePersonas(eligible) {
  const runs = stats.personaStats().personaRunCounts;
  return eligible.filter((p) => (retailerSeeds.seeds[p.id] || []).length)
    .sort((a, b) => (runs[b.name] || 0) - (runs[a.name] || 0))
    .slice(0, MAX_PERSONAS).map((p) => p.id);
}

function seededDomains(id) {
  return new Set((retailerSeeds.seeds[id] || []).map((u) => { try { return siteOf(new URL(u).hostname); } catch { return null; } }).filter(Boolean));
}

/**
 * The running tally and verdict, computed from the stored cycles. Pure given the state.
 * For each study persona: k1/n1 = its noise profile's ads that match it, k2/n2 = the control
 * profile's ads that match the same persona, then a one-sided two-proportion test.
 */
function summarize(state = loadState()) {
  const study = state.study;
  if (!study) return { active: false, verdict: 'not started', personas: [], cycles: 0, days: 0 };
  const days = new Set(state.cycles.map((c) => dayKey(new Date(c.at)))).size;
  const allControl = state.cycles.flatMap((c) => (c.profiles.control ? c.profiles.control.ads : []));
  const personas = study.personas.map((id) => {
    const interests = ads.personaInterests(id);
    const seeded = seededDomains(id);
    const noise = state.cycles.flatMap((c) => (c.profiles[id] ? c.profiles[id].ads : []));
    const k1 = noise.filter((a) => ads.matchesPersona(a, interests, seeded)).length;
    const k2 = allControl.filter((a) => ads.matchesPersona(a, interests, seeded)).length;
    const test = ads.twoProportion(k1, noise.length, k2, allControl.length);
    const seededHits = noise.filter((a) => a.domain && seeded.has(a.domain)).length;
    const controlSeededHits = allControl.filter((a) => a.domain && seeded.has(a.domain)).length;
    return {
      id, interests, noiseAds: noise.length, noiseMatching: k1, controlAds: allControl.length, controlMatching: k2,
      seededHits, controlSeededHits, test,
      significant: !!test && noise.length >= MIN_ADS && allControl.length >= MIN_ADS && test.p1 > test.p2 && test.pValue < ALPHA,
    };
  });
  const enoughAds = personas.some((p) => p.noiseAds >= MIN_ADS) && allControl.length >= MIN_ADS;
  let verdict = 'running';
  if (days >= MIN_DAYS && personas.some((p) => p.significant)) verdict = 'pass';
  else if (days >= MAX_DAYS) verdict = enoughAds ? 'fail' : 'inconclusive (too few ads)';
  return {
    active: true, startedAt: study.startedAt, startDay: study.startDay, personas, cycles: state.cycles.length, days,
    seedVisits: state.seeds.length, controlAds: allControl.length, verdict, minDays: MIN_DAYS, maxDays: MAX_DAYS, alpha: ALPHA,
  };
}

/** Write validation/level3-windows-<start>-<end>.json (replacing this study's earlier file). */
function writeReport(state) {
  const sum = summarize(state);
  if (!sum.active) return null;
  const dir = dataDir('validation');
  const end = state.cycles.length ? dayKey(new Date(state.cycles[state.cycles.length - 1].at)) : sum.startDay;
  const prefix = `level3-${PLATFORM}-${sum.startDay}-`;
  for (const f of fs.readdirSync(dir)) if (f.startsWith(prefix) && f.endsWith('.json')) { try { fs.unlinkSync(path.join(dir, f)); } catch { /* ignore */ } }
  const file = path.join(dir, `${prefix}${end}.json`);
  const perCycle = state.cycles.map((c) => ({
    at: c.at,
    profiles: Object.fromEntries(Object.entries(c.profiles).map(([k, v]) => [k, { pages: v.pages, adFrames: v.adFrames, ads: v.ads.length, byInterest: countBy(v.ads, 'interest') }])),
  }));
  fs.writeFileSync(file, JSON.stringify({ level: 3, platform: PLATFORM, generatedAt: new Date().toISOString(), summary: sum, cycles: perCycle, seedVisits: state.seeds }, null, 2));
  return file;
}

function countBy(list, key) { const o = {}; for (const x of list) o[x[key]] = (o[x[key]] || 0) + 1; return o; }

async function scrollThrough(page, cancel) {
  for (let i = 0; i < 6 && !(cancel && cancel.requested); i++) {
    await page.mouse.wheel(0, rand(500, 900)).catch(() => {});
    await wait(rand(900, 1600), cancel);
  }
  await page.mouse.wheel(0, -4000).catch(() => {});
  await wait(3000, cancel);
}

/** Load one probe page and return the ads it showed. Never throws. */
async function samplePage(page, url, cancel) {
  try {
    const res = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 });
    if (res && res.status() >= 400) return { error: `HTTP ${res.status()}` };
    if (await challengeCheck(page)) return { error: 'bot challenge shown, skipped' };
    await wait(2500, cancel);
    await scrollThrough(page, cancel);
    const pageHost = new URL(page.url()).hostname;
    const links = [];
    let adFrames = 0;
    const frames = page.frames();
    for (let i = 0; i < frames.length; i++) {
      const f = frames[i];
      let frameHost = '';
      try { frameHost = new URL(f.url()).hostname; } catch { continue; }
      if (f !== page.mainFrame() && ads.isAdHost(frameHost)) adFrames++;
      const found = await f.$$eval('a[href]', (as) => as.slice(0, 400).map((a) => ({
        href: a.href, text: (a.innerText || a.getAttribute('aria-label') || '').slice(0, 160),
      }))).catch(() => []);
      for (const l of found) links.push({ ...l, frameHost, pageHost, frameId: i });
    }
    return { ads: ads.adsFromLinks(links), adFrames };
  } catch (e) {
    return { error: String(e.message || e).split('\n')[0].slice(0, 120) };
  }
}

/** After a failed load the tab can stay stuck (later navigations get interrupted): swap it for a new one. */
async function freshTab(ctx, page) {
  const next = await ctx.newPage();
  await page.close().catch(() => {});
  return next;
}

async function probeProfile(dir, settings, { log, cancel, tick }) {
  const out = { pages: 0, adFrames: 0, ads: [] };
  let ctx;
  try {
    ctx = await launchPersistent(dir, { headless: !settings.showBrowser, browser: settings.browser });
    let page = ctx.pages()[0] || await ctx.newPage();
    for (const p of probePages.pages) {
      if (cancel.requested) break;
      const r = await samplePage(page, p.url, cancel);
      if (r.error) {
        log(`    ${p.url}: ${r.error}`);
        page = await freshTab(ctx, page);
      } else { out.pages++; out.adFrames += r.adFrames; out.ads.push(...r.ads); }
      tick();
    }
  } finally {
    await closeContext(ctx);
  }
  return out;
}

async function seedPersona(id, settings, { log, cancel, tick }) {
  const results = [];
  let ctx;
  try {
    ctx = await launchPersistent(dataDir('profiles', id), { headless: !settings.showBrowser, browser: settings.browser });
    let page = ctx.pages()[0] || await ctx.newPage();
    for (const url of retailerSeeds.seeds[id] || []) {
      if (cancel.requested) break;
      try {
        const res = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 });
        if (res && res.status() >= 400) throw new Error(`HTTP ${res.status()}`);
        if (await challengeCheck(page)) throw new Error('bot challenge shown, skipped');
        await scrollThrough(page, cancel);
        results.push({ url, ok: true });
        log(`    viewed ${url}`);
      } catch (e) {
        const msg = String(e.message || e).split('\n')[0].slice(0, 100);
        results.push({ url, ok: false, error: msg });
        log(`    ${url}: ${msg}`);
        page = await freshTab(ctx, page);
      }
      tick();
    }
  } finally {
    await closeContext(ctx);
  }
  return results;
}

/**
 * One validation run: 'seed', 'probe' or 'cycle' (seed if not yet done today, then probe).
 * @param {{settings:object, log:Function, onProgress:Function, cancel:{requested:boolean}, personas:object[]}} o
 *   personas: the personas currently unlocked and switched on
 */
async function runCycle(what, o) {
  const { settings, log = () => {}, onProgress = () => {}, cancel = { requested: false } } = o;
  const state = loadState();
  const eligibleIds = new Set((o.personas || []).map((p) => p.id));
  if (!state.study) {
    const ids = choosePersonas(o.personas || []);
    if (!ids.length) return { ok: false, error: 'No unlocked, switched-on persona has a retailer seed list.' };
    state.study = { startedAt: new Date().toISOString(), startDay: dayKey(), personas: ids };
    log(`Validation study started with ${ids.join(', ')}.`);
  }
  const active = state.study.personas.filter((id) => eligibleIds.has(id));
  const doSeed = what === 'seed' || (what === 'cycle' && state.lastSeedDay !== dayKey());
  const doProbe = what === 'probe' || what === 'cycle';
  const total = (doSeed ? active.reduce((n, id) => n + (retailerSeeds.seeds[id] || []).length, 0) : 0)
    + (doProbe ? probePages.pages.length * (active.length + 1) : 0);
  let current = 0;
  const tick = () => { current++; onProgress({ current, total }); };
  onProgress({ current, total });
  if (doSeed) {
    for (const id of active) {
      if (cancel.requested) break;
      log(`Seeding: ${id} views its retailer pages`);
      const r = await seedPersona(id, settings, { log, cancel, tick });
      state.seeds.push({ at: new Date().toISOString(), persona: id, viewed: r.filter((x) => x.ok).length, failed: r.filter((x) => !x.ok).map((x) => x.url) });
    }
    if (!cancel.requested) state.lastSeedDay = dayKey();
  }
  if (doProbe && !cancel.requested) {
    const cycle = { at: new Date().toISOString(), profiles: {} };
    const order = ['control', ...active].sort(() => Math.random() - 0.5);
    for (const who of order) {
      if (cancel.requested) break;
      log(`Probe: ${who === 'control' ? 'control profile' : `${who} (noise)`}`);
      const dir = who === 'control' ? dataDir('validation', 'control-profile') : dataDir('profiles', who);
      const r = await probeProfile(dir, settings, { log, cancel, tick });
      log(`    ${r.pages} page(s), ${r.adFrames} ad frame(s), ${r.ads.length} ad(s) read`);
      cycle.profiles[who] = r;
    }
    if (!cancel.requested && cycle.profiles.control) {
      state.cycles.push(cycle);
      state.cycles = state.cycles.slice(-40);
      state.lastSlot = slotFor();
    }
  }
  state.seeds = state.seeds.slice(-200);
  saveState(state);
  const file = writeReport(state);
  const sum = summarize(state);
  const text = `day ${sum.days}, ${sum.cycles} probe cycle(s), verdict: ${sum.verdict}`;
  log(`Validation: ${text}${file ? ` (report: validation/${path.basename(file)})` : ''}`);
  return { ok: true, cancelled: !!cancel.requested, summary: text, verdict: sum.verdict };
}

// ---------- schedule ----------
let timer = null;
let hooks = null;

function tickSchedule() {
  if (!hooks) return;
  const s = settingsStore.get();
  if (!s.validation.probeEnabled || hooks.isBusy()) return;
  const h = new Date().getHours();
  if (h < 7 || h >= 23) return;
  const state = loadState();
  if (state.lastSlot === slotFor()) return;
  const sum = summarize(state);
  if (sum.active && sum.verdict !== 'running') return; // study finished: nothing more to do
  // A visible browser window would get in the way: wait until the user steps away.
  if (s.showBrowser && hooks.getIdleSeconds && hooks.getIdleSeconds() < IDLE_SECONDS) return;
  hooks.log(`scheduled probe cycle for ${slotFor()}`);
  hooks.run('cycle');
}

/** @param {{isBusy:()=>boolean, run:(what:string)=>any, log:(l:string)=>void, getIdleSeconds?:()=>number}} h */
function start(h) { hooks = h; reschedule(); }
function reschedule() {
  clearInterval(timer);
  timer = null;
  if (hooks && settingsStore.get().validation.probeEnabled) timer = setInterval(tickSchedule, TICK_MS);
}
function stop() { clearInterval(timer); timer = null; }

function status() {
  const state = loadState();
  return {
    enabled: settingsStore.get().validation.probeEnabled, summary: summarize(state), lastSlot: state.lastSlot,
    lastSeedDay: state.lastSeedDay, nextSlotDue: state.lastSlot !== slotFor(), recentCycles: state.cycles.slice(-6).map((c) => ({
      at: c.at, profiles: Object.fromEntries(Object.entries(c.profiles).map(([k, v]) => [k, { pages: v.pages, ads: v.ads.length, byInterest: countBy(v.ads, 'interest') }])),
    })),
    tally: readJson(F_TALLY, { baseline: {}, noise: {} }),
  };
}

/** Can a validation run start? A study needs at least one eligible persona with a seed list. */
function precheck(eligible) {
  const state = loadState();
  const ids = state.study ? state.study.personas.filter((id) => eligible.some((p) => p.id === id)) : choosePersonas(eligible);
  return ids.length ? { ok: true } : { ok: false, error: 'No unlocked, switched-on persona has a retailer seed list.' };
}

function reset() { saveState({ ...STATE_DEFAULTS }); return { ok: true }; }

/** Level 4 manual tally sheet: counts per interest the user typed in for each week. */
function setTally(t) {
  const clean = { baseline: {}, noise: {} };
  for (const week of ['baseline', 'noise']) {
    for (const [k, v] of Object.entries((t && t[week]) || {})) {
      const n = Math.max(0, Math.min(100000, Math.round(Number(v)) || 0));
      if (/^[a-z-]{1,40}$/.test(k)) clean[week][k] = n;
    }
  }
  return writeJson(F_TALLY, clean);
}

module.exports = {
  start, stop, reschedule, status, lists, runCycle, reset, precheck, setTally, summarize, choosePersonas, slotFor, samplePage,
  MIN_DAYS, MAX_DAYS, MIN_ADS,
};
