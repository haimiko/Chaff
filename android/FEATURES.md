# Feature checklist: Chaff for Android

What the Android app does, feature by feature. **Done** = built as designed; **Adapted** = same
purpose, changed for Android or on purpose (reason given); **Left out** = deliberately not built
(reason given).

## Noise engine

| Feature | Status | Notes |
|---|---|---|
| Real browser with a persistent profile per persona | Adapted | App-owned WebView, one WebView profile per persona (androidx.webkit multi-profile); falls back to one shared Chaff profile on old WebViews. Never touches the user's own browser or other apps. |
| Device / user-agent spoofing | Left out | No identity or automation-signal changes: the WebView's own user agent and client hints are sent. |
| Session: 5–8 steps, dwell 4–12 s, up to 2 safe same-site links | Done | Scrolls during dwell. |
| Tracker capture | Done | Every page counted (landing and followed links), from every WebView request, deduplicated per page. A tracker is credited only if a request to it connected. Refused or unresolvable ones (a DNS ad blocker, a firewall) are counted as blocked, and Activity and Validation show how much the network blocks. |
| Searches | Done | Real searches, 1–2 per session on DuckDuckGo HTML or Bing; an organic result is then opened (ads, search/social platforms and tracker domains skipped). |
| Synthetic referrers | Left out | Deceptive. Only real referrers (previous page / results page) are sent. |
| Background mode | Adapted | Android has no OS idle time: sessions are spaced at random (Low/Medium/High set the typical gap, about 8 h / 3 h / 1.5 h over a 16-hour day, ±50% jitter), with no daily ceiling, and gated by Wi-Fi / charging / active hours / screen off. Foreground service with a persistent notification plus an inexact alarm; honest about Doze. |
| Background runs only chosen personas and credits only visited pages | Done | Picks only personas that are switched on; stats count pages actually visited. With every persona off, no session starts. |
| Background sessions can be stopped | Done | Stop from the notification or the app; with "not in use" on, a session stops when the screen comes on. |
| Persona and site weighting | Done | An on/off switch and an Off/Low/Normal/High weight per persona ("on" is any weight but Off), nudged toward personas that have run less; sites with strikes are tried less. |
| Manual run | Done | Run any persona that is on, or a random one, whenever no other session is running; 10–30 s gaps between steps. No daily limit (removed at the owner's request; older saved counters are ignored). |
| Safe-link rules | Done | Same-site http(s) only; skips nofollow/sponsored/ugc, ads, accounts, carts, logout/password/subscribe/donate paths, downloads and click-ID links. |
| Scramble | Done | Two sites from every persona that is on, shuffled, each in its own profile. |
| Site health | Done | A challenge page or HTTP ≥ 400 is a strike; 3 strikes remove a site; failures on followed links do not count against the landing site. |
| Site overrides | Done | Up to 50 user-added sites, oldest evicted; stored in the state file. |
| Site discovery | Adapted | Opt-in, off by default (it sends an extra search). Excludes sites any persona already uses, big platforms and trackers. |
| Errors never abort a session; cancel between pages | Done | |

## Personas

| Feature | Status | Notes |
|---|---|---|
| Personas with their own sites and searches | Done | The 30 personas of the shared Chaff catalogue (`shared/personas.json` at the repository root, copied to `shared/assets/personas.json`; a test fails if the copy drifts). A fictional "Suburban Homeowner" stands in for a real-place persona. Gut Health, Parent-to-Be and Day Trader are included but labelled **Sensitive** and never on by default; they never run in linked-account sessions. The earlier 16 personas' sites were checked in the WebView (`SiteHealthTest`); the shared catalogue's have not been yet. |
| The user decides what runs | Done | Every persona is available and has its own switch. A fresh install turns on the six `defaultOn` personas. Turning a sensitive one on shows a short note first. Installs from 0.1.0 keep their choices and stats under the new ids; personas new to them start off unless `defaultOn`. |
| Icons, run-count colouring | Done | Emoji icons; tiles tint by 0/1/2/3+ runs. |
| Add a site after removals | Done | Prompt after 2 removals; adding a site is always available in the persona sheet. |

## Measurement

| Feature | Status | Notes |
|---|---|---|
| Comparing the user's real browser profile with a fresh one | Left out | Not possible or wanted on Android: Chaff never reads other apps' or browsers' data. |
| Price check | Done | Tools → Price check: the same product pages are loaded in a persona-aged noise profile and in a fresh throwaway profile; prices are read from structured data, page hydration data and rendered text. Gaps, structured/rendered mismatches and pricing trackers are flagged per domain. Saves no HAR files, cookies or screenshots. |
| Price history | Done | Last 100 checks, with a persistent-gap trend rule. |
| Tracker list and categories | Done | Shared `trackers.json` with category descriptions shown in Activity. |
| Tracker stats | Done | Tracker contacts (distinct tracker domains per page), top domains and per-category counts. |

## Progress

| Feature | Status | Notes |
|---|---|---|
| Points, ranks, persona unlocks | Removed | Dropped at the owner's request: every persona is available, and the user chooses which run. Older saved state still loads. |
| Plain stats | Done | Pages, sessions, tracker contacts (connected and blocked), top tracker domains, per-persona counts. |
| Streaks | Done | Local dates throughout. |

## App

| Feature | Status | Notes |
|---|---|---|
| Status and controls outside the app | Adapted | Persistent foreground-service notification with status and progress, Run now / Pause–Resume / Stop. |
| One engine instance | Done | App-wide singleton, one run at a time; a service stop never drops a newer start request. |
| Watching the browser work | Adapted | Hidden by default. Session WebViews render on a private virtual display only so pages lay out, scroll and lazy-load as they would on a screen; it changes nothing a site can see about the browser. The Watch screen shows the live session WebView (touches blocked). |
| Sending results to the original developer's server | Left out | There is no Chaff server. Settings has a "Report an issue" link that opens the project's GitHub issues page in the user's browser; the app sends nothing. |
| Public-IP lookup, fonts from the web | Left out | Off-device requests with no noise value. |
| Auto-update | Left out | App stores / sideloading; no update server. |
| Settings | Done | Background on/off, intensity, active hours, Wi-Fi only, charging only, not in use, resume after restart, search engine, discovery, validation probe, clear noise profiles, reset stats, battery-optimisation shortcut, report an issue. |
| Saved state | Done | One JSON state file in private storage, written atomically (temp file + rename). |
| Screens | Done | Home (status, streak, all-time totals, Scramble, how many personas are on, recent log), Personas, Activity (totals, per persona, trackers, categories, log), Tools (price check, validation, linked accounts), Settings (with privacy text). |

## Validation (VALIDATION.md)

| Level | Status | Notes |
|---|---|---|
| L1 fixture | Done | Instrumented test with an in-test server (path scheme `/t/<host>/<path>`) and the test-only tracker list. Both counters (request hook and the shared counter.js) match the manifest exactly; safe links, URL health and challenge-skip checked. Writes `level1-android-<date>.json`. |
| L2 live | Done (debug only) | Tools → Validation → "Live validation" runs 3 personas, compares the request hook with counter.js, finds ID syncs, hashes cookie values, writes `level2-android-<date>.json` with a share button. mitmproxy cross-check documented in `validation/LEVEL2-ANDROID.md`; the debug build trusts user CAs, release does not. Runs end to end. Counter agreement passed in 1 of 3 runs (82–100% per session). Cookie and sync checks were inconclusive because the test network's DNS ad blocker kept 86% of tracker contacts from connecting. The report shows tracker reach and first-party tracker IDs: see README Known limits. |
| L3 retargeting probe | Done, off by default | Noise vs. control profile, ad links read in every frame (click URLs never requested; landing domain read from their parameters), twice a day via WorkManager on unmetered networks, one-sided two-proportion test after ≥ 3 days. Toggle in Settings and on the Validation screen. |
| L4 manual | Done | In-app instructions and the probe list. |

## Linked accounts (LINKED-ACCOUNTS.md)

| Item | Status | Notes |
|---|---|---|
| Google | Not available on phones | Shown with that label. |
| Other providers | Done, off by default | User signs in themselves in a visible WebView on a separate linked profile. A provider is offered in release builds only after a manual check that its sign-in works in WebView (none verified yet; debug builds show them for testing). |
| Guard | Done | Every request checked: non-GET blocked, provider sites never loaded by sessions, account/payment/ad-click paths blocked, no typing, clicking or submitting. Instrumented fixture test proves it. |
| Limits | Done | 4/day default (max 8), 08–23 h, 45 min between linked sessions, 15 min after an anonymous one; sensitive personas blocked. |
| Pausing and wiping | Done | Auto-pause on challenge, HTTP 429 or sign-out (login-cookie names only, values never read); activity log; "Sign out & wipe" per provider and "Wipe all"; consent screen. The linked profile is excluded from scans, price checks and validation. |

## What leaves the phone

Only page loads made by the WebView itself: noise sessions and their searches, price-check pages, L3 probe pages (if turned on), Live validation (debug, on demand), discovery queries (if turned on), and linked-account sessions (if set up). There is no Chaff server, no analytics, no crash reporting, no update check.

