'use strict';
/* Shared page helpers: DOM, formatting, glyphs, top bar, footer. */
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'html') el.innerHTML = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat()) if (kid !== null && kid !== undefined && kid !== false) el.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
  return el;
}
const fmt = (n) => Number(n || 0).toLocaleString();
const plural = (n, one, many = `${one}s`) => `${fmt(n)} ${n === 1 ? one : many}`;
function setStatus(el, text, kind) { el.textContent = text || ''; el.className = `status${kind ? ` ${kind}` : ''}`; }
function when(iso) { try { return new Date(iso).toLocaleString(); } catch { return iso; } }
function ago(iso) {
  const s = Math.round((Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return `${Math.round(s / 86400)} d ago`;
}

/* 24x24 monoline glyphs, stroke = currentColor. Chaff's own drawings. */
const GLYPHS = {
  bread: '<path d="M4 11a8 5 0 0 1 16 0v7a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1z"/><path d="M9 8.5l1.5 3M13 8l1.5 3"/>',
  fish: '<path d="M3 12c3-5 10-6 14 0-4 6-11 5-14 0z"/><path d="M17 12l4-3v6z"/><circle cx="8" cy="11" r=".9"/>',
  bee: '<ellipse cx="12" cy="14" rx="4" ry="5.5"/><path d="M8.3 12.5h7.4M8.2 15.7h7.6"/><path d="M10.5 9C8 5 4 7 7 10M13.5 9c2.5-4 6.5-2 3.5 1"/>',
  telescope: '<path d="M3 11l11-5 2 4.2-11 5z"/><path d="M14 6l3.5-1.6 2 4.2L16 10.2"/><path d="M10 14l-3 7M11 14l3 7"/>',
  keys: '<rect x="3" y="6" width="18" height="12" rx="1.5"/><path d="M7.5 12v6M12 12v6M16.5 12v6"/><path d="M6 6v6h3V6M10.5 6v6h3V6M15 6v6h3V6"/>',
  boot: '<path d="M7 3h5v8l5.5 2.3A2.5 2.5 0 0 1 19 15.6V18H6z"/><path d="M6 18h13v2.5H6z"/><path d="M9 7h3M9 10h3"/>',
  boat: '<path d="M2 15h20l-2.5 4h-15z"/><rect x="5" y="10" width="12" height="5"/><path d="M8 12.5h1M11 12.5h1M14 12.5h1M15 10V6.5"/>',
  knight: '<path d="M7 20h11M8 20c0-3.5 1.2-5.6 3.5-7.5L7.4 13.4 6 11.2l5-6.2c4.2 0 7 3.3 7 8.5V20"/><circle cx="12" cy="8.5" r=".8"/>',
  mushroom: '<path d="M3 12.5a9 7.5 0 0 1 18 0z"/><path d="M10 12.5V18a2 2 0 0 0 4 0v-5.5"/><circle cx="9" cy="9" r=".9"/><circle cx="14.5" cy="8" r=".9"/>',
  antenna: '<path d="M12 10v11M8 21h8M12 10l-3.5 11M12 10l3.5 11"/><circle cx="12" cy="9" r="1.2"/><path d="M8.5 6a5 5 0 0 1 7 0M5.7 3.3a9 9 0 0 1 12.6 0"/>',
  yarn: '<circle cx="12" cy="12" r="8"/><path d="M6 7.5c4 1 9 5 11 11M4.5 12.5c3 0 7 2 9 7M9.5 4.4c3 2.3 6.5 6 9.5 12"/><path d="M18 18l3 3"/>',
  wrench: '<path d="M15 3a5 5 0 0 0-4.6 6.9L3 17.3 6.7 21l7.4-7.4A5 5 0 0 0 21 9l-3 3-3-3 3-3z"/>',
  coral: '<path d="M12 21v-8M12 13L8 9V5M12 13l4-3V6M8 9L5 7.2M16 10l3-2M8 5V3.5M16 6V4"/><path d="M6 21h12"/>',
  flame: '<path d="M12 3c1 4 6 6 6 11a6 6 0 0 1-12 0c0-3 2-4.2 3-6 0 2 1 3 2 3 0-3 0-5 1-8z"/>',
  tree: '<circle cx="12" cy="5" r="2"/><circle cx="5.5" cy="18" r="2"/><circle cx="12" cy="18" r="2"/><circle cx="18.5" cy="18" r="2"/><path d="M12 7v9M12 11.5H5.5V16M12 11.5h6.5V16"/>',
  bonsai: '<path d="M5 18h14l-2 3H7z"/><path d="M12 18c0-3-2.5-4-1-7.5"/><path d="M5 9.5c2-3 6-3 7 0-2 2-5 2-7 0zM11.5 7.5c2-3.5 6.5-2.5 6.5 1-2 1-4.5 1-6.5-1z"/>',
  dice: '<rect x="4" y="4" width="16" height="16" rx="3"/><circle cx="8.5" cy="8.5" r="1"/><circle cx="15.5" cy="15.5" r="1"/><circle cx="15.5" cy="8.5" r="1"/><circle cx="8.5" cy="15.5" r="1"/><circle cx="12" cy="12" r="1"/>',
  bike: '<circle cx="6" cy="16" r="4"/><circle cx="18" cy="16" r="4"/><path d="M6 16l4-7h6l2 7M10 9l3 7H6M14.5 6H17"/>',
  leaf: '<path d="M7 15h10l-1.5 6h-7z"/><path d="M12 15V9M12 9.5c-4 0-6-2-6-5.5 3 0 6 2 6 5.5zM12 11.5c3 0 5-2 5-4.5-3 0-5 2-5 4.5z"/>',
  note: '<path d="M9 18V5l10-2v13"/><circle cx="6.5" cy="18" r="2.5"/><circle cx="16.5" cy="16" r="2.5"/><path d="M9 9l10-2"/>',
  van: '<path d="M2 16V8a2 2 0 0 1 2-2h11l5.5 4.5V16z"/><circle cx="7" cy="17" r="2"/><circle cx="17" cy="17" r="2"/><path d="M15 6v4.5h5.5M5 9.5h7"/>',
  rocket: '<path d="M12 2c4 3 5 8 3 13H9C7 10 8 5 12 2z"/><path d="M9 15l-3 3v3l4-2M15 15l3 3v3l-4-2"/><circle cx="12" cy="9" r="1.6"/>',
  house: '<path d="M3 11.5L12 4l9 7.5"/><path d="M5.5 9.5V20h13V9.5"/><path d="M10 20v-5.5h4V20"/><path d="M16 6.5V4h2v4.2"/>',
  pill: '<rect x="3.5" y="8.5" width="17" height="7" rx="3.5" transform="rotate(-35 12 12)"/><path d="M9.9 9l4.2 6"/>',
  pram: '<path d="M4 11h14a6 6 0 0 1-6 6h-2a6 6 0 0 1-6-6z"/><path d="M11 11V4a7 7 0 0 1 7 7"/><path d="M4 11L2.5 7.5H1"/><circle cx="8" cy="19.5" r="1.6"/><circle cx="15" cy="19.5" r="1.6"/>',
  coin: '<ellipse cx="12" cy="7" rx="7" ry="3"/><path d="M5 7v5c0 1.7 3.1 3 7 3s7-1.3 7-3V7"/><path d="M5 12v5c0 1.7 3.1 3 7 3s7-1.3 7-3v-5"/>',
  bird: '<path d="M4 13.5C4 9.4 7.1 6 11 6c2.4 0 4 1.4 4.6 3.4L19.5 10l-3.6 1.6c-.3 3.8-3.1 6.4-6.9 6.4H4.5l2.3-2.6C5 14.9 4 14.3 4 13.5z"/><circle cx="12.6" cy="9.2" r=".9"/><path d="M7.5 13.5c2.4 0 4.4-1 5.5-3M9.5 18l-1 3M12.5 17.6l1 3.4"/>',
  thread: '<path d="M6 4h12M6 20h12M8 4v16M16 4v16"/><path d="M8 7.5l8 2M8 11l8 2M8 14.5l8 2"/><path d="M16 16.5c2.5 0 4 1 4 3.5"/>',
  saw: '<path d="M15 7L3 12.5V15h12z"/><path d="M15 6h4.5a1 1 0 0 1 1 1v7a1 1 0 0 1-1 1H15z"/><path d="M17 8.5h1.5v3H17z"/><path d="M3 15l1.5 1.8L6 15l1.5 1.8L9 15l1.5 1.8L12 15l1.5 1.8L15 15"/>',
  map: '<path d="M3 6.5l6-2.5 6 2.5 6-2.5v13.5l-6 2.5-6-2.5-6 2.5z"/><path d="M9 4v13.5M15 6.5V20"/><path d="M5.5 14l2.5-2.5 2.5 1.5 3-3.5 2.5 1.5 2.5-2.5" stroke-dasharray="1.6 1.6"/>',
  question: '<path d="M9 9a3 3 0 1 1 4.5 2.6c-1 .6-1.5 1.2-1.5 2.4"/><circle cx="12" cy="18" r=".9"/>',
  chart: '<path d="M4 20h16"/><rect x="5" y="11" width="3" height="7"/><rect x="10.5" y="6" width="3" height="12"/><rect x="16" y="9" width="3" height="9"/>',
  radar: '<circle cx="12" cy="12" r="8.5"/><circle cx="12" cy="12" r="4.5"/><path d="M12 12l6-6"/><circle cx="16" cy="9.5" r="1.1"/>',
  mask: '<path d="M3 8c3-2 15-2 18 0 0 5-2 9-5 9-2 0-2.5-2-4-2s-2 2-4 2c-3 0-5-4-5-9z"/><circle cx="8" cy="10.5" r="1.4"/><circle cx="16" cy="10.5" r="1.4"/>',
  flakes: '<circle cx="7" cy="17" r="2"/><circle cx="11" cy="12.5" r="1.6"/><circle cx="15" cy="9" r="1.3"/><circle cx="18.5" cy="6" r="1"/><circle cx="14" cy="15" r="1"/><circle cx="9" cy="8" r=".8"/>',
};
function glyph(name, extra = '') {
  return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" ${extra}>${GLYPHS[name] || GLYPHS.question}</svg>`;
}
const LOGO = '<svg viewBox="0 0 32 32"><rect x="1" y="1" width="30" height="30" rx="8" fill="#18212a"/><circle cx="10" cy="21.5" r="2.8" fill="#ffb03b"/><circle cx="14.3" cy="16.6" r="2.2" fill="#e9eee8"/><circle cx="18.3" cy="12.8" r="1.9" fill="#e9eee8"/><circle cx="21.8" cy="9.6" r="1.6" fill="#e9eee8"/><circle cx="24.3" cy="7" r="1.2" fill="#e9eee8"/><circle cx="16.6" cy="21" r="1.4" fill="#e9eee8"/><circle cx="20.5" cy="17.6" r="1.2" fill="#e9eee8"/></svg>';

/* Asks before a sensitive persona is switched on. True to go ahead (always for the others). */
function confirmSensitive(p) {
  if (!p || !p.sensitive) return true;
  return confirm(`${p.name} browses health, family or money topics, which ad profiles treat as special categories. Ads shown to everyone on this connection may start to reflect it.

Switch ${p.name} on?`);
}

/* Top bar: brand and menu. */
async function renderTop(opts = {}) {
  let bar = $('#topbar');
  if (!bar) { bar = h('header', { id: 'topbar', class: 'topbar' }); document.body.prepend(bar); }
  bar.innerHTML = '';
  const st = opts.state || await window.chaff.app.state();
  bar.append(
    h('div', { class: 'row', style: 'gap:18px' },
      h('a', { class: 'brand', href: 'index.html', html: `${LOGO}<span>CHAFF</span>` })),
    h('div', { class: 'menu', id: 'menu' },
      h('button', { onclick: (e) => { e.stopPropagation(); $('#menu').classList.toggle('open'); } }, 'Menu ▾'),
      h('div', { class: 'menu-list' },
        h('a', { href: 'index.html' }, 'Home'), h('a', { href: 'settings.html' }, 'Settings'), h('a', { href: 'analysis.html' }, 'Analysis'),
        h('a', { href: 'progress.html' }, 'Activity'), h('a', { href: 'validation.html' }, 'Validation'), h('a', { href: 'linked.html' }, 'Linked accounts'), h('a', { href: 'about.html' }, 'About'), h('a', { href: 'privacy.html' }, 'Privacy'))),
  );
  renderSystemNotice(st, bar);
  return st;
}
document.addEventListener('click', () => { const m = $('#menu'); if (m) m.classList.remove('open'); });

/* Linux notices under the top bar: no tray icon on this desktop; idle time not visible (Wayland). */
function renderSystemNotice(st, bar) {
  const old = $('#sysnotice');
  if (old) old.remove();
  const lines = [];
  if (st.trayMissing) lines.push('Your desktop shows no tray icons, so Chaff keeps this window open: closing it minimizes it, and Quit is in the Chaff menu (press Alt to show the menu bar). On GNOME, the AppIndicator extension adds tray icons.');
  if (st.idle && st.idle.blind) lines.push('Background mode can\'t see idle time in this Wayland session, so it won\'t start sessions while you are away. Use "Run a session now", or log in with an X11 session.');
  if (!lines.length) return;
  bar.after(h('div', { id: 'sysnotice', class: 'wrap2' }, ...lines.map((l) => h('p', { class: 'warn' }, l))));
}

async function renderFooter() {
  const st = await window.chaff.app.state();
  const f = h('footer', { class: 'foot' }, h('div', { class: 'wrap2' },
    h('span', {}, `Chaff ${st.version}. Everything stays in `, h('code', {}, st.dataFolder)),
    h('span', {},
      h('a', { href: st.issuesUrl, target: '_blank', rel: 'noopener' }, 'Report an issue'),
      h('a', { href: 'privacy.html' }, 'Privacy'), h('a', { href: 'about.html' }, 'About'))));
  document.body.append(f);
}

function backLink() { return h('a', { class: 'back', href: 'index.html' }, '← Back'); }

/**
 * Tracker reach card: how many tracker requests reached the tracker vs were stopped by the network
 * (a DNS filter answering 0.0.0.0, a firewall, a blocker). Only reached trackers are credited.
 * @param {{overall:object, today:object, message:string}} r  stats summary().reach
 */
function reachCard(r, style = 'margin-top:20px') {
  const o = (r && r.overall) || { tried: 0 };
  const t = (r && r.today) || { tried: 0 };
  const pct = (x) => `${Math.round((x || 0) * 100)}%`;
  const line = (label, x) => h('tr', {}, h('td', {}, label),
    h('td', {}, x.tried ? `${fmt(x.connected)} of ${fmt(x.tried)} reached (${pct(x.reachedShare)}), ${fmt(x.blocked)} blocked by the network` : 'nothing yet'));
  return h('section', { class: 'card', style },
    h('div', { class: 'spread' }, h('h2', {}, 'Tracker reach'),
      o.mostlyBlocked ? h('span', { class: 'pill red' }, `${pct(o.blockedShare)} blocked`) : (o.tried ? h('span', { class: 'pill mint' }, `${pct(o.reachedShare)} reached`) : null)),
    h('p', {}, 'A tracker counts as fed only when its request got an answer. Requests your network stopped (for example a DNS ad filter, a firewall or a blocker) are counted here as blocked, not as fed.'),
    r && r.message ? h('p', { class: o.mostlyBlocked ? 'warn' : '' }, r.message) : null,
    h('table', {}, h('tbody', {}, line('All time', o), line('Today', t))));
}
