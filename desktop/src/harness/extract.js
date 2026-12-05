'use strict';
// Price reading for scans. The page only hands back raw material (JSON-LD text, hydration JSON,
// meta tags, visible text); all parsing happens here in Node.

const PRICE_KEYS = new Set(['price', 'currentPrice', 'salePrice', 'listPrice', 'finalPrice', 'displayPrice', 'regularPrice', 'originalPrice']);
const QTY_KEYS = ['quantity', 'qty', 'size', 'packSize', 'unitCount', 'count'];
const NAME_KEYS = ['name', 'title', 'productName', 'displayName'];

const fmt = (n) => `$${Number(n).toFixed(2)}`;
const words = (s) => new Set(String(s || '').toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').split(/\s+/).filter((w) => w.length >= 4));
function sharesWord(a, b) { const wa = words(a); for (const w of words(b)) if (wa.has(w)) return true; return false; }
function num(v) {
  if (typeof v === 'number') return v;
  if (typeof v === 'string' && /^\s*\d+(\.\d+)?\s*$/.test(v)) return Number(v);
  return NaN;
}
function prim(v) { return v === undefined || v === null || typeof v === 'object' ? '' : String(v); }

/** Generic JSON walker: numeric values under price-like keys, with sibling name/quantity. */
function walkPrices(obj, maxDepth = 8, depth = 0, out = []) {
  if (!obj || typeof obj !== 'object' || depth > maxDepth || out.length > 300) return out;
  if (Array.isArray(obj)) { for (const v of obj) walkPrices(v, maxDepth, depth + 1, out); return out; }
  let name = '';
  for (const k of NAME_KEYS) if (typeof obj[k] === 'string') { name = obj[k]; break; }
  let qty = '';
  for (const k of QTY_KEYS) if (obj[k] !== undefined && typeof obj[k] !== 'object') { qty = prim(obj[k]); break; }
  for (const [k, v] of Object.entries(obj)) {
    if (PRICE_KEYS.has(k)) {
      const n = num(v);
      if (n > 0 && n < 100000) out.push({ name, quantity: qty, price: n });
    } else if (v && typeof v === 'object') walkPrices(v, maxDepth, depth + 1, out);
  }
  return out;
}

/** JSON-LD (offers / @graph, depth <= 4) plus price meta tags; filtered to items named like the page. */
function structured(raw) {
  const items = [];
  const visit = (node, depth, parentName) => {
    if (!node || typeof node !== 'object' || depth > 4) return;
    if (Array.isArray(node)) { node.forEach((n) => visit(n, depth + 1, parentName)); return; }
    const name = typeof node.name === 'string' ? node.name : parentName;
    for (const key of ['price', 'lowPrice']) {
      const n = num(node[key]);
      if (n > 0) {
        const eq = node.eligibleQuantity || {};
        items.push({ name: name || '', quantity: [prim(eq.value), prim(eq.unitText)].filter(Boolean).join(' '), price: n });
      }
    }
    if (node.offers) visit(node.offers, depth + 1, name);
    if (node['@graph']) visit(node['@graph'], depth + 1, name);
    if (node.itemListElement) visit(node.itemListElement, depth + 1, name);
    if (node.item) visit(node.item, depth + 1, name);
  };
  for (const t of raw.ldJson || []) { try { visit(JSON.parse(t), 0, ''); } catch { /* bad JSON-LD */ } }
  const metaName = raw.ogTitle || raw.title || '';
  for (const m of [raw.metaPrice, raw.itempropPrice]) { const n = num(m); if (n > 0) items.push({ name: metaName, quantity: '', price: n }); }
  if (raw.title && items.some((i) => i.name)) {
    const kept = items.filter((i) => sharesWord(i.name, raw.title));
    return kept;
  }
  return items;
}

function hydration(raw) {
  const out = [];
  for (const t of [raw.nextData, raw.nuxtData]) { if (!t) continue; try { walkPrices(JSON.parse(t), 8, 0, out); } catch { /* not JSON */ } }
  return out;
}

// A price ends at anything but another digit or a thousands group ("$24.99," in prose is $24.99).
const RENDERED_RE = /([$£€])\s?(\d{1,3}(?:,\d{3})*(?:\.\d{2})?)(?!\d|[.,]\d)/g;
function rendered(text) {
  const out = [];
  const seen = new Set();
  const s = String(text || '');
  let m;
  RENDERED_RE.lastIndex = 0;
  while ((m = RENDERED_RE.exec(s)) && out.length < 5) {
    const after = s.slice(m.index + m[0].length, m.index + m[0].length + 8);
    if (/^\s*\/\s*[a-z]{1,4}\b/i.test(after)) continue; // "/oz", "/mo"
    const n = Number(m[2].replace(/,/g, ''));
    if (!(n > 0)) continue;
    const key = `${m[1]}${n.toFixed(2)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ symbol: m[1], value: n, text: `${m[1]}${n.toFixed(2)}` });
  }
  return out;
}

function summarize(items) {
  const prices = [];
  for (const i of items) { const f = fmt(i.price); if (!prices.includes(f)) prices.push(f); if (prices.length >= 5) break; }
  const seen = new Set();
  const lineItems = [];
  for (const i of items) {
    const k = `${i.name}|${i.quantity}|${i.price}`;
    if (seen.has(k)) continue;
    seen.add(k);
    lineItems.push({ name: i.name, quantity: i.quantity, price: fmt(i.price) });
    if (lineItems.length >= 10) break;
  }
  return { prices, lineItems };
}

/** In-page snapshot of the raw material (runs in the browser). */
async function snapshot(page) {
  return page.evaluate(() => {
    const q = (sel) => document.querySelector(sel);
    const attr = (sel, a) => { const el = q(sel); return el ? el.getAttribute(a) : null; };
    return {
      title: document.title || '',
      ldJson: Array.from(document.querySelectorAll('script[type="application/ld+json"]')).map((s) => s.textContent).slice(0, 40),
      metaPrice: attr('meta[property="product:price:amount"]', 'content'),
      itempropPrice: attr('meta[itemprop="price"]', 'content') || attr('[itemprop="price"][content]', 'content'),
      ogTitle: attr('meta[property="og:title"]', 'content'),
      nextData: q('#__NEXT_DATA__') ? q('#__NEXT_DATA__').textContent.slice(0, 3000000) : null,
      nuxtData: q('#__NUXT_DATA__') ? q('#__NUXT_DATA__').textContent.slice(0, 3000000) : null,
      bodyText: document.body ? document.body.innerText.slice(0, 200000) : '',
    };
  });
}

/**
 * Tiered price read: structured data, hydration JSON, captured XHR JSON, rendered text.
 * @returns {{tier:string|null, prices:string[], lineItems:object[], cheapest:number|null, renderedCompare:number[]|null, raw:object}}
 */
function readPrices(raw, xhrJson) {
  const tiers = [
    ['structured', () => structured(raw)],
    ['hydration', () => hydration(raw)],
    ['xhr', () => { const out = []; for (const j of xhrJson) walkPrices(j, 8, 0, out); return out; }],
  ];
  for (const [tier, fn] of tiers) {
    const items = fn();
    if (!items.length) continue;
    const { prices, lineItems } = summarize(items);
    let renderedCompare = null;
    if (tier === 'structured') renderedCompare = rendered(raw.bodyText).map((r) => r.value);
    else if (lineItems.length === 1 && sharesWord(lineItems[0].name, raw.title)) renderedCompare = rendered(raw.bodyText).map((r) => r.value);
    return { tier, prices, lineItems, cheapest: Math.min(...items.map((i) => i.price)), renderedCompare };
  }
  const r = rendered(raw.bodyText);
  if (r.length) return { tier: 'rendered', prices: r.map((x) => x.text), lineItems: [], cheapest: Math.min(...r.map((x) => x.value)), renderedCompare: null };
  return { tier: null, prices: [], lineItems: [], cheapest: null, renderedCompare: null };
}

function parsePrice(s) { const n = Number(String(s).replace(/[^0-9.]/g, '')); return Number.isFinite(n) && n > 0 ? n : null; }

module.exports = { snapshot, readPrices, walkPrices, rendered, structured, parsePrice, sharesWord, fmt };
