'use strict';
// Every counter the app keeps: plain all-time counts. There are no points, ranks, unlocks, daily
// session budgets or per-day counters. Files written by older builds may still hold such fields
// (points, rank, today, session-count files); they are ignored and dropped on the next write.
const { readJson, writeJson, updateJson } = require('./store');
const { streak, addDate } = require('./dates');
const reach = require('../engine/reach');

const F_PERSONA = 'engine/persona-stats.json';
const F_ACTIVITY = 'engine/activity-log.json';
const F_BASELINE = 'scans/baseline-stats.json';
const F_TRACKERS = 'scans/tracker-stats.json';
const F_SURVEILLANCE = 'scans/surveillance-stats.json';
// Daily session budgets of older builds: no longer read; emptied by resetAll.
const F_OLD_BUDGETS = ['engine/session-count.json', 'engine/background-run-count.json'];

const PERSONA_DEFAULTS = {
  pagesVisitedAllTime: 0, sessionsAllTime: 0, trackersFedAllTime: 0,
  activatedPersonas: [], activityDates: [], personaRunCounts: {}, personaPages: {}, personaTrackers: {},
  trackerDomainsFed: {}, reach: { tried: 0, connected: 0, blocked: 0, other: 0 }, personaReach: {},
};
// Fields older builds kept in persona-stats.json that mean nothing now.
const OLD_FIELDS = ['today', 'points', 'rank', 'unlocks', 'totalPoints'];

/** Drop fields of older builds (a no-op for current files). */
function current(s) {
  for (const k of OLD_FIELDS) delete s[k];
  return s;
}

function personaStats() { return current(readJson(F_PERSONA, PERSONA_DEFAULTS)); }
function updatePersona(fn) { updateJson(F_PERSONA, PERSONA_DEFAULTS, (s) => { current(s); fn(s); }); }

/** Credit pages actually visited by a persona (any mode). */
function recordPersonaPages(name, pages) {
  if (!pages) return;
  updatePersona((s) => {
    s.pagesVisitedAllTime += pages;
    s.personaPages[name] = (s.personaPages[name] || 0) + pages;
    if (!s.activatedPersonas.includes(name)) s.activatedPersonas.push(name);
    addDate(s.activityDates);
  });
}

/** Tracker requests fed by persona pages: counts each tracker domain once per page. */
function recordPersonaTrackers(name, domains) {
  if (!domains || !domains.length) return;
  updatePersona((s) => {
    s.trackersFedAllTime += domains.length;
    s.personaTrackers[name] = (s.personaTrackers[name] || 0) + domains.length;
    for (const d of domains) s.trackerDomainsFed[d] = (s.trackerDomainsFed[d] || 0) + 1;
  });
}

/**
 * Tracker reach of one visit: tracker requests tried, answered (connected), stopped by the
 * network (blocked) and cut off otherwise. Kept overall and per persona.
 */
function recordReach(name, counts) {
  if (!counts || !counts.tried) return;
  const sum = (a) => {
    const x = a || {};
    return { tried: (x.tried || 0) + (counts.tried || 0), connected: (x.connected || 0) + (counts.connected || 0), blocked: (x.blocked || 0) + (counts.blocked || 0), other: (x.other || 0) + (counts.other || 0) };
  };
  updatePersona((s) => {
    s.reach = sum(s.reach);
    s.personaReach = s.personaReach || {};
    s.personaReach[name] = sum(s.personaReach[name]);
  });
}

function recordPersonaRun(name) {
  updatePersona((s) => {
    s.personaRunCounts[name] = (s.personaRunCounts[name] || 0) + 1;
    s.sessionsAllTime += 1;
  });
}

// ---- scan stats ----
function baselineStats() { return readJson(F_BASELINE, { sitesScannedAllTime: 0, scanRunsAllTime: 0, activityDates: [] }); }
function recordSiteScanned() {
  updateJson(F_BASELINE, { sitesScannedAllTime: 0, scanRunsAllTime: 0, activityDates: [] }, (s) => {
    s.sitesScannedAllTime += 1; addDate(s.activityDates);
  });
}
function recordScanRun() {
  updateJson(F_BASELINE, { sitesScannedAllTime: 0, scanRunsAllTime: 0, activityDates: [] }, (s) => { s.scanRunsAllTime += 1; });
}
function trackerStats() { return readJson(F_TRACKERS, { trackersSeenAllTime: 0 }); }
function addTrackersSeen(n) { if (n) updateJson(F_TRACKERS, { trackersSeenAllTime: 0 }, (s) => { s.trackersSeenAllTime += n; }); }
function surveillance() { return readJson(F_SURVEILLANCE, { flaggedDomains: [], reasons: {} }); }
/** Record a flagged domain once (first reason kept). Returns true if new. */
function flagDomain(domain, reason) {
  let isNew = false;
  updateJson(F_SURVEILLANCE, { flaggedDomains: [], reasons: {} }, (s) => {
    if (!s.flaggedDomains.includes(domain)) { s.flaggedDomains.push(domain); s.reasons[domain] = reason; isNew = true; }
  });
  return isNew;
}

// ---- activity log (shown in the app) ----
function activityList() { const l = readJson(F_ACTIVITY, []); return Array.isArray(l) ? l : []; }
function logActivity(kind, text, extra = {}) {
  const list = activityList();
  list.push({ t: new Date().toISOString(), kind, text, ...extra });
  writeJson(F_ACTIVITY, list.slice(-200));
}
function activity(limit = 50) { return activityList().slice(-limit).reverse(); }

function summary() {
  const p = personaStats();
  const b = baselineStats();
  const topTrackers = Object.entries(p.trackerDomainsFed).sort((a, c) => c[1] - a[1]).slice(0, 15).map(([domain, count]) => ({ domain, count }));
  return {
    persona: { ...p, streak: streak(p.activityDates), topTrackers },
    reach: { overall: reach.summary(p.reach), message: reach.message(p.reach) },
    baseline: { ...b, streak: streak(b.activityDates) },
    trackersSeenAllTime: trackerStats().trackersSeenAllTime,
    flaggedCount: surveillance().flaggedDomains.length,
  };
}

/** Wipe every counter (settings, personas' browser profiles and URL lists are kept). */
function resetAll() {
  for (const f of [F_PERSONA, F_BASELINE, F_TRACKERS, F_SURVEILLANCE, ...F_OLD_BUDGETS]) writeJson(f, {});
  writeJson(F_ACTIVITY, []);
}

module.exports = {
  personaStats, recordPersonaPages, recordPersonaTrackers, recordReach, recordPersonaRun,
  baselineStats, recordSiteScanned, recordScanRun, trackerStats, addTrackersSeen, surveillance, flagDomain,
  logActivity, activity, summary, resetAll, streak,
};
