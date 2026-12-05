# Chaff for Android

Chaff browses the web as made-up personas (a backyard birder, a weekend baker, a ham radio
operator…) in its own browser, so the ad trackers and data brokers watching your network build a
profile full of noise instead of you. This is the Android version: an original, clean-room
re-implementation. Feature-by-feature status is in
[FEATURES.md](FEATURES.md).

## Build

Needs the Android SDK (`ANDROID_HOME`, or a `local.properties` with `sdk.dir`; that file is
machine-specific and never committed) and JDK 17–21 as `JAVA_HOME` (Gradle 8.7 does not run on
newer JDKs).

```powershell
cd android
.\gradlew assembleDebug          # -> dist\chaff-debug.apk
.\gradlew :shared:jvmTest        # engine unit tests (81), no device needed
.\gradlew connectedDebugAndroidTest   # instrumented tests on a running emulator/device
```

Two instrumented tests need the live web. `LiveRunsTest` (validation level 2 and a level 3 dry run) is skipped unless you pass
`-Pandroid.testInstrumentationRunnerArguments.live=true`. `connectedDebugAndroidTest` also includes `SiteHealthTest`, which loads every persona site in the real
WebView and fails if fewer than 80% are usable (results in logcat, tag `SiteHealth`). To check
only some personas, add
`-Pandroid.testInstrumentationRunnerArguments.personas=beekeeper,stargazer`. To skip it, add
`-Pandroid.testInstrumentationRunnerArguments.notClass=app.chaff.android.SiteHealthTest`.

Toolchain: Gradle 8.7, AGP 8.5.2, Kotlin 2.0.21, Compose BOM 2024.10, androidx.webkit 1.14,
compileSdk/targetSdk 35, minSdk 26.

## How it is put together

```
shared/                 Kotlin Multiplatform engine (no Android APIs in commonMain)
  assets/personas.json  30 personas: sites + search queries   } copies of the repository's
  assets/trackers.json  tracker domains by category           } shared/ folder; a test fails
  assets/validation/counter.js  in-page request counter       } if a copy drifts
  assets/page.js        read-only page helper: info, links, scroll, search results, prices
  assets/validation/    adscan.js, probes.json (Android's own)
  src/commonMain        Urls, LinkRules, Challenge, Planner, Scheduler, Ledger (health, stats,
                        streaks), Migration (older saved state), SearchResults, ChaffEngine
                        (session runner + state),
                        PriceCheck, Validation (L1-L3 maths), Linked (linked-account rules), Runs
  src/commonTest        engine tests against a scripted fake browser
app/                    Android app
  WebViewBrowser.kt     NoiseBrowser on an app-owned WebView, one WebView profile per persona
  NoiseService.kt       foreground service = the "tray": notification, actions, scheduler
  LiveValidation.kt     validation level 2 (debug builds)
  ProbeWorker.kt        validation level 3: WorkManager, twice a day, off by default
  ui/                   Compose screens: Home, Personas, Activity, Tools (price check,
                        validation, linked accounts), Settings, Watch
validation/             LEVEL2-ANDROID.md (mitmproxy procedure), mitm_hosts.py, compare_mitm.py
```

**Why this shape.** Playwright does not exist on Android, so a session drives an app-owned
`WebView` instead. Everything that is not "drive a browser" lives in `shared` as common Kotlin:
what to visit, which links are safe, how to recognise a bot check, URL health, stats,
scheduling and the session loop itself. The platform only implements the four-method
`NoiseBrowser` interface (load, call page.js, take captured requests, close) plus clock/storage.
iOS can then compile `shared` as a framework (targets are already declared, enabled on macOS) and
implement `NoiseBrowser` with `WKWebView` + `WKWebsiteDataStore(forIdentifier:)`, reusing the
same JSON and `page.js` files. Native Compose was chosen over Capacitor because the engine,
not the UI, is the part worth sharing, and KMP shares it without a JS bridge.

**Personas.** The 30 personas come from the shared catalogue that every Chaff app ships. All of
them are available from the start; there are no points, ranks or unlocks. Each persona has its
own on/off switch (Personas screen) and a weight, Off/Low/Normal/High; "on" means any weight but
Off. A fresh install turns on only the six the catalogue marks `defaultOn` (Sourdough Baker,
Suburban Homeowner, Plant Parent, Fly Fisher, Amateur Astronomer, Chess Regular). Sensitive
personas are never on by default, and turning one on shows a short note first. If every persona
is off, no session starts and Home says to turn one on. Installs from 0.1.0 keep their choices:
saved settings and stats move to the shared catalogue's ids (`home-baker` → `sourdough-baker`,
`homeowner` → `suburban-homeowner`, `chess-climber` → `chess-regular`, `expecting` →
`parent-to-be`, `crypto` → `day-trader`, `plant-collector` → `plant-parent`, `synth-tinkerer`
→ `synth-collector`); personas that were running stay on, and personas new to the install start
off unless they are `defaultOn`.

**A session.** A weighted-random persona from the ones that are on; 5–8 steps mixing direct visits to its sites
with one or two searches (DuckDuckGo HTML or Bing) whose organic results are opened. Each page:
load (30 s limit), check for a bot challenge, dwell 4–12 s while scrolling, then follow up to two
safe same-site links. Breaks of 10–30 s between steps. Every request the WebView makes is seen in
`shouldInterceptRequest` (observed, never changed or blocked) and matched against the tracker
list. A typical session takes 3–5 minutes and visits 13–17 pages.

**Background mode.** While on, a foreground service keeps a persistent notification (status, Run
now, Pause/Resume, Stop while running). Sessions are spaced out at random: the intensity sets the
typical gap (over a 16-hour day, Low about every 8 h, Medium about every 3 h, High about every
1.5 h; each gap varies ±50%, never under 5 minutes). Only one session runs at a time and there is
no daily limit, for background or manual sessions. Sessions only start when the chosen conditions hold: Wi-Fi only (default
on), charging only, active hours, or "phone not in use" (screen off; a scheduled session stops when
the screen comes on). Wake-ups use an in-process timer plus an inexact `setAndAllowWhileIdle`
alarm; during Doze, Android may hold sessions back, and Settings says so and links to the battery
optimisation screen rather than requesting an exemption. A partial wake lock (max 30 min) is held
only while a session runs.

## What leaves the phone

1. **Persona browsing** (the purpose): visits to the persona sites, the links followed on them and
   every third-party request those pages make, from your network, with that persona's cookies.
2. **Searches** of persona queries on DuckDuckGo (default) or Bing.
3. **Discovery** (off by default): a search for "<site> alternatives" after a session.
4. **Price check** (only when you run one): the product pages you enter, loaded once in a persona
   profile and once in a fresh throwaway profile.
5. **Validation probe, level 3** (off by default): twice a day, on unmetered networks only, seed
   visits to retailer pages and probe visits to a few news and recipe pages, in a persona profile
   and in a control profile. Ads are read from the page; their click URLs are never requested.
6. **Live validation, level 2** (debug builds only, on demand): three persona sessions.
7. **Linked accounts** (off by default, only after you sign in yourself): persona browsing in the
   linked profile, at most 4 sessions a day by default (8 at most), between 08:00 and 23:00.
8. The WebView's own normal traffic (e.g. Google Safe Browsing, if enabled on the device).
9. "Report an issue" in Settings opens the project's issue page in your own browser, and only
   when you tap it.

Nothing else: no analytics, no crash reports, no update checks, no stats upload, no IP lookup, no
fonts from the web.
State is one JSON file in the app's private storage (`files/chaff-state.json`).

## Rules it keeps

- No disguise: the WebView's normal user agent and client hints (`Android WebView`) are sent; no
  `navigator` overrides, no automation-signal hiding, no fake referrers (followed links and search
  results carry the real previous page, trimmed by Chromium's normal referrer policy).
- Bot checks are never solved: a challenge page (or a 4xx/5xx) is a strike; three in a row take the
  site out of rotation, and after two removals the persona asks you to add a site.
- Never logs in, fills or submits forms, clicks ads, adds to cart, downloads, opens pop-ups or
  non-web links, answers JS dialogs, or grants location/camera/mic. Cookie banners are left alone.
- Sensitive personas (Gut Health, Parent-to-Be, Day Trader) ship labelled "Sensitive" and
  switched off, and are never on by default. They never run in linked-account sessions. No
  persona is based on a real town.
- Linked accounts: every request in the linked profile is checked. Only GETs are allowed, the
  provider's own sites are never loaded by sessions, account, payment and ad-click paths are
  blocked, and nothing is typed, clicked or submitted. Sessions pause on a challenge, an HTTP 429
  or a sign-out. Google is not offered on phones.

## Verified on an emulator (Pixel 9 Pro AVD, Android 17 / API 37, WebView 150)

- 92 engine unit tests pass (after the switch to the shared persona catalogue; the instrumented
  and live results below are from 0.1.0 and its 16 personas). 20 instrumented tests: the 13 offline ones pass (WebView browser,
  foreground service, validation level 1, ad reader, linked-account guard, unreachable trackers).
  The 7 live-web ones (`SiteHealthTest`, `LiveRunsTest`, `CookieProbeTest`) were run separately;
  results below.
- Validation level 1 passes: both counters match the fixture manifest exactly (9 tracker
  requests, same keys and categories), 1 sync call, 3 pages, only safe links, no POST, and the
  500 and challenge pages took strikes and were removed after three.
- Site health (0.1.0): all 160 sites of the earlier 16 personas were loaded in the real WebView,
  and failing ones were replaced. The shared 30-persona catalogue has not yet been checked in the
  Android WebView; run `SiteHealthTest` before the next release.
- Validation level 2 (live, 3 personas), three runs. Counter agreement: 100/86/82%, then
  100/100/100%, then 100/83/100%. Cookie persistence and ID syncs could not be shown, because the
  test network blocks most trackers (see Known limits); the third run's report marks them
  "inconclusive" for that reason. The mitmproxy cross-check was not run.
- Validation level 3 dry run: seeded 2 personas (6 retailer pages) and probed 5 pages in the noise
  and control profiles (15 pages). It read 8 ads on the noise side and 4 on control without
  requesting any click URL. The verdict stays pending until 3 or more days of cycles.
- A manual session (Amateur Astronomer) completed: 5 steps, 17 pages, 29 tracker contacts
  (googletagmanager, googlesyndication, google-analytics, parsely, clarity, doubleclick).
- A scheduled background session ran with the app in the background and the screen off
  (13 pages, 28 tracker contacts; birdguides.com answered HTTP 403 and took a strike), and a second
  scheduled run confirmed the next session is planned afterwards.

Screenshots in `docs/screenshots/`: home, running session, Watch view, notification, results,
personas, settings, background mode.

## Known limits

- **The test network blocks most trackers.** Its DNS resolver answers 0.0.0.0 for tracker domains
  (a DNS ad blocker), so 86% of tracker contacts in the third level 2 run never connected
  (161 of 187). Google's ad and analytics domains, Criteo, LiveRamp, ID5, Chartbeat and others
  were refused. Meta's pixel, adsrvr and Twitter got through. Chaff now notices this: a tracker is
  credited only if a request to it connected, and Activity and the Validation screen show how much
  the network blocks. Cookie persistence and ID syncs need a network without such a filter.
- **Third-party cookies work in the WebView.** A DevTools trace
  (`validation/cookie_devtools.js`) on WebView 150 showed tracker cookies with SameSite=None;
  Secure stored normally (Meta's `fr`, for example) and partitioned (CHIPS) cookies stored per
  site. The only refusals were SameSite=Lax cookies in third-party context, as in Chrome. An
  earlier note here said this WebView blocked third-party cookies; that was wrong. The missing
  cookies were trackers that never connected.
- **First-party IDs.** Trackers also keep IDs on the sites' own domains. The third run found 18
  such cookies on 3 sites (Google Analytics/Ads/Ad Manager, Meta, LinkedIn, LiveRamp, Lotame,
  Criteo, Parse.ly). On this network, only Meta's `_fbp` was seen going to a tracker that
  connected (`facebook.com/tr`).
- **Level 2 counter agreement** was 100%, 86% and 82% in the first live run (the threshold is
  90%), 100% for every session in the second, and 100/83/100% in the third. Every difference was a domain that only the in-page counter saw: ad-exchange and
  header-bidding hosts. These are probably requests that never reach `shouldInterceptRequest`
  (keepalive/beacon). A rerun of the same pages with a diagnostic (`CookieProbeTest#hookGap`)
  found no gap, so it is intermittent. Chaff's tracker counts may therefore slightly
  under-count.
- The mitmproxy capture half of level 2 is documented (`validation/LEVEL2-ANDROID.md`) but was
  not run here.
- Session WebViews render on a private virtual display; where that is not available, they fall
  back to an off-screen layout, which Chromium may throttle (fewer lazy-loaded requests).
- Per-persona profiles need a WebView with the multi-profile feature (WebView 110+ era). On older
  WebViews all personas share Chaff's one profile; Settings says which applies.
- `release` is unsigned; only the debug APK is produced.
