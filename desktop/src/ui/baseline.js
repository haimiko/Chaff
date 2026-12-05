'use strict';
/* Baseline scan: built-in travel searches + everyday shops, aged persona profile vs fresh profile. */
const api = window.chaff;
const main = $('#main');
main.classList.add('narrow');

function personaPicker(d) {
  const sel = h('select', { disabled: !d.personas.length },
    ...d.personas.map((p) => h('option', { value: p.id, selected: d.current && d.current.id === p.id }, `${p.name} (${plural(p.runs, 'run')})`)));
  return sel;
}

(async () => {
  const st = await renderTop();
  const d = await api.scan.defaults();
  const saveBox = h('input', { type: 'checkbox', checked: true });
  const sel = personaPicker(d);
  const status = h('div', { class: 'status' });
  const btn = h('button', { class: 'accent big', onclick: async () => {
    btn.disabled = true;
    setStatus(status, 'Checking...');
    const r = await api.scan.run({ mode: 'baseline', save: saveBox.checked, personaId: sel.value });
    if (!r.ok) { setStatus(status, r.error, 'err'); btn.disabled = false; return; }
    location.href = 'index.html';
  } }, 'Scan now');
  if (st.activity) { btn.disabled = true; setStatus(status, `${st.activity.label} is running.`); }
  if (!d.personas.length) btn.disabled = true;
  main.append(backLink(), h('section', { class: 'card signal' },
    h('div', { class: 'tile', style: 'box-shadow:none;background:none;padding:0 0 10px' }, h('div', { class: 'ic', html: glyph('chart') }),
      h('div', {}, h('b', {}, 'Scan your baseline'), h('span', {}, 'What a browsing history gets shown, and who is watching, compared with a stranger.'))),
    h('p', {}, `Chaff opens ${d.builtInCount} shop and travel searches (shuffled, up to 20 page pairs per run) in two browsers side by side: the aged profile of one of your personas, with the cookies and history its sessions built up, and a brand-new empty one. It records the prices each sees, the trackers that load, and whether the site says its answer depends on cookies. Pages that show a bot check are noted and skipped. Your own browser is never used.`),
    d.personas.length ? h('div', { class: 'field' }, h('span', {}, 'Aged profile to use'), sel)
      : h('div', { class: 'tip' }, 'Run a persona first (home screen): the scan needs a profile that has browsed for a while.'),
    h('p', {}, h('small', {}, 'Each site scanned earns 10 points, each tracker sighting 2.')),
    h('label', { class: 'check' }, saveBox, h('span', {}, h('b', {}, 'Save results'), h('br'), h('small', {}, 'Writes a report (and screenshots of any page that gets flagged) to the reports folder, so Analysis can compare runs.'))),
    h('div', { class: 'row', style: 'margin-top:8px' }, btn, status)));
  await renderFooter();
})();
