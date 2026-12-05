# Chaff for Windows

Chaff buries your real browsing in noise. It runs 22 made-up personas (a beekeeper, an opera buff, a model
rocketeer...) through the installed Microsoft Edge (or Google Chrome), each in its own browser profile, so the
trackers and data brokers profiling your connection collect interests that are not yours. It can also scan shop
pages with a temporary copy of your own browser profile next to an empty one, to see which trackers follow you
and whether prices differ.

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
Left-click the tray icon to open the window.

## Smoke test

```powershell
npm run smoke -- sourdough-baker
```

Runs one real persona session headless against live sites, in a throwaway data folder
(`%TEMP%\chaff-smoke`), and prints pages, tracker hits, points and site health. Add `--headed` to watch it.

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
| `settings.json` | All settings (plain JSON) |
| `engine\persona-stats.json`, `session-count.json`, `background-run-count.json`, `activity-log.json` | Persona stats, daily budgets, activity log |
| `engine\persona-url-overrides.json`, `persona-url-failures.json`, `persona-removed-since-add.json`, `persona-tracker-observations.json` | Each persona's added/removed sites, 3-strike health, trackers seen per site |
| `engine\engine.log`, `engine\idle.log` | Session log, background scheduler log |
| `scans\*.json` | Scan stats, caught sites, priority trackers |
| `profiles\<persona>\` | Each persona's own browser profile |
| `reports\<run>.json`, `reports\<run>-evidence\` | Saved scan reports, screenshots of flagged pages |

## What goes over the network

- Persona browsing: real sites, from your connection, in a real browser. That is the point.
- After a session, one Bing (or DuckDuckGo) search for a persona topic to find a new site (Settings can turn it off).
- Scans: shop and travel pages, with your profile copy and with an empty profile.
- Off unless you turn them on: ipinfo.io lookup per scan, update checks against a feed you supply, sending caught
  sites or feedback to an endpoint you supply (only when you click).

No telemetry, no accounts, no developer server.

## Code map

- `src/main.js`: tray, window, menu, single-instance lock, one-activity-at-a-time controller, IPC.
- `src/engine/`: personas (`personas.json`), session runner, background scheduler, weighting, site health, tracker list.
- `src/harness/`: scans (real vs fresh profile), price extraction, price/tracker analysis.
- `src/core/`: data paths, JSON store, settings, stats/points/ranks, optional reporting and updates.
- `src/ui/`: the pages (plain HTML/CSS/JS, system fonts, strict CSP).
