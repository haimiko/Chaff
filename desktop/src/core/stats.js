'use strict';
// Every counter the app keeps, plus points, ranks, unlocks and daily budgets derived from them.
const { readJson, writeJson, updateJson } = require('./store');
const { dayKey, streak, addDate } = require('./dates');
const reach = require('../engine/reach');

const F_PERSONA = 'engine/persona-stats.json';
const F_MANUAL = 'engine/session-count.json';
const F_BACKGROUND = 'engine/background-run-count.json';
const F_ACTIVITY = 'engine/activity-log.json';
const F_BASELINE = 'scans/baseline-stats.json';
const F_TRACKERS = 'scans/tracker-stats.json';
const F_SURVEILLANCE = 'scans/surveillance-stats.json';

const MANUAL_PER_DAY = 10;
const SCATTER_UNLOCK = 10000;

const RANKS = [
  { min: 0, title: 'Static' },
  { min: 1500, title: 'Background Hum' },
  { min: 3750, title: 'Smoke Screen' },
  { min: 7500, title: 'Decoy Flock' },
  { min: 15000, title: 'Chaff Cloud' },
  { min: 30000, title: 'Signal Lost' },
];

const PERSONA_DEFAULTS = {
  pagesVisitedAllTime: 0, sessionsAllTime: 0, trackersFedAllTime: 0,
  activatedPersonas: [], activityDates: [], personaRunCounts: {}, personaPages: {}, personaTrackers: {},
  trackerDomainsFed: {}, today: { day: '', pages: 0, sessions: 0, trackers: 0 },
  reach: { tried: 0, connected: 0, blocked: 0, other: 0 }, personaReach: {},
};

function rollToday(s) {
  const k = dayKey();
  if (!s.today || s.today.day !== k) s.today = { day: k, pages: 0, sessions: 0, trackers: 0, reach: { tried: 0, connected: 0, blocked: 0, other: 0 } };
  return s;
}

function personaStats() { return rollToday(readJson(F_PERSONA, PERSONA_DEFAULTS)); }

/** Credit pages actually visited by a persona (any mode). */
function recordPersonaPages(name, pages) {
  if (!pages) return;
  updateJson(F_PERSONA, PERSONA_DEFAULTS, (s) => {
    rollToday(s);
    s.pagesVisitedAllTime += pages;
    s.today.pages += pages;
    s.personaPages[name] = (s.personaPages[name] || 0) + pages;
    if (!s.activatedPersonas.includes(name)) s.activatedPersonas.push(name);
    addDate(s.activityDates);
  });
}

/** Tracker requests fed by persona pages: counts each tracker domain once per page. */
function recordPersonaTrackers(name, domains) {
  if (!domains || !domains.length) return;
  updateJson(F_PERSONA, PERSONA_DEFAULTS, (s) => {
    rollToday(s);
    s.trackersFedAllTime += domains.length;
    s.today.trackers += domains.length;
    s.personaTrackers[name] = (s.personaTrackers[name] || 0) + domains.length;
    for (const d of domains) s.trackerDomainsFed[d] = (s.trackerDomainsFed[d] || 0) + 1;
  });
}

/**
 * Tracker reach of one visit: tracker requests tried, answered (connected), stopped by the
 * network (blocked) and cut off otherwise. Kept overall, for today and per persona.
 */
function recordReach(name, counts) {
  if (!counts || !counts.tried) return;
  const sum = (a) => {
    const x = a || {};
    return { tried: (x.tried || 0) + (counts.tried || 0), connected: (x.connected || 0) + (counts.connected || 0), blocked: (x.blocked || 0) + (counts.blocked || 0), other: (x.other || 0) + (counts.other || 0) };
  };
  updateJson(F_PERSONA, PERSONA_DEFAULTS, (s) => {
    rollToday(s);
    s.reach = sum(s.reach);
    s.today.reach = sum(s.today.reach);
    s.personaReach = s.personaReach || {};
    s.personaReach[name] = sum(s.personaReach[name]);
  });
}

function recordPersonaRun(name) {
  updateJson(F_PERSONA, PERSONA_DEFAULTS, (s) => {
    rollToday(s);
    s.personaRunCounts[name] = (s.personaRunCounts[name] || 0) + 1;
    s.sessionsAllTime += 1;
    s.today.sessions += 1;
  });
}

// ---- daily budgets ----
function counter(file) {
  const c = readJson(file, { day: '', count: 0 });
  return c.day === dayKey() ? c : { day: dayKey(), count: 0 };
}
function bump(file) { const c = counter(file); c.count += 1; writeJson(file, c); return c.count; }

function manualStatus() {
  const used = counter(F_MANUAL).count;
  return { sessionsToday: used, maxSessionsPerDay: MANUAL_PER_DAY, remaining: Math.max(0, MANUAL_PER_DAY - used) };
}
function chargeManual() {
  if (counter(F_MANUAL).count >= MANUAL_PER_DAY) return false;
  bump(F_MANUAL);
  return true;
}
function backgroundCountToday() { return counter(F_BACKGROUND).count; }
function chargeBackground() { return bump(F_BACKGROUND); }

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

// ---- points, ranks, unlocks ----
function points() {
  const b = baselineStats();
  const sv = surveillance();
  const t = trackerStats();
  const p = personaStats();
  const fromScans = 10 * b.sitesScannedAllTime;
  const fromSurveillance = 250 * sv.flaggedDomains.length;
  const fromTrackers = 2 * t.trackersSeenAllTime;
  const fromPersonaPages = 10 * p.pagesVisitedAllTime;
  return { total: fromScans + fromSurveillance + fromTrackers + fromPersonaPages, fromScans, fromSurveillance, fromTrackers, fromPersonaPages };
}

function rankFor(total) {
  let i = 0;
  for (let k = 0; k < RANKS.length; k++) if (total >= RANKS[k].min) i = k;
  const cur = RANKS[i];
  const next = RANKS[i + 1] || null;
  const progress = next ? Math.min(100, Math.round(((total - cur.min) / (next.min - cur.min)) * 100)) : 100;
  return { index: i, title: cur.title, min: cur.min, next, progress, maxed: !next, ladder: RANKS };
}

function unlockStatus(personas) {
  const total = points().total;
  const out = {};
  for (const p of personas) out[p.id] = { unlocked: total >= p.unlock, pointsNeeded: p.unlock };
  return { totalPoints: total, personas: out, scatterUnlocked: total >= SCATTER_UNLOCK, scatterPointsNeeded: SCATTER_UNLOCK };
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
    reach: { overall: reach.summary(p.reach), today: reach.summary(p.today.reach), message: reach.message(p.reach) },
    baseline: { ...b, streak: streak(b.activityDates) },
    trackersSeenAllTime: trackerStats().trackersSeenAllTime,
    flaggedCount: surveillance().flaggedDomains.length,
    points: points(),
  };
}

/** Wipe every counter (settings, personas' browser profiles and URL lists are kept). */
function resetAll() {
  for (const f of [F_PERSONA, F_MANUAL, F_BACKGROUND, F_BASELINE, F_TRACKERS, F_SURVEILLANCE]) writeJson(f, {});
  writeJson(F_ACTIVITY, []);
}

module.exports = {
  personaStats, recordPersonaPages, recordPersonaTrackers, recordReach, recordPersonaRun,
  manualStatus, chargeManual, backgroundCountToday, chargeBackground,
  baselineStats, recordSiteScanned, recordScanRun, trackerStats, addTrackersSeen, surveillance, flagDomain,
  points, rankFor, unlockStatus, logActivity, activity, summary, resetAll,
  RANKS, MANUAL_PER_DAY, SCATTER_UNLOCK, streak,
};
