/*
 * Chaff validation level 3: reads ad links in every frame and hands them to the app. Read-only:
 * it never clicks, and the app never requests these links (it only reads the advertiser's domain
 * from them). Injected at document start into every frame of probe browsers only.
 * Reports { kind: "ads", page: location.href, urls: [...] } through window.ChaffBridge.report.
 */
(function chaffAdScan() {
  'use strict';
  if (window.__chaffAdScan) return;
  window.__chaffAdScan = true;
  var AD = /(\/aclk|\/pagead\/|adurl=|doubleclick\.net|googleadservices|\/clk|clickurl=|adclick|\/ads?\/click|taboola|outbrain|criteo)/i;
  function isAdContainer(el) {
    for (var i = 0; el && i < 6; i++, el = el.parentElement) {
      var s = ((el.id || '') + ' ' + (typeof el.className === 'string' ? el.className : '')).toLowerCase();
      if (/(^|[\s_-])(ad|ads|advert|advertisement|sponsor|sponsored|dfp|gpt|adslot|ad-slot|google_ads)([\s_-]|$)/.test(s)) return true;
    }
    return false;
  }
  function scan() {
    var out = [], seen = {};
    var inAdFrame = window !== window.top && AD.test(location.href);
    var as = document.querySelectorAll('a[href]');
    for (var i = 0; i < as.length && out.length < 50; i++) {
      var h = as[i].href;
      if (!h || seen[h] || !/^https?:/i.test(h)) continue;
      if (AD.test(h) || inAdFrame || isAdContainer(as[i])) { seen[h] = 1; out.push(h); }
    }
    if (!out.length) return;
    var payload = JSON.stringify({ kind: 'ads', page: String(location.href), urls: out });
    try { if (window.ChaffBridge && window.ChaffBridge.report) window.ChaffBridge.report(payload); } catch (e) { /* ignore */ }
  }
  function later() { setTimeout(scan, 4000); setTimeout(scan, 10000); }
  if (document.readyState === 'complete') later(); else window.addEventListener('load', later);
}());
