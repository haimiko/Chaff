'use strict';
/* Validation: is the noise reaching trackers and ads? Level 3 probe tally, level 4 instructions. */
const api = window.chaff;
const main = $('#main');
main.classList.add('narrow');

const VERDICT_CLASS = { pass: 'mint', fail: 'red', running: 'amber' };

function pct(x) { return x == null ? '-' : `${(x * 100).toFixed(1)}%`; }

async function level3Card(st) {
  const v = await api.validation.status();
  const sum = v.summary;
  const status = h('div', { class: 'status' });
  const runBtn = (what, label) => h('button', { disabled: !!st.activity, onclick: async () => {
    const r = await api.validation.runNow(what);
    if (r && r.ok) location.href = 'index.html'; else setStatus(status, (r && r.error) || 'Could not start.', 'err');
  } }, label);
  const card = h('section', { class: 'card signal' },
    h('div', { class: 'spread' }, h('div', {}, h('div', { class: 'kicker' }, 'Level 3'), h('h2', { style: 'margin-top:4px' }, 'Retargeting probe')),
      h('span', { class: `pill ${VERDICT_CLASS[sum.verdict] || ''}`, style: 'font-size:13px;padding:4px 12px' }, sum.active ? sum.verdict : 'not started')),
    h('p', {}, 'Two kinds of browser profile on this computer: noise (the personas\' own profiles) and control (a fresh profile that never browses as anyone). Once a day the study\'s personas look at a few shop pages on retailers that follow visitors with ads. Twice a day every profile loads the same news and recipe pages and Chaff notes which ads appear and who they are for. Ads are never clicked and their links are never opened.'),
    h('p', {}, h('small', {}, `The study passes when, after at least ${sum.minDays || 3} days, ads matching a persona's interests (or its retailers) appear significantly more often for that persona than for the control profile (one-sided two-proportion test, p < ${sum.alpha || 0.05}). After ${sum.maxDays || 7} days without that it fails, or is inconclusive if too few ads were seen.`)),
    h('div', { class: 'row' }, h('span', { class: `pill ${v.enabled ? 'mint' : ''}` }, v.enabled ? 'Probe on: twice a day' : 'Probe off'), h('a', { href: 'settings.html' }, 'Change in Settings')));
  if (sum.active) {
    card.append(h('p', {}, `Started ${when(sum.startedAt)}. Day ${sum.days} · ${plural(sum.cycles, 'probe cycle')} · ${plural(sum.seedVisits, 'seeding run')} · ${plural(sum.controlAds, 'ad')} seen by the control profile.`),
      h('table', {}, h('thead', {}, h('tr', {}, h('th', {}, 'Persona'), h('th', {}, 'Noise: on-topic ads'), h('th', {}, 'Control: on-topic ads'), h('th', {}, 'Retailer ads'), h('th', {}, 'p-value'))),
        h('tbody', {}, ...sum.personas.map((p) => h('tr', {},
          h('td', {}, h('b', {}, p.id), h('br'), h('small', {}, p.interests.join(', '))),
          h('td', {}, `${p.noiseMatching}/${p.noiseAds} (${pct(p.test && p.test.p1)})`),
          h('td', {}, `${p.controlMatching}/${p.controlAds} (${pct(p.test && p.test.p2)})`),
          h('td', {}, `${p.seededHits} vs ${p.controlSeededHits}`),
          h('td', {}, p.test ? String(p.test.pValue) : '-', p.significant ? h('span', { class: 'pill mint', style: 'margin-left:6px' }, 'significant') : null))))));
    if (v.recentCycles.length) {
      card.append(h('details', {}, h('summary', {}, 'Recent probe cycles'), h('ul', { class: 'list' }, ...v.recentCycles.slice().reverse().map((c) => h('li', {},
        h('span', {}, when(c.at)), h('small', {}, Object.entries(c.profiles).map(([k, x]) => `${k}: ${x.ads} ads on ${x.pages} pages`).join(' · ')))))));
    }
  }
  card.append(h('div', { class: 'row', style: 'margin-top:12px' }, runBtn('cycle', 'Run a cycle now'), runBtn('probe', 'Probe only'),
    sum.active ? h('button', { class: 'danger', onclick: async () => { const r = await api.validation.reset(); if (r.ok) location.reload(); } }, 'Start over') : null, status),
  h('p', {}, h('small', {}, 'Reports are written to the validation folder inside the data folder (level3-windows-<start>-<end>.json). They hold ad counts by advertiser interest, never cookies or addresses.')));
  return card;
}

async function level4Card() {
  const v = await api.validation.status();
  const lists = await api.validation.probeList();
  const interests = [...new Set(Object.values(lists.personaInterests).flat())].sort().concat(['other']);
  const tally = v.tally || { baseline: {}, noise: {} };
  const status = h('div', { class: 'status' });
  const inputs = { baseline: {}, noise: {} };
  const row = (k) => h('tr', {}, h('td', {}, k), ...['baseline', 'noise'].map((week) => {
    const i = h('input', { type: 'number', min: '0', step: '1', value: String(tally[week][k] || 0), style: 'width:80px' });
    inputs[week][k] = i;
    return h('td', {}, i);
  }));
  const save = h('button', { onclick: async () => {
    const t = { baseline: {}, noise: {} };
    for (const week of ['baseline', 'noise']) for (const [k, i] of Object.entries(inputs[week])) if (Number(i.value)) t[week][k] = Number(i.value);
    await api.validation.setTally(t);
    setStatus(status, 'Saved.', 'ok');
  } }, 'Save tally');
  return h('section', { class: 'card', style: 'margin-top:20px' },
    h('div', { class: 'kicker' }, 'Level 4 · by hand, optional'), h('h2', { style: 'margin-top:4px' }, 'Does the noise reach your own browser?'),
    h('p', {}, 'Chaff browses in its own profiles, and most trackers recognise people by cookies and device, so the noise reaches your own browser only where trackers link visitors by their shared internet address or household. You can check that yourself. Chaff never looks at your browser: you do the looking and the counting.'),
    h('ol', {},
      h('li', {}, 'Week 1 (baseline): turn background mode off. Once a day, in your own browser, open each probe page below and note what each ad is for. Count the ads per interest in the "Baseline week" column.'),
      h('li', {}, 'Week 2 (noise): turn background mode on and let personas run. Do the same daily sampling and count into the "Noise week" column.'),
      h('li', {}, 'Compare: interests that belong to your personas (not to you) should grow in week 2 if the noise reaches your browser.')),
    h('h3', {}, 'Probe pages'),
    h('ul', { class: 'sites' }, ...lists.probePages.map((p) => h('li', {}, h('a', { href: p.url, target: '_blank', rel: 'noopener' }, p.url.replace(/^https?:\/\/(www\.)?/, '')), h('small', {}, p.kind)))),
    h('h3', { style: 'margin-top:14px' }, 'Tally sheet'),
    h('table', {}, h('thead', {}, h('tr', {}, h('th', {}, 'Ads for'), h('th', {}, 'Baseline week'), h('th', {}, 'Noise week'))), h('tbody', {}, ...interests.map(row))),
    h('div', { class: 'row', style: 'margin-top:10px' }, save, status));
}

function devCard() {
  return h('section', { class: 'card', style: 'margin-top:20px' },
    h('div', { class: 'kicker' }, 'Levels 1 and 2 · for developers'), h('h2', { style: 'margin-top:4px' }, 'Engine checks'),
    h('p', {}, 'Level 1 runs with every build: a local test site with made-up tracker addresses checks that every tracker request is counted exactly, by two independent counters, and that the link-safety, site-health and credit rules hold. Level 2 runs before a release: three real persona sessions with a separate network capture, checking that the counts agree, that tracker IDs stick between runs and that ad networks sync IDs for the noise profile. Both are run from the source code (npm test, npm run validate:live). Level 2 needs Edge or Chrome (it reads their own network log); Level 1 also runs against Firefox when it is installed.'));
}

(async () => {
  const st = await renderTop();
  const sum = await window.chaff.stats.summary();
  main.append(backLink(), reachCard(sum.reach, 'margin-bottom:20px'), await level3Card(st), await level4Card(), devCard());
  await renderFooter();
})();
