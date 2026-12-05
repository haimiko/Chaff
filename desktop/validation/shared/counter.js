/*
 * Chaff validation: the cross-check request counter (and the only counter on iOS).
 * Injected at document start into every frame. Reads Resource Timing entries for the page's
 * subresources (scripts, images, frames, fetch/XHR, beacons) and hands their URLs to the app.
 * Navigation entries (the page itself) are not resources and are not reported.
 *
 * Delivery, first that exists:
 *   window.__chaffReport(payload)                        desktop (Playwright exposeBinding)
 *   window.ChaffBridge.report(JSON string)               Android (addJavascriptInterface)
 *   window.webkit.messageHandlers.chaff.postMessage(p)   iOS (WKScriptMessageHandler)
 *   window.__chaffResources (array)                      fallback, read back by the app
 * payload = { page: location.href, urls: [resource URL, ...] }; the same URL loaded twice is
 * reported twice. Plain ES2017, no dependencies.
 */
(function chaffCounter() {
  'use strict';
  if (window.__chaffCounterInstalled) return;
  window.__chaffCounterInstalled = true;

  function send(urls) {
    if (!urls.length) return;
    var payload = { page: String(location.href), urls: urls };
    try { if (typeof window.__chaffReport === 'function') { window.__chaffReport(payload); return; } } catch (e) { /* next */ }
    try { if (window.ChaffBridge && typeof window.ChaffBridge.report === 'function') { window.ChaffBridge.report(JSON.stringify(payload)); return; } } catch (e) { /* next */ }
    try {
      if (window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.chaff) { window.webkit.messageHandlers.chaff.postMessage(payload); return; }
    } catch (e) { /* next */ }
    var list = window.__chaffResources || (window.__chaffResources = []);
    for (var i = 0; i < urls.length; i++) list.push(urls[i]);
  }

  function names(entries) {
    var out = [];
    for (var i = 0; i < entries.length; i++) if (entries[i].entryType === 'resource') out.push(entries[i].name);
    return out;
  }

  try { if (performance.setResourceTimingBufferSize) performance.setResourceTimingBufferSize(2000); } catch (e) { /* ignore */ }

  // Entries that already exist (when injected after start), then every later one exactly once.
  var initial = [];
  try { initial = performance.getEntriesByType('resource'); } catch (e) { /* ignore */ }
  send(names(initial));
  try {
    var obs = new PerformanceObserver(function onEntries(list) { send(names(list.getEntries())); });
    obs.observe({ entryTypes: ['resource'] });
  } catch (e) {
    // No PerformanceObserver: poll for new entries.
    var seen = initial.length;
    setInterval(function poll() {
      var all = performance.getEntriesByType('resource');
      if (all.length > seen) { send(names(all.slice(seen))); seen = all.length; }
    }, 500);
  }
}());
