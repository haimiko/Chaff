'use strict';
// Whole-file JSON persistence under the data root. Missing/corrupt files read as defaults;
// writes go to a temp file first and are renamed into place so a crash never leaves half a file.
const fs = require('fs');
const { dataPath } = require('./paths');

function clone(v) { return v === undefined ? v : JSON.parse(JSON.stringify(v)); }

function readJson(rel, defaults) {
  const p = dataPath(...rel.split('/'));
  try {
    const parsed = JSON.parse(fs.readFileSync(p, 'utf8'));
    if (defaults && typeof defaults === 'object' && !Array.isArray(defaults)) {
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return clone(defaults);
      return { ...clone(defaults), ...parsed };
    }
    return parsed;
  } catch {
    return clone(defaults);
  }
}

function writeJson(rel, value) {
  const p = dataPath(...rel.split('/'));
  const tmp = `${p}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2));
  fs.renameSync(tmp, p);
  return value;
}

/** read-modify-write helper; fn may mutate and/or return the new value. */
function updateJson(rel, defaults, fn) {
  const cur = readJson(rel, defaults);
  const next = fn(cur);
  return writeJson(rel, next === undefined ? cur : next);
}

function appendLine(rel, line) {
  const p = dataPath(...rel.split('/'));
  try { fs.appendFileSync(p, `${new Date().toISOString()} ${line}\n`); } catch { /* best effort */ }
}

module.exports = { readJson, writeJson, updateJson, appendLine };
