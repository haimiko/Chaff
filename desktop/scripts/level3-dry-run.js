'use strict';
// Validation level 3 dry run: one seed visit set and one probe cycle (control + one noise
// profile), in a throwaway data folder, headless. Checks that the probe pages load, ads are read
// (looked at only, never clicked, click URLs never fetched) and a report is written.
//   node scripts/level3-dry-run.js [persona-id] [--keep]
const fs = require('fs');
const os = require('os');
const path = require('path');

const argv = process.argv.slice(2);
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'chaff-l3dry-'));
process.env.CHAFF_DATA_DIR = DATA;

const settings = require('../src/core/settings');
const roster = require('../src/engine/roster');
const probe = require('../src/validation/probe');
const { dataDir } = require('../src/core/paths');

(async () => {
  const id = argv.find((a) => !a.startsWith('--') && roster.get(a)) || 'beekeeper';
  const s = settings.set({ showBrowser: false, validation: { probeEnabled: true } });
  const t0 = Date.now();
  const res = await probe.runCycle('cycle', { settings: s, log: (l) => console.log(l), personas: [roster.get(id)] });
  const st = JSON.parse(fs.readFileSync(path.join(DATA, 'validation', 'level3-state.json'), 'utf8'));
  const cycle = st.cycles[st.cycles.length - 1];
  const seeds = st.seeds;
  console.log(`\nduration: ${Math.round((Date.now() - t0) / 1000)}s`);
  console.log('result:', JSON.stringify(res));
  console.log('seed visits:', JSON.stringify(seeds.map((x) => ({ persona: x.persona, viewed: x.viewed, failed: x.failed.length }))));
  const perProfile = cycle ? Object.fromEntries(Object.entries(cycle.profiles).map(([k, v]) => [k, { pages: v.pages, adFrames: v.adFrames, ads: v.ads.length, domains: [...new Set(v.ads.map((a) => a.domain).filter(Boolean))].slice(0, 12) }])) : {};
  console.log('probe:', JSON.stringify(perProfile, null, 1));
  const reports = fs.readdirSync(dataDir('validation')).filter((f) => /^level3-windows-.*\.json$/.test(f));
  console.log('report files:', reports.join(', ') || '(none)');
  const sum = probe.summarize(st);
  console.log('summary:', JSON.stringify({ verdict: sum.verdict, cycles: sum.cycles, days: sum.days, personas: sum.personas.map((p) => ({ id: p.id, noiseAds: p.noiseAds, noiseMatching: p.noiseMatching, controlAds: p.controlAds, controlMatching: p.controlMatching })) }));
  const pagesOk = cycle && Object.values(cycle.profiles).every((v) => v.pages > 0);
  const ok = res.ok && seeds.length > 0 && seeds.some((x) => x.viewed > 0) && pagesOk && reports.length === 1;
  if (!argv.includes('--keep')) fs.rmSync(DATA, { recursive: true, force: true, maxRetries: 5 });
  console.log(ok ? 'LEVEL 3 DRY RUN OK' : 'LEVEL 3 DRY RUN FAILED');
  process.exit(ok ? 0 : 1);
})().catch((e) => { console.error(e); process.exit(2); });
