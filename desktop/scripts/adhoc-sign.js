'use strict';
// electron-builder afterPack hook (macOS only). The Mac build has no Apple signing identity
// (mac.identity is null), but Apple silicon refuses to run code whose signature is broken, and
// packaging breaks the ad-hoc signature Electron ships with ("Chaff is damaged"). So the finished
// .app is re-signed ad hoc ("-": no certificate, no identity, nothing sent anywhere) before the
// dmg and zip are made. Gatekeeper still treats the app as unsigned: right-click, Open.
const { execFileSync } = require('child_process');
const path = require('path');

exports.default = async function adhocSign(context) {
  if (context.electronPlatformName !== 'darwin') return;
  const app = path.join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`);
  execFileSync('codesign', ['--force', '--deep', '--sign', '-', app], { stdio: 'inherit' });
  execFileSync('codesign', ['--verify', '--deep', '--strict', app], { stdio: 'inherit' });
  console.log(`  • ad-hoc signed  ${path.basename(context.appOutDir)}/${path.basename(app)}`);
};
