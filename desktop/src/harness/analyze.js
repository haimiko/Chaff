'use strict';
// Reads saved scan reports: price trends between a persona's aged profile and a fresh profile, and
// which trackers only ever show up for the aged profile (those feed persona weighting).
const fs = require('fs');
const path = require('path');
const { dataDir } = require('../core/paths');
const { writeJson } = require('../core/store');
const { categoryInfo } = require('../engine/trackers');
const { parsePrice } = require('./extract');

function loadRuns() {
  const dir = dataDir('reports');
  const runs = [];
  for (const f of fs.readdirSync(dir)) {
    if (!f.endsWith('.json')) continue;
    const p = path.join(dir, f);
    try {
      const j = JSON.parse(fs.readFileSync(p, 'utf8'));
      if (j && j.timestamp && Array.isArray(j.products)) runs.push({ ...j, outPath: p });
    } catch { /* skip unreadable */ }
  }
  return runs.sort((a, b) => a.timestamp.localeCompare(b.timestamp));
}

function range(side) {
  if (!side || side.error) return null;
  const n = (side.pricesFound || []).map(parsePrice).filter((x) => x != null);
  return n.length ? { min: Math.min(...n), max: Math.max(...n) } : null;
}

function trend(series) {
  const vals = series.filter((v) => v != null);
  if (vals.length < 2) return 'not enough data';
  const d = vals[vals.length - 1] - vals[0];
  if (Math.abs(d) < 0.01) return 'steady';
  return d > 0 ? 'up' : 'down';
}

function persistence(gaps) {
  const vals = gaps.filter((g) => g != null);
  if (vals.length < 2) return { persistent: false, readings: vals.length, significant: 0 };
  const sig = vals.filter((g) => Math.abs(g) >= 1);
  const agedHigher = sig.filter((g) => g > 0).length;
  const freshHigher = sig.length - agedHigher;
  const majority = Math.max(agedHigher, freshHigher);
  return {
    persistent: sig.length >= 2 && majority / vals.length >= 0.6,
    readings: vals.length, significant: sig.length, direction: agedHigher >= freshHigher ? 'aged-higher' : 'fresh-higher', majority,
  };
}

function priceTrends() {
  const runs = loadRuns();
  const byLabel = new Map();
  for (const run of runs) {
    for (const p of run.products) {
      const r = range(p.aged || p.real); // reports from early builds used "real"
      const f = range(p.fresh);
      const rd = {
        timestamp: run.timestamp, outPath: run.outPath, url: p.url,
        agedCheapest: r ? r.min : null, freshCheapest: f ? f.min : null, agedPriciest: r ? r.max : null, freshPriciest: f ? f.max : null,
      };
      rd.gap = r && f ? +(r.min - f.min).toFixed(2) : null;
      rd.highestGap = r && f ? +(r.max - f.max).toFixed(2) : null;
      if (!byLabel.has(p.label)) byLabel.set(p.label, []);
      byLabel.get(p.label).push(rd);
    }
  }
  const products = [];
  for (const [label, readings] of byLabel) {
    const latest = readings[readings.length - 1];
    const pers = persistence(readings.map((x) => x.gap));
    const persHigh = persistence(readings.map((x) => x.highestGap));
    products.push({
      label, runCount: readings.length, latest, url: latest.url,
      trends: { aged: trend(readings.map((x) => x.agedCheapest)), fresh: trend(readings.map((x) => x.freshCheapest)), gap: trend(readings.map((x) => x.gap)) },
      persistence: pers.persistent ? pers : persHigh.persistent ? persHigh : pers,
    });
  }
  const highlights = products.filter((p) => (p.latest.gap != null && Math.abs(p.latest.gap) >= 1) || (p.latest.highestGap != null && Math.abs(p.latest.highestGap) >= 1))
    .sort((a, b) => (b.persistence.persistent - a.persistence.persistent)
      || (Math.max(Math.abs(b.latest.gap || 0), Math.abs(b.latest.highestGap || 0)) - Math.max(Math.abs(a.latest.gap || 0), Math.abs(a.latest.highestGap || 0))));
  return {
    runCount: runs.length, generatedAt: new Date().toISOString(), products, highlights,
    runs: runs.slice().reverse().map((r) => ({ timestamp: r.timestamp, outPath: r.outPath, productCount: r.products.length, mode: r.mode || 'baseline' })),
  };
}

function trackerAnalysis() {
  const runs = loadRuns();
  const counts = new Map(); // domain -> {company, category, aged, fresh}
  const perRunAvg = [];
  for (const run of runs) {
    let pages = 0; let total = 0;
    for (const p of run.products) {
      for (const [side, key] of [[p.aged || p.real, 'aged'], [p.fresh, 'fresh']]) {
        if (!side || !Array.isArray(side.trackers)) continue;
        if (key === 'aged') { pages++; total += side.trackers.length; }
        for (const t of side.trackers) {
          const c = counts.get(t.domain) || { domain: t.domain, company: t.company, category: t.category, aged: 0, fresh: 0 };
          c[key]++;
          counts.set(t.domain, c);
        }
      }
    }
    if (pages) perRunAvg.push(total / pages);
  }
  const agedOnly = [...counts.values()].filter((c) => c.aged > 0 && c.fresh === 0).sort((a, b) => b.aged - a.aged)
    .map((c) => ({ ...c, categoryLabel: categoryInfo(c.category).label, categoryDescription: categoryInfo(c.category).description }));
  writeJson('scans/priority-trackers.json', { generatedAt: new Date().toISOString(), domains: agedOnly.map((c) => c.domain) });
  const cats = new Map();
  for (const c of counts.values()) {
    const k = cats.get(c.category) || { category: c.category, label: categoryInfo(c.category).label, description: categoryInfo(c.category).description, aged: 0, fresh: 0 };
    k.aged += c.aged; k.fresh += c.fresh;
    cats.set(c.category, k);
  }
  const latest = perRunAvg.length ? perRunAvg[perRunAvg.length - 1] : null;
  return {
    runCount: runs.length, generatedAt: new Date().toISOString(), uniqueTrackerCount: counts.size, agedOnlyTrackers: agedOnly,
    categoryBreakdown: [...cats.values()].sort((a, b) => (b.aged + b.fresh) - (a.aged + a.fresh)),
    latestAvgTrackersPerPage: latest == null ? null : +latest.toFixed(1), avgTrackersPerPageTrend: trend(perRunAvg),
  };
}

module.exports = { priceTrends, trackerAnalysis, loadRuns };
