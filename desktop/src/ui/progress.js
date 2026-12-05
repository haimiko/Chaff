'use strict';
/* Progress: streaks, rank ladder, points breakdown, caught sites. */
const api = window.chaff;
const main = $('#main');
main.classList.add('narrow');
const SIGNAL_TEXT = { pricing_tracker: null, cookie_varies: 'answer varies by cookie', price_gap: null, structured_rendered_mismatch: null };

function streakBadge(n, what) {
  return h('span', { class: `pill${n ? ' amber' : ''}`, style: 'font-size:13px;padding:4px 12px' }, n ? `${n} day ${what} streak` : `no ${what} streak yet`);
}

(async () => {
  const st = await renderTop();
  const s = await api.stats.summary();
  const sv = await api.stats.surveillance();
  const p = s.points;
  const r = s.rank;
  main.append(backLink());
  main.append(h('section', { class: 'card' }, h('h2', {}, 'Your activity'),
    h('div', { class: 'row' }, streakBadge(s.persona.streak, 'noise'), streakBadge(s.baseline.streak, 'scan')),
    h('p', { style: 'margin-top:12px' }, sv.count ? `${plural(sv.count, 'site')} caught pricing by profile: ${sv.flaggedDomains.join(', ')}` : 'No sites caught yet.')));
  main.append(reachCard(s.reach));
  main.append(h('section', { class: 'card', style: 'margin-top:20px' }, h('h2', {}, 'Your rank'),
    h('ul', { class: 'list ladder' }, ...r.ladder.map((rk, i) => {
      const reached = p.total >= rk.min;
      const current = i === r.index;
      return h('li', { class: current ? 'current' : '' }, h('span', {}, h('b', {}, reached ? rk.title : '???'), h('br'), h('small', {}, `${fmt(rk.min)} pts`)),
        current ? h('span', { class: 'pill amber' }, 'Current rank') : reached ? h('span', { class: 'pill mint' }, '✓ Reached') : h('span', { class: 'pill' }, `🔒 ${fmt(rk.min - p.total)} pts to go`));
    })),
    h('h3', { style: 'margin-top:16px' }, `${fmt(p.total)} points`),
    h('table', {}, h('tbody', {},
      h('tr', {}, h('td', {}, 'Sites scanned (10 each)'), h('td', {}, fmt(p.fromScans))),
      h('tr', {}, h('td', {}, 'Sites caught (250 each)'), h('td', {}, fmt(p.fromSurveillance))),
      h('tr', {}, h('td', {}, 'Tracker sightings in scans (2 each)'), h('td', {}, fmt(p.fromTrackers))),
      h('tr', {}, h('td', {}, 'Persona pages browsed (10 each)'), h('td', {}, fmt(p.fromPersonaPages)))))));

  const caught = h('section', { class: 'card', style: 'margin-top:20px' }, h('h2', {}, 'Sites caught pricing by profile'));
  if (!sv.count) caught.append(h('p', { class: 'empty' }, 'None yet. Run "Catch price tricks" on shops you suspect, or a baseline scan.'));
  else {
    caught.append(h('div', { class: 'cards' }, ...sv.flaggedDomains.map((d) => {
      const why = sv.reasons[d] || {};
      const tags = [];
      for (const t of why.trackers || []) tags.push(h('span', { class: 'pill amber' }, t));
      for (const sig of why.signals || []) if (SIGNAL_TEXT[sig]) tags.push(h('span', { class: 'pill' }, SIGNAL_TEXT[sig]));
      if (why.structuredPrice && why.renderedPrice) tags.push(h('span', { class: 'pill' }, `listed ${why.structuredPrice}, shown ${why.renderedPrice}`));
      return h('div', { class: 'mini' }, h('h4', {}, d),
        (why.agedPrice || why.realPrice) ? h('div', { class: 'rowline' }, h('span', {}, 'Aged profile'), h('b', {}, why.agedPrice || why.realPrice)) : null,
        why.freshPrice ? h('div', { class: 'rowline' }, h('span', {}, 'Empty profile'), h('b', {}, why.freshPrice)) : null,
        h('div', { class: 'row', style: 'gap:4px;margin-top:6px' }, ...tags));
    })));
  }
  main.append(caught);
  await renderFooter();
})();
