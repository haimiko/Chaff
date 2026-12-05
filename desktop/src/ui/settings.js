'use strict';
/* Settings: every change is saved as soon as it is made. */
const api = window.chaff;
const main = $('#main');
main.classList.add('narrow');
let s = null;

function save(patch, statusEl) {
  return api.settings.set(patch).then((n) => { s = { ...s, ...n }; if (statusEl) setStatus(statusEl, 'Saved.', 'ok'); render(); return n; });
}
function check(label, hint, value, onchange, disabled) {
  const box = h('input', { type: 'checkbox', disabled });
  box.checked = !!value;
  box.addEventListener('change', () => onchange(box.checked));
  return h('label', { class: 'check' }, box, h('span', {}, h('b', {}, label), hint ? h('br') : null, hint ? h('small', {}, hint) : null));
}
function seg(name, options, value, onchange, disabled) {
  return h('div', { class: `seg${disabled ? ' disabled' : ''}` }, ...options.map(([v, label]) => {
    const r = h('input', { type: 'radio', name, value: String(v) });
    r.checked = String(v) === String(value);
    r.addEventListener('change', () => onchange(v));
    return h('label', {}, r, label);
  }));
}
function hourSelect(value, onchange, disabled) {
  const sel = h('select', { disabled });
  for (let i = 0; i <= 24; i++) sel.append(h('option', { value: String(i), selected: i === value }, `${String(i).padStart(2, '0')}:00`));
  sel.addEventListener('change', () => onchange(Number(sel.value)));
  return sel;
}

async function render() {
  const welcome = new URLSearchParams(location.search).get('welcome');
  const bg = s.background;
  const isMac = s.platform === 'darwin';
  const L = s.labels || { startAtLogin: 'Start Chaff when I sign in to Windows', startAtLoginNote: 'Starts quietly in the notification area.', trayPlace: 'the notification area', browserAuto: 'Microsoft Edge (then Chrome, then Firefox)' };
  main.replaceChildren(backLink());
  if (welcome) {
    main.append(h('section', { class: 'card signal', style: 'margin-bottom:20px' },
      h('div', { class: 'kicker' }, 'Welcome'), h('h2', { style: 'margin-top:4px' }, 'Chaff is ready'),
      h('p', {}, 'Chaff runs made-up people through browser profiles of its own, so the trackers watching your connection collect noise. It never opens or reads your own browser, and nothing is sent anywhere except the websites the personas visit.'),
      h('p', {}, 'A good start: turn on background mode below. Six everyday personas are switched on; switch on others under Personas. Once a persona has run, scan your baseline to see what its profile gets shown.'),
      h('a', { href: 'index.html' }, 'Go to the home screen →')));
  }
  const bgStatus = h('div', { class: 'status' });
  main.append(h('section', { class: 'card' },
    h('h2', {}, 'Background mode'),
    h('p', {}, 'When you have been away from the computer for 2 minutes, Chaff waits a random 5 to 40 minutes and runs one persona, picked from the ones you have switched on. While you stay away the sessions keep coming, each one a random 5 to 40 minutes after the last, so sites are never hammered; there is no daily limit. You can stop a running session from the home screen or the tray. Off by default.'),
    s.idle && s.idle.wayland ? h('div', { class: 'tip' }, 'This is a Wayland session: Chaff may not be able to tell when you are away, so background sessions may never start. You will see a notice if that happens; an X11 session does not have this limit.') : null,
    check('Run personas automatically while I am away', null, bg.enabled, (v) => save({ background: { enabled: v } }, bgStatus)),
    check('Only between certain hours', 'Background sessions start only inside this window.', bg.activeHours.enabled, (v) => save({ background: { activeHours: { enabled: v } } }, bgStatus), !bg.enabled),
    h('div', { class: 'row', style: `margin-left:26px;${bg.enabled && bg.activeHours.enabled ? '' : 'opacity:.4;pointer-events:none'}` },
      'From', hourSelect(bg.activeHours.start, (v) => save({ background: { activeHours: { start: v } } }, bgStatus)),
      'to', hourSelect(bg.activeHours.end, (v) => save({ background: { activeHours: { end: v } } }, bgStatus))),
    h('div', { class: 'row', style: 'margin-top:10px' }, h('button', { onclick: async () => {
      const r = await api.background.runNow();
      setStatus(bgStatus, r.ok ? 'Started a session: follow it on the home screen.' : r.error, r.ok ? 'ok' : 'err');
    } }, 'Run one session now'), bgStatus)));

  const brStatus = h('div', { class: 'status' });
  const browserSel = h('select', {}, ...[['auto', L.browserAuto], ['msedge', 'Microsoft Edge'], ['chrome', 'Google Chrome'], ['firefox', 'Firefox']].map(([v, l]) => h('option', { value: v, selected: s.browser === v }, l)));
  browserSel.addEventListener('change', () => save({ browser: browserSel.value }, brStatus));
  const engSel = h('select', {}, ...[['bing', 'Bing'], ['duckduckgo', 'DuckDuckGo']].map(([v, l]) => h('option', { value: v, selected: s.searchEngine === v }, l)));
  engSel.addEventListener('change', () => save({ searchEngine: engSel.value }, brStatus));
  main.append(h('section', { class: 'card', style: 'margin-top:20px' },
    h('h2', {}, 'Browsing'),
    h('p', {}, 'Personas use your installed Edge, Chrome or Firefox as it is, in a normal window, with their own profile folders. Nothing about the browser or the computer is disguised. Chaff never downloads a browser.'),
    check('Show the browser while personas work', 'Off runs them invisibly (headless). Some sites refuse headless browsers more often.', s.showBrowser, (v) => save({ showBrowser: v }, brStatus)),
    h('div', { class: 'field' }, h('span', {}, 'Browser'), browserSel),
    h('p', { class: 'muted' }, 'Firefox keeps its own profile for each persona, apart from the Edge or Chrome one, so a persona\'s history does not carry over when you switch browsers. Linked accounts and the Level 2 network-capture check always use Edge or Chrome: they need features only those browsers have.'),
    check('Sometimes arrive through a search', 'About a third of visits start with a real search for the site on the search engine below, then a click on the result, the way people often get there. Other visits type the address in. If the engine shows a bot check, Chaff skips it (it never solves one) and goes to the site directly.', s.arriveViaSearch, (v) => save({ arriveViaSearch: v }, brStatus)),
    check('Let personas find new sites', 'After a session, search one of the persona\'s topics and add one new site from the first page of results.', s.discovery, (v) => save({ discovery: v }, brStatus)),
    h('div', { class: 'field' }, h('span', {}, 'Search engine'), engSel),
    brStatus));

  // personas on/off
  const pl = await api.persona.list();
  const pStatus = h('div', { class: 'status' });
  main.append(h('section', { class: 'card', style: 'margin-top:20px' },
    h('h2', {}, 'Personas'),
    h('p', {}, 'You decide what runs: background mode and the Scatter use only the personas switched on here. A fresh install starts with six everyday ones on. The ones marked sensitive browse health, family or money topics, which ad profiles treat as special categories: they are never on unless you switch them on. With every persona off, no session starts.'),
    h('div', { class: 'grid2', style: 'gap:2px 18px' }, ...pl.personas.map((p) => {
      const box = h('input', { type: 'checkbox' });
      box.checked = p.enabled;
      box.addEventListener('change', async () => { if (box.checked && !confirmSensitive(p)) { box.checked = false; return; } const r = await api.persona.setEnabled(p.id, box.checked); setStatus(pStatus, r.ok ? `${p.name} switched ${r.enabled ? 'on' : 'off'}.` : r.error, r.ok ? 'ok' : 'err'); });
      return h('label', { class: 'check', style: 'margin:4px 0' }, box, h('span', {}, p.name, p.sensitive ? h('span', { class: 'pill amber', style: 'margin-left:6px' }, 'sensitive') : null,
        p.defaultOn ? h('small', { class: 'muted' }, ' (on by default)') : null));
    })), pStatus));

  // scan persona
  const d = await api.scan.defaults();
  const scanStatus = h('div', { class: 'status' });
  const scanSel = h('select', { disabled: !d.personas.length },
    h('option', { value: '', selected: !s.scan.personaId }, 'The persona that has run most'),
    ...d.personas.map((p) => h('option', { value: p.id, selected: s.scan.personaId === p.id }, `${p.name} (${plural(p.runs, 'run')})`)));
  scanSel.addEventListener('change', () => save({ scan: { personaId: scanSel.value } }, scanStatus));
  main.append(h('section', { class: 'card', style: 'margin-top:20px' },
    h('h2', {}, 'Price scans'),
    h('p', {}, 'A scan opens the same shop and travel pages twice, seconds apart: once in a persona\'s aged profile (the cookies and history its sessions built up) and once in a brand-new empty profile, then compares prices, trackers and caching headers. Your own browser is never used.'),
    h('div', { class: 'field' }, h('span', {}, 'Profile to compare against a fresh one'), scanSel),
    d.personas.length ? null : h('div', { class: 'tip' }, 'No persona has run yet. Run one from the home screen first.'),
    scanStatus));

  const winStatus = h('div', { class: 'status' });
  main.append(h('section', { class: 'card', style: 'margin-top:20px' },
    h('h2', {}, L.section || (isMac ? 'Mac' : 'Windows')),
    check(L.startAtLogin, s.isPackaged ? L.startAtLoginNote : 'Takes effect in the installed app (not when run with npm start).', s.startWithWindows, (v) => save({ startWithWindows: v }, winStatus)),
    h('p', {}, `Closing the window keeps Chaff running in ${L.trayPlace}. Quit it from the ${isMac ? 'menu bar icon' : 'tray icon'}'s menu.`), winStatus));

  const upStatus = h('div', { class: 'status' });
  const u = await api.updates.status();
  const upLine = u.status === 'available' ? `Version ${u.version} is available.` : u.status === 'downloading' ? `Downloading ${u.version}... ${u.percent || 0}%`
    : u.status === 'downloaded' ? `Version ${u.version} is downloaded and ready to install.` : u.status === 'error' ? `Last check failed: ${u.error}` : '';
  main.append(h('section', { class: 'card', style: 'margin-top:20px' },
    h('h2', {}, 'Updates'),
    h('p', {}, `You have version ${u.current}. New versions are published as GitHub releases of the project. Chaff only downloads and installs one when you click; checking is all that happens on its own, and only if you turn it on.`),
    check('Check for new versions automatically', 'A minute after Chaff starts and every 6 hours. A notification tells you when one is out.', s.updates.autoCheck, (v) => save({ updates: { autoCheck: v } }, upStatus)),
    h('div', { class: 'row' },
      h('button', { onclick: async () => { await api.updates.check(); render(); } }, 'Check now'),
      u.status === 'available' ? h('button', { class: 'accent', onclick: () => api.updates.download() }, u.portable ? 'Get it from the releases page' : `Download and install ${u.version}`) : null,
      h('span', { class: 'status' }, upLine), upStatus),
    u.packaged ? null : h('small', { class: 'muted' }, 'Updates only work in an installed copy (not when run with npm start).')));

  const vStatus = h('div', { class: 'status' });
  main.append(h('section', { class: 'card', style: 'margin-top:20px' },
    h('h2', {}, 'Validation'),
    h('p', {}, 'Does the noise work? With the probe on, twice a day Chaff loads the same news and recipe pages in your personas\' profiles and in a control profile that never browses as anyone, and counts which ads appear. After 3 to 7 days it tells you whether ads for the personas\' interests show up more often than for the control. Ads are only looked at, never clicked.'),
    check('Run the retargeting probe twice a day', 'Uses a little bandwidth and opens browser windows while you are away (or invisibly if "Show the browser" is off).', s.validation.probeEnabled, (v) => save({ validation: { probeEnabled: v } }, vStatus)),
    h('div', { class: 'row' }, h('a', { href: 'validation.html' }, 'Open the validation screen →'), vStatus)));

  const dataStatus = h('div', { class: 'status' });
  main.append(h('section', { class: 'card', style: 'margin-top:20px' },
    h('h2', {}, 'Your data'),
    h('p', {}, 'Settings, stats, persona browser profiles, scan and validation reports all live in one folder: ', h('code', {}, s.dataFolder)),
    h('div', { class: 'row' },
      h('button', { onclick: () => api.settings.openDataFolder() }, 'Open folder'),
      h('button', { class: 'danger', onclick: async () => { const r = await api.settings.clearProfiles(); if (r.ok) setStatus(dataStatus, 'Persona browser profiles deleted.', 'ok'); else if (!r.cancelled) setStatus(dataStatus, r.error, 'err'); } }, 'Clear persona browsing data'),
      h('button', { class: 'danger', onclick: async () => { const r = await api.settings.resetStats(); if (r.ok) setStatus(dataStatus, 'Stats reset.', 'ok'); else if (!r.cancelled) setStatus(dataStatus, r.error, 'err'); } }, 'Reset stats')),
    dataStatus));
}

(async () => {
  await renderTop();
  s = await api.settings.get();
  await render();
  await renderFooter();
})();
