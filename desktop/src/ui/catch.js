'use strict';
/* Catch price tricks: scan the user's own list of suspected shop pages. */
const api = window.chaff;
const main = $('#main');
main.classList.add('narrow');

(async () => {
  const st = await renderTop();
  const d = await api.scan.defaults();
  const ta = h('textarea', { placeholder: 'https://www.example-shop.com/product/123\nhttps://www.another-store.com/item/456' });
  const saveBox = h('input', { type: 'checkbox', checked: true });
  const sel = h('select', { disabled: !d.personas.length },
    ...d.personas.map((p) => h('option', { value: p.id, selected: d.current && d.current.id === p.id }, `${p.name} (${plural(p.runs, 'run')})`)));
  const status = h('div', { class: 'status' });
  const btn = h('button', { class: 'accent big', onclick: async () => {
    const urls = ta.value.split(/\r?\n/).map((u) => u.trim()).filter(Boolean);
    const bad = urls.filter((u) => { try { return !/^https?:$/.test(new URL(u).protocol); } catch { return true; } });
    if (!urls.length) { setStatus(status, 'Paste at least one address.', 'err'); return; }
    if (bad.length) { setStatus(status, `Not a web address: ${bad[0]}`, 'err'); return; }
    btn.disabled = true;
    setStatus(status, 'Checking...');
    const r = await api.scan.run({ mode: 'catch', customUrls: urls, save: saveBox.checked, personaId: sel.value });
    if (!r.ok) { setStatus(status, r.error, 'err'); btn.disabled = false; return; }
    location.href = 'index.html';
  } }, 'Scan now');
  if (st.activity) { btn.disabled = true; setStatus(status, `${st.activity.label} is running.`); }
  if (!d.personas.length) btn.disabled = true;
  main.append(backLink(), h('section', { class: 'card signal' },
    h('div', { class: 'tile', style: 'box-shadow:none;background:none;padding:0 0 10px' }, h('div', { class: 'ic', html: glyph('radar') }),
      h('div', {}, h('b', {}, 'Catch price tricks'), h('span', {}, 'Shops that price by who you seem to be.'))),
    h('p', {}, 'Some shops change what they show, sometimes the price itself, depending on who they think you are. Paste product pages you suspect, one per line. Each is read by a persona\'s aged profile and by an empty one; a site is flagged when the prices differ by a dollar or more, when it loads a known personalization or dynamic-pricing script, when it says its page varies by cookie, or when its listed and displayed prices disagree.'),
    h('p', {}, h('small', {}, 'Each newly caught site earns 250 points. No limit on the number of pages.')),
    d.personas.length ? h('div', { class: 'field' }, h('span', {}, 'Aged profile to use'), sel)
      : h('div', { class: 'tip' }, 'Run a persona first (home screen): the scan needs a profile that has browsed for a while.'),
    h('div', { class: 'field' }, h('span', {}, 'Your own URLs, one per line'), ta),
    h('label', { class: 'check' }, saveBox, h('span', {}, h('b', {}, 'Save results'))),
    h('div', { class: 'row', style: 'margin-top:8px' }, btn, status)));
  await renderFooter();
})();
