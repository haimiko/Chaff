'use strict';
// Gives every test file its own empty data folder (never the real %APPDATA%\Chaff).
// Require this before any src module.
const fs = require('fs');
const os = require('os');
const path = require('path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chaff-test-'));
process.env.CHAFF_DATA_DIR = dir;

function cleanup() { try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ } }
process.on('exit', cleanup);

/** Remove every file under the data folder (between tests). */
function wipe() {
  for (const f of fs.readdirSync(dir)) fs.rmSync(path.join(dir, f), { recursive: true, force: true });
}

module.exports = { dir, wipe };
