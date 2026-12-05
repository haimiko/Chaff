'use strict';
// One data root for every entry point (app, smoke script). %APPDATA%\Chaff on Windows.
// CHAFF_DATA_DIR overrides it (used by the smoke test so it never touches the real data).
const path = require('path');
const os = require('os');
const fs = require('fs');

const APP_NAME = 'Chaff';
let root = null;

function computeRoot() {
  if (process.env.CHAFF_DATA_DIR) return path.resolve(process.env.CHAFF_DATA_DIR);
  try {
    // eslint-disable-next-line global-require
    const { app } = require('electron');
    if (app && typeof app.getPath === 'function') return app.getPath('userData');
  } catch { /* not in Electron */ }
  if (process.platform === 'win32') return path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), APP_NAME);
  if (process.platform === 'darwin') return path.join(os.homedir(), 'Library', 'Application Support', APP_NAME);
  return path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), APP_NAME);
}

function dataRoot() {
  if (!root) {
    root = computeRoot();
    fs.mkdirSync(root, { recursive: true });
  }
  return root;
}

/** Absolute path under the data root; creates the parent folder. */
function dataPath(...parts) {
  const p = path.join(dataRoot(), ...parts);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  return p;
}

/** Absolute folder under the data root; creates it. */
function dataDir(...parts) {
  const p = path.join(dataRoot(), ...parts);
  fs.mkdirSync(p, { recursive: true });
  return p;
}

module.exports = { APP_NAME, dataRoot, dataPath, dataDir };
