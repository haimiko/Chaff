/*
 * Chaff page helper. Injected into the noise browser's pages (Android WebView, iOS WKWebView) so the
 * engine can read a page and scroll it. Read-only apart from scrolling: it never clicks, types,
 * submits forms or changes how the browser identifies itself.
 */
(function () {
  if (window.__chaff) return;
  function text(el) { return ((el && (el.innerText || el.textContent)) || '').trim(); }
  window.__chaff = {
    /* Title and the start of the visible text (used to recognise bot-check pages). */
    info: function () {
      return { title: document.title || '', text: text(document.body).slice(0, 2000), url: location.href };
    },
    /* Every link on the page with its rel attribute; the engine decides which are safe to follow. */
    links: function () {
      var out = [], seen = {};
      var as = document.querySelectorAll('a[href]');
      for (var i = 0; i < as.length && out.length < 400; i++) {
        var a = as[i], href = a.href;
        if (!href || seen[href] || !/^https?:/i.test(href)) continue;
        if (a.offsetParent === null && getComputedStyle(a).position !== 'fixed') continue; /* hidden links */
        seen[href] = 1;
        out.push({ href: href, rel: a.getAttribute('rel') || '' });
      }
      return out;
    },
    /* Scrolls by a fraction of the viewport height (negative scrolls back up). */
    scroll: function (fraction) {
      var h = window.innerHeight || 700;
      var dy = Math.round(h * (parseFloat(fraction) || 0.5));
      try { window.scrollBy({ top: dy, behavior: 'smooth' }); } catch (e) { window.scrollBy(0, dy); }
      var max = Math.max(0, (document.documentElement.scrollHeight || 0) - h);
      return { y: Math.round(window.scrollY || 0), max: max };
    },
    /* Result links on a search results page, flagged when they are ads. */
    searchHits: function (engine) {
      var out = [], i, nodes;
      if (engine === 'BING') {
        nodes = document.querySelectorAll('#b_results > li');
        for (i = 0; i < nodes.length; i++) {
          var li = nodes[i], a = li.querySelector('h2 a[href]');
          if (!a) continue;
          var ad = /\bb_ad\b/.test(li.className) || !!li.querySelector('.b_adSlug, .b_adProvider');
          out.push({ href: a.href, ad: ad });
        }
      } else {
        nodes = document.querySelectorAll('.result');
        for (i = 0; i < nodes.length; i++) {
          var r = nodes[i], link = r.querySelector('a.result__a[href]');
          if (!link) continue;
          var isAd = /(^|\s)(result--ad|ad)(\s|$)/.test(r.className);
          if (!isAd) {
            var badges = r.querySelectorAll('span, div');
            for (var j = 0; j < badges.length; j++) {
              if (text(badges[j]).toLowerCase() === 'ad') { isAd = true; break; }
            }
          }
          out.push({ href: link.getAttribute('href') || link.href, ad: isAd });
        }
      }
      return out;
    },
    /*
     * Prices on a product page, for the profile comparison ("price check"). Read-only. Returns the
     * raw candidates per source; the engine picks the tier and compares.
     */
    prices: function () {
      var structured = [], hydration = [], rendered = [];
      function num(v) {
        if (typeof v === 'number') return v > 0 ? v : null;
        var n = parseFloat(String(v).replace(/[^0-9.]/g, ''));
        return isFinite(n) && n > 0 ? n : null;
      }
      function walkLd(o, depth, name) {
        if (!o || depth > 4) return;
        if (Array.isArray(o)) { for (var i = 0; i < o.length; i++) walkLd(o[i], depth + 1, name); return; }
        if (typeof o !== 'object') return;
        var nm = (typeof o.name === 'string' && o.name) || name || '';
        ['price', 'lowPrice'].forEach(function (k) { if (o[k] != null) { var n = num(o[k]); if (n) structured.push({ name: nm, price: n }); } });
        if (o.offers) walkLd(o.offers, depth + 1, nm);
        if (o['@graph']) walkLd(o['@graph'], depth + 1, nm);
      }
      var lds = document.querySelectorAll('script[type="application/ld+json"]');
      for (var i = 0; i < lds.length; i++) { try { walkLd(JSON.parse(lds[i].textContent), 0, ''); } catch (e) { /* bad JSON */ } }
      var metaName = (document.querySelector('meta[property="og:title"]') || {}).content || document.title || '';
      ['meta[property="product:price:amount"]', 'meta[itemprop="price"]'].forEach(function (sel) {
        var m = document.querySelector(sel), n = m && num(m.getAttribute('content'));
        if (n) structured.push({ name: metaName, price: n });
      });
      var keys = { price: 1, currentPrice: 1, salePrice: 1, listPrice: 1, finalPrice: 1, displayPrice: 1, regularPrice: 1, originalPrice: 1 };
      function walkHy(o, depth) {
        if (!o || depth > 8 || hydration.length >= 30 || typeof o !== 'object') return;
        if (Array.isArray(o)) { for (var i = 0; i < o.length; i++) walkHy(o[i], depth + 1); return; }
        var nm = o.name || o.title || o.productName || o.displayName || '';
        for (var k in o) {
          if (!Object.prototype.hasOwnProperty.call(o, k)) continue;
          var v = o[k];
          if (keys[k] && typeof v === 'number' && v > 0 && v < 100000) hydration.push({ name: typeof nm === 'string' ? nm : '', price: v });
          else if (v && typeof v === 'object') walkHy(v, depth + 1);
        }
      }
      ['__NEXT_DATA__', '__NUXT_DATA__'].forEach(function (id) {
        var el = document.getElementById(id);
        if (el) { try { walkHy(JSON.parse(el.textContent), 0); } catch (e) { /* bad JSON */ } }
      });
      var body = text(document.body).slice(0, 200000);
      var re = /[$£€]\s?(\d{1,3}(?:,\d{3})*(?:\.\d{2})?)(?!\d)/g, m, seen = {};
      while ((m = re.exec(body)) && rendered.length < 5) {
        if (/^\s*\/\s*[a-z]{1,4}\b/i.test(body.slice(re.lastIndex, re.lastIndex + 8))) continue; /* "/oz", "/mo" */
        var v = parseFloat(m[1].replace(/,/g, ''));
        if (v > 0 && !seen[v]) { seen[v] = 1; rendered.push(v); }
      }
      return { title: document.title || '', structured: structured.slice(0, 30), hydration: hydration.slice(0, 30), rendered: rendered, text: body.slice(0, 2000) };
    }
  };
})();
