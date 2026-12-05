'use strict';
// Persona browsing: one visit (landing page + up to 2 same-site hops), solo/manual sessions,
// the Scatter (every persona, shuffled), and discovery of new sites for a persona.
const { dataDir } = require('../core/paths');
const stats = require('../core/stats');
const roster = require('./roster');
const priority = require('./priority');
const { classifyAll, classify, siteOf } = require('./trackers');
const { launchPersistent, closeContext } = require('./browser');

const NAV_TIMEOUT = 30000;
const BAD_SEGMENTS = new Set(['ad', 'ads', 'sponsored', 'affiliate', 'affiliates', 'cart', 'checkout', 'login', 'logout',
  'signin', 'sign-in', 'signup', 'sign-up', 'register', 'account', 'sspa', 'basket', 'bag', 'subscribe', 'donate', 'auth', 'wishlist']);
const BAD_SUBSTRINGS = ['advert', 'sponsor', 'affiliate', 'doubleclick', 'partner', 'utm_source', 'clickid'];
const FILE_EXT = /\.(pdf|zip|rar|7z|exe|msi|dmg|apk|mp3|mp4|mov|avi|iso|docx?|xlsx?|pptx?)$/i;
const CHALLENGE = [/access denied/i, /are you (a )?human/i, /verify (that )?you are (a )?human/i, /unusual traffic/i,
  /enable javascript and cookies/i, /robot check/i, /just a moment/i, /client challenge/i, /press (and|&) hold/i,
  /captcha/i, /type the characters you see/i, /not a robot/i, /attention required/i, /checking your browser/i,
  /request blocked/i, /pardon our interruption/i, /made by a human/i, /bots use duckduckgo/i];
// Page text is noisier (footers say "protected by reCAPTCHA"), so body text needs explicit challenge wording.
const CHALLENGE_BODY = [/access denied/i, /are you (a )?human/i, /verify (that )?you are (a )?human/i, /unusual traffic/i,
  /enable javascript and cookies to continue/i, /robot check/i, /press (and|&) hold/i, /(complete|solve|enter) the captcha/i,
  /type the characters you see/i, /(i'm|i am|you're|you are) not a robot/i, /checking (if the site connection is secure|your browser)/i,
  /request (was )?blocked/i, /pardon our interruption/i, /made by a human/i, /bots use duckduckgo/i];
const DISCOVERY_SKIP = ['duckduckgo.com', 'google.com', 'bing.com', 'yahoo.com', 'facebook.com', 'instagram.com',
  'twitter.com', 'x.com', 'youtube.com', 'reddit.com', 'wikipedia.org', 'amazon.com', 'pinterest.com', 'tiktok.com', 'linkedin.com',
  'merriam-webster.com', 'dictionary.com', 'thefreedictionary.com', 'wiktionary.org', 'cambridge.org', 'collinsdictionary.com', 'iheart.com', 'msn.com', 'microsoft.com'];

class ChallengeError extends Error {}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const rand = (a, b) => a + Math.random() * (b - a);
const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];

/** Sleep in slices so a stop request is honoured within ~half a second. */
async function wait(ms, cancel) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (cancel && cancel.requested) return;
    await sleep(Math.min(500, end - Date.now()));
  }
}

function isSafeLink(href, rel, current) {
  let t; let c;
  try { t = new URL(href); c = new URL(current); } catch { return false; }
  if (t.protocol !== 'http:' && t.protocol !== 'https:') return false;
  if (t.hostname !== c.hostname) return false;
  if (t.href === c.href) return false;
  const r = String(rel || '').toLowerCase();
  if (r.includes('sponsored') || r.includes('nofollow')) return false;
  const p = t.pathname.toLowerCase();
  if (p.split('/').some((s) => BAD_SEGMENTS.has(s))) return false;
  if (FILE_EXT.test(p)) return false;
  const pq = (p + t.search).toLowerCase();
  return !BAD_SUBSTRINGS.some((s) => pq.includes(s));
}

/** Share of landings that arrive through a real search (the rest are typed-in: no referrer). */
const SEARCH_ARRIVAL_RATE = 0.35;

/** What to type into the search box to find a site: its host name without "www.". */
function arrivalQuery(url) {
  try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return null; }
}

async function challengeCheck(page) {
  const title = await page.title().catch(() => '');
  if (CHALLENGE.some((re) => re.test(title))) return title;
  const body = await page.evaluate(() => (document.body ? document.body.innerText : '').slice(0, 3000)).catch(() => '');
  if (body.length < 2500 && CHALLENGE_BODY.some((re) => re.test(body))) return body.slice(0, 80).replace(/\s+/g, ' ');
  return null;
}

/** Scroll a little now and then while "reading". */
async function dwell(page, cancel, minS = 4, maxS = 12) {
  const end = Date.now() + rand(minS, maxS) * 1000;
  while (Date.now() < end && !(cancel && cancel.requested)) {
    await wait(Math.min(end - Date.now(), rand(1200, 3200)), cancel);
    if (Date.now() >= end) break;
    const dy = Math.random() < 0.85 ? rand(180, 700) : -rand(100, 400);
    await page.mouse.wheel(0, dy).catch(() => {});
  }
}

/** Navigate like a typed-in address: no referer header is ever set by hand. */
async function goto(page, url) {
  const res = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: NAV_TIMEOUT });
  const status = res ? res.status() : 0;
  if (status >= 400) throw new Error(`HTTP ${status}`);
  const ch = await challengeCheck(page);
  if (ch) throw new ChallengeError(`bot challenge shown ("${ch.slice(0, 60)}"), skipped`);
}

function sameDoc(a, b) {
  try {
    const x = new URL(a); const y = new URL(b);
    return x.host === y.host && x.pathname.replace(/\/$/, '') === y.pathname.replace(/\/$/, '') && x.search === y.search;
  } catch { return a === b; }
}

/** Check the response and the page for a bot challenge after a click-driven navigation. */
async function checkArrival(page, resp) {
  const status = resp ? resp.status() : 0;
  if (status >= 400) throw new Error(`HTTP ${status}`);
  const ch = await challengeCheck(page);
  if (ch) throw new ChallengeError(`bot challenge shown ("${ch.slice(0, 60)}"), skipped`);
}

/**
 * Follow a link by clicking it in the page, so the browser sends its own, genuine referrer.
 * Links that open a new tab are opened in place. If the link cannot be clicked (hidden, covered),
 * its address is loaded directly instead (no referrer).
 */
async function followLink(page, link) {
  const sel = `a[data-chaff-i="${link.i}"]`;
  const before = page.url();
  try {
    await page.$eval(sel, (a) => { a.removeAttribute('target'); }).catch(() => {});
    const [resp] = await Promise.all([
      page.waitForNavigation({ waitUntil: 'domcontentloaded', timeout: NAV_TIMEOUT }).catch(() => null),
      page.click(sel, { timeout: 5000 }),
    ]);
    if (page.url() === before) throw new Error('click did not navigate');
    await checkArrival(page, resp);
  } catch (e) {
    if (e instanceof ChallengeError || /^HTTP \d/.test(e.message)) throw e;
    await goto(page, link.href);
  }
}

/** Result rows from one search-engine results page (or null if it showed a challenge). */
async function searchRows(page, engine, q) {
  if (engine === 'duckduckgo') {
    await page.goto(`https://html.duckduckgo.com/html/?q=${encodeURIComponent(q)}`, { waitUntil: 'domcontentloaded', timeout: 20000 });
    if (await challengeCheck(page)) return null;
    const rows = await page.$$eval('.result', (nodes) => nodes.slice(0, 15).map((n, i) => {
      const a = n.querySelector('a.result__a');
      const cls = Array.from(n.classList);
      const ad = cls.includes('ad') || cls.includes('result--ad')
        || Array.from(n.querySelectorAll('span,div')).some((e) => e.textContent.trim().toLowerCase() === 'ad');
      if (a) a.setAttribute('data-chaff-r', String(i));
      const snip = n.querySelector('.result__snippet');
      return { i, href: a ? a.getAttribute('href') : null, text: `${a ? a.innerText : ''} ${snip ? snip.innerText : ''}`, ad };
    })).catch(() => []);
    return rows.filter((r) => !r.ad && r.href).map((r) => {
      try { const u = new URL(r.href, 'https://duckduckgo.com'); return { i: r.i, url: u.searchParams.get('uddg') || u.href, text: r.text }; } catch { return null; }
    }).filter(Boolean);
  }
  await page.goto(`https://www.bing.com/search?q=${encodeURIComponent(q)}`, { waitUntil: 'domcontentloaded', timeout: 20000 });
  // Bing reloads the results page once (adds rdr=1); read only after that settles.
  await page.waitForURL(/[?&]rdr=1/, { timeout: 8000 }).catch(() => {});
  await page.waitForLoadState('load', { timeout: 10000 }).catch(() => {});
  await page.waitForSelector('#b_results li.b_algo h2 a', { timeout: 8000 }).catch(() => {});
  await sleep(1500);
  if (await challengeCheck(page)) return null;
  const rows = await page.$$eval('#b_results > li.b_algo', (lis) => lis.slice(0, 15).map((li, i) => {
    const a = li.querySelector('h2 a');
    const snip = li.querySelector('p, .b_caption');
    if (!a || !a.innerText.trim()) return null;
    a.setAttribute('data-chaff-r', String(i));
    return { i, href: a.href, text: `${a.innerText} ${snip ? snip.innerText : ''}` };
  })).catch(() => []);
  return rows.filter(Boolean).map((r) => {
    const url = decodeBingLink(r.href);
    return url ? { i: r.i, url, text: r.text } : null;
  }).filter(Boolean);
}

/** Bing result links are bing.com/ck/a redirects whose `u` parameter is "a1" + base64url(real URL). */
function decodeBingLink(href) {
  try {
    const u = new URL(href);
    const enc = u.hostname.endsWith('bing.com') ? u.searchParams.get('u') : null;
    if (!enc) return u.href;
    return Buffer.from(enc.slice(2).replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8');
  } catch { return null; }
}

function searchEngines(settings) {
  return settings.searchEngine === 'duckduckgo' ? ['duckduckgo', 'bing'] : ['bing', 'duckduckgo'];
}

/**
 * Reach a persona's site the way a person often does: search for it and click the result.
 * The referrer the site sees is then the real one the browser sends. Returns false (and the
 * caller loads the address directly, with no referrer) if no engine gives a matching result.
 * Throws only for the target site's own errors (HTTP error, bot challenge).
 */
async function arriveViaSearch(page, url, { log, settings, state }) {
  const q = arrivalQuery(url);
  if (!q) return false;
  const site = siteOf(new URL(url).hostname);
  for (const eng of searchEngines(settings)) {
    let rows;
    try { rows = await searchRows(page, eng, q); } catch { rows = null; }
    if (!rows) { log(`  ${eng} showed a bot check, not solving it`); continue; }
    const hit = rows.find((r) => { try { return siteOf(new URL(r.url).hostname) === site; } catch { return false; } });
    if (!hit) continue;
    const sel = `a[data-chaff-r="${hit.i}"]`;
    await page.$eval(sel, (a) => { a.removeAttribute('target'); }).catch(() => {});
    if (state) state.bucket = []; // count only the site's own requests, not the results page's
    let resp = null;
    try {
      const [r] = await Promise.all([
        page.waitForURL((u) => { try { return siteOf(u.hostname) === site; } catch { return false; } }, { waitUntil: 'domcontentloaded', timeout: NAV_TIMEOUT })
          .then(() => null),
        page.click(sel, { timeout: 5000 }),
      ]);
      resp = r;
    } catch {
      continue;
    }
    await checkArrival(page, resp);
    log(`  arrived via a ${eng} search for "${q}"`);
    return true;
  }
  return false;
}

/** Wires popup/dialog handling and a request bucket onto a context. */
function prepareContext(ctx) {
  const state = { bucket: [] };
  ctx.on('request', (req) => { state.bucket.push(req.url()); });
  ctx.on('page', (p) => {
    p.on('dialog', (d) => d.dismiss().catch(() => {}));
    // Popups / new tabs opened by a site are closed straight away.
    if (ctx.pages().length > 1 && p !== ctx.pages()[0]) p.close().catch(() => {});
  });
  for (const p of ctx.pages()) p.on('dialog', (d) => d.dismiss().catch(() => {}));
  return state;
}

async function mainPage(ctx) {
  const pages = ctx.pages();
  for (const extra of pages.slice(1)) await extra.close().catch(() => {});
  return pages[0] || ctx.newPage();
}

/**
 * Visit one landing URL as a persona: load, read, follow up to 2 safe same-site links.
 * Records health, tracker observations and stats. Never throws.
 */
async function visit(ctx, state, persona, url, { log, cancel, settings }) {
  const page = await mainPage(ctx);
  let pagesLoaded = 0;
  let fed = [];
  try {
    state.bucket = [];
    let arrived = false;
    if (settings.arriveViaSearch && Math.random() < SEARCH_ARRIVAL_RATE) {
      arrived = await arriveViaSearch(page, url, { log, settings, state });
      if (arrived && !sameDoc(page.url(), url)) {
        // Reached the site through the search result; carry on to the page we meant to visit.
        await dwell(page, cancel, 2, 5);
        state.bucket = [];
        await goto(page, url);
      }
    }
    if (!arrived) await goto(page, url);
    pagesLoaded++;
    await dwell(page, cancel);
    const landing = classifyAll(state.bucket).map((t) => t.domain);
    roster.recordObservation(persona.id, url, landing);
    fed = fed.concat(landing);
    for (let hop = 0; hop < 2 && !(cancel && cancel.requested); hop++) {
      const cur = page.url();
      const links = await page.$$eval('a[href]', (as) => as.map((a, i) => {
        a.setAttribute('data-chaff-i', String(i));
        return { i, href: a.href, rel: a.getAttribute('rel') || '' };
      })).catch(() => []);
      const safe = links.filter((l) => isSafeLink(l.href, l.rel, cur));
      if (!safe.length) break;
      const next = pick(safe);
      state.bucket = [];
      try {
        await followLink(page, next);
      } catch (e) {
        log(`  deeper link skipped (${String(e.message).split('\n')[0].slice(0, 90)})`);
        break;
      }
      pagesLoaded++;
      await dwell(page, cancel);
      fed = fed.concat(classifyAll(state.bucket).map((t) => t.domain));
    }
    roster.recordSuccess(persona.id, url);
    log(`  ✓ ${url} (${pagesLoaded} page${pagesLoaded === 1 ? '' : 's'}, ${new Set(landing).size} tracker domain${landing.length === 1 ? '' : 's'})`);
    return { ok: true, pagesLoaded, trackers: fed };
  } catch (e) {
    const msg = String(e.message || e).split('\n')[0].slice(0, 160);
    const { removed, count } = roster.recordFailure(persona.id, url, msg);
    log(`  ✗ ${url}: ${msg}${removed ? ` (failed ${roster.STRIKES} times in a row: removed from ${persona.name})` : ` (strike ${count}/${roster.STRIKES})`}`);
    return { ok: false, pagesLoaded, trackers: fed, challenge: e instanceof ChallengeError, error: msg };
  } finally {
    if (pagesLoaded) stats.recordPersonaPages(persona.name, pagesLoaded);
    if (fed.length) stats.recordPersonaTrackers(persona.name, fed);
  }
}

async function openPersona(persona, settings, extra = {}) {
  const ctx = await launchPersistent(dataDir('profiles', persona.id), {
    headless: !settings.showBrowser, browser: settings.browser, ...extra,
  });
  return { ctx, state: prepareContext(ctx) };
}

/** A result is on topic if its title/snippet shares at least two words (4+ letters) with the query. */
function relevant(q, text) {
  const words = (x) => new Set(String(x).toLowerCase().match(/[a-z0-9]{4,}/g) || []);
  const tw = words(text);
  let n = 0;
  for (const w of words(q)) if (tw.has(w)) n++;
  return n >= Math.min(2, words(q).size);
}

/** Organic, on-topic result URLs for a discovery search (null if the engine showed a challenge). */
async function searchResults(page, engine, q) {
  const rows = await searchRows(page, engine, q);
  if (!rows) return null;
  return rows.filter((r) => relevant(q, r.text)).map((r) => r.url);
}

/**
 * Find one new site in the persona's niche: search one of its phrases (preferred engine first,
 * the other if the first shows a bot challenge, which is never solved), keep the first-page
 * organic results that no persona uses yet, add one at random.
 */
async function discover(ctx, persona, { log, settings }) {
  try {
    const phrases = persona.searches && persona.searches.length ? persona.searches : [persona.name];
    const q = pick(phrases);
    const page = await mainPage(ctx);
    const engines = searchEngines(settings);
    let links = null;
    for (const eng of engines) {
      links = await searchResults(page, eng, q).catch(() => null);
      if (links) break;
      log(`  discovery: ${eng} showed a bot check, not solving it`);
    }
    if (!links) return null;
    const taken = roster.allSites();
    const candidates = [];
    for (const href of links) {
      let real;
      try { real = new URL(href); } catch { continue; }
      if (real.protocol !== 'https:' && real.protocol !== 'http:') continue;
      if (FILE_EXT.test(real.pathname)) continue;
      const site = siteOf(real.hostname);
      if (taken.has(site)) continue;
      if (DISCOVERY_SKIP.some((d) => site === d || real.hostname === d || real.hostname.endsWith(`.${d}`))) continue;
      if (classify(real.href)) continue;
      candidates.push(real.href);
    }
    if (!candidates.length) { log(`  discovery: nothing new for "${q}"`); return null; }
    const chosen = pick(candidates);
    const res = roster.addUrl(persona.id, chosen);
    if (!res) { log('  discovery: nothing new'); return null; }
    log(`  discovery: "${q}" → added ${chosen}${res.evicted.length ? ` (dropped oldest: ${res.evicted.join(', ')})` : ''}`);
    return chosen;
  } catch (e) {
    log(`  discovery skipped: ${String(e.message).split('\n')[0].slice(0, 100)}`);
    return null;
  }
}

/**
 * One persona session: 5-8 landing URLs, optional 10-30 s gaps (manual runs), discovery at the end.
 * @returns {Promise<{ok:boolean, cancelled:boolean, pagesVisited:number, pagesLoaded:number, totalPages:number, trackers:number, error?:string}>}
 */
async function runPersonaSession(persona, { log = () => {}, onProgress = () => {}, cancel = { requested: false }, settings, gaps = false, launch = {} }) {
  const urls = priority.pickSessionUrls(persona.id);
  const out = { ok: true, cancelled: false, pagesVisited: 0, pagesLoaded: 0, totalPages: urls.length, trackers: 0, challenges: 0, trackerDomains: [] };
  const domains = new Set();
  if (!urls.length) return { ...out, ok: false, error: `${persona.name} has no sites left. Add one in its card.` };
  log(`${persona.name}: ${urls.length} sites this session`);
  onProgress({ current: 0, total: urls.length });
  let opened;
  try {
    opened = await openPersona(persona, settings, launch);
  } catch (e) {
    return { ...out, ok: false, error: String(e.message).split('\n')[0] };
  }
  try {
    for (let i = 0; i < urls.length; i++) {
      if (cancel.requested) { out.cancelled = true; break; }
      const r = await visit(opened.ctx, opened.state, persona, urls[i], { log, cancel, settings });
      if (r.ok) out.pagesVisited++;
      if (r.challenge) out.challenges++;
      out.pagesLoaded += r.pagesLoaded;
      out.trackers += r.trackers.length;
      for (const d of r.trackers) domains.add(d);
      onProgress({ current: i + 1, total: urls.length });
      if (gaps && i < urls.length - 1 && !cancel.requested) {
        const s = Math.round(rand(10, 30));
        log(`  next site in ${s}s`);
        await wait(s * 1000, cancel);
      }
    }
    if (cancel.requested) out.cancelled = true;
    if (!out.cancelled && settings.discovery) await discover(opened.ctx, persona, { log, settings });
  } finally {
    await closeContext(opened.ctx);
  }
  if (out.pagesVisited > 0) stats.recordPersonaRun(persona.name);
  out.trackerDomains = [...domains];
  return out;
}

/**
 * The Scatter: the session sites of every given persona (the caller passes only unlocked,
 * switched-on ones) shuffled together into one run. Each persona first
 * touched in the run uses one of the day's manual sessions (chargeManual).
 */
async function runScatter({ log = () => {}, onProgress = () => {}, cancel = { requested: false }, settings, chargeManual, personas = roster.all(), gapRange = [10, 30] }) {
  const prio = priority.priorityDomains();
  const obs = roster.observations();
  let queue = [];
  for (const p of personas) for (const url of priority.pickSessionUrls(p.id)) queue.push({ persona: p, url });
  queue = priority.weightedShuffle(queue, (e) => 1 + Math.min(((obs[e.persona.id] || {})[e.url] || []).filter((d) => prio.has(d)).length, 5));
  log(`Shuffled ${queue.length} pages from ${personas.length} personas into one run.`);
  onProgress({ current: 0, total: queue.length });
  const touched = new Set();
  const out = { pagesVisited: 0, pagesLoaded: 0, cancelled: false, totalPages: queue.length, personasTouched: [], capReached: false };
  let open = null; // {persona, ctx, state}
  try {
    for (let i = 0; i < queue.length; i++) {
      const { persona, url } = queue[i];
      if (cancel.requested) { out.cancelled = true; log(`Stopped after ${i} of ${queue.length} pages.`); break; }
      if (!touched.has(persona.id)) {
        if (!chargeManual()) { out.capReached = true; log(`Daily session cap (${stats.MANUAL_PER_DAY}) reached: the Scatter ends here.`); break; }
        touched.add(persona.id);
      }
      if (!open || open.persona.id !== persona.id) {
        if (open) await closeContext(open.ctx);
        open = null;
        try {
          const o = await openPersona(persona, settings);
          open = { persona, ...o };
        } catch (e) {
          log(`  could not open ${persona.name}'s browser: ${String(e.message).split('\n')[0]}`);
          onProgress({ current: i + 1, total: queue.length });
          continue;
        }
      }
      log(`[${i + 1}/${queue.length}] ${persona.name}`);
      const r = await visit(open.ctx, open.state, persona, url, { log, cancel, settings });
      if (r.ok) out.pagesVisited++;
      out.pagesLoaded += r.pagesLoaded;
      onProgress({ current: i + 1, total: queue.length });
      if (i < queue.length - 1 && !cancel.requested) {
        const s = Math.round(rand(gapRange[0], gapRange[1]));
        log(`  next page in ${s}s`);
        await wait(s * 1000, cancel);
      }
    }
  } finally {
    if (open) await closeContext(open.ctx);
  }
  for (const id of touched) stats.recordPersonaRun(roster.get(id).name);
  out.personasTouched = [...touched].map((id) => roster.get(id).name);
  out.totalPersonas = personas.length;
  return out;
}

module.exports = {
  discover, runPersonaSession, runScatter, visit, prepareContext, arriveViaSearch, followLink, isSafeLink, arrivalQuery, decodeBingLink, relevant, sameDoc,
  challengeCheck, ChallengeError, CHALLENGE, CHALLENGE_BODY, DISCOVERY_SKIP, wait, sleep, rand,
};
