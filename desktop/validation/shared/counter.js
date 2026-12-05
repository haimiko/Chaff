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
 * payload = { page: location.href, urls: [resource URL, ...], answered: [true|null, ...] }; the same
 * URL loaded twice is reported twice. `answered[i]` is true when the entry shows a response for
 * urls[i], null when it cannot tell (see certainlyFailed below). Plain ES2017, no dependencies.
 */
(function chaffCounter() {
  'use strict';
  if (window.__chaffCounterInstalled) return;
  window.__chaffCounterInstalled = true;

  function send(found) {
    var urls = found.urls;
    if (!urls.length) return;
    var payload = { page: String(location.href), urls: urls, answered: found.answered };
    try { if (typeof window.__chaffReport === 'function') { window.__chaffReport(payload); return; } } catch (e) { /* next */ }
    try { if (window.ChaffBridge && typeof window.ChaffBridge.report === 'function') { window.ChaffBridge.report(JSON.stringify(payload)); return; } } catch (e) { /* next */ }
    try {
      if (window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.chaff) { window.webkit.messageHandlers.chaff.postMessage(payload); return; }
    } catch (e) { /* next */ }
    var list = window.__chaffResources || (window.__chaffResources = []);
    for (var i = 0; i < urls.length; i++) list.push(urls[i]);
  }

  // A failed load (DNS filter, refused connection) can still leave a resource entry. One that has no
  // status, no bytes and no responseEnd certainly got no answer and is left out. Note: a cross-origin
  // entry without Timing-Allow-Origin also shows status 0 and 0 bytes, and Chromium gives failed
  // loads a responseEnd too, so the rest cannot be told apart here. `answered` says, per URL, true
  // (a response is visible) or null (cannot tell); apps reconcile null ones with their own failure
  // events (desktop: Playwright requestfailed).
  function certainlyFailed(e) {
    return !(e.responseStatus > 0) && !(e.transferSize > 0) && !(e.responseEnd > 0);
  }
  function answered(e) {
    return e.responseStatus > 0 || e.transferSize > 0 || e.responseStart > 0 ? true : null;
  }

  function collect(entries) {
    var out = { urls: [], answered: [] };
    for (var i = 0; i < entries.length; i++) {
      var e = entries[i];
      if (e.entryType !== 'resource' || certainlyFailed(e)) continue;
      out.urls.push(e.name);
      out.answered.push(answered(e));
    }
    return out;
  }

  try { if (performance.setResourceTimingBufferSize) performance.setResourceTimingBufferSize(2000); } catch (e) { /* ignore */ }

  // Entries that already exist (when injected after start), then every later one exactly once.
  var initial = [];
  try { initial = performance.getEntriesByType('resource'); } catch (e) { /* ignore */ }
  send(collect(initial));
  try {
    var obs = new PerformanceObserver(function onEntries(list) { send(collect(list.getEntries())); });
    obs.observe({ entryTypes: ['resource'] });
  } catch (e) {
    // No PerformanceObserver: poll for new entries.
    var seen = initial.length;
    setInterval(function poll() {
      var all = performance.getEntriesByType('resource');
      if (all.length > seen) { send(collect(all.slice(seen))); seen = all.length; }
    }, 500);
  }
}());
