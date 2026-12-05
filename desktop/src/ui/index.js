'use strict';
/* Home: hero + live log, today's numbers, scans, persona roster, the Scatter, activity. */
const api = window.chaff;
let state = null;
let personas = [];
let modalPersona = null;
const main = $('#main');

const RADAR = `<svg class="radar" viewBox="0 0 300 260" preserveAspectRatio="xMidYMid slice">
  <defs><radialGradient id="sw" cx="0" cy="0" r="1"><stop offset="0" stop-color="#45b8c4" stop-opacity=".55"/><stop offset="1" stop-color="#45b8c4" stop-opacity="0"/></radialGradient></defs>
  <g stroke="#2a4a4c" fill="none"><circle cx="150" cy="130" r="40"/><circle cx="150" cy="130" r="80"/><circle cx="150" cy="130" r="120"/><path d="M150 0v260M0 130h300"/></g>
  <path class="sweep" d="M150 130 L150 10 A120 120 0 0 1 254 70 Z" fill="url(#sw)"/>
  <g fill="#e9eee8">${Array.from({ length: 26 }, (_, i) => {
    const a = (i * 137.5) % 360; const r = 25 + ((i * 53) % 100);
    const x = 150 + r * Math.cos(a * Math.PI / 180); const y = 130 + r * Math.sin(a * Math.PI / 180);
    return `<circle class="flake" style="animation-delay:${(i % 7) * 0.6}s" cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="${(1 + (i % 3) * 0.8).toFixed(1)}" ${i === 3 ? 'fill="#ffb03b"' : ''}/>`;
  }).join('')}</g>
  <circle cx="150" cy="130" r="4" fill="#ffb03b"/></svg>`;

function build() {
  main.innerHTML = '';
  // hero
  const scope = h('div', { class: 'scope', id: 'scope', html: RADAR });
  main.append(h('section', { class: 'hero' },
    h('div', {},
      h('div', { class: 'kicker', style: 'font:600 11px var(--display);letter-spacing:.16em;color:var(--teal);margin-top:12px' }, 'BROWSING NOISE GENERATOR'),
      h('h1', { html: 'Bury your real<br>browsing in <em>noise</em>' }),
      h('p', { class: 'pitch' }, 'Trackers build a profile of everyone on your connection. Chaff sends made-up people browsing from it, a beekeeper, an opera buff, a model rocketeer, so the profile fills with interests that are not yours.'),
      h('div', { class: 'row' },
        h('button', { class: 'accent', id: 'bgToggle', onclick: toggleBackground }, '...'),
        h('a', { href: 'about.html' }, 'How it works →'))),
    scope));
  // today strip
  main.append(h('section', { class: 'strip', id: 'strip' }));
  // background line
  main.append(h('div', { class: 'status', id: 'bgLine', style: 'margin:10px 2px 0' }));
  // measure
  main.append(h('section', { class: 'stack', style: 'margin-top:22px' },
    h('div', { class: 'grid2' },
      h('a', { href: 'baseline.html', id: 'tileBaseline', class: 'tile', style: 'color:inherit;text-decoration:none' },
        h('div', { class: 'ic', html: glyph('chart') }), h('div', {}, h('b', {}, 'Scan your baseline'), h('span', {}, 'Shops and travel sites in a persona\'s aged profile next to a stranger: prices, trackers, caching.'))),
      h('a', { href: 'catch.html', id: 'tileCatch', class: 'tile', style: 'color:inherit;text-decoration:none' },
        h('div', { class: 'ic', html: glyph('radar') }), h('div', {}, h('b', {}, 'Catch price tricks'), h('span', {}, 'Point the scanner at shops you suspect of pricing by profile.')))),
    h('div', { id: 'activityBox', class: 'card', style: 'display:none' },
      h('div', { class: 'spread' }, h('b', { id: 'actLabel' }, ''), h('button', { id: 'stopBtn', onclick: stop }, 'Stop')),
      h('div', { class: 'prog' }, h('i', { id: 'progBar' })), h('div', { class: 'status', id: 'actStatus' })),
    h('div', { class: 'row' }, h('div', { class: 'status grow', id: 'resultLine' }),
      h('button', { id: 'copyBtn', style: 'display:none', onclick: copyReport }, 'Copy report to clipboard'))));
  // personas
  main.append(h('section', { class: 'card', style: 'margin-top:22px' },
    h('div', { class: 'spread' }, h('div', {}, h('div', { class: 'kicker' }, 'Put on a persona'), h('h2', { style: 'margin-top:4px' }, 'The cast')),
      h('div', { class: 'status', id: 'budgetLine' })),
    h('p', {}, 'Pick one to run a session now: it opens its own browser and reads 5 to 8 sites in its niche, with a pause between each. Each persona has its own switch: background mode and the Scatter use only the ones switched on.'),
    h('div', { class: 'tip', id: 'noneOn', style: 'display:none;margin-bottom:10px' }, 'Every persona is switched off, so no session can start. Turn on at least one persona: pick one below, or use Settings › Personas.'),
    h('div', { class: 'status', id: 'personaStatus' }),
    h('div', { class: 'roster', id: 'roster' })));
  // scatter
  main.append(h('section', { class: 'card scatter', id: 'scatterCard', style: 'margin-top:22px' },
    h('div', { class: 'orbit', html: orbitSvg() }),
    h('div', { class: 'inner' },
      h('div', { class: 'kicker' }, 'Everything at once'), h('h2', { style: 'margin-top:4px' }, 'The Scatter'),
      h('p', {}, 'Every persona\'s sites shuffled into one long run, so no two pages in a row come from the same "person". Each persona it reaches uses one of today\'s sessions.'),
      h('div', { class: 'row' }, h('button', { class: 'big', id: 'scatterBtn', onclick: scatterClick }, 'Scatter'), h('div', { class: 'status', id: 'scatterStatus' })),
      h('div', { class: 'status', id: 'scatterResult' }))));
  // activity
  main.append(h('section', { class: 'card', style: 'margin-top:22px' }, h('div', { class: 'spread' }, h('h2', {}, 'Recent activity'), h('a', { href: 'analysis.html' }, 'All stats →')), h('ul', { class: 'list', id: 'activityList' })));
  // modal
  document.body.append(h('div', { class: 'backdrop', id: 'backdrop', onclick: (e) => { if (e.target.id === 'backdrop') closeModal(); } },
    h('div', { class: 'modal', id: 'modal' })));
}

function orbitSvg() {
  const names = ['bread', 'fish', 'bee', 'telescope', 'dice', 'rocket', 'note', 'leaf'];
  return `<svg viewBox="0 0 170 170"><circle cx="85" cy="85" r="60" fill="none" stroke="#3a4a50" stroke-dasharray="3 5"/>
    <g class="o">${names.map((n, i) => { const a = (i / names.length) * Math.PI * 2; const x = 85 + 60 * Math.cos(a) - 9; const y = 85 + 60 * Math.sin(a) - 9;
      return `<g transform="translate(${x.toFixed(1)} ${y.toFixed(1)})" color="${i % 3 === 0 ? '#ffb03b' : '#b7c2c0'}"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${GLYPHS[n]}</svg></g>`; }).join('')}</g>
    <circle cx="85" cy="85" r="16" fill="#0f171a" stroke="#ffb03b"/><text x="85" y="90" text-anchor="middle" fill="#ffb03b" font-family="Bahnschrift" font-size="14">?</text></svg>`;
}

// ---------- state rendering ----------
function renderState() {
  const a = state.activity;
  const bg = state.background;
  const bgBtn = $('#bgToggle');
  bgBtn.textContent = bg.enabled ? 'Background mode: on' : 'Turn on background mode';
  bgBtn.className = bg.enabled ? '' : 'accent';
  const next = bg.nextAt ? ` Next session around ${new Date(bg.nextAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}.` : '';
  if (bg.enabled && state.personasOn === 0) setStatus($('#bgLine'), 'Background mode is on, but every persona is switched off: turn on at least one persona.', 'err');
  else setStatus($('#bgLine'), bg.enabled
    ? `Background mode runs up to ${bg.runsPerDay} sessions a day after you have been away 2 minutes. ${bg.countToday} today.${next}${bg.inActiveHours ? '' : ' (Outside your active hours.)'}`
    : 'Background mode is off: personas only run when you start them.');
  $('#budgetLine').textContent = `${state.manual.sessionsToday}/${state.manual.maxSessionsPerDay} sessions used today`;
  // activity box
  const box = $('#activityBox');
  box.style.display = a ? '' : 'none';
  if (a) {
    $('#actLabel').textContent = `${a.label} running`;
    const p = a.progress || {};
    $('#progBar').style.width = p.total ? `${Math.round((p.current / p.total) * 100)}%` : '4%';
    $('#actStatus').textContent = p.total ? `${p.current} of ${p.total} done` : 'Starting the browser...';
    $('#stopBtn').disabled = a.stopping;
    $('#stopBtn').textContent = a.stopping ? 'Stopping...' : 'Stop';
  }
  $('#tileBaseline').classList.toggle('busy', !!a && a.kind === 'scan' && a.mode !== 'catch');
  $('#tileCatch').classList.toggle('busy', !!a && a.kind === 'scan' && a.mode === 'catch');
  for (const t of [$('#tileBaseline'), $('#tileCatch')]) t.style.opacity = a ? 0.5 : 1;
  for (const t of [$('#tileBaseline'), $('#tileCatch')]) t.style.pointerEvents = a ? 'none' : '';
  showScope(!!a);
  renderRoster();
  renderScatter();
}

function showScope(live) {
  const scope = $('#scope');
  let log = $('.log', scope);
  if (live && !log) {
    scope.append(h('div', { class: 'tag' }, 'live'));
    log = h('div', { class: 'log', id: 'log' });
    scope.append(log);
    for (const l of (state.logTail || []).slice(-40)) addLog(l);
  } else if (!live && log) {
    setTimeout(() => { if (!state.activity) { log.remove(); const t = $('.tag', scope); if (t) t.remove(); } }, 3000);
  }
}
function addLog(line) {
  const log = $('#log');
  if (!log) return;
  const cls = /✓/.test(line) ? 'ok' : /✗|Error/.test(line) ? 'bad' : '';
  log.append(h('div', { class: cls }, line));
  while (log.children.length > 60) log.firstChild.remove();
}

async function renderToday() {
  const s = await api.stats.summary();
  const t = s.persona.today || {};
  $('#strip').replaceChildren(
    h('div', { class: 'stat' }, h('b', {}, fmt(t.pages)), h('span', {}, 'pages browsed today')),
    h('div', { class: 'stat' }, h('b', {}, fmt(t.trackers)), h('span', {}, 'tracker hits fed today')),
    h('div', { class: 'stat' }, h('b', {}, fmt(s.persona.pagesVisitedAllTime)), h('span', {}, 'pages all time')),
    h('div', { class: 'stat' }, h('b', { style: s.persona.streak ? 'color:var(--amber)' : '' }, s.persona.streak ? `${s.persona.streak} day${s.persona.streak === 1 ? '' : 's'}` : '0'), h('span', {}, 'noise streak')));
  const acts = await api.stats.activity(8);
  $('#activityList').replaceChildren(...(acts.length ? acts.map((x) => h('li', {}, h('span', {}, x.text), h('small', {}, ago(x.t))))
    : [h('li', { class: 'empty' }, 'Nothing yet. Turn on background mode or pick a persona.')]));
}

// ---------- roster ----------
async function loadRoster() { const r = await api.persona.list(); personas = r.personas; renderRoster(); }
function renderRoster() {
  const box = $('#roster');
  if (!box || !personas.length) return;
  const a = state.activity;
  $('#noneOn').style.display = personas.some((p) => p.enabled) ? 'none' : '';
  box.replaceChildren(...personas.map((p) => {
    const running = a && a.personaId === p.id;
    const cls = ['pt', `r${Math.min(p.runs, 3)}`, running ? 'running' : ''].join(' ');
    return h('button', { class: `${cls}${p.enabled ? '' : ' off'}`, disabled: !!a && !running, onclick: () => openModal(p.id), title: p.enabled ? '' : 'Switched off: background mode and the Scatter skip it' },
      h('div', { class: 'gl', html: glyph(p.icon) }), h('span', {}, running ? 'Stop' : p.name),
      h('small', { class: 'muted' }, !p.enabled ? 'off' : p.runs ? plural(p.runs, 'run') : 'not run yet'),
      p.sensitive ? h('span', { class: 'pill amber sens' }, 'sensitive') : null,
      p.needsUrl ? h('span', { class: 'warn' }, 'needs a site') : null);
  }));
}

// ---------- persona modal ----------
async function openModal(id) {
  const a = state.activity;
  if (a && a.personaId === id) { await stop(); return; }
  modalPersona = id;
  const info = await api.persona.health(id);
  const p = personas.find((x) => x.id === id);
  const m = $('#modal');
  const runStatus = h('div', { class: 'status' });
  const runBtn = h('button', { class: 'accent', onclick: async () => {
    runBtn.disabled = true;
    const r = await api.persona.run(id);
    if (r && r.ok) { closeModal(); setStatus($('#personaStatus'), `Running ${p.name}...`); } else { runBtn.disabled = false; setStatus(runStatus, (r && r.error) || 'Could not start.', 'err'); }
  } }, `Run ${p.name}`);
  if (state.activity || !p.enabled) runBtn.disabled = true;
  const onBox = h('input', { type: 'checkbox', checked: p.enabled, onchange: async () => {
    if (onBox.checked && !confirmSensitive(p)) { onBox.checked = false; return; }
    const r = await api.persona.setEnabled(id, onBox.checked);
    if (r && r.ok) { await loadRoster(); openModal(id); }
  } });
  const enableRow = h('label', { class: 'check', style: 'margin-top:10px' }, onBox, h('span', {}, h('b', {}, p.enabled ? 'Switched on' : 'Switched off'),
    h('small', {}, p.sensitive
      ? 'Sensitive: this persona browses health, family or money topics that ad profiles treat as special categories. It is never on unless you switch it on.'
      : `When off, background mode and the Scatter never pick it and it cannot be run.${p.defaultOn ? ' On by default.' : ''}`)));
  const urlIn = h('input', { type: 'url', placeholder: 'https://a-site-in-this-niche.example/' });
  const addStatus = h('div', { class: 'status' });
  const addBtn = h('button', { onclick: async () => {
    const r = await api.persona.addUrl(id, urlIn.value);
    if (r && r.ok) { setStatus(addStatus, 'Added!', 'ok'); urlIn.value = ''; setTimeout(() => openModal(id), 1200); loadRoster(); } else setStatus(addStatus, (r && r.error) || 'Could not add.', 'err');
  } }, 'Add site');
  const w = info.weight;
  m.replaceChildren(
    h('button', { class: 'x', onclick: closeModal, title: 'Close' }, '×'),
    h('div', { class: 'row' }, h('div', { class: 'pt r0', style: 'min-height:0;padding:0;background:none;box-shadow:none' }, h('div', { class: 'gl', html: glyph(p.icon) })),
      h('div', {}, h('h2', { style: 'margin:0' }, p.name, p.sensitive ? h('span', { class: 'pill amber', style: 'margin-left:8px;vertical-align:middle' }, 'sensitive') : null), h('small', {}, p.blurb))),
    enableRow,
    h('p', { style: 'margin-top:12px' }, `Opens ${p.name}'s own browser profile (separate from yours) and reads 5 to 8 of its ${p.siteCount} sites, following a couple of links on each. Uses one of today's ${state.manual.maxSessionsPerDay} sessions.`),
    h('div', { class: 'row' }, runBtn, runStatus),
    h('div', { class: 'row', style: 'margin-top:12px;font-size:12px;color:var(--mute)' },
      h('span', {}, plural(p.runs, 'run')), h('span', {}, `${fmt(p.pages)} pages`), h('span', {}, `${fmt(p.trackers)} tracker hits`),
      h('span', { title: w.overlapDomains.length ? `Its sites load trackers that only showed up for an aged profile in scans: ${w.overlapDomains.join(', ')}` : 'Weight 1 = normal' }, `weight ${w.weight}`)),
    h('hr'),
    p.needsUrl ? h('div', { class: 'tip', style: 'margin-bottom:10px' }, `${p.name} lost ${info.removedSinceAdd} sites to dead links or bot checks. Give it a new one in the same niche:`) : null,
    h('div', { class: 'row' }, h('div', { class: 'grow' }, urlIn), addBtn), addStatus,
    h('details', {}, h('summary', {}, `Sites (${info.live.length} active${info.removed.length ? `, ${info.removed.length} removed` : ''})`),
      h('ul', { class: 'sites' }, ...info.live.map((u) => h('li', {}, h('span', { title: u.url }, u.url.replace(/^https?:\/\/(www\.)?/, '')),
        u.failures ? h('span', { class: 'pill red' }, `${u.failures}/3 strikes`) : u.added ? h('span', { class: 'pill mint' }, 'found') : h('span', { class: 'pill' }, 'ok')))),
      info.removed.length ? h('div', {}, h('small', {}, 'Removed after 3 failures in a row:'),
        h('ul', { class: 'sites' }, ...info.removed.map((u) => {
          const why = (info.removedLog.slice().reverse().find((e) => e.url === u) || {}).reason;
          return h('li', {}, h('span', { title: u }, u.replace(/^https?:\/\/(www\.)?/, '')), h('small', { title: why || '' }, why ? why.slice(0, 28) : ''));
        }))) : null));
  $('#backdrop').classList.add('open');
}
function closeModal() { $('#backdrop').classList.remove('open'); modalPersona = null; }

// ---------- scatter ----------
async function renderScatter() {
  const s = await api.scatter.status();
  const card = $('#scatterCard');
  const btn = $('#scatterBtn');
  const a = state.activity;
  card.classList.toggle('running', !!a && a.kind === 'scatter');
  if (a && a.kind === 'scatter') { btn.textContent = a.stopping ? 'Stopping...' : 'Stop'; btn.disabled = a.stopping; } else {
    btn.textContent = 'Scatter';
    btn.disabled = !s.personasOn || s.remaining <= 0 || !!a;
  }
  btn.title = s.personasOn ? '' : 'Turn on at least one persona first';
  setStatus($('#scatterStatus'), s.personasOn ? `${s.sessionsToday}/${s.maxSessionsPerDay} daily sessions used` : 'Every persona is switched off');
}
async function scatterClick() {
  if (state.activity && state.activity.kind === 'scatter') { await stop(); return; }
  if (!confirm('The Scatter opens real browser windows and runs every persona\'s sites shuffled together, with 10-30 seconds between pages. It can take an hour or more, and you can stop it at any time. Start?')) return;
  const r = await api.scatter.run();
  if (!r.ok) setStatus($('#scatterResult'), r.error, 'err');
}

// ---------- actions ----------
async function toggleBackground() {
  await api.settings.set({ background: { enabled: !state.background.enabled } });
}
async function stop() { await api.app.stop(); }
async function copyReport() {
  const r = await api.scan.copyReport();
  const b = $('#copyBtn');
  if (r.ok) { b.textContent = 'Copied!'; setTimeout(() => { b.textContent = 'Copy report to clipboard'; }, 2000); } else setStatus($('#resultLine'), r.error, 'err');
}

function describeDone(d) {
  const r = d.result || {};
  if (r.error) return [`${d.label}: ${r.error}`, 'err'];
  if (d.kind === 'scan') return [`${r.cancelled ? 'Stopped early.' : 'Done.'} ${plural(r.productsDone, 'site')} scanned${r.flagged && r.flagged.length ? `, caught ${[...new Set(r.flagged)].join(', ')}` : ''}.${r.outPath ? ' Report saved in the reports folder.' : ''}`, 'ok'];
  if (d.kind === 'scatter') return [`${r.cancelled ? 'Stopped after' : 'Visited'} ${r.pagesVisited} of ${r.totalPages} shuffled pages across ${r.personasTouched.length} of ${r.totalPersonas} personas (${r.personasTouched.join(', ')}).${r.capReached ? ' Daily cap reached.' : ''}`, 'ok'];
  return [`${d.persona}: ${r.cancelled ? 'stopped after' : 'visited'} ${r.pagesVisited} of ${r.totalPages} site(s), ${r.pagesLoaded} page(s).`, 'ok'];
}

(async () => {
  state = await renderTop();
  build();
  await renderFooter();
  renderState();
  loadRoster();
  renderToday();
  if (state.lastResult) {
    const [t, k] = describeDone(state.lastResult);
    setStatus(state.lastResult.kind === 'scan' ? $('#resultLine') : state.lastResult.kind === 'scatter' ? $('#scatterResult') : $('#personaStatus'), t, k);
    if (state.lastResult.kind === 'scan' && state.lastResult.result && state.lastResult.result.outPath) $('#copyBtn').style.display = '';
  }
  api.app.onState(async (s) => {
    state = { ...state, ...s };
    renderState();
    await renderTop({ state });
  });
  api.app.onLog((l) => { addLog(l); });
  api.app.onProgress((p) => {
    if (state.activity) { state.activity.progress = p; renderState(); }
    if (p.kind !== 'scan') { loadRoster(); renderToday(); }
  });
  api.app.onDone(async (d) => {
    const [t, k] = describeDone(d);
    const target = d.kind === 'scan' ? $('#resultLine') : d.kind === 'scatter' ? $('#scatterResult') : $('#personaStatus');
    setStatus(target, t, k);
    if (d.kind === 'scan' && d.result && d.result.outPath) $('#copyBtn').style.display = '';
    await loadRoster();
    renderToday();
  });
  setInterval(renderToday, 30000);
})();
