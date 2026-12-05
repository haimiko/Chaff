'use strict';
// What automation may load on the linked profile (the one where the person signed in to real
// accounts). Pure functions; the guard applies them to every request at the network layer.
//   - Any non-GET navigation is blocked (no form posts).
//   - Ad clicks, sign-out, delete and account-changing actions are blocked for every request.
//   - Account, settings, payment, cart/checkout, messaging and posting pages are never opened.
//   - A provider's own site is never opened as a page, except the provider's allow-listed pages
//     (YouTube video pages; Amazon product pages) when that provider is linked and active, and
//     Google search only when the person turned it on.
// Requests from other sites to the providers (pixels, tags, embeds) are what the feature is for,
// so they pass unless a blocked path matches.
const { siteOf } = require('../engine/trackers');
const catalog = require('./providers.json').providers;

// Ad click-throughs (never requested on any profile by Chaff itself; blocked here as a backstop).
const AD_CLICK = [/(^|\.)googleadservices\.com\/pagead\/aclk/i, /\/pagead\/aclk/i, /\/aclk(\?|$|\/)/i,
  /(^|\.)adclick\.g\.doubleclick\.net\//i, /doubleclick\.net\/(pcs\/click|ddm\/(clk|trackclk))/i,
  /\.criteo\.com\/delivery\/ck\.php/i, /paid\.outbrain\.com\/network\/redir/i, /trc\.taboola\.com\/.*click/i,
  /amazon-adsystem\.com\/x\/c/i, /bing\.com\/aclk/i, /adnxs\.com\/click/i];

// Hosts that are account machinery as a whole: never opened as a page.
const ACCOUNT_HOST = /^(accounts?|myaccount|login|signin|auth|id|pay|payments?|wallet|billing|checkout|mail|drive|docs|photos|myadcenter|adssettings|accountscenter|business|ads)\./i;

// Path words that mark account, money, messaging or posting pages (matched per path segment).
// Reading words ("post", "comments") are not here: blogs use them for articles, and writing
// needs a non-GET request, which is blocked anyway.
const PAGE_WORDS = new Set(['account', 'accounts', 'myaccount', 'settings', 'setting', 'mypreferences', 'password', 'payment',
  'payments', 'billing', 'wallet', 'cart', 'basket', 'checkout', 'buy', 'order', 'orders', 'purchase', 'subscribe',
  'subscription', 'subscriptions', 'signout', 'sign-out', 'logout', 'log-out', 'login', 'signin', 'sign-in', 'signup', 'sign-up',
  'register', 'delete', 'messages', 'messaging', 'inbox', 'compose', 'upload', 'studio', 'gp/buy', 'wishlist', 'adprefs']);

// Actions that change the account, in any request (any method).
const ACTION_ANY = [/\/(log-?out|sign-?out|logoff)(\b|\/|\?|$)/i, /[?&]action=(logout|signout)/i, /\/delete(account|_account)?(\b|\/|\?|$)/i,
  /\/youtubei\/v1\/(like|subscription|comment|share|playlist|browse\/edit_playlist|notification|feedback|flag|account)\b/i,
  /\/(gp\/buy|gp\/aws\/cart|cart\/add|checkout)\b/i];

// Action words that a non-GET request must not carry in its path.
const ACTION_WRITE = /(^|[/_.-])(like|unlike|follow|unfollow|subscribe|unsubscribe|comment|post|publish|message|messages|send|share|cart|checkout|buy|purchase|order|payment|delete|remove|block|report|vote|rate|review|wishlist|save|upload)([/_.?-]|$)/i;

function parse(url) { try { return new URL(url); } catch { return null; } }

function providerById(id) { return catalog.find((p) => p.id === id) || null; }

/** The catalog provider whose own site this host belongs to (whether linked or not). */
function providerOfHost(host) {
  const h = String(host || '').toLowerCase();
  for (const p of catalog) {
    for (const s of p.sites) if (h === s || h.endsWith(`.${s}`)) return p;
  }
  return null;
}

/** The catalog provider behind a tracker company name ("Microsoft Clarity" -> microsoft). */
function providerOfCompany(company) {
  return catalog.find((p) => p.companies.includes(company)) || null;
}

function isAdClick(url) { return AD_CLICK.some((re) => re.test(url)); }

/** A page (document) address that is account, money, messaging or posting machinery. */
function isBlockedPage(u) {
  if (ACCOUNT_HOST.test(u.hostname)) return 'account host';
  const p = u.pathname.toLowerCase();
  const segs = p.split('/').filter(Boolean);
  for (let i = 0; i < segs.length; i++) {
    if (PAGE_WORDS.has(segs[i]) || (i + 1 < segs.length && PAGE_WORDS.has(`${segs[i]}/${segs[i + 1]}`))) return `"${segs[i]}" page`;
  }
  return null;
}

function hostMatches(host, want) { return host === want || host.endsWith(`.${want}`); }

/** Is this page one of an active provider's allow-listed pages? */
function allowListed(u, active) {
  const host = u.hostname.toLowerCase();
  for (const id of active) {
    const p = providerById(id);
    if (!p) continue;
    for (const a of p.allowPages || []) {
      if (!hostMatches(host, a.host)) continue;
      if (!new RegExp(a.path).test(u.pathname)) continue;
      if (!new RegExp(a.query).test(u.search.replace(/^\?/, ''))) continue;
      return p.id;
    }
  }
  return null;
}

/**
 * Decide one request on the linked profile.
 * @param {{url:string, method?:string, isNavigation?:boolean, isMainFrame?:boolean}} req
 * @param {{active?:Iterable<string>, searchAllowed?:boolean}} ctx
 *   active: linked, switched-on, unpaused provider ids; searchAllowed: the person turned Google
 *   search on and today's quota is not used up
 * @returns {{allow:boolean, rule:string}}
 */
function decide(req, ctx = {}) {
  const u = parse(req.url);
  if (!u) return { allow: true, rule: 'not a web address' };
  if (u.protocol === 'data:' || u.protocol === 'blob:' || u.protocol === 'about:') return { allow: true, rule: 'local' };
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return { allow: false, rule: `scheme ${u.protocol}` };
  const method = String(req.method || 'GET').toUpperCase();
  const active = new Set(ctx.active || []);
  if (isAdClick(u.href)) return { allow: false, rule: 'ad click' };
  if (ACTION_ANY.some((re) => re.test(u.href))) return { allow: false, rule: 'account action' };
  if (req.isNavigation) {
    if (method !== 'GET') return { allow: false, rule: `${method} navigation (form submission)` };
    const blocked = isBlockedPage(u);
    if (blocked) return { allow: false, rule: blocked };
    const own = providerOfHost(u.hostname);
    if (own && req.isMainFrame) {
      const listed = allowListed(u, active);
      if (listed) return { allow: true, rule: `${listed} allow-listed page` };
      const s = own.optionalSearch;
      if (s && ctx.searchAllowed && active.has(own.id) && u.hostname.toLowerCase() === s.host && new RegExp(s.path).test(u.pathname)) {
        return { allow: true, rule: `${own.id} search (turned on by the user)` };
      }
      return { allow: false, rule: `${own.name} page (never opened on the linked profile)` };
    }
    return { allow: true, rule: own ? `${own.name} embed` : 'page' };
  }
  if (method !== 'GET' && method !== 'HEAD' && method !== 'OPTIONS' && ACTION_WRITE.test(u.pathname)) {
    return { allow: false, rule: `${method} to an action path` };
  }
  return { allow: true, rule: 'resource' };
}

/** Same-site address with tracking parameters removed, for an Amazon product link. */
function cleanProductUrl(href) {
  const u = parse(href);
  if (!u || !hostMatches(u.hostname.toLowerCase(), 'amazon.com')) return null;
  const m = /\/(?:dp|gp\/product)\/([A-Z0-9]{10})(?:[/?]|$)/.exec(u.pathname);
  return m ? `https://www.amazon.com/dp/${m[1]}` : null;
}

/** A clean YouTube watch address (no playlist, no start time) from a watch link, short link or embed. */
function cleanWatchUrl(href) {
  const u = parse(href);
  if (!u) return null;
  const host = u.hostname.toLowerCase();
  let id = null;
  if (hostMatches(host, 'youtube.com') || hostMatches(host, 'youtube-nocookie.com')) {
    if (u.pathname === '/watch') id = u.searchParams.get('v');
    else { const m = /^\/(?:embed|shorts|v)\/([A-Za-z0-9_-]{11})/.exec(u.pathname); if (m) [, id] = m; }
  } else if (host === 'youtu.be') {
    id = u.pathname.slice(1, 12);
  }
  return id && /^[A-Za-z0-9_-]{11}$/.test(id) ? `https://www.youtube.com/watch?v=${id}` : null;
}

module.exports = {
  decide, isAdClick, isBlockedPage: (url) => { const u = parse(url); return u ? isBlockedPage(u) : null; },
  providerOfHost, providerOfCompany, providerById, cleanProductUrl, cleanWatchUrl, siteOf, catalog,
};
