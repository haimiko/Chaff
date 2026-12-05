'use strict';
/* Analysis: persona activity stats, price trends across saved scans, tracker analysis. */
const api = window.chaff;
const main = $('#main');
const ARROW = { up: '↑', down: '↓', steady: '→', 'not enough data': '…' };
const money = (n) => (n == null ? '-' : `$${Number(n).toFixed(2)}`);
const signed = (n) => (n == null ? '-' : `${n > 0 ? '+' : n < 0 ? '-' : ''}$${Math.abs(n).toFixed(2)}`);

function prettyLabel(label, url) {
  const m = /^product price \((.*)\)( → deeper \d+)?$/.exec(label);
  let host = '';
  try { host = new URL(url || (m && m[1]) || '').hostname.replace(/^www\./, ''); } catch { /* ignore */ }
  if (m && m[2]) return `${host} product page`;
  if (m) return host || label;
  return label;
}

async function personaCard() {
  const s = await api.stats.summary();
  const p = s.persona;
  const list = await api.persona.list();
  const rows = list.personas.filter((x) => x.runs || x.pages).sort((a, b) => b.pages - a.pages);
  const acts = await api.stats.activity(30);
  return h('section', { class: 'card' },
    h('h2', {}, 'Persona activity'),
    h('div', { class: 'strip', style: 'margin:10px 0 14px' },
      h('div', { class: 'stat' }, h('b', {}, fmt(p.pagesVisitedAllTime)), h('span', {}, `pages all time (${fmt(p.today.pages)} today)`)),
      h('div', { class: 'stat' }, h('b', {}, fmt(p.sessionsAllTime)), h('span', {}, `sessions (${fmt(p.today.sessions)} today)`)),
      h('div', { class: 'stat' }, h('b', {}, fmt(p.trackersFedAllTime)), h('span', {}, `tracker hits fed (${fmt(p.today.trackers)} today)`)),
      h('div', { class: 'stat' }, h('b', {}, `${p.streak}`), h('span', {}, `day streak · ${p.activatedPersonas.length} of ${list.personas.length} personas used`))),
    rows.length ? h('table', {}, h('thead', {}, h('tr', {}, h('th', {}, 'Persona'), h('th', {}, 'Runs'), h('th', {}, 'Pages'), h('th', {}, 'Tracker hits'), h('th', {}, 'Sites'))),
      h('tbody', {}, ...rows.map((r) => h('tr', {}, h('td', {}, r.name), h('td', {}, fmt(r.runs)), h('td', {}, fmt(r.pages)), h('td', {}, fmt(r.trackers)),
        h('td', {}, `${r.siteCount}${r.removed ? ` (${r.removed} removed)` : ''}`)))))
      : h('p', { class: 'empty' }, 'No persona has run yet.'),
    p.topTrackers.length ? h('div', { style: 'margin-top:14px' }, h('h3', {}, 'Trackers your personas fed most'),
      h('div', { class: 'row', style: 'gap:6px' }, ...p.topTrackers.map((t) => h('span', { class: 'pill' }, `${t.domain} × ${fmt(t.count)}`)))) : null,
    h('details', { style: 'margin-top:12px' }, h('summary', {}, 'Activity log'),
      h('ul', { class: 'list' }, ...(acts.length ? acts.map((a) => h('li', {}, h('span', {}, a.text), h('small', {}, when(a.t)))) : [h('li', { class: 'empty' }, 'Nothing yet.')]))));
}

function priceCard() {
  const status = h('div', { class: 'status' });
  const out = h('div');
  const btn = h('button', { class: 'accent', onclick: async () => {
    btn.disabled = true;
    const r = await api.analyze.prices();
    btn.disabled = false;
    setStatus(status, `Looked at ${plural(r.runCount, 'saved scan')}, as of ${new Date(r.generatedAt).toLocaleTimeString()}.`);
    if (!r.runCount) { out.replaceChildren(h('p', { class: 'empty' }, 'No saved scans yet. Run a baseline scan with "Save results" on.')); return; }
    const openBtn = (p) => h('button', { class: 'link', onclick: () => api.analyze.openReport(p) }, 'Open report');
    const badge = (p) => (p.runCount < 2 ? h('span', { class: 'pill dashed' }, 'First time seeing this')
      : p.persistence.persistent ? h('span', { class: 'pill mint' }, `Persistent · ${p.persistence.majority}/${p.persistence.readings} scans`)
        : h('span', { class: 'pill' }, `Seen in ${p.runCount} scans, not a pattern yet`));
    const gapRow = (label, g) => (g == null || Math.abs(g) < 1 ? null : h('div', { class: 'rowline' }, h('span', {}, label),
      g > 0 ? h('span', { class: 'up' }, `+$${g.toFixed(2)} for the aged profile`) : h('span', { class: 'down' }, `-$${Math.abs(g).toFixed(2)} for the aged profile`)));
    out.replaceChildren(
      h('h3', { style: 'margin-top:14px' }, 'Highlights'),
      h('p', {}, h('small', {}, 'Pages where the aged profile and the empty one saw prices at least $1 apart in the latest scan. Patterns that repeat across scans come first.')),
      r.highlights.length ? h('div', { class: 'cards' }, ...r.highlights.map((p) => h('div', { class: 'mini' },
        h('h4', {}, prettyLabel(p.label, p.url)), gapRow('Cheapest option', p.latest.gap), gapRow('Priciest option', p.latest.highestGap),
        h('div', { class: 'spread', style: 'margin-top:8px' }, badge(p), openBtn(p.latest.outPath)))))
        : h('p', { class: 'empty' }, 'No differences of $1 or more in the latest scan.'),
      h('h3', { style: 'margin-top:16px' }, 'Your scans'),
      h('ul', { class: 'list' }, ...r.runs.map((x) => h('li', {}, h('span', {}, `${when(x.timestamp)} · ${x.mode === 'catch' ? 'catch' : 'baseline'} · ${plural(x.productCount, 'page')}`), openBtn(x.outPath)))),
      h('details', {}, h('summary', {}, `Show all ${plural(r.products.length, 'page')}`),
        h('table', {}, h('thead', {}, h('tr', {}, h('th', {}, 'Page'), h('th', {}, 'Scans'), h('th', {}, 'Aged profile'), h('th', {}, 'Empty profile'), h('th', {}, 'Gap'))),
          h('tbody', {}, ...r.products.map((p) => h('tr', {},
            h('td', { title: p.url }, prettyLabel(p.label, p.url)), h('td', {}, p.runCount),
            h('td', {}, p.latest.agedCheapest == null ? 'no price found' : `${money(p.latest.agedCheapest)} ${ARROW[p.trends.aged]}`),
            h('td', {}, p.latest.freshCheapest == null ? 'no price found' : `${money(p.latest.freshCheapest)} ${ARROW[p.trends.fresh]}`),
            h('td', {}, `${signed(p.latest.gap)} ${ARROW[p.trends.gap]}`)))))),
      h('button', { class: 'link', style: 'margin-top:10px', onclick: () => api.analyze.openReportsFolder() }, 'Open the reports folder'));
  } }, 'Analyze saved scans');
  return h('section', { class: 'card', style: 'margin-top:20px' }, h('h2', {}, 'Price trends'),
    h('p', {}, 'Compares every saved scan: for each page, the cheapest and priciest price the aged profile saw against the empty profile, and whether the gap repeats.'),
    h('div', { class: 'row' }, btn, status), out);
}

function trackerCard() {
  const status = h('div', { class: 'status' });
  const out = h('div');
  const btn = h('button', { class: 'accent', onclick: async () => {
    btn.disabled = true;
    const r = await api.analyze.trackers();
    btn.disabled = false;
    setStatus(status, `Updated ${new Date(r.generatedAt).toLocaleTimeString()}.`);
    if (!r.runCount) { out.replaceChildren(h('p', { class: 'empty' }, 'No saved scans yet. Tracker lists are saved with every scan report.')); return; }
    const boosted = r.personaWeights.filter((w) => w.weight > 1);
    const base = r.personaWeights.filter((w) => w.weight <= 1);
    out.replaceChildren(
      h('p', {}, `${plural(r.uniqueTrackerCount, 'distinct tracker')} seen across ${plural(r.runCount, 'scan')}. Average trackers per page on the aged profile: ${r.latestAvgTrackersPerPage == null ? '-' : r.latestAvgTrackersPerPage} (${r.avgTrackersPerPageTrend}).`),
      h('h3', {}, 'Trackers that only showed up for an aged profile'),
      r.agedOnlyTrackers.length ? h('div', { class: 'cards' }, ...r.agedOnlyTrackers.map((t) => h('div', { class: 'mini' },
        h('h4', {}, t.company), h('div', { class: 'mono' }, t.domain), h('div', { class: 'rowline', style: 'margin:6px 0' }, h('span', {}, `Seen on the aged profile ${plural(t.aged, 'time')}`), h('span', { class: 'pill amber' }, t.categoryLabel)),
        h('small', {}, t.categoryDescription))))
        : h('p', { class: 'empty' }, 'None: every tracker that followed the aged profile also followed the empty one.'),
      h('h3', { style: 'margin-top:16px' }, 'Which personas this favours right now'),
      h('p', {}, h('small', {}, 'Personas whose sites load the trackers that only follow aged profiles get picked more often (weight 1 is normal, up to 6), so the noise lands where the watching is.')),
      boosted.length ? h('ul', { class: 'list' }, ...boosted.map((w) => h('li', {}, h('span', {}, h('b', {}, w.name), h('br'), h('small', {}, `Overlaps: ${w.overlapDomains.join(', ')}`)), h('span', { class: 'pill amber' }, `Weight ${w.weight}`))))
        : h('p', { class: 'empty' }, 'No persona is favoured yet: they need to run and the scans need to find trackers unique to aged profiles.'),
      base.length ? h('details', {}, h('summary', {}, `Show ${base.length} more at normal weight`), h('p', {}, base.map((w) => w.name).join(', '))) : null,
      h('details', {}, h('summary', {}, `Show all ${plural(r.categoryBreakdown.length, 'category', 'categories')}`),
        h('ul', { class: 'list' }, ...r.categoryBreakdown.map((c) => h('li', {}, h('span', {}, h('b', {}, c.label), h('br'), h('small', {}, c.description)), h('span', { class: 'mono' }, `aged ${c.aged} · empty ${c.fresh}`))))));
  } }, 'Analyze trackers');
  return h('section', { class: 'card', style: 'margin-top:20px' }, h('h2', {}, 'Third-party trackers'),
    h('p', {}, 'Which tracking companies loaded on scanned pages, and which ones only appeared for an aged persona profile. Running this also updates which personas Chaff favours.'),
    h('div', { class: 'row' }, btn, status), out);
}

(async () => {
  await renderTop();
  main.append(backLink(), await personaCard(), priceCard(), trackerCard());
  await renderFooter();
})();
