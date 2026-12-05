# Chaff for Windows

Chaff buries your real browsing in noise. It runs 26 made-up personas (a beekeeper, an opera buff, a model
rocketeer...) through the installed Microsoft Edge (or Google Chrome), each in its own browser profile, so the
trackers and data brokers profiling your connection collect interests that are not yours. It can also scan shop
pages with a persona's aged profile next to a fresh, empty one, to see which trackers react and whether prices
differ.

Chaff never opens, copies or reads your own browser profile, never signs in anywhere, never clicks ads or fills
forms, and never tries to get past a bot check: a site that shows one gets a strike and is dropped after three.
It does not disguise the browser (no spoofed user agent, device or referrer).

## Requirements

- Windows 10 or 11, x64.
- Microsoft Edge (preinstalled on Windows) or Google Chrome. No browser download is needed.
- To build from source: Node.js 20+.

## Run from source

```powershell
npm install
npm start
```

If `npm start` says Electron failed to install, run `node node_modules/electron/install.js` once.

Chaff lives in the notification area: closing the window keeps it running; quit from the tray icon's menu.
Left-click the tray icon to open the window. Only one copy runs at a time.

## Personas

Two personas are unlocked at the start; the rest unlock with points (points come only from pages actually
visited, trackers fed, scans and flagged prices). Each persona can be switched off in Settings or its card.
Three personas cover sensitive subjects (gut health, expecting a baby, day trading): they are labelled
"sensitive" and stay off until you switch them on.

## Tests

```powershell
npm test
npm run test:app
npm run test:live
npm run smoke -- sourdough-baker
```

- `npm test`: unit tests for every module (node:test), plus validation level 1 (needs Edge or Chrome, no internet).
- `npm run test:app`: starts the Electron app on a throwaway data folder, loads every window (no console errors
  allowed), checks the tray icon and calls every IPC channel. `-- --exe dist\win-unpacked\Chaff.exe` checks a build.
- `npm run test:live`: a real persona session and a search arrival against live sites (a few minutes).
- `npm run smoke`: one real persona session headless in `%TEMP%\chaff-smoke`; `--headed` to watch, `--scan` to
  follow it with an aged-vs-fresh scan.

## Validation

Does the noise reach the trackers? Four levels (see `VALIDATION.md` at the repository root):

1. Fixture site (`npm test`): made-up `.test` tracker hosts served locally; two independent counters (the app's
   request listener and `validation/shared/counter.js`) must match `fixture-site/manifest.json` exactly.
2. Live run with an independent capture (`npm run validate:live`): 3 persona sessions with a context-level HAR
   (bodies left out, deleted after reading). Checks that unique tracker domains agree within 10%, that third-party
   tracker ID cookies persist into the next run with the same values, and that ID-sync calls happen. Writes
   `validation/level2-windows-<date>.json` (cookie values hashed).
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

## Where things are kept

Everything is in `%APPDATA%\Chaff`:

| Path | What |
|---|---|
| `settings.json` | All settings (plain JSON, read as data only) |
| `engine\persona-stats.json`, `session-count.json`, `background-run-count.json`, `activity-log.json` | Persona stats, daily budgets, activity log |
| `engine\persona-url-overrides.json`, `persona-url-failures.json`, `persona-removed-since-add.json`, `persona-tracker-observations.json` | Each persona's added/removed sites, 3-strike health, trackers seen per site |
| `engine\engine.log`, `engine\idle.log` | Session log, background scheduler log |
| `scans\*.json` | Scan stats, caught sites, priority trackers |
| `profiles\<persona>\` | Each persona's own browser profile |
| `reports\<run>.json`, `reports\<run>-evidence\` | Saved scan reports, screenshots of flagged pages (Chaff's own profiles only) |
| `validation\` | Level 3 state, control profile and report, level 4 tally |

## What goes over the network

- Persona browsing: real sites, from your connection, in a real browser. That is the point. About a third of
  site visits start with a real Bing search for the site and a click on the result.
- After a session, one Bing (or DuckDuckGo) search for a persona topic to find a new site (Settings can turn it off).
- Scans: shop and travel pages, with a persona's aged profile and with an empty profile.
- Validation probe, only if you turn it on: retailer and news/recipe pages, as described above.
- Update check against GitHub releases (fexare/myOpenFrankOS): off by default; when on, Chaff only tells you
  about a new version and downloads and installs it when you click.
- "Report an issue" opens the project's GitHub issues page in your browser.

No telemetry, no accounts, no developer server, no IP lookup.

## Code map

- `src/main.js`: tray, window, menu, single-instance lock, one-activity-at-a-time controller, IPC.
- `src/engine/`: personas (`personas.json`), session runner, background scheduler, weighting, site health, tracker list.
- `src/harness/`: scans (aged vs fresh profile), price extraction, price/tracker analysis.
- `src/validation/`: level 3 probe, ad reading, probe and seed lists.
- `src/core/`: data paths, JSON store, settings, stats/points/ranks, updates.
- `src/ui/`: the pages (plain HTML/CSS/JS, system fonts, strict CSP).
