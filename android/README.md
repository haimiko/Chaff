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
.\gradlew :shared:jvmTest        # engine unit tests (43), no device needed
.\gradlew connectedDebugAndroidTest   # WebView tests on a running emulator/device (needs network)
```

`connectedDebugAndroidTest` includes `SiteHealthTest`, which loads every persona site in the real
WebView and fails if fewer than 80% are usable (results in logcat, tag `SiteHealth`). To check
only some personas, add
`-Pandroid.testInstrumentationRunnerArguments.personas=beekeeper,stargazer`.

Toolchain: Gradle 8.7, AGP 8.5.2, Kotlin 2.0.21, Compose BOM 2024.10, androidx.webkit 1.14,
compileSdk/targetSdk 35, minSdk 26.

## How it is put together

```
shared/                 Kotlin Multiplatform engine (no Android APIs in commonMain)
  assets/personas.json  12 personas: sites + search queries       } bundled as-is by Android,
  assets/trackers.json  tracker domains by category (from desktop) } and later by iOS
  assets/page.js        read-only page helper: info, links, scroll, search results
  src/commonMain        Urls, LinkRules, Challenge, Planner, Scheduler, Ledger (health, stats,
                        points, streaks), SearchResults, ChaffEngine (session runner + state)
  src/commonTest        engine tests against a scripted fake browser
app/                    Android app
  WebViewBrowser.kt     NoiseBrowser on an app-owned WebView, one WebView profile per persona
  NoiseService.kt       foreground service = the "tray": notification, actions, scheduler
  ui/                   Compose screens: Home, Personas, Activity, Settings, Watch
```

**Why this shape.** Playwright does not exist on Android, so a session drives an app-owned
`WebView` instead. Everything that is not "drive a browser" lives in `shared` as common Kotlin:
what to visit, which links are safe, how to recognise a bot check, URL health, stats, points,
scheduling and the session loop itself. The platform only implements the four-method
`NoiseBrowser` interface (load, call page.js, take captured requests, close) plus clock/storage.
iOS can then compile `shared` as a framework (targets are already declared, enabled on macOS) and
implement `NoiseBrowser` with `WKWebView` + `WKWebsiteDataStore(forIdentifier:)`, reusing the
same JSON and `page.js` files. Native Compose was chosen over Capacitor because the engine,
not the UI, is the part worth sharing, and KMP shares it without a JS bridge.

**A session.** A weighted-random unlocked persona; 5–8 steps mixing direct visits to its sites
with one or two searches (DuckDuckGo HTML or Bing) whose organic results are opened. Each page:
load (30 s limit), check for a bot challenge, dwell 4–12 s while scrolling, then follow up to two
safe same-site links. Breaks of 10–30 s between steps. Every request the WebView makes is seen in
`shouldInterceptRequest` (observed, never changed or blocked) and matched against the tracker
list. A typical session takes 3–5 minutes and visits 13–17 pages.

**Background mode.** While on, a foreground service keeps a persistent notification (status, Run
now, Pause/Resume, Stop while running). Sessions are spread over the day (Low 2 / Medium 5 /
High 10 per day, ±50% jitter) and only start when the chosen conditions hold: Wi-Fi only (default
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
4. The WebView's own normal traffic (e.g. Google Safe Browsing, if enabled on the device).

Nothing else: no analytics, no accounts, no update checks, no stats upload, no fonts from the web.
State is one JSON file in the app's private storage (`files/chaff-state.json`).

## Rules it keeps

- No disguise: the WebView's normal user agent and client hints (`Android WebView`) are sent; no
  `navigator` overrides, no automation-signal hiding, no fake referrers (followed links and search
  results carry the real previous page, trimmed by Chromium's normal referrer policy).
- Bot checks are never solved: a challenge page (or a 4xx/5xx) is a strike; three in a row take the
  site out of rotation, and after two removals the persona asks you to add a site.
- Never logs in, fills or submits forms, clicks ads, adds to cart, downloads, opens pop-ups or
  non-web links, answers JS dialogs, or grants location/camera/mic. Cookie banners are left alone.
- Sensitive themes (health, pregnancy, money trouble, a real town) are deliberately not personas.

## Verified on an emulator (Pixel 9 Pro AVD, Android 17 / API 37, WebView 150)

- 43 engine unit tests and 6 instrumented tests pass (5 WebView tests plus `SiteHealthTest`).
- Site health: every one of the 120 persona sites was loaded in the real WebView. Five turned out
  to be behind bot walls (two "checking your browser" pages, three HTTP 403s), and Chaff counts
  those as failures, as it should. They were replaced with sites that load, and the re-check
  passed. Sites change, so rerun `SiteHealthTest` before a release.
- A manual session (Amateur Astronomer) completed: 5 steps, 17 pages, 29 tracker contacts
  (googletagmanager, googlesyndication, google-analytics, parsely, clarity, doubleclick).
- A scheduled background session ran with the app in the background and the screen off
  (13 pages, 28 tracker contacts; birdguides.com answered HTTP 403 and took a strike), and a second
  scheduled run confirmed the next session is planned afterwards.

Screenshots in `docs/screenshots/`: home, running session, Watch view, notification, results,
personas, settings, background mode.

## Known limits

- An off-screen WebView may be throttled by Chromium (hidden pages get slower timers); pages still
  load and count, but lazy-loaded content may fire fewer requests than on screen.
- Per-persona profiles need a WebView with the multi-profile feature (WebView 110+ era). On older
  WebViews all personas share Chaff's one profile; Settings says which applies.
- `release` is unsigned; only the debug APK is produced.
