'use strict';
// Pure helpers for the level 3 retargeting probe: which links on a page are ads, where an ad
// leads (read from the click URL's own parameters: the click URL is never requested, because
// fetching it would register a click and bill the advertiser), the advertiser's interest, and
// the two-proportion test that decides whether the noise profile sees more on-topic ads.
const { siteOf, classifyHost } = require('../engine/trackers');
const interestMap = require('./interest-map.json');

// Click-through URLs of the common ad networks (href patterns).
const AD_CLICK = [
  /googleadservices\.com\/pagead\/aclk/i, /adclick\.g\.doubleclick\.net/i, /ad\.doubleclick\.net\/ddm\/(clk|trackclk)/i,
  /doubleclick\.net\/pcs\/click/i, /\.criteo\.com\/delivery\/ck\.php/i, /cat\.[a-z0-9-]+\.criteo\.com/i,
  /trc\.taboola\.com\/.*click/i, /paid\.outbrain\.com\/network\/redir/i, /amazon-adsystem\.com\/x\/c/i,
  /beap\.gemini\.yahoo\.com/i, /bing\.com\/aclk/i, /adnxs\.com\/click/i, /ads\.pubmatic\.com\/AdServer\/AdDisplayTrackerServlet/i,
  /clickserve\.dartsearch\.net/i, /ad\.atdmt\.com/i, /track\.adform\.net\/C\//i,
];
const DEST_PARAMS = ['adurl', 'url', 'u', 'dest', 'dest_url', 'desturl', 'redirect', 'redir', 'r', 'landing', 'lp', 'clickurl', 'ru'];

function isAdClickUrl(href) { return AD_CLICK.some((re) => re.test(String(href || ''))); }

/** Is this host an ad server (its frames hold ad creatives)? */
function isAdHost(host) {
  const c = classifyHost(String(host || '').toLowerCase());
  return !!c && (c.category === 'advertising' || c.category === 'ad_exchange');
}

/** Any classified tracker (ad server, broker, analytics): a hop on the way, never the advertiser. */
function isTrackerHost(host) { return !!classifyHost(String(host || '').toLowerCase()); }

/**
 * The advertiser's landing URL, from the click URL's parameters (nested redirects unwrapped).
 * Returns null when the destination is not in the URL; it is then never fetched.
 */
function destinationOf(href, depth = 0) {
  let u;
  try { u = new URL(href); } catch { return null; }
  if (depth > 0 && !isAdClickUrl(u.href) && !isTrackerHost(u.hostname)) return u.href;
  if (depth > 4) return null;
  for (const k of DEST_PARAMS) {
    const v = u.searchParams.get(k);
    if (v && /^https?:\/\//i.test(v)) return destinationOf(v, depth + 1);
  }
  return null;
}

/** A display domain shown in an ad's text ("www.example.com"), used when the URL hides it. */
function displayDomain(text) {
  const m = String(text || '').toLowerCase().match(/\b(?:www\.)?([a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:com|net|org|co|io|us|de|co\.uk))\b/);
  return m ? m[1] : null;
}

/**
 * Turn raw link records collected from a page's frames into ad records.
 * @param {{href:string, text:string, frameHost:string, pageHost:string}[]} links
 * @returns {{domain:string|null, network:string, interest:string}[]} one per distinct creative
 */
function adsFromLinks(links) {
  const out = [];
  const seen = new Set();
  for (const l of links) {
    let target;
    try { target = new URL(l.href); } catch { continue; }
    if (target.protocol !== 'https:' && target.protocol !== 'http:') continue;
    const inAdFrame = l.frameHost && l.frameHost !== l.pageHost && isAdHost(l.frameHost);
    const clickUrl = isAdClickUrl(target.href);
    if (!clickUrl && !inAdFrame) continue;
    let dest = clickUrl ? destinationOf(target.href) : null;
    if (!dest && !clickUrl && inAdFrame && !isTrackerHost(target.hostname)) dest = target.href;
    let domain = null;
    if (dest) { try { domain = siteOf(new URL(dest).hostname); } catch { domain = null; } }
    if (!domain) domain = displayDomain(l.text);
    if (domain && isTrackerHost(domain)) domain = displayDomain(l.text);
    if (domain && isTrackerHost(domain)) domain = null;
    if (domain && siteOf(domain) === siteOf(l.pageHost)) continue; // the site advertising itself
    const network = siteOf(clickUrl ? target.hostname : l.frameHost);
    const key = `${l.frameId || ''}|${domain || target.href.slice(0, 120)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ domain: domain ? siteOf(domain) : null, network, interest: interestOf(domain, l.text) });
  }
  return out;
}

/** Interest of an advertiser: from the domain table, else from words in the domain or ad text. */
function interestOf(domain, text = '') {
  if (domain) {
    const d = interestMap.domains[siteOf(domain)];
    if (d) return d;
  }
  const hay = `${domain || ''} ${text || ''}`.toLowerCase();
  for (const [interest, words] of Object.entries(interestMap.keywords)) {
    if (words.some((w) => hay.includes(w))) return interest;
  }
  return domain ? 'other' : 'unknown';
}

function personaInterests(id) { return interestMap.personaInterests[id] || []; }

/** Does an ad match a persona (one of its interests, or one of its seeded retailers)? */
function matchesPersona(ad, interests, seededDomains) {
  if (ad.domain && seededDomains.has(ad.domain)) return true;
  return interests.includes(ad.interest);
}

function normalCdf(z) {
  // Abramowitz-Stegun 7.1.26 approximation of erf.
  const t = 1 / (1 + 0.3275911 * Math.abs(z) / Math.SQRT2);
  const y = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-(z * z) / 2);
  return z >= 0 ? (1 + y) / 2 : (1 - y) / 2;
}

/**
 * One-sided two-proportion z-test: is k1/n1 (noise) greater than k2/n2 (control)?
 * @returns {{p1:number, p2:number, z:number, pValue:number}|null} null when either sample is empty
 */
function twoProportion(k1, n1, k2, n2) {
  if (!n1 || !n2) return null;
  const p1 = k1 / n1; const p2 = k2 / n2;
  const p = (k1 + k2) / (n1 + n2);
  const se = Math.sqrt(p * (1 - p) * (1 / n1 + 1 / n2));
  if (!se) return { p1, p2, z: 0, pValue: p1 > p2 ? 0 : 1 };
  const z = (p1 - p2) / se;
  return { p1, p2, z: +z.toFixed(3), pValue: +(1 - normalCdf(z)).toFixed(4) };
}

module.exports = { isAdClickUrl, isAdHost, destinationOf, displayDomain, adsFromLinks, interestOf, personaInterests, matchesPersona, twoProportion, normalCdf };
