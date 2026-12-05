"""mitmproxy addon for validation level 2 on Android.

Writes one JSON line per request: time (UTC seconds), host and path. Query strings, headers,
cookies and bodies are never written, so the capture holds no IDs or personal data.

    mitmdump -s mitm_hosts.py --set hosts_out=capture.jsonl
"""
import json
import time

from mitmproxy import ctx


class HostLog:
    def load(self, loader):
        loader.add_option("hosts_out", str, "capture.jsonl", "where to write host/path lines")

    def running(self):
        self.out = open(ctx.options.hosts_out, "a", encoding="utf-8")

    def request(self, flow):
        r = flow.request
        self.out.write(json.dumps({"t": time.time(), "host": r.pretty_host, "path": r.path.split("?", 1)[0]}) + "\n")
        self.out.flush()

    def done(self):
        self.out.close()


addons = [HostLog()]
