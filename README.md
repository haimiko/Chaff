# Chaff

Chaff is a source-available browsing-noise generator. Ad trackers and data brokers build a profile of
you from the sites your network visits. Chaff runs a separate, app-owned browser that browses as a
rotating cast of made-up personas (a birder, a home baker, a fly fisher...), so the profile built about
your connection fills up with plausible interests that aren't yours.

It is an independent, clean-room alternative to FrankOS. It shares no code, text or artwork with
FrankOS and is not affiliated with it.

## Platforms

| Platform | Folder     | Status |
|----------|------------|--------|
| Windows  | `desktop/` | pre-release [0.1.0](https://github.com/haimiko/Chaff/releases/tag/desktop-v0.1.0): x64 installer and portable .exe, unsigned |
| macOS    | `desktop/` | pre-release [0.1.0](https://github.com/haimiko/Chaff/releases/tag/desktop-v0.1.0): Apple silicon and Intel, .dmg and .zip, unsigned |
| Linux    | `desktop/` | pre-release [0.1.0](https://github.com/haimiko/Chaff/releases/tag/desktop-v0.1.0): x86_64 AppImage and .deb, unsigned |
| Android  | `android/` | pre-release [0.1.2](https://github.com/haimiko/Chaff/releases/tag/android-v0.1.2): APK for Android 8.0 or later, debug-signed |
| iOS      | `ios/`     | in progress (no download: iOS apps can only be installed through the App Store or TestFlight) |

Windows, macOS and Linux are one Electron app. Downloads are on the
[releases page](https://github.com/haimiko/Chaff/releases). A pre-release works but is still being
tested; expect rough edges.

## Features

- **Personas**: 30 made-up people, each with their own sites and searches, the same on every
  platform. All of them are available from the start and you choose which ones run. Six everyday
  ones are on after installing (Sourdough Baker, Suburban Homeowner, Houseplant Parent, Fly Fisher,
  Amateur Astronomer, Chess Club Regular). Personas in sensitive categories (health, pregnancy, finance) are
  never on until you turn them on.
- **Noise sessions**: visits persona sites and runs real searches, reads pages for a few seconds and
  follows a couple of same-site links. It never logs in, fills forms, buys anything or downloads files.
- **Background mode**: runs sessions while the computer is idle (on phones, spread over the day), one at a
  time with a random gap between them. There is no daily limit.
- **Browsers**: on Windows, macOS and Linux Chaff drives a browser you already have: Edge, Chrome or Firefox
  (159 or later), plus Chromium on Linux. It downloads no browser, and Edge persona profiles are kept signed
  out of your Windows Microsoft account. The phone apps use the system web view.
- **Mixed session**: one long session mixing pages from every persona.
- **Price check**: compares prices and trackers seen by a persona-aged profile against a fresh
  one on retail and travel sites, to spot personalised pricing.
- **Stats**: pages visited, tracker requests that connected or were blocked, top tracker domains and a
  daily streak. There are no points, ranks or locked features.
- **Site health**: sites that fail three times in a row are dropped.
- **Control**: notification-area icon on Windows, menu-bar icon on macOS, tray icon on Linux, and a
  notification with controls on Android.

## Privacy

- Chaff never opens or copies your own browser profile, cookies, passwords or history. All noise
  runs in a separate profile that Chaff owns.
- Nothing is sent to the developers: no telemetry, accounts or analytics.
- The only network traffic is the noise browsing itself and, if you enable it, the update check
  against this repository's GitHub releases.
- Chaff doesn't hide that it is automated. Sites that block automated browsers are skipped.

## Building

| Folder     | What it is                                              | How to build |
|------------|---------------------------------------------------------|--------------|
| `desktop/` | Windows, macOS and Linux app (Electron)                 | `desktop/README.md` |
| `android/` | Android app (Kotlin, Jetpack Compose)                   | `android/README.md` |
| `ios/`     | iOS app (SwiftUI), needs a Mac with Xcode               | `ios/README.md` |
| `shared/`  | persona list, tracker list and tracker counter that every app ships an exact copy of | `shared/README.md` |

How each app is checked against real tracker traffic: `VALIDATION.md`. Optional linked accounts:
`LINKED-ACCOUNTS.md`.

## Responsible use

Noise browsing loads real pages from your network and adds load to the sites it visits. Keep the
intensity reasonable, and check that automated browsing is allowed on your network.

## License

Chaff Source-Available License 1.0 (see `LICENSE`). In short:

- You may use, copy and modify Chaff for free, for non-commercial purposes.
- If you redistribute it, modified or not, you must share the complete source under the same license.
- You may not sell it or use it commercially without written permission from the repository owner.
  Contact them through https://github.com/haimiko/Chaff.

This is a source-available license, not an OSI-approved open-source license.
