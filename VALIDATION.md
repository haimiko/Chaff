# Validating that Chaff generates tracker noise

Every platform (Windows, Android, macOS, iOS) implements the same validation levels and writes its
results in the same JSON report format, so results can be compared across platforms.

| Level | Question | When | Duration |
|-------|----------|------|----------|
| 1 | Does the engine fire tracker requests and count them correctly? | every build / test run | ~1 min |
| 2 | Are real trackers hit, as confirmed by an independent capture? | manually, before each release | ~10 min |
| 3 | Do trackers act on the fake interests (retargeting)? | scheduled, multi-day | 3–7 days |
| 4 | Does noise reach the user's real profile? | manual, optional | 2+ weeks |

## Counting method (all platforms)

Primary counter: the platform's request hook (Playwright `request` events on desktop,
`shouldInterceptRequest` on Android). Cross-check counter, and the only one available on iOS: an
injected script that reads `performance.getEntriesByType('resource')` plus a `PerformanceObserver`
for late requests, posting resource URLs back to the app. Both counters feed the same classifier.

## Level 1: deterministic fixture test (automated)

- A local HTTP fixture server (started by the test) serves a small multi-page site that embeds
  requests to fake tracker hosts, e.g. `ads.tracker-a.test`, `px.tracker-b.test/collect`,
  `sync.broker-c.test/match?id=...`. Each page lists its expected tracker requests in a manifest.
  Fake hosts resolve to the fixture server (browser host-resolver rules on desktop; on mobile, a path
  scheme on the fixture's own host, e.g. `/t/ads.tracker-a.test/...`, matched by a test-only rule).
- A test-only tracker list classifies those hosts. Production lists aren't touched.
- Also covers: a script-inserted tracker (fires only if JS runs), a lazy tracker fired after scroll,
  a same-site link to follow, an off-site link and an unsafe link (`/logout`, `.pdf`) that must NOT
  be followed, a page that returns 500 (URL health strike), and a page that serves an interstitial
  "challenge" page (must be marked unhealthy and skipped, never solved).
- Pass: every expected tracker request is observed, counts by domain/category match the manifest
  exactly, both counters agree, safe-link and health rules behave as specified, and points/stats are
  credited only for pages actually visited.

## Level 2: live run with an independent capture (manual)

- Run 3 persona sessions against live sites while capturing traffic outside the app:
  - Windows/macOS: a HAR recorded at the browser-context level, plus optionally a DNS query log.
  - Android emulator / iOS Simulator: `mitmproxy` (its certificate trusted in debug builds only).
- Checks:
  1. App tracker counts vs the independent capture: unique tracker domains agree within 10%.
  2. The noise profile's cookie store holds third-party tracker IDs after the run, and they persist
     into the next run (same values).
  3. Cookie-sync / ID-sync calls are seen (requests between two classified trackers carrying an ID
     parameter), showing that brokers are matching IDs for this browser.
- Output: `validation/level2-<platform>-<date>.json` with per-session counts, capture counts,
  agreement %, cookie IDs (names and domains only, values hashed), sync-call count, pass/fail.

## Level 3: retargeting probe (scheduled, multi-day)

- Two profiles: **noise** (normal persona sessions) and **control** (fresh, never runs noise, same
  network, same browser).
- Seeding: each day, selected personas visit specific product pages on retailers known to retarget
  (configured list per persona, e.g. a woodworking-tools retailer for the woodworker).
- Probing: twice a day, both profiles load the same fixed set of ad-carrying probe pages (news and
  recipe sites). For every ad slot, record the creative's landing domain and the advertiser
  category, mapped through a small domain→interest table. Never request an ad's click-through
  URL, not even with HEAD: that registers a click and bills the advertiser. Read the landing
  domain from the click URL's own parameters or the display domain shown in the ad. Trackers on
  the click path are hops, never the advertiser.
- Pass after 3–7 days: ads from seeded retailers or persona interests appear in the noise profile
  significantly more often than in control (report counts per persona, and a two-proportion test).
- Output: `validation/level3-<platform>-<start>-<end>.json` plus a readable summary in the app's
  validation screen.

## Level 4: effect on the real profile (manual, documented only)

Chaff browses in its own profile, and trackers mostly identify people by cookies and fingerprint.
Noise reaches the user's real profile only where trackers link by IP address or household. To test,
the user samples ads in their own browser on the same network on the same probe pages, for a week
without noise (baseline) and a week with noise, and compares interest categories. The app provides
the probe page list and a manual tally sheet. It never reads the user's real browser.

## Rules

- Validation never clicks ads, fills forms, logs in or solves challenges.
- Reports hold no cookie values, IP addresses or other identifiers of the machine (values hashed).
