'use strict';
// Linked accounts, as the app uses them: status for the screen, consent, the sign-in window,
// switches, pauses, wipes, the manual ad-interest checks and the linked-session schedule.
// Everything here is off until the person consents to a provider and signs in themselves.
const { dayKey } = require('../core/dates');
const settingsStore = require('../core/settings');
const rules = require('./rules');
const limiter = require('./limiter');
const state = require('./state');
const profile = require('./profile');
const run = require('./run');
const { browserSignedIn } = require('../engine/browser');

const TICK_MS = 60000;
const IDLE_SECONDS = 120;
let linking = null; // {ids, since}
let timer = null;
let hooks = null;

function linkedSettings(s = settingsStore.get()) { return s.linked || {}; }

function status() {
  const s = state.load();
  const now = new Date();
  const ls = linkedSettings();
  const pace = limiter.canStart({ now, sessions: s.sessions, perDay: ls.sessionsPerDay, lastAnonAt: s.lastAnonAt });
  return {
    providers: rules.catalog.map((p) => ({
      id: p.id, name: p.name, default: p.default, extraWarning: p.extraWarning || null,
      value: p.value, risk: p.risk, terms: p.terms, will: p.will, wont: p.wont, checkHow: p.checkHow,
      ownPages: (p.allowPages || []).map((a) => a.what), hasSearch: !!p.optionalSearch,
      state: state.provider(p.id, s), checks: (s.checks || {})[p.id] || {},
    })),
    active: state.activeIds(s),
    linking: linking ? { ...linking } : null,
    settings: { sessionsPerDay: limiter.clampPerDay(ls.sessionsPerDay), googleSearch: !!ls.googleSearch, auto: ls.auto !== false },
    limits: { maxPerDay: limiter.MAX_PER_DAY, hours: limiter.HOURS, gapMinutes: limiter.MIN_GAP_MIN, anonGapMinutes: limiter.ANON_GAP_MIN, searchesPerDay: limiter.SEARCHES_PER_DAY },
    sessionsToday: s.sessions.filter((t) => dayKey(new Date(t)) === dayKey(now)).length,
    searchesLeft: limiter.searchesLeft({ now, searches: s.searches }),
    next: pace.ok ? 'A linked session may run now.' : `Next linked session: ${pace.reason}.`,
    // Edge signed the profile in to an account by itself (flagged only; the profile is never reset).
    browserSignedIn: browserSignedIn(profile.profileDir()),
  };
}

function setConsent(id, yes) {
  if (!state.known(id)) return { ok: false, error: 'Unknown provider.' };
  state.setConsent(id, !!yes);
  return { ok: true };
}

/** After the sign-in window closes: which consented providers are now signed in. */
async function refreshSignIn(ids) {
  const s = settingsStore.get();
  const res = await profile.readSignIn(ids, { browser: s.browser });
  for (const id of ids) state.setSignedIn(id, res[id].signedIn);
  return Object.fromEntries(ids.map((id) => [id, res[id].signedIn]));
}

/**
 * Open the linked profile in the normal browser at the provider's sign-in page (or its ad-interest
 * page) for the person to use. Nothing is automated while that window is open.
 * @param {'signin'|'check'} what
 */
async function openWindow(id, what, onDone = () => {}) {
  const p = rules.providerById(id);
  if (!p || !state.known(id)) return { ok: false, error: 'Unknown provider.' };
  const st = state.provider(id);
  if (!st.consentedAt) return { ok: false, error: 'Read and confirm the consent text first.' };
  if (what === 'check' && !st.linkedAt) return { ok: false, error: 'Link the account first.' };
  if (linking) return { ok: false, error: 'The linked browser window is already open.' };
  if (hooks && hooks.isBusy && hooks.isBusy() === 'linked') return { ok: false, error: 'A linked session is running. Stop it first.' };
  const r = await profile.openWindow(what === 'check' ? p.checkUrl : p.signInUrl, { browser: settingsStore.get().browser });
  if (!r.ok) return r;
  linking = { id, what, since: new Date().toISOString() };
  r.closed.then(async () => {
    const consented = rules.catalog.map((x) => x.id).filter((x) => state.provider(x).consentedAt);
    let result = null;
    try { result = await refreshSignIn(consented); } catch (e) { result = { error: String(e.message || e) }; }
    linking = null;
    onDone(result);
  });
  return { ok: true, waiting: true };
}

function setEnabled(id, yes) { return state.known(id) ? state.setEnabled(id, !!yes) : { ok: false, error: 'Unknown provider.' }; }
function resume(id) { return state.known(id) ? state.resume(id) : { ok: false, error: 'Unknown provider.' }; }

async function wipe(id) {
  if (!state.known(id)) return { ok: false, error: 'Unknown provider.' };
  if (linking) return { ok: false, error: 'Close the linked browser window first.' };
  const r = await profile.wipeProvider(id, { browser: settingsStore.get().browser });
  if (r.ok) state.unlink(id);
  return r;
}

async function wipeAll() {
  if (linking) return { ok: false, error: 'Close the linked browser window first.' };
  const r = await profile.wipeAll();
  if (r.ok) state.unlinkAll();
  return r;
}

function saveCheck(id, label, note) { return state.saveCheck(id, label, note); }
function activity(id) { return state.activity(id); }

/** A persona for a linked session: switched on, not sensitive. */
function choosePersona(eligible) {
  const ok = (eligible || []).filter((p) => !run.personaRefusal(p));
  return ok.length ? ok[Math.floor(Math.random() * ok.length)] : null;
}

// ---------- schedule ----------
function tick() {
  if (!hooks) return;
  const s = settingsStore.get();
  const ls = linkedSettings(s);
  if (ls.auto === false || linking || hooks.isBusy()) return;
  const st = state.load();
  if (!state.activeIds(st).length) return;
  if (!limiter.canStart({ sessions: st.sessions, perDay: ls.sessionsPerDay, lastAnonAt: st.lastAnonAt }).ok) return;
  // A visible browser window only when the person is away.
  if (s.showBrowser) { let idle = 0; try { idle = hooks.getIdleSeconds(); } catch { idle = 0; } if (idle < IDLE_SECONDS) return; }
  // Spread sessions out: on average about half an hour after one becomes allowed.
  if (Math.random() > 1 / 30) return;
  const persona = choosePersona(hooks.eligible());
  if (persona) hooks.run(persona);
}

/** @param {{isBusy:()=>any, eligible:()=>object[], run:(persona:object)=>void, getIdleSeconds:()=>number}} h */
function start(h) { hooks = h; stop(); timer = setInterval(tick, TICK_MS); }
function stop() { if (timer) clearInterval(timer); timer = null; }

module.exports = {
  status, setConsent, openWindow, setEnabled, resume, wipe, wipeAll, saveCheck, activity, choosePersona,
  start, stop, refreshSignIn, noteAnonymous: state.noteAnonymous, anonymousMayStart: () => limiter.anonymousMayStart({ lastLinkedAt: state.load().lastLinkedAt }),
  runLinkedSession: run.runLinkedSession, precheck: run.precheck,
};
