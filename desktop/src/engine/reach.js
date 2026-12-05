'use strict';
// Tracker reach: a tracker is credited ("fed") only when a request to it got a response. Requests
// the network stopped (DNS filter answering 0.0.0.0, firewall, refused or timed-out connection)
// are counted as blocked, never as fed. Requests cut off because the page moved on are neither.
const { classify } = require('./trackers');

// Chromium errors that mean the request never reached the tracker because of the network.
const BLOCK_ERRORS = /ERR_(ADDRESS_INVALID|ADDRESS_UNREACHABLE|CONNECTION_REFUSED|CONNECTION_RESET|CONNECTION_CLOSED|CONNECTION_FAILED|CONNECTION_TIMED_OUT|TIMED_OUT|NAME_NOT_RESOLVED|NAME_RESOLUTION_FAILED|BLOCKED_BY_CLIENT|BLOCKED_BY_ADMINISTRATOR|NETWORK_ACCESS_DENIED|INTERNET_DISCONNECTED|TUNNEL_CONNECTION_FAILED|PROXY_CONNECTION_FAILED)\b/;
const MOSTLY_BLOCKED = 0.5; // share of tracker requests blocked from which the network is called out
const MIN_TRIED = 10; // too few requests to say anything about the network

/** 'blocked' (the network stopped it), 'aborted' (the page moved on) or 'failed' (anything else). */
function outcomeOf(errorText) {
  const t = String(errorText || '');
  if (BLOCK_ERRORS.test(t)) return 'blocked';
  if (/ERR_ABORTED\b/.test(t)) return 'aborted';
  return 'failed';
}

/**
 * Tracker counts for a list of requests [{url, outcome}] where outcome is 'ok' (a response came
 * back), 'blocked', 'aborted', 'failed' or 'pending'. Only classified tracker requests count.
 * fed: distinct tracker keys with at least one answered request; blockedDomains: keys whose every
 * finished request was blocked.
 */
function tally(requests) {
  const r = { tried: 0, connected: 0, blocked: 0, other: 0, pending: 0, fed: [], blockedDomains: [] };
  const ok = new Set();
  const stopped = new Set();
  for (const q of requests) {
    const hit = classify(q.url);
    if (!hit) continue;
    if (q.outcome === 'pending') { r.pending++; continue; }
    r.tried++;
    if (q.outcome === 'ok') { r.connected++; ok.add(hit.domain); } else if (q.outcome === 'blocked') { r.blocked++; stopped.add(hit.domain); } else r.other++;
  }
  r.fed = [...ok];
  r.blockedDomains = [...stopped].filter((d) => !ok.has(d));
  return r;
}

const EMPTY = Object.freeze({ tried: 0, connected: 0, blocked: 0, other: 0 });

/** Sum reach counts ({tried, connected, blocked, other}); extra fields are ignored. */
function add(a, b) {
  const x = a || EMPTY;
  const y = b || EMPTY;
  return { tried: (x.tried || 0) + (y.tried || 0), connected: (x.connected || 0) + (y.connected || 0), blocked: (x.blocked || 0) + (y.blocked || 0), other: (x.other || 0) + (y.other || 0) };
}

/** Share of finished tracker requests the network blocked (0-1), and whether that is most of them. */
function summary(counts) {
  const c = add(counts, null);
  const decided = c.connected + c.blocked;
  const blockedShare = decided ? c.blocked / decided : 0;
  const reachedShare = decided ? c.connected / decided : 0;
  return { ...c, blockedShare: Math.round(blockedShare * 1000) / 1000, reachedShare: Math.round(reachedShare * 1000) / 1000, mostlyBlocked: c.tried >= MIN_TRIED && blockedShare >= MOSTLY_BLOCKED };
}

/** A plain sentence about the network, or '' when it lets trackers through (or too little is known). */
function message(counts) {
  const s = summary(counts);
  if (s.tried < MIN_TRIED) return '';
  const pct = Math.round(s.blockedShare * 100);
  if (s.mostlyBlocked) return `Your network is blocking ${pct}% of tracker requests (a DNS filter, firewall or blocker); the noise mostly can't reach trackers here.`;
  if (pct >= 20) return `Your network blocks ${pct}% of tracker requests; the rest are reached.`;
  return '';
}

/** Short "reached N of M tracker requests" text for logs and the activity list. */
function short(counts) {
  const s = summary(counts);
  if (!s.tried) return 'no tracker requests';
  return `${s.connected} of ${s.tried} tracker requests reached${s.blocked ? `, ${s.blocked} blocked by the network` : ''}`;
}

/**
 * Follows the requests of a browser context or page. `take()` returns the tally of everything
 * since the last take/reset. A request is 'ok' once a response arrives (or it finishes), and a
 * later failure does not undo that.
 */
function recorder(emitter) {
  let bucket = [];
  const byReq = new Map();
  const entry = (req) => byReq.get(req);
  emitter.on('request', (req) => {
    const e = { url: req.url(), outcome: 'pending' };
    byReq.set(req, e);
    bucket.push(e);
  });
  const done = (req) => { const e = entry(req); if (e) { e.outcome = 'ok'; byReq.delete(req); } };
  emitter.on('response', (res) => done(res.request()));
  emitter.on('requestfinished', done);
  emitter.on('requestfailed', (req) => {
    const e = entry(req);
    if (!e) return;
    const f = req.failure();
    e.outcome = outcomeOf(f && f.errorText);
    byReq.delete(req);
  });
  return {
    reset() { bucket = []; },
    /** Requests so far (url + outcome) without resetting. */
    requests() { return bucket.slice(); },
    take() { const t = tally(bucket); bucket = []; return t; },
  };
}

/**
 * Resource Timing reports (validation/shared/counter.js) minus the requests that failed: a failed
 * load can still leave an entry that looks like an answered cross-origin one. Each failed URL
 * removes one report of that URL whose `answered` flag is not true.
 * @param {{urls:string[], answered?:(boolean|null)[]}[]} payloads  @param {string[]} failedUrls
 */
function reconcile(payloads, failedUrls) {
  const left = new Map();
  for (const u of failedUrls) left.set(u, (left.get(u) || 0) + 1);
  const out = [];
  for (const p of payloads) {
    p.urls.forEach((u, i) => {
      const sure = p.answered && p.answered[i] === true;
      if (!sure && left.get(u)) { left.set(u, left.get(u) - 1); return; }
      out.push(u);
    });
  }
  return out;
}

module.exports = { reconcile, outcomeOf, tally, add, summary, message, short, recorder, BLOCK_ERRORS, MOSTLY_BLOCKED, MIN_TRIED };
