'use strict';
// All day keys are LOCAL dates (YYYY-MM-DD) so daily caps and streaks agree.
function dayKey(d = new Date()) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

/** Consecutive-day streak ending today (or yesterday if today has no activity yet). */
function streak(dates) {
  const set = new Set(dates || []);
  const cur = new Date();
  cur.setHours(12, 0, 0, 0);
  if (!set.has(dayKey(cur))) cur.setDate(cur.getDate() - 1);
  let n = 0;
  while (set.has(dayKey(cur))) { n++; cur.setDate(cur.getDate() - 1); }
  return n;
}

function addDate(list, d = new Date()) {
  const k = dayKey(d);
  const arr = Array.isArray(list) ? list : [];
  if (!arr.includes(k)) arr.push(k);
  return arr;
}

module.exports = { dayKey, streak, addDate };
