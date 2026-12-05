'use strict';
// Project rules checked against the source tree: no evasion, nothing sent off the machine that
// should not be, config never executed, every page locked down, no machine identifiers.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const SKIP = new Set(['node_modules', 'dist', '.git']);

function files(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIP.has(e.name)) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) files(p, out);
    else if (/\.(js|json|html|css|md|txt)$/.test(e.name)) out.push(p);
  }
  return out;
}
const rel = (p) => path.relative(ROOT, p).split(path.sep).join('/');
const code = (p) => fs.readFileSync(p, 'utf8').replace(/^\s*(\/\/|\*|\/\*).*$/gm, '');
const srcFiles = files(path.join(ROOT, 'src'));

test('no code execution of data: no eval, Function constructor or vm', () => {
  for (const f of srcFiles.filter((x) => x.endsWith('.js'))) {
    assert.ok(!/(?<![$.\w])eval\s*\(|new\s+Function\s*\(|require\(['"]vm['"]\)/.test(code(f)), rel(f));
  }
});

test('nothing leaves the machine that should not: no IP lookups, web fonts, Apps Script, telemetry', () => {
  const banned = [/ipinfo\.io/i, /fonts\.googleapis/i, /fonts\.gstatic/i, /script\.google\.com/i, /sentry|mixpanel|segment\.io|amplitude/i, /\bwmic\b/i];
  // tracker-domains.json lists tracking companies on purpose; only code and pages are checked.
  for (const f of srcFiles.filter((x) => /\.(js|html)$/.test(x))) {
    const s = f.endsWith('.js') ? code(f) : fs.readFileSync(f, 'utf8');
    for (const re of banned) assert.ok(!re.test(s), `${rel(f)} matches ${re}`);
  }
  assert.ok(!fs.existsSync(path.join(ROOT, 'src', 'core', 'reporting.js')), 'reporting to a remote endpoint was removed');
  const preload = fs.readFileSync(path.join(ROOT, 'src', 'preload.js'), 'utf8');
  assert.ok(!/report:/.test(preload));
});

test('no stealth or bot-check solving anywhere in the app', () => {
  for (const f of srcFiles.filter((x) => x.endsWith('.js'))) {
    const s = code(f);
    assert.ok(!/stealth|puppeteer-extra|AutomationControlled|webdriver\s*[:=]|userAgent\s*:|setUserAgent|2captcha|anti-captcha|capsolver|capmonster/i.test(s), rel(f));
  }
});

test('every page has a strict CSP and loads only local scripts and styles', () => {
  const ui = path.join(ROOT, 'src', 'ui');
  const pages = fs.readdirSync(ui).filter((f) => f.endsWith('.html'));
  assert.ok(pages.length >= 9);
  for (const p of pages) {
    const html = fs.readFileSync(path.join(ui, p), 'utf8');
    assert.match(html, /Content-Security-Policy" content="default-src 'self'; script-src 'self';/, p);
    assert.ok(!/<script[^>]+src="https?:|<link[^>]+href="https?:/.test(html), `${p} loads remote code`);
    assert.ok(!/<script>(?!<\/script>)/.test(html), `${p} has an inline script`);
    const js = p.replace('.html', '.js');
    assert.ok(fs.existsSync(path.join(ui, js)), `${p} needs ${js}`);
  }
});

test('package metadata: generic author, GitHub release feed, no local repository paths', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.equal(pkg.author, 'Chaff contributors');
  assert.deepEqual(pkg.build.publish, { provider: 'github', owner: 'fexare', repo: 'myOpenFrankOS' });
  assert.ok(!pkg.repository || /^https:\/\/github\.com\//.test(pkg.repository.url || pkg.repository));
  assert.match(pkg.scripts.dist, /--publish never/);
  assert.ok(!/sourcemap/i.test(JSON.stringify(pkg.build)));
});

test('no machine identifiers in the source tree: user folders, e-mail addresses, private IPs', () => {
  const pats = [
    /[A-Za-z]:[\\/]+Users[\\/]+[A-Za-z0-9._-]+/, /\/Users\/[A-Za-z0-9._-]+/, /\/home\/[A-Za-z0-9._-]+/,
    /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/,
    /(^|[^0-9.])(10|192\.168|172\.(1[6-9]|2\d|3[01]))\.\d{1,3}\.\d{1,3}(\.\d{1,3})?/,
  ];
  const allow = /@example\.(com|org)|users\.noreply\.github\.com/;
  const user = process.env.USERNAME || process.env.USER || '';
  const all = files(ROOT).filter((f) => !/package-lock\.json$/.test(f));
  for (const f of all) {
    const s = fs.readFileSync(f, 'utf8');
    for (const re of pats) {
      const m = s.match(new RegExp(re.source, 'g')) || [];
      const bad = m.filter((x) => !allow.test(x) && !/^\D?127\./.test(x));
      assert.deepEqual(bad, [], `${rel(f)}`);
    }
    if (user.length > 2) assert.ok(!new RegExp(`(^|[^A-Za-z0-9])${user}([^A-Za-z0-9]|$)`, 'i').test(s), `${rel(f)} contains the user name`);
  }
});
