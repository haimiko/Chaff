# Chaff for Windows, macOS and Linux

Chaff buries your real browsing in noise. It runs 30 made-up personas (a beekeeper, an opera buff, a model
rocketeer...) through the installed Microsoft Edge, Google Chrome or Firefox (Edge first on Windows, Chrome first on
macOS and Linux, Firefox after them unless you pick it in Settings), each in its own browser profile, so the trackers and data brokers profiling your connection collect
interests that are not yours. It can also scan shop pages with a persona's aged profile next to a fresh, empty
one, to see which trackers react and whether prices differ.

Chaff never opens, copies or reads your own browser profile, never signs in anywhere, never clicks ads or fills
forms, and never tries to get past a bot check: a site that shows one gets a strike and is dropped after three.
It does not disguise the browser (no spoofed user agent, device or referrer).

## Requirements

- Windows 10 or 11, x64; macOS 13 or later (Apple silicon or Intel); or 64-bit Linux (x64) with a desktop
  session (X11 or Wayland).
- Microsoft Edge (preinstalled on Windows), Google Chrome or Firefox. No browser download is needed. On macOS Chrome
  is used first, then Edge. On Linux Chrome, then Edge, then Chromium from the PATH (`chromium` or
  `chromium-browser`). Firefox comes after them everywhere, or first when Settings > Browser says Firefox; with
  none of them Chaff says what to install. See [Browsers](#browsers).
- To build from source: Node.js 20+.

## Run from source

```powershell
npm install
npm start
```

If `npm start` says Electron failed to install, run `node node_modules/electron/install.js` once.

Chaff lives in the notification area (Windows), the menu bar (macOS) or the system tray (Linux): closing the
window keeps it running; quit from the tray icon's menu. Left-click the tray icon to open the window (on macOS the
menu opens; choose "Open Chaff"). On macOS the Dock icon is shown only while the window is open. Only one copy
runs at a time.

On Linux the tray icon needs a desktop that shows tray icons (KDE, Cinnamon, XFCE, Ubuntu's GNOME with its
AppIndicator extension, ...). On stock GNOME without that extension Chaff notices there is no tray, keeps its
window open (closing it minimizes it) and says so at the top of every page. "Start Chaff when I log in" writes
`~/.config/autostart/chaff.desktop` (it points at the AppImage when run from one). Background mode watches the
system idle time, which works on X11; on Wayland it may always read 0, and when it does for ten minutes in a row
Chaff says background mode can't see idle time there (use "Run a session now").

## Personas

All 30 personas are available from the start; there are no points, ranks or unlocks. You decide what runs: every
persona has its own switch (Settings > Personas, or its card on the home screen), and background mode and the
Scatter use only the ones switched on. A fresh install starts with six everyday personas on: Sourdough Baker,
Suburban Homeowner, Houseplant Parent, Fly Fisher, Amateur Astronomer and Chess Club Regular. Three personas cover sensitive
subjects (gut health, expecting a baby, day trading): they are labelled "sensitive", are never on by default, and
switching one on shows a short note first. With every persona off no session starts, and the home screen says to
turn one on. There is no daily limit: a session or a Scatter runs whenever you start one, and background mode keeps
going while you are away, one session a random 5 to 40 minutes after the last (only while the computer is idle,
and only in the active hours if you set them).

Updating from a build that had points or daily caps: switches you set are kept, personas you were already running
stay on, and the rest (including the four new personas) start at the defaults above. Points, ranks, the daily
session caps, the background "sessions per day" setting and the "today" counters are gone; old settings and stats
files that still hold them load normally and drop them on the next save. The plain all-time stats (pages, sessions, tracker requests reached and blocked, top tracker domains, per-persona
pages and trackers, the daily streak) are kept.

The persona catalogue, tracker list and request counter are shared with the other Chaff apps: `../shared/` holds
the originals and `test/shared-drift.test.js` fails when the copies here (`src/engine/personas.json`,
`src/engine/tracker-domains.json`, `validation/shared/counter.js`) differ from them.

## Tracker reach

A tracker is credited (stats, per-persona observations, top trackers, scans) only when its request
got an answer. Requests the network stops (a DNS filter answering 0.0.0.0, a refused or timed-out
connection, a blocker) are counted as blocked, not as fed. Activity and Validation show how many tracker
requests were reached vs blocked, overall, and say plainly when the network blocks most of them;
each activity entry carries the session's numbers. Code: `src/engine/reach.js`.

## Browsers

Chaff drives the installed browser through Playwright with a profile folder of its own for every persona
(`profiles\<persona>\`); it never downloads a browser and never opens your own profile.

- **Edge and Chrome** (and Chromium on Linux): every feature.
- **Firefox**: pick it in Settings > Browser, or it is used when neither Edge nor Chrome is installed. Chaff drives
  the installed Firefox over WebDriver BiDi (Playwright's `moz-firefox` channel); it is never Playwright's own
  patched Firefox. Each persona's Firefox profile is `profiles\<persona>\firefox\`, apart from its Edge or Chrome
  profile, so history does not carry over when you switch. Tracker counting works the same way (Playwright's
  request and response events, and `validation/shared/counter.js` for validation). Chromium switches have no
  Firefox meaning and are not passed; a visible Firefox window opens at Firefox's own size (Firefox has no window
  size switch outside headless mode).
  - Firefox must be at least as new as the version this build's Playwright targets (Firefox 159 for
    playwright-core 1.65). An older Firefox refuses a protocol command at launch; Chaff then says so in the session
    log and uses Edge or Chrome instead.
  - Edge or Chrome only, also when Firefox is picked: linked accounts (the network guard blocks service workers and
    uses Chromium features) and the Level 2 validation capture (Chromium's own network log). The Settings and
    Validation screens say so.
- **Edge's implicit sign-in.** Edge signs a new profile in to the Microsoft account Windows uses. Every Edge launch
  (persona profiles, scans, validation, the linked profile and its sign-in window) adds `msImplicitSignin` to a
  single `--disable-features` switch, merged with Playwright's own list, because Chromium keeps only the last such
  switch. Before a persona profile opens, Chaff reads its `Local State`: if Edge recorded an implicit sign-in or
  any profile in it has an account name, the persona's Edge/Chrome profile is deleted and starts fresh (its
  Firefox profile is kept). The log names the persona only, never the account. The linked profile is never reset:
  the Linked accounts screen says when it is signed in to the browser itself. Chaff does not change Edge policies or
  your own Edge.

## Linked accounts (optional, off by default)

The Linked accounts page (menu) lets you link real accounts (Google first; Microsoft, TikTok, LinkedIn, Pinterest
and X optional; Amazon and Meta not advised) so persona browsing also lands on your real advertising profile. Each
provider has a consent screen with its value, risk and terms; nothing runs until you tick it, click Link and sign in
yourself. Rules, all enforced in code (`src/linked/`):

- Signing in: Chaff opens Edge with only `--user-data-dir` pointing at `%APPDATA%\Chaff\linked\profile` (no
  automation, no DevTools port) and waits until you close it. On macOS it starts a new Chrome instance the same way
  (`open -n -W -a "Google Chrome" --args --user-data-dir=...`), with the profile under
  `~/Library/Application Support/Chaff/linked/profile`. On Linux it runs the Chrome, Edge or Chromium binary with
  only `--user-data-dir` (`~/.config/Chaff/linked/profile`) and, everywhere, `--disable-features=msImplicitSignin`.
  It refuses if that profile is already open.
- Linked sessions: every request passes a network guard that blocks non-GET navigations, ad-click URLs, account,
  settings, payment, cart, messaging and posting pages, and provider pages outside a per-provider allow-list
  (YouTube watch pages, Amazon product pages). Chaff never types, fills or submits forms, or clicks buttons; it
  only follows plain links. Service workers are blocked so nothing bypasses the guard.
- Limits: 4 sessions a day by default (at most 8), only 8:00-23:00, 45 minutes apart and 30 minutes away from
  anonymous sessions. Automated google.com searches are off unless you turn them on (3 a day at most).
- Signed in or not is read from cookie presence only, never values. A challenge page, an HTTP 429 or a sign-out
  pauses that provider until you resume it. Each provider has an activity log.
- Sensitive personas never run on linked accounts, and the linked profile is never used for scans, validation
  captures or reports.
- "Sign out & wipe" clears one provider's cookies and storage; "Wipe all linked accounts" deletes the profile. The
  uninstaller offers to delete it too.

## Tests

```powershell
npm test
npm run test:app
npm run test:live
npm run smoke -- sourdough-baker
```

- `npm test`: unit tests for every module (node:test), plus validation level 1 and the linked-session guard
  fixture tests (need Edge or Chrome, no internet; no real account is ever signed in). Level 1 also runs against
  Firefox when a new enough one is installed (it is skipped, with the reason, otherwise), and a real msedge launch
  checks that its command line carries one `--disable-features` with Playwright's features and `msImplicitSignin`.
- `npm run test:app`: starts the Electron app on a throwaway data folder, loads every window (no console errors
  allowed), checks the tray icon and calls every IPC channel. `-- --exe dist\win-unpacked\Chaff.exe` checks a build.
  In a Linux container add `-- --no-sandbox` (run it under `xvfb-run`); the app itself never disables the sandbox.
- `npm run test:live`: a real persona session and a search arrival against live sites (a few minutes).
- `npm run smoke`: one real persona session headless in `%TEMP%\chaff-smoke`; `--headed` to watch, `--scan` to
  follow it with an aged-vs-fresh scan.

## Validation

Does the noise reach the trackers? Four levels (see `VALIDATION.md` at the repository root):

1. Fixture site (`npm test`): made-up `.test` tracker hosts served locally; two independent counters (the app's
   request listener and `validation/shared/counter.js`) must match `fixture-site/manifest.json` exactly.
2. Live run with an independent capture (`npm run validate:live`): 3 persona sessions on ad-supported sites
   while the browser writes Chromium's own network log (`--log-net-log`, default capture mode, which leaves out
   cookies and credentials; deleted after reading). Checks that unique tracker domains agree within 10%, that
   third-party tracker ID cookies persist into the next run with the same values, and that ID-sync calls happen.
   Writes `validation/level2-windows-<date>.json` (cookie values hashed), with tracker reach and first-party
   tracker ID cookies. Both counters compare trackers that were actually reached. On a network that filters
   ad-tech hosts (a DNS ad blocker answers 0.0.0.0), when at least half of the tracker requests are stopped,
   a failing cookie or sync check is reported as inconclusive with the blocked counts (exit code 3).
3. Retargeting probe (in the app, Validation screen; off by default): personas view retailer pages once a day;
   twice a day the noise profiles and a fresh control profile load the same news and recipe pages, and the ads
   shown are read (never clicked; click URLs are never fetched). After 3-7 days a two-proportion test gives the
   verdict. `npm run validate:l3-dry` runs one seed and one probe cycle in a throwaway folder.
4. Your own browser (Validation screen): instructions and a tally you fill in by hand. Chaff never reads it.

`validation/shared/` holds the platform-neutral pieces (counter script, fixture site and server, test tracker
list) for the Android and iOS apps.

## Build the installer

```powershell
npm run dist
```

Writes `dist\Chaff-Setup-<version>.exe` (NSIS installer, per-user) and `dist\Chaff-Portable-<version>.exe`.
Builds are unsigned, so Windows SmartScreen will warn on first run.

## Build the Mac app

On a Mac (Xcode command line tools, Node.js 20+):

```sh
npm ci
npm test
npm run dist:mac
```

Writes `dist/Chaff-<version>-mac-arm64.dmg` and `-mac-x64.dmg` plus `.zip` copies of each. Do not upload
`dist/builder-debug.yml`: it holds local paths.

### Opening an unsigned Mac app (Gatekeeper)

The Mac build is not signed or notarized with an Apple developer ID (`scripts/adhoc-sign.js` only gives it an
ad-hoc signature, without any certificate, because Apple silicon will not run an app whose signature is
broken), so macOS will not open it with a double
click the first time ("cannot be opened because the developer cannot be verified"). Drag Chaff to Applications,
then right-click (or Control-click) it, choose **Open**, and click **Open** again in the dialog. macOS remembers
the choice. On recent macOS versions the dialog may only offer "Done": open System Settings > Privacy & Security,
scroll to the message about Chaff and click **Open Anyway**. An unsigned Mac app cannot update itself: when an
update is found Chaff opens the releases page instead.

## Build the Linux app

On Linux x64 (Node.js 20+):

```sh
npm ci
npm test
npm run dist:linux
```

Writes `dist/Chaff-<version>-linux-x86_64.AppImage` and `dist/chaff_<version>_amd64.deb`. The AppImage runs
without installing (`chmod +x`, then run it); the .deb installs Chaff as `chaff` with a menu entry
(`sudo apt install ./chaff_<version>_amd64.deb`). Neither is signed. The AppImage can update itself (Chaff's
"Download and install" offer); a .deb install is left to the package manager, so Chaff opens the releases page.

## Where things are kept

Everything is in `%APPDATA%\Chaff` on Windows, `~/Library/Application Support/Chaff` on macOS and `~/.config/Chaff`
on Linux (same layout;
the table uses Windows separators):

| Path | What |
|---|---|
| `settings.json` | All settings (plain JSON, read as data only) |
| `engine\persona-stats.json`, `activity-log.json` | All-time persona stats, activity log (`session-count.json` and `background-run-count.json` from older builds are no longer read) |
| `engine\persona-url-overrides.json`, `persona-url-failures.json`, `persona-removed-since-add.json`, `persona-tracker-observations.json` | Each persona's added/removed sites, 3-strike health, trackers seen per site |
| `engine\engine.log`, `engine\idle.log` | Session log, background scheduler log |
| `scans\*.json` | Scan stats, caught sites, priority trackers |
| `profiles\<persona>\`, `profiles\<persona>\firefox\` | Each persona's own Edge/Chrome profile, and its Firefox profile |
| `reports\<run>.json`, `reports\<run>-evidence\` | Saved scan reports, screenshots of flagged pages (Chaff's own profiles only) |
| `validation\` | Level 3 state, control profile and report, level 4 tally |
| `linked\profile\`, `linked\state.json`, `linked\activity-<provider>.json` | Linked-account browser profile, consents and pauses, per-provider activity log |

## What goes over the network

- Persona browsing: real sites, from your connection, in a real browser. That is the point. About a third of
  site visits start with a real Bing search for the site and a click on the result.
- After a session, one Bing (or DuckDuckGo) search for a persona topic to find a new site (Settings can turn it off).
  With both "Sometimes arrive through a search" and "Let personas find new sites" off, Chaff sends no traffic to
  search engines; all of that code is in `src/engine/search.js`.
- Linked accounts, only if you set them up: you sign in yourself, then linked sessions browse persona sites while
  signed in, as described above.
- Scans: shop and travel pages, with a persona's aged profile and with an empty profile.
- Validation probe, only if you turn it on: retailer and news/recipe pages, as described above.
- Update check against GitHub releases (haimiko/Chaff): off by default; when on, Chaff only tells you
  about a new version and downloads and installs it when you click.
- "Report an issue" opens the project's GitHub issues page in your browser.

No telemetry, no accounts, no developer server, no IP lookup.

## Code map

- `src/main.js`: tray, window, menu, single-instance lock, one-activity-at-a-time controller, IPC.
- `src/engine/`: personas (`personas.json`), session runner, search arrival and discovery (`search.js`), background
  scheduler, weighting, site health, tracker list.
- `src/linked/`: linked accounts: provider catalog (`providers.json`), request rules, rate limiter, sign-in detection,
  state and activity log, the profile window and wipe, the session guard and the linked session runner.
- `src/harness/`: scans (aged vs fresh profile), price extraction, price/tracker analysis.
- `src/validation/`: level 3 probe, ad reading, probe and seed lists.
- `src/core/`: data paths, JSON store, settings, stats, updates, and `platform.js` (everything that
  differs between Windows, macOS and Linux: browser order and paths, profile lock, login item and autostart, tray
  images and tray detection, idle detection, wording).
- `src/ui/`: the pages (plain HTML/CSS/JS, system fonts, strict CSP).
