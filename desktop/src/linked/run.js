'use strict';
// One linked session: a persona's usual sites browsed in the linked profile (so the linked
// providers' tags on those sites see the signed-in account), plus the providers' own
// allow-listed pages (YouTube videos the sites link to or embed; an Amazon product page; Google
// searches only if the person turned them on). Signed-in state is checked before and after;
// a challenge, HTTP 429 or sign-out pauses that provider until the person resumes it.
const priority = require('../engine/priority');
const session = require('../engine/session');
const { classify, siteOf } = require('../engine/trackers');
const { closeContext } = require('../engine/browser');
const rules = require('./rules');
const limiter = require('./limiter');
const detect = require('./detect');
const state = require('./state');
const profile = require('./profile');
const guard = require('./guard');
const reach = require('../engine/reach');

const SITES_PER_SESSION = 4;
const VIDEOS_PER_SESSION = 2;
const VIDEO_SECONDS = [20, 90];
const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];
const shuffle = (arr) => arr.map((x) => [Math.random(), x]).sort((a, b) => a[0] - b[0]).map((x) => x[1]);

/** Why a persona cannot run linked (null if it can). */
function personaRefusal(persona) {
  if (!persona) return 'Unknown persona.';
  if (persona.sensitive) return `${persona.name} covers a sensitive subject and never runs on linked accounts.`;
  return null;
}

/** Everything that must hold before a linked session starts (except the profile lock). */
function precheck(persona, settings, now = new Date()) {
  const refusal = personaRefusal(persona);
  if (refusal) return { ok: false, error: refusal };
  const active = state.activeIds();
  if (!active.length) return { ok: false, error: 'No linked account is switched on.' };
  const s = state.load();
  const pace = limiter.canStart({ now, sessions: s.sessions, perDay: (settings.linked || {}).sessionsPerDay, lastAnonAt: s.lastAnonAt });
  if (!pace.ok) return { ok: false, error: `Not now: ${pace.reason}.`, waitMinutes: pace.waitMinutes };
  return { ok: true, active };
}

/** Watch one video page: muted (browser flag), 20-90 s, leave if the player moves on by itself. */
async function watch(page, url, cancel) {
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 });
  const want = new URL(url).searchParams.get('v');
  const end = Date.now() + session.rand(VIDEO_SECONDS[0], VIDEO_SECONDS[1]) * 1000;
  while (Date.now() < end && !cancel.requested) {
    // eslint-disable-next-line no-await-in-loop
    await session.wait(Math.min(2000, end - Date.now()), cancel);
    let now = '';
    try { now = new URL(page.url()).searchParams.get('v'); } catch { now = ''; }
    if (now !== want) break; // autoplay moved to another video: stop, never follow the chain
  }
  await page.goto('about:blank').catch(() => {});
}

/**
 * @param {object} persona
 * @param {{settings:object, log?:Function, onProgress?:Function, cancel?:{requested:boolean}}} o
 */
async function runLinkedSession(persona, { settings, log = () => {}, onProgress = () => {}, cancel = { requested: false } }) {
  const pre = precheck(persona, settings);
  if (!pre.ok) return pre;
  const dir = profile.profileDir();
  if (await profile.inUse(dir)) return { ok: false, error: 'The linked browser window is open. Close it first.' };
  const linkedOpts = settings.linked || {};
  const active = pre.active;
  const triggers = [];
  const stop = { get requested() { return cancel.requested || triggers.length > 0; } };
  const perProvider = Object.fromEntries(active.map((id) => [id, { trackerRequests: 0, trackerBlocked: 0, providerPages: 0 }]));
  let blocked = 0;
  state.noteSession();
  log(`Linked session as ${persona.name} (${active.join(', ')})`);
  const ctx = await guard.openLinked(dir, {
    headless: !settings.showBrowser,
    browser: settings.browser,
    active,
    searchAllowed: () => !!linkedOpts.googleSearch && limiter.searchesLeft({ searches: state.load().searches }) > 0,
    onBlocked: () => { blocked++; },
    onTrigger: (t) => { if (!triggers.some((x) => x.provider === t.provider)) triggers.push(t); },
  });
  const out = { ok: true, persona: persona.id, pagesLoaded: 0, sites: [], videos: 0, searches: 0, products: 0, paused: [], blocked: 0 };
  const videos = new Set();
  const products = new Set();
  try {
    // A provider's tracker counts only when it answered; requests the network stopped are counted apart.
    const providerOf = (url) => { const hit = classify(url); const p = hit && rules.providerOfCompany(hit.company); return p && perProvider[p.id] ? perProvider[p.id] : null; };
    ctx.on('response', (res) => { const pp = providerOf(res.url()); if (pp) pp.trackerRequests++; });
    ctx.on('requestfailed', (req) => {
      const pp = providerOf(req.url());
      if (pp && reach.outcomeOf(req.failure() && req.failure().errorText) === 'blocked') pp.trackerBlocked++;
    });
    // 1. Signed in? (cookie presence only)
    const before = Object.fromEntries(active.map((id) => [id, { signedIn: false }]));
    const cookies0 = await ctx.cookies();
    const live = [];
    for (const id of active) {
      before[id] = detect.signedIn(cookies0, id);
      if (before[id].signedIn) live.push(id);
      else { state.pause(id, 'not signed in any more (checked before the session)'); out.paused.push(id); log(`  ${id}: not signed in, paused`); }
    }
    if (!live.length) { out.ok = false; out.error = 'No linked account is signed in. Link it again.'; return out; }

    // 2. The persona's own sites.
    const sstate = session.prepareContext(ctx);
    const visitSettings = { ...settings, arriveViaSearch: false, discovery: false };
    const linkFilter = (href) => rules.decide({ url: href, method: 'GET', isNavigation: true, isMainFrame: true }, { active: live }).allow;
    const collect = async (page) => {
      const hrefs = await page.$$eval('a[href], iframe[src]', (els) => els.slice(0, 600).map((e) => e.href || e.src)).catch(() => []);
      for (const h of hrefs) {
        const w = rules.cleanWatchUrl(h); if (w) videos.add(w);
        const a = rules.cleanProductUrl(h); if (a) products.add(a);
      }
    };
    const urls = priority.pickSessionUrls(persona.id).slice(0, SITES_PER_SESSION);
    const total = urls.length + (live.includes('google') ? VIDEOS_PER_SESSION : 0) + (live.includes('amazon') ? 1 : 0);
    let step = 0;
    onProgress({ current: 0, total });
    for (const url of urls) {
      if (stop.requested) break;
      // eslint-disable-next-line no-await-in-loop
      const r = await session.visit(ctx, sstate, persona, url, { log, cancel: stop, settings: visitSettings, linkFilter, onPage: collect });
      out.pagesLoaded += r.pagesLoaded;
      if (r.ok) out.sites.push(siteOf(url));
      onProgress({ current: ++step, total });
    }
    const page = ctx.pages()[0] || await ctx.newPage();

    // 3. Provider pages (allow-listed only).
    if (live.includes('google') && !stop.requested) {
      for (const v of shuffle([...videos]).slice(0, VIDEOS_PER_SESSION)) {
        if (stop.requested) break;
        try {
          // eslint-disable-next-line no-await-in-loop
          await watch(page, v, stop);
          // eslint-disable-next-line no-await-in-loop
          const t = await guard.pageCheck(page, live);
          if (t) triggers.push(t);
          out.videos++; out.pagesLoaded++; perProvider.google.providerPages++;
          log('  watched a YouTube video the persona\'s sites link to');
        } catch (e) { log(`  video skipped (${String(e.message).split('\n')[0].slice(0, 80)})`); }
        onProgress({ current: ++step, total });
      }
      if (!videos.size) log('  no YouTube links on these pages this time');
      const left = limiter.searchesLeft({ searches: state.load().searches });
      if (linkedOpts.googleSearch && left > 0 && !stop.requested && (persona.searches || []).length) {
        const q = pick(persona.searches);
        try {
          state.noteSearch();
          await page.goto(`https://www.google.com/search?q=${encodeURIComponent(q)}`, { waitUntil: 'domcontentloaded', timeout: 30000 });
          const t = await guard.pageCheck(page, live);
          if (t) triggers.push(t);
          else { await session.wait(session.rand(5000, 10000), stop); out.searches++; out.pagesLoaded++; perProvider.google.providerPages++; log(`  Google search (turned on by you): "${q}"`); }
        } catch (e) { log(`  search skipped (${String(e.message).split('\n')[0].slice(0, 80)})`); }
      }
    }
    if (live.includes('amazon') && !stop.requested && products.size) {
      const url = pick([...products]);
      try {
        await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 });
        const t = await guard.pageCheck(page, live);
        if (t) triggers.push(t);
        else { await session.wait(session.rand(8000, 20000), stop); out.products++; out.pagesLoaded++; perProvider.amazon.providerPages++; log('  viewed one product page a persona site links to'); }
      } catch (e) { log(`  product page skipped (${String(e.message).split('\n')[0].slice(0, 80)})`); }
      onProgress({ current: ++step, total });
    }

    // 4. Still signed in?
    const cookies1 = await ctx.cookies();
    for (const id of live) {
      const t = detect.signOutTrigger(id, before[id], detect.signedIn(cookies1, id));
      if (t) triggers.push(t);
    }
  } finally {
    out.blocked = blocked;
    await closeContext(ctx);
    state.noteSessionEnd();
    for (const t of triggers) {
      if (out.paused.includes(t.provider)) continue;
      state.pause(t.provider, t.reason);
      out.paused.push(t.provider);
      log(`  ${t.reason}: ${t.provider} paused. Resume it by hand in Linked accounts.`);
    }
    for (const id of active) {
      state.logActivity(id, {
        persona: persona.name, pages: out.pagesLoaded, sites: out.sites, providerPages: (perProvider[id] || {}).providerPages || 0,
        trackerRequests: (perProvider[id] || {}).trackerRequests || 0, trackerBlockedByNetwork: (perProvider[id] || {}).trackerBlocked || 0, blockedRequests: blocked,
        result: out.paused.includes(id) ? `paused: ${(triggers.find((t) => t.provider === id) || { reason: 'not signed in' }).reason}` : (cancel.requested ? 'stopped' : 'ok'),
      });
    }
  }
  return out;
}

module.exports = { runLinkedSession, precheck, personaRefusal, watch, SITES_PER_SESSION, VIDEOS_PER_SESSION, VIDEO_SECONDS };
