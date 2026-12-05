'use strict';
/* Linked accounts: optional, per provider, off until the person consents and signs in themselves. */
const api = window.chaff;
const main = $('#main');
main.classList.add('narrow');

const DEFAULT_PILL = { recommended: ['mint', 'Recommended first'], optional: ['', 'Optional'], off: ['red', 'Not advised'] };
const CHECK_TITLES = { before: 'Before the first linked session', day7: 'After 7 days', day14: 'After 14 days' };
let polling = null;

function stateText(p) {
  const s = p.state;
  if (s.paused) return ['red', `Paused: ${s.paused.reason}`];
  if (s.linkedAt && s.enabled) return ['mint', 'Linked and on'];
  if (s.linkedAt) return ['amber', 'Linked, switched off'];
  if (s.consentedAt) return ['', 'Not signed in yet'];
  return ['dashed', 'Not linked'];
}

function introCard() {
  return h('section', { class: 'card signal' },
    h('div', { class: 'kicker' }, 'Optional · off by default'), h('h2', { style: 'margin-top:4px' }, 'Linked accounts'),
    h('p', {}, 'Normally Chaff browses in its own anonymous profiles, so trackers build a separate made-up person. Linking an account puts the personas\' browsing next to your real advertising profile instead: you sign in to a provider in a browser profile kept only for this, and Chaff\'s linked sessions then browse while you are signed in there.'),
    h('p', {}, h('b', {}, 'This carries real risk to the accounts you link. '), 'Providers can flag or restrict accounts that behave like automation. Start with Google alone, ideally with a secondary account, for two weeks, and check the effect before adding more.'),
    h('ul', {},
      h('li', {}, 'You sign in yourself, in a normal browser window with nothing attached. Chaff never sees, types or stores a password or code.'),
      h('li', {}, 'Chaff never types, submits forms, clicks buttons or ads, or opens account, settings, payment, cart, messaging or posting pages on this profile. Those requests are blocked at the network level.'),
      h('li', {}, 'Sensitive personas never run on linked accounts. Linked sessions are never used for price scans, validation captures or reports.'),
      h('li', {}, 'A challenge page, "too many requests" or a sign-out pauses that provider until you resume it.'),
      h('li', {}, 'The linked profile always opens in Microsoft Edge or Google Chrome, even when Firefox is picked in Settings.')));
}

/** Edge signed the linked profile in to a Microsoft account by itself: shown, never changed by Chaff. */
function browserSignInCard(st) {
  if (!st.browserSignedIn) return null;
  return h('section', { class: 'card' },
    h('h2', {}, 'The linked profile is signed in to the browser itself'),
    h('p', { class: 'warn' }, 'The browser in the linked profile is signed in to an account of its own (Edge can do this by itself with the account Windows uses). Chaff now starts Edge with that automatic sign-in turned off, but it does not undo a sign-in that already happened here. If that is not an account you meant to link, use "Wipe all linked accounts" below and sign in again.'));
}

async function scheduleCard(st) {
  const s = await api.settings.get();
  const status = h('div', { class: 'status' });
  const per = h('select', { onchange: async () => { await api.settings.set({ linked: { sessionsPerDay: Number(per.value) } }); refresh(); } },
    ...Array.from({ length: st.limits.maxPerDay }, (_, i) => h('option', { value: String(i + 1), selected: st.settings.sessionsPerDay === i + 1 }, String(i + 1))));
  const auto = h('input', { type: 'checkbox', checked: st.settings.auto, onchange: async () => { await api.settings.set({ linked: { auto: auto.checked } }); refresh(); } });
  const run = h('button', { disabled: !st.active.length || !!st.busy || !!st.linking, onclick: async () => {
    const r = await api.linked.runNow();
    if (r && r.ok) location.href = 'index.html'; else setStatus(status, (r && r.error) || 'Could not start.', 'err');
  } }, 'Run a linked session now');
  const wipeAll = h('button', { class: 'danger', disabled: !!st.linking, onclick: async () => {
    const r = await api.linked.wipeAll();
    if (r && r.ok) { setStatus(status, 'The linked profile was deleted.', 'ok'); refresh(); } else if (r && !r.cancelled) setStatus(status, r.error || 'Could not wipe.', 'err');
  } }, 'Wipe all linked accounts');
  return h('section', { class: 'card' },
    h('div', { class: 'spread' }, h('h2', {}, 'Linked sessions'),
      h('span', { class: `pill ${st.active.length ? 'mint' : ''}` }, st.active.length ? `On for ${st.active.join(', ')}` : 'Nothing linked and on')),
    h('p', {}, `At most ${st.settings.sessionsPerDay} a day (never more than ${st.limits.maxPerDay}), only between ${st.limits.hours.start}:00 and ${st.limits.hours.end}:00, at least ${st.limits.gapMinutes} minutes apart and never within ${st.limits.anonGapMinutes} minutes of an anonymous session. ${st.sessionsToday} today. ${st.next}`),
    h('div', { class: 'row' }, h('label', {}, 'Linked sessions a day ', per),
      h('label', { class: 'check', style: 'margin:0' }, auto, h('span', {}, 'Run them automatically', s.showBrowser ? ' (when you step away, since the browser window is shown)' : ''))),
    h('div', { class: 'row', style: 'margin-top:10px' }, run, wipeAll, status));
}

function list(title, items) { return h('div', {}, h('b', {}, title), h('ul', {}, ...items.map((x) => h('li', {}, x)))); }

function checksBlock(p) {
  const wrap = h('div', {});
  const linkedAt = p.state.linkedAt ? new Date(p.state.linkedAt) : null;
  for (const label of ['before', 'day7', 'day14']) {
    const saved = p.checks[label];
    const due = linkedAt && label !== 'before' ? new Date(linkedAt.getTime() + (label === 'day7' ? 7 : 14) * 86400000) : null;
    const ta = h('textarea', { rows: '2', style: 'width:100%', placeholder: 'What you saw: the interest categories listed, new ones since last time...' });
    ta.value = saved ? saved.note : '';
    const st = h('span', { class: 'status' });
    wrap.append(h('div', { style: 'margin:8px 0' },
      h('div', { class: 'spread' }, h('b', {}, CHECK_TITLES[label]),
        h('small', {}, saved ? `saved ${when(saved.at)}` : due ? (due > new Date() ? `due ${due.toLocaleDateString()}` : 'due now') : '')),
      ta, h('div', { class: 'row' }, h('button', { onclick: async () => { const r = await api.linked.saveCheck(p.id, label, ta.value); setStatus(st, r.ok ? 'Saved.' : r.error, r.ok ? 'ok' : 'err'); } }, 'Save'), st)));
  }
  return wrap;
}

function providerCard(p, st) {
  const s = p.state;
  const [cls, text] = stateText(p);
  const [dcls, dtext] = DEFAULT_PILL[p.default] || DEFAULT_PILL.optional;
  const status = h('div', { class: 'status' });
  const busyLinking = st.linking && st.linking.id === p.id;
  const card = h('section', { class: `card${p.default === 'recommended' ? ' signal' : ''}`, style: 'margin-top:14px' },
    h('div', { class: 'spread' }, h('h2', {}, p.name), h('div', { class: 'row' }, h('span', { class: `pill ${dcls}` }, dtext), h('span', { class: `pill ${cls}` }, text))),
    h('p', {}, h('b', {}, 'Value: '), p.value),
    h('p', {}, h('b', {}, 'Risk: '), p.risk),
    h('p', {}, h('b', {}, 'Terms: '), p.terms),
    p.extraWarning ? h('p', { class: 'pill red', style: 'display:block;white-space:normal;padding:8px 12px;font-size:13px' }, p.extraWarning) : null,
    h('div', { class: 'cards', style: 'grid-template-columns:1fr 1fr' }, list('Chaff will', p.will), list('Chaff will never', p.wont)),
    h('p', {}, h('b', {}, 'Checking the effect: '), p.checkHow));
  if (!s.linkedAt) {
    const box = h('input', { type: 'checkbox', checked: !!s.consentedAt, onchange: async () => { await api.linked.consent(p.id, box.checked); refresh(); } });
    card.append(h('label', { class: 'check' }, box, h('span', {}, `I have read the above. I understand that linking my ${p.name} account can get it flagged or restricted, and I want Chaff to browse while signed in to it.`)));
    if (s.consentedAt) {
      card.append(h('p', {}, h('small', {}, 'A normal browser window opens with Chaff\'s linked profile. Sign in there (including any 2-step check), then close the window. If the browser offers to sign in to the browser itself or to sync, you can skip that. Chaff checks only whether the sign-in cookie is present.')),
        h('div', { class: 'row' }, h('button', { class: 'primary', disabled: !!st.linking || st.busy === 'linked', onclick: async () => {
          const r = await api.linked.open(p.id, 'signin');
          if (r && r.ok) { setStatus(status, 'Waiting for you to sign in and close the browser window...', ''); refresh(); } else setStatus(status, (r && r.error) || 'Could not open the window.', 'err');
        } }, busyLinking ? 'Window open...' : `Link ${p.name}`), status));
    }
    return card;
  }
  const on = h('input', { type: 'checkbox', checked: s.enabled, disabled: !!s.paused, onchange: async () => { const r = await api.linked.setEnabled(p.id, on.checked); if (!r.ok) setStatus(status, r.error, 'err'); refresh(); } });
  card.append(h('label', { class: 'check' }, on, h('span', {}, `Include ${p.name} in linked sessions`)));
  if (p.hasSearch) {
    const search = h('input', { type: 'checkbox', checked: st.settings.googleSearch, onchange: async () => {
      if (search.checked && !window.confirm('Google\'s terms forbid automated access that ignores its robots.txt, which disallows /search. Turning this on lets Chaff run up to 3 signed-in Google searches a day for the persona\'s topics, against those terms. Turn it on anyway?')) { search.checked = false; return; }
      await api.settings.set({ linked: { googleSearch: search.checked } }); refresh();
    } });
    card.append(h('label', { class: 'check' }, search, h('span', {}, `Also run signed-in Google searches (at most ${st.limits.searchesPerDay} a day; ${st.searchesLeft} left today). Off by default: see Terms above.`)));
  }
  card.append(h('div', { class: 'row' },
    s.paused ? h('button', { class: 'primary', onclick: async () => { await api.linked.resume(p.id); refresh(); } }, 'I checked the account: resume') : null,
    h('button', { disabled: !!st.linking, onclick: async () => { const r = await api.linked.open(p.id, 'check'); if (r && r.ok) { setStatus(status, 'Look at the page, then close the window.', ''); refresh(); } else setStatus(status, (r && r.error) || 'Could not open the window.', 'err'); } }, 'Open the ad-interest page'),
    h('button', { disabled: !!st.linking, onclick: async () => { const r = await api.linked.open(p.id, 'signin'); if (r && r.ok) refresh(); else setStatus(status, (r && r.error) || 'Could not open the window.', 'err'); } }, 'Sign in again'),
    h('button', { class: 'danger', disabled: !!st.linking, onclick: async () => { const r = await api.linked.wipe(p.id); if (r && r.ok) { setStatus(status, 'Signed out and wiped from the linked profile.', 'ok'); refresh(); } else if (r && !r.cancelled) setStatus(status, r.error || 'Could not wipe.', 'err'); } }, 'Sign out & wipe'),
    status));
  card.append(h('p', {}, h('small', {}, `Linked ${when(s.linkedAt)}.${s.signedInCheckedAt ? ` Sign-in last confirmed ${when(s.signedInCheckedAt)}.` : ''}`)));
  const log = h('div', {}, 'Loading...');
  const det = h('details', { ontoggle: async () => {
    if (!det.open) return;
    const rows = await api.linked.activity(p.id);
    log.replaceChildren(rows.length ? h('ul', { class: 'list' }, ...rows.map((r) => h('li', {}, h('span', {}, when(r.at)),
      h('small', {}, `${r.persona}: ${r.pages} page(s) on ${r.sites.length ? r.sites.join(', ') : 'no sites'}; ${r.providerPages} ${p.name} page(s); ${r.trackerRequests} ${p.name} tracker request(s); ${r.blockedRequests} blocked; ${r.result}`)))) : h('p', {}, 'Nothing has run under this account yet.'));
  } }, h('summary', {}, 'Activity under this account'), log);
  card.append(det, h('details', {}, h('summary', {}, 'Ad-interest checks (validation, linked leg)'),
    h('p', {}, h('small', {}, 'Open the ad-interest page in the linked window, look, and note what it lists. Chaff never reads account pages itself.')), checksBlock(p)));
  return card;
}

async function refresh() {
  const st = await api.linked.status();
  main.replaceChildren(...[backLink(), introCard(), browserSignInCard(st), await scheduleCard(st), ...st.providers.map((p) => providerCard(p, st))].filter(Boolean));
  if (st.linking && !polling) polling = setInterval(async () => { const x = await api.linked.status(); if (!x.linking) { clearInterval(polling); polling = null; refresh(); } }, 2000);
}

(async () => {
  await renderTop();
  await refresh();
  api.linked.onLinked(() => refresh());
  await renderFooter();
})();
