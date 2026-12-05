"""Validation level 2, check 1: the app's tracker counts against an independent mitmproxy capture.

    python compare_mitm.py level2-android-<date>.json capture.jsonl [trackers.json]

For each session in the app's report, the capture lines inside that session's start/finish time
are classified with the same tracker list the app uses (host suffix rules and host+path rules),
and the unique tracker domains are compared. Pass: they agree within 10% for every session.
The capture comes from mitm_hosts.py (host and path only).
"""
import json
import os
import sys
from datetime import datetime

TOLERANCE = 0.10


def load_trackers(path):
    domains = json.load(open(path, encoding="utf-8"))["domains"]
    host_rules, path_rules = set(), []
    for key in domains:
        if "/" in key:
            h, p = key.split("/", 1)
            path_rules.append((h, "/" + p))
        else:
            host_rules.add(key)
    return host_rules, path_rules


def classify(host, path, rules):
    host_rules, path_rules = rules
    host = host.lower().rstrip(".")
    for h, p in path_rules:
        if (host == h or host.endswith("." + h)) and path.startswith(p):
            return h + p
    parts = host.split(".")
    for i in range(len(parts) - 1):
        suffix = ".".join(parts[i:])
        if suffix in host_rules:
            return suffix
    return None


def ts(iso):
    return datetime.fromisoformat(iso.replace("Z", "+00:00")).timestamp()


def agreement(a, b):
    if not a and not b:
        return 1.0
    return min(len(a), len(b)) / max(len(a), len(b))


def main():
    if len(sys.argv) < 3:
        sys.exit(__doc__)
    report = json.load(open(sys.argv[1], encoding="utf-8"))
    here = os.path.dirname(os.path.abspath(__file__))
    trackers = sys.argv[3] if len(sys.argv) > 3 else os.path.join(here, "..", "shared", "assets", "trackers.json")
    rules = load_trackers(trackers)
    lines = [json.loads(l) for l in open(sys.argv[2], encoding="utf-8") if l.strip()]
    results, ok = [], True
    for s in report.get("sessions", []):
        start, end = ts(s["startedUtc"]) - 2, ts(s["finishedUtc"]) + 2
        cap = {d for l in lines if start <= l["t"] <= end for d in [classify(l["host"], l["path"], rules)] if d}
        app = set(s.get("app", {}).get("domains", []))
        ag = agreement(app, cap)
        passed = ag >= 1 - TOLERANCE
        ok &= passed
        results.append({
            "persona": s["persona"], "app": len(app), "capture": len(cap), "agreement": round(ag * 100, 1),
            "appOnly": sorted(app - cap), "captureOnly": sorted(cap - app), "pass": passed,
        })
    out = {"check": "independentCapture", "rule": "unique tracker domains, app vs mitmproxy, within 10%", "sessions": results, "pass": ok and bool(results)}
    print(json.dumps(out, indent=2))
    sys.exit(0 if out["pass"] else 1)


if __name__ == "__main__":
    main()
