"""Zero-install API server (standard library only): same endpoints and JSON as backend/app.py.

Run from the repo root:
    AIS_DB="/path/to/ais_lng.sqlite" python -m backend.devserver          # port 8000
    python -m backend.devserver --port 8001
"""
import argparse
import json
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse

from .live_prices import REFRESH_SECONDS
from .service import Service

svc = None


class Handler(BaseHTTPRequestHandler):
    def _send(self, status, body):
        data = json.dumps(body).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_OPTIONS(self):
        self._send(204, {})

    def _mmsi(self, q):
        try:
            return int(q["mmsi"][0])
        except (KeyError, ValueError, IndexError):
            return None

    def do_GET(self):
        url = urlparse(self.path)
        q = parse_qs(url.query)
        path = url.path.rstrip("/")
        if path == "/api/ships":
            return self._send(200, svc.ships())
        if path == "/api/routes":
            return self._send(200, svc.get_route_states())
        if path == "/api/contract":
            res = svc.contract_pricing()
            return self._send(200 if res else 404, res or {"detail": "needs data/prices_monthly.csv"})
        if path == "/api/backtest":
            res = svc.backtest()
            return self._send(200 if res else 404, res or {"detail": "needs data/prices_monthly.csv"})
        if path == "/api/route_notes":
            return self._send(200, svc.route_notes())
        if path == "/api/prices":
            return self._send(200, svc.price_status())
        if path == "/api/replay":
            return self._send(200, svc.replay())
        if path == "/api/sync":
            return self._send(200, svc.sync())
        if path == "/api/predicted":
            return self._send(200, svc.predicted())
        if path == "/api/route_lines":
            return self._send(200, svc.route_lines())
        if path in ("/api/recommendations", "/api/explain"):
            mmsi = self._mmsi(q)
            if mmsi is None:
                return self._send(400, {"detail": "mmsi query parameter required"})
            fn = svc.recommendations if path == "/api/recommendations" else svc.explain
            return self._send(200, fn(mmsi))
        if path.startswith("/api/events/"):
            ev = svc.event(path.rsplit("/", 1)[-1])
            return self._send(200, ev) if ev is not None else self._send(404, {"detail": "no such event yet"})
        return self._send(404, {"detail": "not found"})

    def do_POST(self):
        path = urlparse(self.path).path.rstrip("/")
        handlers = {"/api/routes": svc.set_route_states, "/api/prices": svc.set_shocks}
        if path not in handlers:
            return self._send(404, {"detail": "not found"})
        try:
            n = int(self.headers.get("Content-Length", 0))
            body = json.loads(self.rfile.read(n) or b"{}")
            return self._send(200, handlers[path](body))
        except (ValueError, json.JSONDecodeError) as e:
            return self._send(400, {"detail": str(e)})

    def log_message(self, fmt, *args):
        pass


def main():
    global svc
    ap = argparse.ArgumentParser()
    ap.add_argument("--port", type=int, default=8000)
    args = ap.parse_args()
    svc = Service.from_env()
    print(f"API on http://localhost:{args.port}/api/ships  (AIS_DB={svc.db_path})")
    print("Live prices: " + (f"on, refreshing every {REFRESH_SECONDS}s (LIVE_PRICES=0 to switch off)" if svc.live else "off"))
    ThreadingHTTPServer(("0.0.0.0", args.port), Handler).serve_forever()


if __name__ == "__main__":
    main()
