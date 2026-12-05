'use strict';
// Linked-account state: consent, link status, pauses, session history, per-provider activity
// logs and the manual ad-interest checks. Plain JSON in <data>/linked/ (the browser profile with
// the live sessions sits next to it in <data>/linked/profile and never leaves the data folder).
const { readJson, writeJson, updateJson } = require('../core/store');
const { providerById, catalog } = require('./rules');

const F_STATE = 'linked/state.json';
const LOG_MAX = 500;
const DEFAULTS = { providers: {}, sessions: [], searches: [], lastAnonAt: null, lastLinkedAt: null, checks: {} };
const PROVIDER_DEFAULTS = { consentedAt: null, linkedAt: null, enabled: false, signedIn: false, signedInCheckedAt: null, paused: null };

const ID_RE = /^[a-z0-9-]{1,30}$/;
function known(id) { return ID_RE.test(String(id)) && !!providerById(id); }

function load() {
  const s = readJson(F_STATE, DEFAULTS);
  for (const k of ['sessions', 'searches']) if (!Array.isArray(s[k])) s[k] = [];
  if (!s.providers || typeof s.providers !== 'object') s.providers = {};
  if (!s.checks || typeof s.checks !== 'object') s.checks = {};
  return s;
}
function save(s) { return writeJson(F_STATE, s); }

function provider(id, s = load()) { return { ...PROVIDER_DEFAULTS, ...(s.providers[id] || {}) }; }

function patch(id, fields) {
  if (!known(id)) throw new Error(`unknown provider ${id}`);
  return updateJson(F_STATE, DEFAULTS, (s) => {
    s.providers = s.providers || {};
    s.providers[id] = { ...PROVIDER_DEFAULTS, ...(s.providers[id] || {}), ...fields };
    return s;
  }).providers[id];
}

/** The person ticked (or unticked) the provider's consent box. Unticking also switches it off. */
function setConsent(id, yes) {
  return patch(id, yes ? { consentedAt: new Date().toISOString() } : { consentedAt: null, enabled: false });
}

/** Record the outcome of a sign-in check (names of cookies are not stored, only yes/no). */
function setSignedIn(id, yes) {
  const cur = provider(id);
  const fields = { signedIn: !!yes, signedInCheckedAt: new Date().toISOString() };
  if (yes && !cur.linkedAt) { fields.linkedAt = fields.signedInCheckedAt; fields.enabled = true; }
  return patch(id, fields);
}

function setEnabled(id, yes) {
  const cur = provider(id);
  if (yes && !cur.consentedAt) return { ok: false, error: 'Read and confirm the consent text first.' };
  if (yes && !cur.linkedAt) return { ok: false, error: 'Link the account first.' };
  if (yes && cur.paused) return { ok: false, error: 'This provider is paused; resume it first.' };
  patch(id, { enabled: !!yes });
  return { ok: true };
}

/** Pause a provider (challenge, 429, sign-out). Only the person can resume it. */
function pause(id, reason) { return patch(id, { paused: { reason: String(reason).slice(0, 200), at: new Date().toISOString() }, enabled: false }); }
function resume(id) {
  const cur = provider(id);
  if (!cur.paused) return { ok: true };
  patch(id, { paused: null, enabled: !!cur.linkedAt && !!cur.consentedAt });
  return { ok: true };
}

/** Forget the link (after "Sign out & wipe"). Consent is kept; activity logs are kept. */
function unlink(id) { return patch(id, { linkedAt: null, enabled: false, signedIn: false, signedInCheckedAt: null, paused: null }); }
function unlinkAll() { for (const p of catalog) if (load().providers[p.id]) unlink(p.id); }

/** Linked, switched-on, unpaused providers. */
function activeIds(s = load()) {
  return catalog.filter((p) => { const st = provider(p.id, s); return st.linkedAt && st.enabled && st.consentedAt && !st.paused; }).map((p) => p.id);
}

function noteSession(at = new Date()) {
  return updateJson(F_STATE, DEFAULTS, (s) => { s.sessions = [...(s.sessions || []), at.toISOString()].slice(-200); s.lastLinkedAt = new Date().toISOString(); return s; });
}
function noteSessionEnd() { return updateJson(F_STATE, DEFAULTS, (s) => { s.lastLinkedAt = new Date().toISOString(); return s; }); }
function noteSearch(at = new Date()) {
  return updateJson(F_STATE, DEFAULTS, (s) => { s.searches = [...(s.searches || []), at.toISOString()].slice(-100); return s; });
}
function noteAnonymous(at = new Date()) {
  return updateJson(F_STATE, DEFAULTS, (s) => { s.lastAnonAt = at.toISOString(); return s; });
}

/** Per-provider activity log: what ran under the person's account. */
function logActivity(id, entry) {
  if (!known(id)) return;
  updateJson(`linked/activity-${id}.json`, [], (list) => {
    const arr = Array.isArray(list) ? list : [];
    arr.push({ at: new Date().toISOString(), ...entry });
    return arr.slice(-LOG_MAX);
  });
}
function activity(id, limit = 100) {
  if (!known(id)) return [];
  const list = readJson(`linked/activity-${id}.json`, []);
  return (Array.isArray(list) ? list : []).slice(-limit).reverse();
}

const CHECK_LABELS = ['before', 'day7', 'day14'];
/** The manual ad-interest check (validation level 3, linked leg): what the person saw, in their words. */
function saveCheck(id, label, note) {
  if (!known(id) || !CHECK_LABELS.includes(label)) return { ok: false, error: 'unknown provider or check' };
  updateJson(F_STATE, DEFAULTS, (s) => {
    s.checks = s.checks || {};
    s.checks[id] = { ...(s.checks[id] || {}), [label]: { at: new Date().toISOString(), note: String(note || '').slice(0, 4000) } };
    return s;
  });
  return { ok: true };
}

module.exports = {
  load, provider, setConsent, setSignedIn, setEnabled, pause, resume, unlink, unlinkAll, activeIds,
  noteSession, noteSessionEnd, noteSearch, noteAnonymous, logActivity, activity, saveCheck, known, CHECK_LABELS, LOG_MAX,
};
