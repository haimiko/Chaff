'use strict';
// Headless smoke test: runs one real persona session against live sites, in a throwaway data
// folder (never %APPDATA%\Chaff), then prints what was recorded.
//   node scripts/smoke.js [persona-id] [--data <dir>] [--headed] [--scan [url ...]]
// --scan then compares that persona's aged profile with a fresh one (catch mode with the given URLs, else baseline).
const path = require('path');
const os = require('os');
const fs = require('fs');

const argv = process.argv.slice(2);
const flag = (n) => argv.includes(n);
const opt = (n) => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : null; };
const dataDir = opt('--data') || path.join(os.tmpdir(), 'chaff-smoke');
process.env.CHAFF_DATA_DIR = dataDir;
fs.mkdirSync(dataDir, { recursive: true });

const settings = require('../src/core/settings');
const stats = require('../src/core/stats');
const roster = require('../src/engine/roster');
const { runPersonaSession } = require('../src/engine/session');

(async () => {
  const s = settings.set({ showBrowser: flag('--headed'), discovery: true });
  const id = argv.find((a) => !a.startsWith('--') && roster.get(a));
  const persona = id ? roster.get(id) : roster.all()[Math.floor(Math.random() * roster.all().length)];
  console.log(`data folder: ${dataDir}`);
  console.log(`persona: ${persona.name} (${roster.liveUrls(persona.id).length} sites), headless=${!s.showBrowser}`);
  const t0 = Date.now();
  const res = await runPersonaSession(persona, { settings: s, log: (l) => console.log(l), onProgress: () => {} });
  console.log('\nresult:', JSON.stringify(res));
  const sum = stats.summary();
  console.log(`duration: ${Math.round((Date.now() - t0) / 1000)}s`);
  console.log(`pages all-time: ${sum.persona.pagesVisitedAllTime}, trackers fed: ${sum.persona.trackersFedAllTime}, sessions: ${sum.persona.sessionsAllTime}, streak: ${sum.persona.streak}`);
  console.log('top tracker domains:', sum.persona.topTrackers.slice(0, 8).map((t) => `${t.domain}×${t.count}`).join(', '));
  console.log('points:', JSON.stringify(sum.points));
  const h = roster.health(persona.id);
  console.log(`health: ${h.live.filter((u) => u.failures).length} sites with strikes, ${h.removed.length} removed, ${h.live.filter((u) => u.added).length} discovered`);
  if (flag('--scan')) {
    // Scan: the persona that just ran (its aged profile) against a fresh, empty profile.
    const { runScan } = require('../src/harness/capture');
    const urls = argv.filter((a) => /^https?:/.test(a));
    const r = await runScan({ mode: urls.length ? 'catch' : 'baseline', customUrls: urls, save: true, personaId: persona.id, log: (l) => console.log(l) });
    console.log('points after scan:', JSON.stringify(stats.points()));
    console.log('scan:', JSON.stringify(r));
  }
  const ok = res.ok && res.pagesVisited > 0;
  console.log(ok ? '\nSMOKE OK' : '\nSMOKE FAILED');
  process.exit(ok ? 0 : 1);
})().catch((e) => { console.error(e); process.exit(2); });
