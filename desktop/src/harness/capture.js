'use strict';
// Price scans: open the same page in a persona's aged noise profile (the one its sessions have
// been browsing with) and in a fresh, empty profile, seconds apart, and compare prices, trackers
// and caching headers. The user's own browser profile is never opened, copied or read.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { dataDir } = require('../core/paths');
const settingsStore = require('../core/settings');
const stats = require('../core/stats');
const roster = require('../engine/roster');
const { classifyAll } = require('../engine/trackers');
const reach = require('../engine/reach');
const { launchPersistent, closeContext } = require('../engine/browser');
const { isSafeLink, CHALLENGE, CHALLENGE_BODY, sleep } = require('../engine/session');
const { snapshot, readPrices, parsePrice } = require('./extract');
const targets = require('./targets');

const BASELINE_CAP = 20;

function profileDirOf(id) { return path.join(dataDir('profiles'), id); }
function hasProfile(id) { try { return fs.readdirSync(profileDirOf(id)).length > 0; } catch { return false; } }

/** Personas that have an aged profile (have run at least once), most-used first. */
function agedPersonas() {
  const runs = stats.personaStats().personaRunCounts;
  return roster.all()
    .filter((p) => hasProfile(p.id))
    .map((p) => ({ id: p.id, name: p.name, runs: runs[p.name] || 0 }))
    .sort((a, b) => b.runs - a.runs);
}

/** The persona whose profile a scan uses: the one chosen in settings, else the most-used one. */
function scanPersona(s = settingsStore.get()) {
  const list = agedPersonas();
  return list.find((p) => p.id === s.scan.personaId) || list[0] || null;
}

async function precheck() {
  const p = scanPersona();
  if (!p) return { ok: false, error: 'Run at least one persona session first: the scan compares a persona\'s aged profile with a fresh one.' };
  return { ok: true, persona: p };
}

function rmrf(p) { try { fs.rmSync(p, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }); } catch { /* ignore */ } }

function isBlocked(title, bodyText, hadPrices) {
  if (CHALLENGE.some((re) => re.test(title || ''))) return true;
  if (!hadPrices && CHALLENGE_BODY.some((re) => re.test(String(bodyText || '').slice(0, 2000)))) return true;
  return false;
}

/** Read one page in one profile. Never throws: errors come back as {error}. */
async function readSide(ctx, url, { divergence, shotPath }) {
  const page = ctx.pages()[0] || await ctx.newPage();
  const hosts = [];
  const xhr = [];
  let cookieVaried = false;
  // Each request with its outcome: only trackers that answered are listed; network-blocked ones are counted apart.
  const byReq = new Map();
  const onReq = (r) => { const e = { url: r.url(), outcome: 'pending' }; byReq.set(r, e); hosts.push(e); };
  const onDone = (r) => { const e = byReq.get(r); if (e) e.outcome = 'ok'; };
  const onFail = (r) => { const e = byReq.get(r); if (e && e.outcome !== 'ok') e.outcome = reach.outcomeOf(r.failure() && r.failure().errorText); };
  const onRes = (res) => {
    onDone(res.request());
    try {
      if (res.request().isNavigationRequest() && res.frame() === page.mainFrame()) {
        cookieVaried = /(^|,)\s*cookie\s*(,|$)/i.test(res.headers().vary || '');
      }
      const ct = res.headers()['content-type'] || '';
      if (ct.includes('json') && xhr.length < 60) {
        res.text().then((t) => { if (t.length < 3000000) { try { xhr.push(JSON.parse(t)); } catch { /* not JSON */ } } }).catch(() => {});
      }
    } catch { /* ignore */ }
  };
  page.on('request', onReq);
  page.on('response', onRes);
  page.on('requestfinished', onDone);
  page.on('requestfailed', onFail);
  try {
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 });
    let raw = null;
    let result = null;
    const until = Date.now() + 15000;
    for (;;) {
      raw = await snapshot(page).catch(() => raw || { title: '', bodyText: '' });
      result = readPrices(raw, xhr);
      if (result.prices.length || Date.now() > until) break;
      await sleep(1500);
    }
    const out = { title: raw.title, pricesFound: result.prices, trackers: [], cookieVaried };
    if (isBlocked(raw.title, raw.bodyText, result.prices.length > 0)) {
      out.pricesFound = [];
      out.likelyBlocked = true;
    } else {
      if (result.lineItems.length) out.lineItems = result.lineItems;
      const svr = structuredVsRendered(result, divergence);
      if (svr) out.structuredVsRendered = svr;
      // Both profiles are Chaff's own (never logged in), so a screenshot shows nothing personal.
      if (shotPath) await page.screenshot({ path: shotPath, fullPage: true, timeout: 15000 }).catch(() => {});
    }
    out.trackers = classifyAll(hosts.filter((e) => e.outcome === 'ok').map((e) => e.url)).map((t) => ({ domain: t.domain, company: t.company, category: t.category }));
    const r = reach.tally(hosts);
    out.trackerReach = { tried: r.tried, connected: r.connected, blocked: r.blocked, blockedDomains: r.blockedDomains };
    out._anchors = await page.$$eval('a[href]', (as) => as.slice(0, 3000).map((a) => ({
      href: a.href, rel: a.getAttribute('rel') || '', text: (a.innerText || '').slice(0, 200), parent: a.parentElement ? (a.parentElement.innerText || '').slice(0, 300) : '',
    }))).catch(() => []);
    return out;
  } catch (e) {
    return { error: String(e.message || e).split('\n')[0].slice(0, 300) };
  } finally {
    page.off('request', onReq);
    page.off('response', onRes);
    page.off('requestfinished', onDone);
    page.off('requestfailed', onFail);
  }
}

/** The structured (ld+json / meta) price disagrees with every price shown on the page. */
function structuredVsRendered(result, divergence) {
  if (!divergence || !result.renderedCompare || !result.renderedCompare.length || result.cheapest == null) return null;
  const s = result.cheapest;
  if (result.renderedCompare.some((v) => Math.abs(v - s) <= 0.01)) return null;
  const r = Math.min(...result.renderedCompare);
  if (Math.abs(r - s) >= 1 && r / s >= 0.2) return { structuredPrice: `$${s.toFixed(2)}`, renderedPrice: `$${r.toFixed(2)}` };
  return null;
}

function pickDeepLinks(side, currentUrl, n) {
  const seen = new Set();
  const cands = [];
  for (const a of side._anchors || []) {
    if (seen.has(a.href)) continue;
    seen.add(a.href);
    if (!isSafeLink(a.href, a.rel, currentUrl)) continue;
    if (!/[$£€]\s?\d/.test(`${a.text} ${a.parent}`)) continue;
    let u;
    try { u = new URL(a.href); } catch { continue; }
    const full = u.pathname + u.search;
    if (targets.PRODUCT_HINTS.some((re) => re.test(full))) { cands.push(a.href); continue; }
    if (targets.LISTING_HINTS.some((re) => re.test(full))) continue;
    const segs = u.pathname.split('/').filter(Boolean);
    if (!segs.length || (segs.length === 1 && ['store', 'shop', 'home'].includes(segs[0].toLowerCase()))) continue;
    cands.push(a.href);
  }
  const out = [];
  while (cands.length && out.length < n) out.push(cands.splice(Math.floor(Math.random() * cands.length), 1)[0]);
  return out;
}

function priceRange(side) {
  if (!side || side.error) return null;
  const nums = (side.pricesFound || []).map(parsePrice).filter((x) => x != null);
  return nums.length ? { min: Math.min(...nums), max: Math.max(...nums), count: nums.length } : null;
}

/**
 * Signals that a page treats the aged profile differently from a fresh one. Pure: no stats.
 * @returns {{signals:string[], pricingTrackers:string[], agedPrice:number|null, freshPrice:number|null, svr:object|null}}
 */
function signalsFor(aged, fresh, divergence) {
  const all = [...((aged && aged.trackers) || []), ...((fresh && fresh.trackers) || [])];
  const signals = [];
  const pricing = all.filter((t) => t.category === 'pricing');
  if (pricing.length) signals.push('pricing_tracker');
  if ((aged && aged.cookieVaried) || (fresh && fresh.cookieVaried)) signals.push('cookie_varies');
  const ar = priceRange(aged);
  const fr = priceRange(fresh);
  let agedPrice = null; let freshPrice = null;
  if (divergence && ar && fr && ar.count === fr.count) {
    if (Math.abs(ar.min - fr.min) >= 1) { signals.push('price_gap'); agedPrice = ar.min; freshPrice = fr.min; } else if (Math.abs(ar.max - fr.max) >= 1) { signals.push('price_gap'); agedPrice = ar.max; freshPrice = fr.max; }
  }
  const svr = (aged && aged.structuredVsRendered) || (fresh && fresh.structuredVsRendered) || null;
  if (svr) signals.push('structured_rendered_mismatch');
  return { signals, pricingTrackers: [...new Set(pricing.map((t) => `${t.company} (${t.domain})`))], agedPrice, freshPrice, svr, trackerCount: all.length };
}

/** Records lifetime stats for one page pair and flags the domain if any signal fired. */
function surveillanceCheck(url, aged, fresh, divergence) {
  const s = signalsFor(aged, fresh, divergence);
  stats.addTrackersSeen(s.trackerCount);
  if (!s.signals.length) return { flagged: false, signals: s.signals };
  let domain = '';
  try { domain = new URL(url).hostname.replace(/^www\./, ''); } catch { domain = url; }
  stats.flagDomain(domain, {
    signals: s.signals,
    trackers: s.pricingTrackers,
    agedPrice: s.agedPrice != null ? `$${s.agedPrice.toFixed(2)}` : null,
    freshPrice: s.freshPrice != null ? `$${s.freshPrice.toFixed(2)}` : null,
    structuredPrice: s.svr ? s.svr.structuredPrice : null,
    renderedPrice: s.svr ? s.svr.renderedPrice : null,
    url,
    at: new Date().toISOString(),
  });
  return { flagged: true, signals: s.signals, domain };
}

function strip(side) { if (!side) return side; const { _anchors, ...rest } = side; return rest; } // eslint-disable-line no-unused-vars

/**
 * Run a scan.
 * @param {{mode:'baseline'|'catch', customUrls?:string[], personaId?:string, save?:boolean, log?:Function, onProgress?:Function, cancel?:{requested:boolean}}} o
 */
async function runScan(o) {
  const log = o.log || (() => {});
  const onProgress = o.onProgress || (() => {});
  const cancel = o.cancel || { requested: false };
  const mode = o.mode || 'baseline';
  const settings = settingsStore.get();
  const persona = o.personaId ? agedPersonas().find((p) => p.id === o.personaId) : scanPersona(settings);
  if (!persona) throw new Error('No persona has an aged profile yet: run a persona session first.');
  const save = o.save !== false;
  const reportsDir = dataDir('reports');
  const runId = new Date().toISOString().replace(/[:.]/g, '-');
  const tmpFresh = fs.mkdtempSync(path.join(os.tmpdir(), 'chaff-scan-fresh-'));
  const tmpShots = fs.mkdtempSync(path.join(os.tmpdir(), 'chaff-scan-shots-'));
  const evidenceDir = path.join(reportsDir, `${runId}-evidence`);
  const report = { timestamp: new Date().toISOString(), mode, persona: persona.name, products: [] };
  let aged = null; let fresh = null;
  let productsDone = 0;
  let captures = 0;
  let shotN = 0;
  const flaggedThisRun = [];
  try {
    log(`Comparing ${persona.name}'s aged profile with a fresh, empty one.`);
    aged = await launchPersistent(profileDirOf(persona.id), { headless: !settings.showBrowser, browser: settings.browser });
    fresh = await launchPersistent(tmpFresh, { headless: !settings.showBrowser, browser: aged.chaffChannel });
    report.browser = { chrome: 'Google Chrome', chromium: 'Chromium', firefox: 'Firefox' }[aged.chaffChannel] || 'Microsoft Edge';
    let list = [];
    if (mode === 'baseline') list = [...targets.travelTargets(), ...targets.PRODUCTS.map(targets.productTarget)];
    else list = (o.customUrls || []).map((u) => String(u).trim()).filter(Boolean).map(targets.productTarget);
    for (let i = list.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [list[i], list[j]] = [list[j], list[i]]; }
    log(`${list.length} target(s) this run${mode === 'baseline' ? ` (stops after ${BASELINE_CAP} page pairs)` : ''}.`);
    onProgress({ current: 0, total: list.length });

    const capturePair = async (url, divergence, label) => {
      const n = String(++shotN).padStart(3, '0');
      const shotAged = save ? path.join(tmpShots, `${n}-aged.png`) : null;
      const shotFresh = save ? path.join(tmpShots, `${n}-fresh.png`) : null;
      log(`→ ${label}`);
      const a = await readSide(aged, url, { divergence, shotPath: shotAged });
      await sleep(3000);
      const f = await readSide(fresh, url, { divergence, shotPath: shotFresh });
      captures++;
      const chk = surveillanceCheck(url, a, f, divergence);
      const describe = (s) => (s.error ? `error: ${s.error.slice(0, 80)}` : `${s.likelyBlocked ? 'BLOCKED ' : ''}${s.pricesFound.length} price(s), ${s.trackers.length} tracker(s)`);
      log(`   aged: ${describe(a)} | fresh: ${describe(f)}`);
      if (chk.flagged) {
        log(`   ⚑ flagged ${chk.domain}: ${chk.signals.join(', ')}`);
        flaggedThisRun.push(chk.domain);
        if (save) {
          fs.mkdirSync(evidenceDir, { recursive: true });
          for (const [src, side] of [[shotAged, 'aged'], [shotFresh, 'fresh']]) {
            try { fs.copyFileSync(src, path.join(evidenceDir, `${n}-${chk.domain.replace(/[^a-z0-9.-]/gi, '_')}-${side}.png`)); } catch { /* no shot */ }
          }
        }
      }
      report.products.push({ label, url, aged: strip(a), fresh: strip(f) });
      return { a, f };
    };

    for (const t of list) {
      if (cancel.requested) { log('Stopped.'); break; }
      if (mode === 'baseline' && captures >= BASELINE_CAP) { log(`Reached ${BASELINE_CAP} page pairs for this run.`); break; }
      const { a, f } = await capturePair(t.url, t.divergence, t.label);
      if (t.deep && !a.error) {
        const n = (a.pricesFound && a.pricesFound.length) || (f.pricesFound && f.pricesFound.length) ? 5 : 2;
        const links = pickDeepLinks(a, t.url, n);
        for (let k = 0; k < links.length; k++) {
          if (cancel.requested) break;
          if (mode === 'baseline' && captures >= BASELINE_CAP) break;
          await capturePair(links[k], true, `${t.label} → deeper ${k + 1}`);
        }
      }
      // Credit only targets whose page actually loaded in at least one profile.
      if (!a.error || !f.error) stats.recordSiteScanned();
      productsDone++;
      onProgress({ current: productsDone, total: list.length });
    }
  } finally {
    await Promise.all([closeContext(aged), closeContext(fresh)]);
    rmrf(tmpFresh); rmrf(tmpShots);
  }
  if (productsDone > 0) stats.recordScanRun();
  const empty = report.products.filter((p) => p.aged.error || p.fresh.error || !p.aged.title || !(p.aged.pricesFound || []).length);
  if (empty.length) {
    log(`No usable data from ${empty.length} page(s):`);
    for (const p of empty) log(`  - ${p.label}${p.aged.likelyBlocked || p.fresh.likelyBlocked ? ' (bot check shown, skipped)' : p.aged.error || p.fresh.error ? ' (did not load)' : ' (no price found)'}`);
  }
  let outPath = null;
  if (save) {
    outPath = path.join(reportsDir, `${runId}.json`);
    fs.writeFileSync(outPath, JSON.stringify(report, null, 2));
    log(`Report saved as reports/${runId}.json in the data folder.`);
  }
  return { ok: true, cancelled: !!cancel.requested, outPath, productsDone, captures, flagged: flaggedThisRun, persona: persona.name };
}

module.exports = { runScan, precheck, agedPersonas, scanPersona, signalsFor, priceRange, pickDeepLinks, isBlocked, structuredVsRendered, BASELINE_CAP };
