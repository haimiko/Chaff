'use strict';
// Signed-in detection and pause triggers for linked providers. Pure.
// Signed-in state comes only from whether the provider's login cookie is present: the cookie's
// value is never read into anything this module returns.
const { providerOfHost, providerById } = require('./rules');

function hostMatches(host, want) { const h = String(host || '').replace(/^\./, '').toLowerCase(); return h === want || h.endsWith(`.${want}`); }

/**
 * Which of the provider's login cookies are present (names only).
 * @param {{name:string, domain:string, expires?:number}[]} cookies as Playwright returns them
 * @returns {{signedIn:boolean, present:string[]}}
 */
function signedIn(cookies, providerId, nowS = Date.now() / 1000) {
  const p = providerById(providerId);
  if (!p) return { signedIn: false, present: [] };
  const present = new Set();
  for (const c of cookies || []) {
    if (c.expires > 0 && c.expires < nowS) continue;
    for (const rule of p.loginCookies) {
      if (rule.names.includes(c.name) && hostMatches(c.domain, rule.domain)) present.add(`${rule.domain}:${c.name}`);
    }
  }
  return { signedIn: present.size > 0, present: [...present].sort() };
}

// Provider pages that mean "stop": challenges, unusual-activity checks, forced sign-in.
const STOP_URL = [
  { re: /^https?:\/\/(www\.)?google\.[a-z.]+\/sorry\//i, reason: 'Google showed an unusual-traffic check' },
  { re: /accounts\.google\.com\/.*(signin\/rejected|challenge|deniedsigninrejected|speedbump)/i, reason: 'Google asked to verify the account' },
  { re: /(facebook|instagram)\.com\/(checkpoint|challenge|suspended)/i, reason: 'Meta showed an account checkpoint' },
  { re: /amazon\.com\/(errors\/validatecaptcha|ap\/cvf|ap\/challenge)/i, reason: 'Amazon showed a verification page' },
  { re: /(login\.live\.com|account\.live\.com)\/.*(proofs|abuse|recover)/i, reason: 'Microsoft asked to verify the account' },
  { re: /tiktok\.com\/.*captcha/i, reason: 'TikTok showed a verification check' },
  { re: /(x|twitter)\.com\/account\/(access|locked|suspended)/i, reason: 'X locked or checked the account' },
  { re: /linkedin\.com\/(checkpoint|authwall)/i, reason: 'LinkedIn showed a checkpoint' },
];
const STOP_TEXT = [/unusual (traffic|activity)/i, /confirm (that )?you('|’)?re not a bot/i, /sign in to confirm/i,
  /verify (it('|’)?s you|your identity|you are human)/i, /suspicious activity/i, /your account (has been|is) (locked|restricted|suspended|disabled)/i,
  /automated (queries|requests|behaviou?r)/i, /captcha/i];

/**
 * Should this response pause a provider? (HTTP 429 from it, or one of its challenge pages.)
 * @returns {{provider:string, reason:string}|null}
 */
function responseTrigger(url, status, active) {
  let u;
  try { u = new URL(url); } catch { return null; }
  const p = providerOfHost(u.hostname);
  if (!p || !(active || []).includes(p.id)) return null;
  if (status === 429) return { provider: p.id, reason: `${p.name} answered "too many requests" (HTTP 429)` };
  for (const s of STOP_URL) if (s.re.test(url)) return { provider: p.id, reason: s.reason };
  return null;
}

/** Should what a provider's page shows pause it? Only checked on the provider's own pages. */
function pageTrigger(url, title, bodyText, active) {
  let u;
  try { u = new URL(url); } catch { return null; }
  const p = providerOfHost(u.hostname);
  if (!p || !(active || []).includes(p.id)) return null;
  const hit = responseTrigger(url, 200, active);
  if (hit) return hit;
  const text = `${title || ''}\n${String(bodyText || '').slice(0, 4000)}`;
  if (STOP_TEXT.some((re) => re.test(text))) return { provider: p.id, reason: `${p.name} showed a verification or unusual-activity page` };
  return null;
}

/** After-session check: signed in before, not after = sign-out (pause). */
function signOutTrigger(providerId, before, after) {
  if (before && before.signedIn && !(after && after.signedIn)) {
    const p = providerById(providerId);
    return { provider: providerId, reason: `${p ? p.name : providerId} signed the account out` };
  }
  return null;
}

module.exports = { signedIn, responseTrigger, pageTrigger, signOutTrigger, STOP_TEXT };
