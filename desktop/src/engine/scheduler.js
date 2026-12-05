'use strict';
// Background mode: when the computer has been idle for 2 minutes, wait a random 5-40 minutes
// (5-15 at 98/day) and run one weighted-random persona session, up to runsPerDay sessions a day.
// Settings are re-read from disk on every tick, so UI changes apply at once.
const settingsStore = require('../core/settings');
const stats = require('../core/stats');
const { appendLine } = require('../core/store');
const { dayKey } = require('../core/dates');

const TICK_MS = 5000;
const IDLE_SECONDS = 120;

function inActiveHours(ah, d = new Date()) {
  if (!ah || !ah.enabled) return true;
  const h = d.getHours();
  if (ah.start === ah.end) return true;
  return ah.start < ah.end ? h >= ah.start && h < ah.end : h >= ah.start || h < ah.end;
}

/**
 * @param {{getIdleSeconds:()=>number, isBusy:()=>boolean, startSession:()=>Promise<void>, onTick?:()=>void}} hooks
 */
function createScheduler(hooks) {
  let timer = null;
  let pending = null; // {timeout, at}
  let wasIdle = false;
  let day = dayKey();
  const log = (line) => appendLine('engine/idle.log', line);

  function cancelPending(reason) {
    if (!pending) return;
    clearTimeout(pending.timeout);
    pending = null;
    if (reason) log(`pending session cancelled: ${reason}`);
  }

  async function fire() {
    pending = null;
    const s = settingsStore.get().background;
    if (!s.enabled) { log('skip: background mode is off'); return; }
    if (stats.backgroundCountToday() >= s.runsPerDay) { log('skip: daily limit reached'); return; }
    if (!inActiveHours(s.activeHours)) { log('skip: outside active hours'); return; }
    if (hooks.isBusy()) { log('skip: another activity is running'); return; }
    try {
      await hooks.startSession();
    } catch (e) {
      log(`session error: ${e.message}`);
    }
  }

  function tick() {
    if (day !== dayKey()) { day = dayKey(); log('new day: background count reset'); }
    const s = settingsStore.get().background;
    let idleS = 0;
    try { idleS = hooks.getIdleSeconds(); } catch { idleS = 0; }
    const idle = idleS >= IDLE_SECONDS;
    if (idle && !wasIdle) log('idle');
    if (!idle && wasIdle) log('active');
    wasIdle = idle;
    if (!idle) cancelPending('user is back');
    else if (!s.enabled) cancelPending('background mode turned off');
    else if (!pending && !hooks.isBusy() && stats.backgroundCountToday() < s.runsPerDay && inActiveHours(s.activeHours)) {
      const [lo, hi] = s.runsPerDay === 98 ? [5, 15] : [5, 40];
      const mins = lo + Math.random() * (hi - lo);
      const at = Date.now() + mins * 60000;
      pending = { timeout: setTimeout(fire, mins * 60000), at };
      log(`idle: next session scheduled in ${mins.toFixed(1)} min`);
    }
    if (hooks.onTick) hooks.onTick();
  }

  return {
    start() { if (!timer) { timer = setInterval(tick, TICK_MS); tick(); } },
    stop() { clearInterval(timer); timer = null; cancelPending(); },
    status() {
      const s = settingsStore.get().background;
      return {
        enabled: s.enabled, runsPerDay: s.runsPerDay, activeHours: s.activeHours, idle: wasIdle,
        countToday: stats.backgroundCountToday(), nextAt: pending ? new Date(pending.at).toISOString() : null,
        inActiveHours: inActiveHours(s.activeHours),
      };
    },
    cancelPending,
    log,
  };
}

module.exports = { createScheduler, inActiveHours, IDLE_SECONDS };
