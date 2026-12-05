# Validation level 2 on Android: live run with an independent capture

Level 2 (see `VALIDATION.md` at the repository root) runs three persona sessions on live sites and
checks the app's own tracker counts against a capture taken outside the app. On Android the
independent capture is `mitmproxy` on the computer running the emulator.

The app half runs on its own and writes its report. The capture half is manual, using the steps
below.

## What the app does (debug builds only)

Tools → Validation → **Run live validation** (or the instrumented `LiveRunsTest` with
`-Pandroid.testInstrumentationRunnerArguments.live=true`):

- 3 persona sessions (non-sensitive personas) in their own profiles, with the shared `counter.js`
  injected into every frame;
- check 1 inside the app: unique tracker domains from the request hook vs. the in-page Resource
  Timing counter, within 10% per session;
- check 2: tracker ID cookies in the persona profile after the run, and whether the same values
  are still there after the next run. Values are hashed (SHA-256, first 12 hex characters) and
  never stored;
- check 3: ID-sync calls (a request from one classified tracker to another carrying an ID-like
  parameter);
- writes `files/validation/level2-android-<date>.json` in the app's storage. The **Share** button
  exports it through the system share sheet. Each session has `startedUtc`, `finishedUtc` and
  its tracker domain list, which the capture comparison uses.

The release build has no live validation button and does not trust user-installed CAs.

## Independent capture with mitmproxy (emulator)

1. Install mitmproxy on the computer, then run it once so it creates its CA
   (`~/.mitmproxy/mitmproxy-ca-cert.cer`).
2. Start the capture with the addon in this folder. It records only time, host and path: no
   query strings, headers, cookies or bodies.

   ```
   mitmdump -s mitm_hosts.py --set hosts_out=capture.jsonl --listen-port 8080
   ```

3. Start the emulator with its proxy pointed at it. Emulator proxy settings are resolved on the
   computer, so `localhost` here means the computer:

   ```
   emulator -avd <your AVD> -http-proxy localhost:8080
   ```

4. Trust the mitmproxy CA as a **user** certificate on the emulator. Copy the file:

   ```
   adb push ~/.mitmproxy/mitmproxy-ca-cert.cer /sdcard/Download/
   ```

   Then go to Settings → Security & privacy → More security settings → Encryption & credentials →
   Install a certificate → CA certificate, and pick the file. Only the **debug** build trusts it:
   `app/src/debug/res/xml/network_security_config.xml` adds user CAs, and release uses the
   platform default (system CAs only).
5. In the debug app, run Tools → Validation → **Run live validation**. Wait for "report written",
   then share the report to the computer, or pull it from a debuggable build:

   ```
   adb exec-out run-as app.chaff.android cat files/validation/level2-android-<date>.json > level2-android-<date>.json
   ```

6. Stop mitmdump (Ctrl+C) and compare:

   ```
   python compare_mitm.py level2-android-<date>.json capture.jsonl
   ```

   The script classifies the captured hosts with the app's own `shared/assets/trackers.json`,
   inside each session's time window, and prints the per-session agreement and the domains only
   one side saw. Exit code 0 means every session agreed within 10%.
7. Clean up: restart the emulator without `-http-proxy`, then remove the CA under Encryption &
   credentials → User credentials.

## Notes

- Sessions are serial, so the time windows do not overlap. Anything else the emulator does in the
  same minutes, such as Play services or other apps, is only counted if it hits a listed tracker
  domain. To keep it quiet, leave the emulator idle during the run.
- Requests that WebView serves from its HTTP cache never reach the proxy. The app's hook sees
  them, so a few `appOnly` domains are normal, and the 10% tolerance allows for them.
- Do not commit `capture.jsonl` or the report. They hold browsing times and the tracker domains a
  persona met. They hold no cookie values or IDs.
- Check the report's `trackerReach` first. If most tracker contacts never connected (a DNS ad
  blocker or filter on the network), trackers cannot set cookies or sync IDs, and those checks
  show "inconclusive". Run on a network without such a filter to test them.

## Cookie diagnostic (DevTools)

`cookie_devtools.js` shows, for every tracker response, the cookies it tried to set (names and
attributes only), whether Chromium stored or refused each one and why, what happened to each
tracker request (status, cache, connection refused…) and which cookies the profile holds. Usage
is in the script's header. It needs a debug build and Node 22+.

