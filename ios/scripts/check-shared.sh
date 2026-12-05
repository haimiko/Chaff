#!/bin/bash
# Fails when a data file in Chaff/ChaffData differs from the shared source it was copied from.
# Line endings are ignored (CRLF and LF count as the same). Run from the folder that holds ios/
# and shared/ (the repository root); vm-build.sh runs it before building.
set -euo pipefail
root="${1:-$(pwd)}"
data="$root/ios/Chaff/ChaffData"
pairs=(
  "personas.json:shared/personas.json"
  "trackers.json:shared/trackers.json"
  "validation/counter.js:shared/counter.js"
  "page.js:android/shared/assets/page.js"
  "validation/adscan.js:android/shared/assets/validation/adscan.js"
  "validation/probes.json:android/shared/assets/validation/probes.json"
)
bad=0
for pair in "${pairs[@]}"; do
  mine="${pair%%:*}"; source="${pair#*:}"
  if [ ! -f "$root/$source" ]; then echo "missing source: $source"; bad=1; continue; fi
  if ! cmp -s <(tr -d '\r' < "$data/$mine") <(tr -d '\r' < "$root/$source"); then
    echo "differs: ios/Chaff/ChaffData/$mine vs $source"; bad=1
  fi
done
if [ "$bad" -ne 0 ]; then echo "Copy the shared files into ios/Chaff/ChaffData unchanged."; exit 1; fi
echo "shared data files: all ${#pairs[@]} copies match"
