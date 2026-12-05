'use strict';
// settings.json: every user setting in one JSON data file. It is parsed, never executed.
const { readJson, writeJson } = require('./store');

const BROWSERS = ['auto', 'msedge', 'chrome', 'firefox'];

const DEFAULTS = {
  // Background mode: sessions while the computer is idle, a random 5-40 minutes apart; no daily ceiling.
  background: { enabled: false, activeHours: { enabled: false, start: 8, end: 23 } },
  showBrowser: true,
  browser: 'auto', // auto | msedge | chrome | firefox
  startWithWindows: false,
  arriveViaSearch: true, // sometimes reach a site through a real search on the engine instead of typing its address
  discovery: true,
  searchEngine: 'bing', // bing | duckduckgo
  personaEnabled: {}, // id -> boolean, the user's own switch per persona; missing = the catalogue's defaultOn
  scan: { personaId: '' }, // persona whose aged profile a price scan compares against a fresh one ('' = most used)
  updates: { autoCheck: false }, // check GitHub releases for a new version (download and install only on click)
  validation: { probeEnabled: false }, // level 3 retargeting probe, twice a day
  // Linked accounts (only for providers the person consented to and signed in to themselves):
  // linked sessions a day (1-8), opt-in Google searches (3 a day at most), automatic scheduling.
  linked: { sessionsPerDay: 4, googleSearch: false, auto: true },
};

function merge(def, val) {
  if (!val || typeof val !== 'object' || Array.isArray(val)) return JSON.parse(JSON.stringify(def));
  const out = {};
  for (const [k, d] of Object.entries(def)) {
    if (d && typeof d === 'object' && !Array.isArray(d) && Object.keys(d).length) out[k] = merge(d, val[k]);
    else if (d && typeof d === 'object' && !Array.isArray(d)) out[k] = val[k] && typeof val[k] === 'object' && !Array.isArray(val[k]) ? { ...val[k] } : {};
    else out[k] = val[k] === undefined || typeof val[k] !== typeof d ? d : val[k];
  }
  return out;
}

function sanitize(s) {
  const ah = s.background.activeHours;
  ah.start = Math.min(23, Math.max(0, Math.round(ah.start) || 0));
  ah.end = Math.min(24, Math.max(0, Math.round(ah.end) || 0));
  if (!BROWSERS.includes(s.browser)) s.browser = 'auto';
  if (!['bing', 'duckduckgo'].includes(s.searchEngine)) s.searchEngine = 'bing';
  for (const [k, v] of Object.entries(s.personaEnabled)) {
    if (typeof v !== 'boolean' || !/^[a-z0-9-]{1,40}$/.test(k)) delete s.personaEnabled[k];
  }
  s.scan.personaId = /^[a-z0-9-]{0,40}$/.test(s.scan.personaId) ? s.scan.personaId : '';
  const n = Math.round(s.linked.sessionsPerDay);
  s.linked.sessionsPerDay = Number.isFinite(n) ? Math.min(8, Math.max(1, n)) : 4;
  return s;
}

/** Migrate files written by older builds: drop keys that no longer exist. */
function migrate(raw) {
  if (!raw || typeof raw !== 'object') return {};
  const out = { ...raw };
  delete out.syntheticReferrers;
  delete out.reporting;
  if (out.scan && typeof out.scan === 'object') out.scan = { personaId: out.scan.personaId };
  if (out.updates && typeof out.updates === 'object' && !('autoCheck' in out.updates)) out.updates = { autoCheck: !!out.updates.enabled };
  return out;
}

function get() { return sanitize(merge(DEFAULTS, migrate(readJson('settings.json', {})))); }

/** Deep-merge a partial patch (known keys only, same types) and persist. */
function set(patch) {
  const cur = get();
  const apply = (dst, src, free) => {
    for (const [k, v] of Object.entries(src || {})) {
      if (free) { if (typeof v === 'boolean') dst[k] = v; continue; }
      if (!(k in dst)) continue;
      if (k === 'personaEnabled') { if (v && typeof v === 'object') apply(dst[k], v, true); continue; }
      if (dst[k] && typeof dst[k] === 'object' && !Array.isArray(dst[k])) apply(dst[k], v);
      else if (typeof v === typeof dst[k]) dst[k] = v;
    }
  };
  apply(cur, patch);
  return writeJson('settings.json', sanitize(cur));
}

/** A persona's switch when the user has not set it: the catalogue's defaultOn. Sensitive personas never. */
function defaultOn(persona) { return !!persona.defaultOn && !persona.sensitive; }

/** Is a persona switched on? */
function personaOn(persona, s = get()) {
  const v = s.personaEnabled[persona.id];
  return typeof v === 'boolean' ? v : defaultOn(persona);
}

/**
 * Switches to store for personas that have none yet (pure). A persona that has already run keeps
 * running (an existing install keeps what it was using); any other starts at its defaultOn, so a
 * fresh install starts with the catalogue's defaults and personas new to an install start off
 * unless defaultOn. Sensitive personas are never switched on here. Choices the user made are kept.
 */
function missingChoices(personas, stored, hasRun) {
  const out = {};
  for (const p of personas) {
    if (typeof (stored || {})[p.id] === 'boolean') continue;
    out[p.id] = !p.sensitive && (!!p.defaultOn || !!hasRun(p));
  }
  return out;
}

/** Store a switch for every persona that has none (run at startup). Returns what was added. */
function settlePersonaChoices(personas, hasRun) {
  const add = missingChoices(personas, get().personaEnabled, hasRun);
  if (Object.keys(add).length) set({ personaEnabled: add });
  return add;
}

module.exports = { get, set, personaOn, defaultOn, missingChoices, settlePersonaChoices, DEFAULTS, BROWSERS, migrate };
