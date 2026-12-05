'use strict';
// The desktop copies of the repo's shared/ files must match them exactly (line endings aside).
// Change the file in shared/ first, then copy it here (see shared/README.md).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const DESKTOP = path.join(__dirname, '..');
const SHARED = path.join(DESKTOP, '..', 'shared');
const COPIES = [
  ['personas.json', 'src/engine/personas.json'],
  ['trackers.json', 'src/engine/tracker-domains.json'],
  ['counter.js', 'validation/shared/counter.js'],
];
const lf = (file) => fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');

for (const [src, copy] of COPIES) {
  test(`shared/${src} and desktop/${copy} are the same`, { skip: !fs.existsSync(SHARED) && 'shared/ is not next to desktop/ (packaged or copied elsewhere)' }, () => {
    const a = lf(path.join(SHARED, src));
    const b = lf(path.join(DESKTOP, copy));
    if (a === b) return;
    const al = a.split('\n'); const bl = b.split('\n');
    let i = 0;
    while (i < al.length && al[i] === bl[i]) i++;
    assert.fail(`desktop/${copy} differs from shared/${src} at line ${i + 1}:\n  shared:  ${al[i]}\n  desktop: ${bl[i]}\nCopy shared/${src} over it.`);
  });
}
