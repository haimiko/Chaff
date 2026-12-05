'use strict';
// Classifies request URLs/hosts against tracker-domains.json. Keys are either a host suffix
// ("doubleclick.net" matches "stats.g.doubleclick.net") or host+path prefix ("facebook.com/tr").
const data = require('./tracker-domains.json');

let hostRules = new Map(); // suffix -> {company, category}
let pathRules = []; // {host, path, key, company, category}
let categories = data.categories;

function load(list) {
  hostRules = new Map();
  pathRules = [];
  for (const [key, [company, category]] of Object.entries(list.domains)) {
    const slash = key.indexOf('/');
    if (slash === -1) hostRules.set(key.toLowerCase(), { company, category });
    else pathRules.push({ host: key.slice(0, slash).toLowerCase(), path: key.slice(slash), key, company, category });
  }
  categories = list.categories || data.categories;
}
load(data);

/**
 * Tests only: classify with another list (e.g. the validation fixture's made-up .test trackers),
 * or pass nothing to go back to the shipped list. The shipped file is never changed.
 */
function useList(list) { load(list || data); }

/** @returns {{domain:string, company:string, category:string}|null} */
function classify(url) {
  let u;
  try { u = new URL(url); } catch { return null; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
  const host = u.hostname.toLowerCase();
  for (const r of pathRules) {
    if ((host === r.host || host.endsWith('.' + r.host)) && u.pathname.startsWith(r.path)) {
      return { domain: r.key, company: r.company, category: r.category };
    }
  }
  return classifyHost(host);
}

/** Host-only classification (no path rules). */
function classifyHost(host) {
  const parts = String(host).toLowerCase().split('.');
  for (let i = 0; i < parts.length - 1; i++) {
    const suffix = parts.slice(i).join('.');
    const hit = hostRules.get(suffix);
    if (hit) return { domain: suffix, company: hit.company, category: hit.category };
  }
  return null;
}

/** Classify a list of request URLs, deduped by tracker key. */
function classifyAll(urls) {
  const seen = new Map();
  for (const u of urls) {
    const hit = classify(u);
    if (hit && !seen.has(hit.domain)) seen.set(hit.domain, hit);
  }
  return [...seen.values()];
}

/** Registrable-ish site key: last two labels (three for common 2-level public suffixes). */
function siteOf(hostOrUrl) {
  let host = hostOrUrl;
  try { host = new URL(hostOrUrl).hostname; } catch { /* already a host */ }
  const parts = String(host).toLowerCase().replace(/^www\./, '').split('.');
  const twoLevel = /^(co|com|org|net|gov|ac|edu)$/.test(parts[parts.length - 2] || '') && (parts[parts.length - 1] || '').length === 2;
  return parts.slice(twoLevel ? -3 : -2).join('.');
}

function categoryInfo(key) {
  return categories[key] || { label: key, description: '' };
}

module.exports = {
  classify, classifyHost, classifyAll, siteOf, categoryInfo, useList,
  get totalDomains() { return hostRules.size + pathRules.length; },
  get categories() { return categories; },
};
