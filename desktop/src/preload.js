'use strict';
// The only bridge between the pages and the main process.
const { contextBridge, ipcRenderer } = require('electron');

const call = (ch) => (...a) => ipcRenderer.invoke(ch, ...a);
const on = (ch) => (fn) => {
  const h = (_e, p) => fn(p);
  ipcRenderer.on(ch, h);
  return () => ipcRenderer.removeListener(ch, h);
};

contextBridge.exposeInMainWorld('chaff', {
  app: { state: call('app:state'), stop: call('app:stop'), onState: on('chaff:state'), onLog: on('chaff:log'), onProgress: on('chaff:progress'), onDone: on('chaff:done') },
  persona: { list: call('persona:list'), run: call('persona:run'), health: call('persona:health'), addUrl: call('persona:add-url'), setEnabled: call('persona:set-enabled') },
  scatter: { status: call('scatter:status'), run: call('scatter:run') },
  background: { runNow: call('background:run-now'), status: call('background:status') },
  scan: { defaults: call('scan:defaults'), precheck: call('scan:precheck'), run: call('scan:run'), copyReport: call('scan:copy-report') },
  analyze: { prices: call('analyze:prices'), trackers: call('analyze:trackers'), openReport: call('analyze:open-report'), openReportsFolder: call('analyze:open-reports-folder') },
  stats: { summary: call('stats:summary'), activity: call('stats:activity'), surveillance: call('stats:surveillance') },
  settings: { get: call('settings:get'), set: call('settings:set'), openDataFolder: call('settings:open-data-folder'), clearProfiles: call('settings:clear-profiles'), resetStats: call('settings:reset-stats') },
  updates: { status: call('updates:status'), check: call('updates:check'), download: call('updates:download') },
  validation: { status: call('validation:status'), probeList: call('validation:probe-list'), runNow: call('validation:run-now'), reset: call('validation:reset'), setTally: call('validation:set-tally') },
  linked: {
    status: call('linked:status'), consent: call('linked:consent'), open: call('linked:open'), setEnabled: call('linked:set-enabled'),
    resume: call('linked:resume'), wipe: call('linked:wipe'), wipeAll: call('linked:wipe-all'), runNow: call('linked:run-now'),
    saveCheck: call('linked:save-check'), activity: call('linked:activity'), onLinked: on('chaff:linked'),
  },
});
