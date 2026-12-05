'use strict';
// Pace of linked sessions. Pure: every function takes the clock and the history it needs.
//   - at most `perDay` linked sessions a day (default 4, never more than 8);
//   - only between 08:00 and 23:00 local time;
//   - at least 45 minutes between linked sessions;
//   - never right after an anonymous session (30 minutes apart either way), so the two kinds of
//     traffic don't arrive back to back at the same trackers;
//   - opt-in Google searches: at most 3 a day.
const { dayKey } = require('../core/dates');

const DEFAULT_PER_DAY = 4;
const MAX_PER_DAY = 8;
const HOURS = { start: 8, end: 23 };
const MIN_GAP_MIN = 45;
const ANON_GAP_MIN = 30;
const SEARCHES_PER_DAY = 3;

function clampPerDay(n) {
  const v = Math.round(Number(n));
  if (!Number.isFinite(v) || v < 1) return DEFAULT_PER_DAY;
  return Math.min(v, MAX_PER_DAY);
}

const todays = (list, now) => (list || []).filter((t) => dayKey(new Date(t)) === dayKey(now));

/**
 * May a linked session start now?
 * @param {{now?:Date, sessions?:string[], perDay?:number, lastAnonAt?:string|null}} o
 *   sessions: ISO start times of earlier linked sessions
 * @returns {{ok:boolean, reason?:string, waitMinutes?:number}}
 */
function canStart({ now = new Date(), sessions = [], perDay = DEFAULT_PER_DAY, lastAnonAt = null } = {}) {
  const h = now.getHours();
  if (h < HOURS.start || h >= HOURS.end) return { ok: false, reason: `linked sessions run only between ${HOURS.start}:00 and ${HOURS.end}:00` };
  const cap = clampPerDay(perDay);
  if (todays(sessions, now).length >= cap) return { ok: false, reason: `today's ${cap} linked session${cap === 1 ? '' : 's'} are done` };
  const last = sessions.length ? Math.max(...sessions.map((t) => new Date(t).getTime())) : 0;
  const sinceLast = (now.getTime() - last) / 60000;
  if (last && sinceLast < MIN_GAP_MIN) return { ok: false, reason: `${MIN_GAP_MIN} minutes must pass between linked sessions`, waitMinutes: Math.ceil(MIN_GAP_MIN - sinceLast) };
  if (lastAnonAt) {
    const sinceAnon = (now.getTime() - new Date(lastAnonAt).getTime()) / 60000;
    if (sinceAnon >= 0 && sinceAnon < ANON_GAP_MIN) return { ok: false, reason: 'an anonymous session ran less than 30 minutes ago', waitMinutes: Math.ceil(ANON_GAP_MIN - sinceAnon) };
  }
  return { ok: true };
}

/** May an anonymous session start now, given when the last linked session ended? */
function anonymousMayStart({ now = new Date(), lastLinkedAt = null } = {}) {
  if (!lastLinkedAt) return true;
  const since = (now.getTime() - new Date(lastLinkedAt).getTime()) / 60000;
  return !(since >= 0 && since < ANON_GAP_MIN);
}

/** Opt-in Google searches left today. */
function searchesLeft({ now = new Date(), searches = [] } = {}) {
  return Math.max(0, SEARCHES_PER_DAY - todays(searches, now).length);
}

module.exports = {
  canStart, anonymousMayStart, searchesLeft, clampPerDay,
  DEFAULT_PER_DAY, MAX_PER_DAY, HOURS, MIN_GAP_MIN, ANON_GAP_MIN, SEARCHES_PER_DAY,
};
