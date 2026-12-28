#!/usr/bin/env python3
"""
BetterTPLmap local server (Python standard library only).

- Serves the static site from this folder.
- Proxies the three official GTT GTFS-Realtime feeds under /api/rt/<name>
  (the feeds send no CORS headers, so browsers cannot call them directly
  from another origin). Responses are cached for 10 seconds.
- On startup, if data/network.json is not for today, it rebuilds the static
  data from the official GTT GTFS feed (tools/build_data.py). Use
  --no-refresh to skip that.

Usage: python3 server.py [--port 8080] [--open] [--no-refresh]
"""
import argparse, json, mimetypes, sys, threading, time, urllib.request, webbrowser
from datetime import datetime
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from zoneinfo import ZoneInfo

ROOT = Path(__file__).resolve().parent
FEEDS = {
    "vehicle_position": "https://percorsieorari.gtt.to.it/das_gtfsrt/vehicle_position.aspx",
    "trip_update": "https://percorsieorari.gtt.to.it/das_gtfsrt/trip_update.aspx",
    "alerts": "https://percorsieorari.gtt.to.it/das_gtfsrt/alerts.aspx",
}
CACHE_TTL = 10
_cache = {}
_cache_lock = threading.Lock()


def fetch_feed(name):
    now = time.time()
    with _cache_lock:
        hit = _cache.get(name)
        if hit and now - hit[0] < CACHE_TTL:
            return hit[1]
    req = urllib.request.Request(FEEDS[name], headers={
        "User-Agent": "BetterTPLmap (non-commercial, data: GTT S.p.A.)",
        "Accept": "application/octet-stream",
    })
    with urllib.request.urlopen(req, timeout=20) as resp:
        data = resp.read()
    with _cache_lock:
        _cache[name] = (now, data)
    return data


def maybe_refresh_data():
    network = ROOT / "data" / "network.json"
    today = datetime.now(ZoneInfo("Europe/Rome")).strftime("%Y%m%d")
    stale = True
    if network.is_file():
        try:
            stale = json.loads(network.read_text())["meta"]["service_date"] != today
        except Exception:
            stale = True
    if not stale:
        print("[server] dati statici già di oggi")
        return
    print("[server] dati statici da aggiornare: scarico il GTFS ufficiale GTT…")
    sys.path.insert(0, str(ROOT / "tools"))
    import build_data
    old_argv = sys.argv
    sys.argv = ["build_data.py"]
    try:
        build_data.main()
    except Exception as e:
        print(f"[server] aggiornamento fallito ({e}); uso i dati esistenti")
    finally:
        sys.argv = old_argv


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, fmt, *args):
        if "/api/rt/" not in self.path:
            sys.stderr.write("[server] %s\n" % (fmt % args))

    def do_GET(self):
        self._handle()

    def do_HEAD(self):
        self._handle(head=True)

    def _send(self, status, content_type, data, head=False):
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        if not head:
            self.wfile.write(data)

    def _handle(self, head=False):
        path = self.path.split("?")[0]
        if path.startswith("/api/rt/"):
            name = path.removeprefix("/api/rt/")
            if name not in FEEDS:
                return self._send(404, "text/plain", b"unknown feed", head)
            try:
                return self._send(200, "application/octet-stream", fetch_feed(name), head)
            except Exception as e:
                return self._send(502, "text/plain", f"feed non raggiungibile: {e}".encode(), head)
        local = (ROOT / path.lstrip("/")).resolve()
        if ROOT not in local.parents and local != ROOT:
            return self._send(403, "text/plain", b"forbidden", head)
        if local.is_dir():
            local = local / "index.html"
        if not local.is_file():
            return self._send(404, "text/plain", b"not found", head)
        ctype = mimetypes.guess_type(str(local))[0] or "application/octet-stream"
        if local.suffix == ".js":
            ctype = "text/javascript; charset=utf-8"
        elif local.suffix in (".html", ".css", ".json"):
            ctype += "; charset=utf-8"
        return self._send(200, ctype, local.read_bytes(), head)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--port", type=int, default=8080)
    ap.add_argument("--open", action="store_true")
    ap.add_argument("--no-refresh", action="store_true", help="don't rebuild static data if stale")
    args = ap.parse_args()
    if not args.no_refresh:
        maybe_refresh_data()
    server = ThreadingHTTPServer(("127.0.0.1", args.port), Handler)
    url = f"http://localhost:{args.port}/"
    print(f"[server] BetterTPLmap — Turin edition su {url}  (Ctrl+C per fermare)")
    if args.open:
        threading.Timer(0.6, webbrowser.open, args=(url,)).start()
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\n[server] fermato")


if __name__ == "__main__":
    main()
