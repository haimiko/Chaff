'use strict';
// Opens the linked profile for automation with every safety rule wired in:
//   - a network route on the whole context: each request goes through rules.decide() and is
//     aborted when it is not allowed (service workers are blocked so none can bypass the route);
//   - forms cannot submit (a capture-phase listener cancels every submit, and form.submit() /
//     requestSubmit() do nothing);
//   - the page object refuses typing, filling, key presses and clicks on anything other than the
//     links the engine marks (a[data-chaff-i] / a[data-chaff-r]); scrolling is allowed;
//   - responses and provider pages are watched for pause triggers (HTTP 429, challenges).
const { launchPersistent } = require('../engine/browser');
const rules = require('./rules');
const detect = require('./detect');

class LinkedPolicyError extends Error {}

const NO_FORMS = `(() => {
  const stop = (e) => { e.preventDefault(); e.stopImmediatePropagation(); };
  window.addEventListener('submit', stop, true);
  try {
    HTMLFormElement.prototype.submit = function blockedSubmit() {};
    HTMLFormElement.prototype.requestSubmit = function blockedRequestSubmit() {};
  } catch (e) { /* ignore */ }
})();`;

const CLICKABLE = /^a\[data-chaff-[ir]="\d+"\]$/;

/** Make a Playwright page unable to type, fill or click anything but the engine's marked links. */
function lockPage(page) {
  if (page.chaffLocked) return page;
  const refuse = (what) => () => { throw new LinkedPolicyError(`${what} is not allowed on the linked profile`); };
  for (const m of ['fill', 'type', 'press', 'check', 'uncheck', 'selectOption', 'setInputFiles', 'tap', 'dblclick', 'focus', 'dragAndDrop', 'setChecked']) {
    page[m] = refuse(`page.${m}`);
  }
  for (const m of ['type', 'press', 'insertText', 'down', 'up']) page.keyboard[m] = refuse(`keyboard.${m}`);
  for (const m of ['click', 'dblclick', 'down', 'up']) page.mouse[m] = refuse(`mouse.${m}`);
  for (const m of ['locator', 'getByRole', 'getByText', 'getByLabel', 'getByPlaceholder', 'getByTestId', 'getByTitle', 'getByAltText']) page[m] = refuse(`page.${m}`);
  const click = page.click.bind(page);
  page.click = (selector, opts) => {
    if (!CLICKABLE.test(String(selector))) throw new LinkedPolicyError(`click on "${selector}" is not allowed on the linked profile`);
    return click(selector, opts);
  };
  page.chaffLocked = true;
  return page;
}

/**
 * @param {string} dir the linked profile folder
 * @param {{headless?:boolean, browser?:string, active:string[], searchAllowed?:()=>boolean,
 *   onBlocked?:(info:{url:string, rule:string})=>void, onTrigger?:(t:{provider:string, reason:string})=>void, args?:string[]}} o
 */
async function openLinked(dir, o) {
  const ctx = await launchPersistent(dir, { headless: o.headless, browser: o.browser, args: o.args, linked: true });
  const active = [...o.active];
  ctx.chaffBlocked = [];
  await ctx.route('**/*', (route) => {
    const req = route.request();
    let isMainFrame = false;
    try { isMainFrame = req.isNavigationRequest() && req.frame() === req.frame().page().mainFrame(); } catch { isMainFrame = req.isNavigationRequest(); }
    const d = rules.decide({ url: req.url(), method: req.method(), isNavigation: req.isNavigationRequest(), isMainFrame },
      { active, searchAllowed: o.searchAllowed ? o.searchAllowed() : false });
    if (d.allow) return route.continue().catch(() => {});
    const info = { url: req.url(), rule: d.rule };
    ctx.chaffBlocked.push(info);
    if (o.onBlocked) o.onBlocked(info);
    return route.abort('accessdenied').catch(() => {}); // ERR_ACCESS_DENIED: Chaff's own rule, not the network (see engine/reach.js)
  });
  await ctx.addInitScript({ content: NO_FORMS });
  ctx.on('response', (res) => {
    const t = detect.responseTrigger(res.url(), res.status(), active);
    if (t && o.onTrigger) o.onTrigger(t);
  });
  for (const p of ctx.pages()) lockPage(p);
  ctx.on('page', (p) => lockPage(p));
  return ctx;
}

/** Check what a provider page shows (only provider pages are checked). */
async function pageCheck(page, active) {
  const url = page.url();
  const title = await page.title().catch(() => '');
  const body = await page.evaluate(() => (document.body ? document.body.innerText : '').slice(0, 4000)).catch(() => '');
  return detect.pageTrigger(url, title, body, active);
}

module.exports = { openLinked, lockPage, pageCheck, LinkedPolicyError, NO_FORMS, CLICKABLE };
