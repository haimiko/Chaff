'use strict';
// Every request Chaff sends to a search engine, in one place:
//   - search arrival (settings.arriveViaSearch): reach a persona's site by searching for it and
//     clicking the result, so the site sees the browser's genuine referrer;
//   - discovery searches (settings.discovery): one topic search after a session, to find new sites.
// Turning both settings off means Chaff never loads a search engine. Linked sessions never search
// here (they turn both off). Search-engine challenges are never solved: the engine is skipped.
const { siteOf } = require('./trackers');

const NAV_TIMEOUT = 30000;
// Lazy: session.js requires this module, and these helpers live there.
const sleep = (ms) => require('./session').sleep(ms); // eslint-disable-line global-require
const challengeCheck = (page) => require('./session').challengeCheck(page); // eslint-disable-line global-require
const checkArrival = (page, resp) => require('./session').checkArrival(page, resp); // eslint-disable-line global-require

/** Share of landings that arrive through a real search (the rest are typed-in: no referrer). */
const SEARCH_ARRIVAL_RATE = 0.35;

/** What to type into the search box to find a site: its host name without "www.". */
function arrivalQuery(url) {
  try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return null; }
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
    if (state) state.reach.reset(); // count only the site's own requests, not the results page's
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


module.exports = { SEARCH_ARRIVAL_RATE, arrivalQuery, searchRows, decodeBingLink, searchEngines, arriveViaSearch, relevant, searchResults };
