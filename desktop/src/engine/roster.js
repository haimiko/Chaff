'use strict';
// Persona roster: shipped lists + persisted overrides (added/removed), URL health (3 strikes),
// "removed since last add" counters and per-URL tracker observations. Keyed by persona id.
const shipped = require('./personas.json').personas;
const { readJson, writeJson, updateJson } = require('../core/store');
const { siteOf } = require('./trackers');

const F_OVERRIDES = 'engine/persona-url-overrides.json';
const F_FAILURES = 'engine/persona-url-failures.json';
const F_REMOVED = 'engine/persona-removed-since-add.json';
const F_OBS = 'engine/persona-tracker-observations.json';
const F_HEALTHLOG = 'engine/persona-url-health-log.json';
const MAX_URLS = 50;
function healthLog() { const l = readJson(F_HEALTHLOG, []); return Array.isArray(l) ? l : []; }
const STRIKES = 3;

const byId = new Map(shipped.map((p) => [p.id, p]));
const byName = new Map(shipped.map((p) => [p.name, p]));

function all() { return shipped; }
function get(idOrName) { return byId.get(idOrName) || byName.get(idOrName) || null; }

function overrides() { return readJson(F_OVERRIDES, {}); }

/** Effective URL list: shipped minus removed, plus added (in order). */
function liveUrls(id, ov = overrides()) {
  const p = byId.get(id);
  if (!p) return [];
  const o = ov[id] || { added: [], removed: [] };
  const removed = new Set(o.removed || []);
  const list = p.urls.filter((u) => !removed.has(u));
  for (const u of o.added || []) if (!list.includes(u)) list.push(u);
  return list;
}

/** Add a URL to a persona. Returns null if already present, else {evicted:[]}. */
function addUrl(id, url) {
  const ov = overrides();
  const list = liveUrls(id, ov);
  if (list.includes(url)) return null;
  const o = ov[id] || (ov[id] = { added: [], removed: [] });
  o.added = (o.added || []).filter((u) => u !== url);
  o.added.push(url);
  o.removed = (o.removed || []).filter((u) => u !== url);
  list.push(url);
  const evicted = [];
  while (list.length > MAX_URLS) {
    const ev = list.shift();
    evicted.push(ev);
    if (o.added.includes(ev)) o.added = o.added.filter((u) => u !== ev);
    else if (!o.removed.includes(ev)) o.removed.push(ev);
  }
  writeJson(F_OVERRIDES, ov);
  clearRemovedCount(id);
  return { evicted };
}

function removeUrl(id, url) {
  updateJson(F_OVERRIDES, {}, (ov) => {
    const o = ov[id] || (ov[id] = { added: [], removed: [] });
    if ((o.added || []).includes(url)) o.added = o.added.filter((u) => u !== url);
    else if (!(o.removed || []).includes(url)) (o.removed = o.removed || []).push(url);
  });
}

function recordSuccess(id, url) {
  updateJson(F_FAILURES, {}, (f) => {
    if (f[id]) { delete f[id][url]; if (!Object.keys(f[id]).length) delete f[id]; }
  });
}

/** Counts a strike. At STRIKES the URL is removed from the persona. Returns {removed, count}. */
function recordFailure(id, url, reason) {
  let count = 0;
  let removed = false;
  updateJson(F_FAILURES, {}, (f) => {
    const m = f[id] || (f[id] = {});
    count = (m[url] || 0) + 1;
    if (count >= STRIKES) { delete m[url]; removed = true; } else m[url] = count;
    if (!Object.keys(m).length) delete f[id];
  });
  if (removed) {
    removeUrl(id, url);
    updateJson(F_REMOVED, {}, (r) => { r[id] = (r[id] || 0) + 1; });
    const log = healthLog();
    log.push({ t: new Date().toISOString(), persona: id, url, reason: String(reason || '').slice(0, 200) });
    writeJson(F_HEALTHLOG, log.slice(-300));
  }
  return { removed, count };
}

function removedCount(id) { return readJson(F_REMOVED, {})[id] || 0; }
function clearRemovedCount(id) { updateJson(F_REMOVED, {}, (r) => { delete r[id]; }); }

function recordObservation(id, url, domains) {
  updateJson(F_OBS, {}, (o) => { (o[id] || (o[id] = {}))[url] = [...new Set(domains)]; });
}
function observations() { return readJson(F_OBS, {}); }

/** Health view for the UI: live URLs with strike counts, plus removed URLs. */
function health(id) {
  const ov = overrides();
  const fails = readJson(F_FAILURES, {})[id] || {};
  const o = ov[id] || { added: [], removed: [] };
  const live = liveUrls(id, ov).map((url) => ({ url, failures: fails[url] || 0, added: (o.added || []).includes(url) }));
  const log = healthLog().filter((e) => e.persona === id);
  return { live, removed: (o.removed || []).slice(), removedLog: log.slice(-20), removedSinceAdd: removedCount(id) };
}

/** Every site key (registrable domain) used by any persona, for discovery exclusivity. */
function allSites() {
  const ov = overrides();
  const set = new Set();
  for (const p of shipped) for (const u of [...p.urls, ...liveUrls(p.id, ov)]) set.add(siteOf(u));
  return set;
}

/**
 * Personas a run may use: unlocked at the given points total and switched on in settings
 * (sensitive personas are off by default). Pure, so it is easy to test.
 */
function eligible(totalPoints, isOn) {
  return shipped.filter((p) => totalPoints >= p.unlock && isOn(p));
}

module.exports = {
  all, get, eligible, liveUrls, addUrl, removeUrl, recordSuccess, recordFailure, removedCount, clearRemovedCount,
  recordObservation, observations, health, allSites, MAX_URLS, STRIKES,
};
