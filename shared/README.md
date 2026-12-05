# shared/

Data every Chaff platform ships, so all apps offer the same personas and count trackers the same way.

| File            | Copied to (byte for byte)                                                                |
|-----------------|------------------------------------------------------------------------------------------|
| `personas.json` | `desktop/src/engine/personas.json`, `android/shared/assets/personas.json`, `ios/Chaff/ChaffData/personas.json` |
| `trackers.json` | `desktop/src/engine/tracker-domains.json`, `android/shared/assets/trackers.json`, iOS data folder |
| `counter.js`    | `desktop/validation/shared/counter.js`, `android/shared/assets/validation/counter.js`, iOS data folder |

Change a file here, then copy it to every platform. Each platform has a test that fails when its copy
differs from the file here (line endings are ignored).

`personas.json` (version 3): `id`, `name`, `icon` (desktop icon name), `emoji` (phone apps), `blurb`,
`sensitive`, `defaultOn`, `urls`, `searches`. Every persona is available; `defaultOn` marks the six that
are on after a fresh install. Sensitive personas are never on by default.
