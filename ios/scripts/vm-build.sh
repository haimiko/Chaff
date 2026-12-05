#!/bin/bash
# Builds and tests the iOS app on a Mac with Xcode. Run from the folder that holds ios/, shared/,
# android/shared/assets and desktop/validation/shared (the data copies are checked against them):
#
#   cd <build root> && bash ios/scripts/vm-build.sh [check|test|sim|device|scan|all]
#
# Outputs go to <build root>/out: test-summary.txt, the level 1 and WebKit timing reports,
# Chaff-unsigned.ipa (device build, not signed) and Chaff-simulator.app.zip.
# Build it in /private/tmp/chaff-ios: paths in binaries are mapped from there to /chaff.
set -euo pipefail
what="${1:-all}"
root="$(pwd -P)"
out="$root/out"
dd="$root/build"
mkdir -p "$out"
cd "$root/ios"

short="${root#/private}"  # /private/tmp/x is also reached as /tmp/x
common=(-project Chaff.xcodeproj -scheme Chaff -derivedDataPath "$dd" CHAFF_BUILD_ROOT="$root" CHAFF_BUILD_ROOT_SHORT="$short" COMPILER_INDEX_STORE_ENABLE=NO)

sim_udid() {
  xcrun simctl list devices available -j | /usr/bin/python3 -c '
import json, sys
d = json.load(sys.stdin)["devices"]
best = None
for rt, devs in d.items():
    if "iOS" not in rt: continue
    for x in devs:
        if x.get("isAvailable") and x["name"].startswith("iPhone"):
            best = x["udid"]
print(best or "")'
}

run_tests() {
  local udid; udid="$(sim_udid)"
  [ -n "$udid" ] || { echo "no iPhone simulator available"; exit 2; }
  xcrun simctl boot "$udid" 2>/dev/null || true
  rm -rf "$out/tests.xcresult"
  set +e
  TEST_RUNNER_CHAFF_REPO="$root" xcodebuild test "${common[@]}" -configuration Debug \
    -destination "platform=iOS Simulator,id=$udid" -resultBundlePath "$out/tests.xcresult" > "$out/test.log" 2>&1
  local rc=$?
  set -e
  grep -E "Test Suite '.*' (passed|failed)|Executed [0-9]+ test|error:|failed \(|XCTAssert|\*\* TEST" "$out/test.log" | tail -80 > "$out/test-summary.txt" || true
  grep -E "^REPORT " -A60 "$out/test.log" > "$out/reports.txt" || true
  local data; data="$(xcrun simctl get_app_container "$udid" app.chaff.ios data 2>/dev/null || true)"
  if [ -n "$data" ] && [ -d "$data/Documents/validation" ]; then cp "$data/Documents/validation/"*.json "$out/" 2>/dev/null || true; fi
  echo "tests exit code: $rc" >> "$out/test-summary.txt"
  return $rc
}

build_sim() {
  xcodebuild build "${common[@]}" -configuration Release -sdk iphonesimulator -destination "generic/platform=iOS Simulator" \
    CODE_SIGNING_ALLOWED=NO > "$out/sim-build.log" 2>&1
  local app="$dd/Build/Products/Release-iphonesimulator/Chaff.app"
  rm -f "$out/Chaff-simulator.app.zip"
  (cd "$(dirname "$app")" && /usr/bin/ditto -c -k --norsrc --noextattr --keepParent Chaff.app "$out/Chaff-simulator.app.zip")
}

build_device() {
  xcodebuild build "${common[@]}" -configuration Release -sdk iphoneos -destination "generic/platform=iOS" \
    CODE_SIGNING_ALLOWED=NO CODE_SIGNING_REQUIRED=NO CODE_SIGN_IDENTITY="" > "$out/device-build.log" 2>&1
  local app="$dd/Build/Products/Release-iphoneos/Chaff.app"
  local stage="$root/ipa-stage"
  rm -rf "$stage" && mkdir -p "$stage/Payload"
  /usr/bin/ditto --norsrc --noextattr "$app" "$stage/Payload/Chaff.app"
  rm -f "$out/Chaff-unsigned.ipa"
  (cd "$stage" && /usr/bin/zip -qry -X "$out/Chaff-unsigned.ipa" Payload)
}

# Looks for anything that identifies the build machine in the built apps.
scan() {
  local tmp="$root/scan" me host; me="$(id -un)"; host="$(hostname -s)"
  rm -rf "$tmp" && mkdir -p "$tmp/ipa" "$tmp/sim"
  (cd "$tmp/ipa" && unzip -q "$out/Chaff-unsigned.ipa")
  (cd "$tmp/sim" && unzip -q "$out/Chaff-simulator.app.zip")
  {
    echo "scan for: user, host, /Users/, home paths, build root"
    # The user name as a whole word (the project's public GitHub owner name contains it as a prefix).
    local n; n=$( { grep -r -a -l -E -- "(^|[^A-Za-z0-9])$me([^A-Za-z0-9]|\$)" "$tmp" 2>/dev/null || true; } | wc -l | tr -d ' ')
    echo "  '<user>' (whole word) -> $n files"
    for pat in "$host" "/Users/" "/tmp/chaff-ios" "$root"; do
      n=$( { grep -r -a -l -F -- "$pat" "$tmp" 2>/dev/null || true; } | wc -l | tr -d ' ')
      local shown="${pat//$host/<host>}"; shown="${shown//$me/<user>}"
      echo "  '$shown' -> $n files"
    done
    echo "dSYMs: $(find "$tmp" -name '*.dSYM' | wc -l | tr -d ' ')"
    echo "ipa size: $(stat -f %z "$out/Chaff-unsigned.ipa") bytes; sim zip: $(stat -f %z "$out/Chaff-simulator.app.zip") bytes"
    echo "device binary: $(file -b "$tmp/ipa/Payload/Chaff.app/Chaff")"
  } > "$out/scan.txt"
  rm -rf "$tmp"
}

check_shared() { bash "$root/ios/scripts/check-shared.sh" "$root" | tee "$out/check-shared.txt"; }

case "$what" in
  check) check_shared ;;
  test) check_shared; run_tests ;;
  sim) build_sim ;;
  device) build_device ;;
  scan) scan ;;
  all) check_shared; rc=0; run_tests || rc=$?; build_sim; build_device; scan; exit $rc ;;
esac
