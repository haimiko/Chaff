# Feature checklist: Chaff for iOS

What the iOS app does, feature by feature, measured against the Android app. **Done** = built as
on Android; **Adapted** = same purpose, changed for iOS (reason given); **Left out** = not built
(reason given).

## Noise engine

| Feature | Status | Notes |
|---|---|---|
| Real browser with a persistent profile per persona | Adapted | App-owned WKWebView with one persistent `WKWebsiteDataStore` per persona (iOS 17 data-store identifiers, derived from the persona id). Never touches Safari or other apps. |
| Device / user-agent spoofing | Left out | No identity or automation-signal changes: the web view's own user agent is sent. |
| Session: 5–8 steps, dwell 4–12 s, up to 2 safe same-site links | Done | Same engine (ported to Swift). Scrolls during dwell; the web view is attached to the app's window (behind the app's screens) so pages lay out, scroll and lazy-load. |
| Tracker capture | Adapted | iOS has no request hook for web views. The shared `counter.js` runs in every frame, in a separate script world, and reports the page's subresources from Resource Timing; main-frame navigations come from the navigation delegate. Entries that certainly got no answer are left out. Measured on the iOS 26.5 simulator: a request refused before it connects leaves no entry, so it is not counted; the counter runs inside cross-origin frames; the parent page also lists an iframe's own document. A tracker answered by a network filter (for example a DNS blocker that returns a dummy reply) can still be counted. |
| Searches | Done | DuckDuckGo HTML or Bing, 1–2 per session, then an organic result. |
| Synthetic referrers | Left out | Deceptive. Only real referrers are sent. |
| Background mode | Adapted | iOS does not let apps browse in the background. Sessions are spaced out at random **while Chaff is open**: the intensity sets the average gap (an active day divided by 2, 5 or 10), with ±50% jitter and the Wi-Fi / charging / active-hours conditions. There is no daily ceiling and nothing counts sessions per day. with the screen kept on during a session (setting, on by default). Opt-in: a `BGProcessingTask` that needs external power, so iOS may start a session (and the probe) while the phone charges with Chaff closed; iOS decides if and when, and the UI says so. A session cut short by the app leaving the screen is stopped and logged. |
| "Only when the phone isn't in use" | Left out | iOS sessions need the app on screen, so the phone is by definition in use. The setting is kept in the state file for compatibility only. |
| Resume after a restart | Left out | iOS apps cannot start themselves at boot. Background mode stays on and resumes when Chaff is opened. |
| Background respects locks and credits only visited pages | Done | |
| Sessions can be stopped | Done | Stop on Home, in the persona sheet and on the Watch screen. |
| Persona and site weighting | Done | |
| Manual run | Done | No daily limit: a persona that is on can be run whenever no other session is running. |
| Safe-link rules | Done | Same rules; navigations to anything but http(s) are cancelled; pop-up windows, downloads, dialogs, camera, microphone and motion requests are refused. |
| Scramble | Done | |
| Site health | Done | HTTP ≥ 400 on the main document or a challenge page is a strike; 3 strikes remove a site. |
| Site overrides | Done | |
| Site discovery | Done | Opt-in, off by default. |
| Errors never abort a session; cancel between pages | Done | |

## Personas

| Feature | Status | Notes |
|---|---|---|
| Personas with their own sites and searches | Done | The shared catalogue of 30 personas (`ChaffData/personas.json`, a copy of the repository's `shared/personas.json`; a build check and a unit test fail if it drifts). Sensitive personas labelled; never used in linked sessions or the probe. |
| On/off switch per persona | Done | Every persona can be switched on or off (and, when on, run less or more often). A fresh install starts with the six `defaultOn` personas. Sensitive personas are never on by default; turning one on shows a short note first. With every persona off, no session starts and Home asks you to turn one on. |
| Upgrading saved choices | Done | State from earlier builds loads without errors: renamed persona ids keep their counts, sites and choices; personas that were running stay on; personas new to the install start off unless `defaultOn`. |
| Icons and run-count colouring | Done | |
| Add a site after removals | Done | |

## Measurement

| Feature | Status | Notes |
|---|---|---|
| Comparing the user's real browser profile with a fresh one | Left out | Chaff never reads Safari's or other apps' data. |
| Price check | Adapted | Persona profile vs a fresh in-memory data store (`nonPersistent`, gone when the check ends). Same price reading and signals. |
| Price history, tracker list, categories, stats | Done | |

## Stats

| Feature | Status | Notes |
|---|---|---|
| Plain stats and streak | Done | Pages, sessions, tracker contacts (connected and, where visible, blocked), top tracker domains, per-persona counts and the streak of active days. No points, ranks or unlocks. |
| Daily limits | Left out | Removed on the owner's request: no manual or background caps and no per-day counters. Background pacing (the gap between sessions) is kept. Older saved state with daily counters loads; the counters are dropped. Linked-account sessions keep their own daily limit, which protects the person's real accounts. |

## App

| Feature | Status | Notes |
|---|---|---|
| Status and controls outside the app | Left out | iOS has no persistent notification for this; status and controls are on Home. |
| One engine instance | Done | One run at a time. |
| Watching the browser work | Done | Watch screen shows the live session web view; touches are blocked. |
| Sending results to a server | Left out | There is no Chaff server. "Report an issue" opens the project's GitHub issues page in Safari; the app sends nothing. |
| Public-IP lookup, fonts from the web, auto-update | Left out | No off-device requests beyond the browsing itself; updates come from wherever the app was installed. |
| Settings | Done | Background on/off, intensity, active hours, Wi-Fi only (Wi-Fi or wired, not hotspot or Low Data Mode), charging only, keep screen on, charging window, search engine, discovery, validation probe, clear noise profiles, reset stats, report an issue, privacy text. Plus a shortcut to Chaff's page in the iOS Settings app (see third-party cookies below). |
| Third-party cookies | Adapted | WebKit limits third-party cookies in app web views (Intelligent Tracking Prevention). The app declares a cross-website-tracking purpose, so iOS shows an "Allow Cross-Website Tracking" switch for Chaff in the Settings app; it is off unless the user turns it on, and it affects only Chaff's own browser. |
| Saved state | Done | One JSON state file in Application Support, written atomically; same format as Android's. |
| Screens | Done | Home, Personas, Activity, Tools (price check, validation, linked accounts), Settings, Watch. |

## Validation

| Level | Status | Notes |
|---|---|---|
| L1 fixture | Adapted | XCTest with a fixture server inside the test (loopback, path scheme `/t/<host>/<path>`), the shared fixture site and the test-only tracker list. With no request hook on iOS, the in-app counter is checked against the manifest **and** against the fixture server's own request log (an independent count). Safe links, URL health and challenge-skip are checked too. Passes on the iOS 26.5 simulator: all 17 checks, 3 pages visited, 9 tracker requests counted identically by the app and by the server log, 1 ID sync, 7 trackers fed. |
| L2 live | Adapted (debug only) | Tools → Validation runs 3 personas, finds ID syncs, checks tracker ID cookies (values hashed) across a next visit, and writes a JSON report with a share button. The independent cross-check is a proxy capture outside the app; there is no second in-app counter to compare with. |
| L3 retargeting probe | Adapted, off by default | Same probe (noise vs control profile, ad links read in every frame, never opened). iOS has no periodic background work for this: it runs while Chaff is open (at most every 12 hours) or in the opt-in charging window. |
| L4 manual | Done | In-app instructions and the probe list. |

## Linked accounts

| Item | Status | Notes |
|---|---|---|
| Google | Not available on phones | Google blocks sign-in in app web views; shown with that label. |
| Other providers | Done, off by default | The person signs in themselves in a visible web view on a separate linked data store. As on Android, a provider is offered in release builds only after a manual check that its sign-in works in an iOS web view; none is verified yet, so debug builds show them, marked unverified. |
| Guard | Adapted | Navigations are checked by the same rules (non-GET blocked, provider sites never loaded by sessions, account and ad-click paths blocked); subresources are blocked by a compiled WebKit content blocker built from the same rules; form submission is disabled in the page. Fixture tests prove no POST leaves and blocked paths are never requested. |
| Limits, pausing and wiping | Done | Same limits; auto-pause on challenge, HTTP 429 or sign-out (login-cookie names only); "Sign out & wipe" per provider (deletes that provider's cookies in the linked store) and "Wipe all" (deletes the linked store). The linked store is never used by noise, price checks or validation. |

## What leaves the phone

Only page loads made by Chaff's own web views: noise sessions and their searches, price-check
pages, probe pages (if turned on), live validation (debug, on demand), discovery searches (if
turned on) and linked-account sessions (if set up); plus the GitHub issues page, opened in Safari
when the person taps "Report an issue". No server, analytics, crash reporting or update check.
