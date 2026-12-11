"""Serve the app locally, with a small API that runs scouts from the browser.

  .venv/bin/python pipeline/serve.py [port]

GET  /api/status              what's configured (Claude credentials, OpenAlex key)
POST /api/scout               {"company": "ramp", "steer": "...", "lenses": 4}
GET  /api/scout/<job>?since=N  progress events since N; done, error, summary

Only answers on 127.0.0.1, only to requests addressed to this host, and only to
JSON posts, so another website open in the browser can't start a paid run.
Caching is off so edits show on reload.
"""
import functools
import http.server
import importlib.util
import json
import os
import sys
import threading
import time
import traceback
import urllib.parse
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
WEB = ROOT / "web"
sys.path.insert(0, str(ROOT / "pipeline"))
import env  # noqa: E402

env.load()
JOBS = {}
LOCK = threading.Lock()


def status():
    sdk = importlib.util.find_spec("anthropic") is not None
    running = next((j["id"] for j in JOBS.values() if not j["done"]), None)
    return {
        "scouts": True,
        "sdk": sdk,
        "claude": sdk and env.claude_credentials(),
        "openalex_key": bool(os.environ.get("OPENALEX_API_KEY")),
        "model": os.environ.get("HINDSIGHT_MODEL", "claude-opus-5-5"),
        "running": running,
        "running_company": JOBS[running]["company"] if running else None,
    }


def start(company, steer, lenses, dry_run):
    import scout  # noqa: E402  (imported lazily: the static app needs none of this)
    import build  # noqa: E402

    job = {"id": f"{company}-{int(time.time())}", "company": company, "events": [], "done": False,
           "error": None, "summary": None}

    def work():
        try:
            job["summary"] = scout.run(company, steer, lenses, dry_run, on_event=job["events"].append)
            job["events"].append({"t": None, "stage": "build", "text": "Rebuilding the app's data"})
            build.main(include_dry_runs=dry_run)
        except SystemExit as e:
            job["error"] = str(e)
        except Exception as e:  # surfaced to the page; full trace in the server log
            traceback.print_exc()
            job["error"] = f"{type(e).__name__}: {e}"
        finally:
            job["done"] = True

    JOBS[job["id"]] = job
    threading.Thread(target=work, daemon=True).start()
    return job


class Handler(http.server.SimpleHTTPRequestHandler):
    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def _json(self, code, obj):
        body = json.dumps(obj).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _local(self):
        host = (self.headers.get("Host") or "").split(":")[0]
        origin = self.headers.get("Origin")
        same = origin is None or urllib.parse.urlparse(origin).hostname in ("127.0.0.1", "localhost")
        return host in ("127.0.0.1", "localhost") and same

    def do_GET(self):
        url = urllib.parse.urlparse(self.path)
        if not url.path.startswith("/api/"):
            return super().do_GET()
        if not self._local():
            return self._json(403, {"error": "forbidden"})
        if url.path == "/api/status":
            return self._json(200, status())
        if url.path.startswith("/api/scout/"):
            job = JOBS.get(url.path.rsplit("/", 1)[-1])
            if not job:
                return self._json(404, {"error": "no such job"})
            since = int(urllib.parse.parse_qs(url.query).get("since", ["0"])[0])
            return self._json(200, {"events": job["events"][since:], "next": len(job["events"]),
                                    "done": job["done"], "error": job["error"], "summary": job["summary"],
                                    "company": job["company"]})
        return self._json(404, {"error": "not found"})

    def do_POST(self):
        if self.path != "/api/scout" or not self._local():
            return self._json(403, {"error": "forbidden"})
        if not (self.headers.get("Content-Type") or "").startswith("application/json"):
            return self._json(415, {"error": "send JSON"})
        try:
            req = json.loads(self.rfile.read(int(self.headers.get("Content-Length") or 0)) or b"{}")
        except ValueError:
            return self._json(400, {"error": "bad JSON"})
        company = str(req.get("company", ""))
        if not (ROOT / "briefings" / f"{company}.json").exists() or "/" in company:
            return self._json(400, {"error": f"unknown company '{company}'"})
        dry = bool(req.get("dry_run"))
        st = status()
        if not dry and not st["claude"]:
            return self._json(400, {"error": "No Claude credentials. Run `ant auth login` or add ANTHROPIC_API_KEY to hindsight/.env, then restart the server."})
        with LOCK:
            if st["running"]:
                return self._json(409, {"error": f"A scout is already running for {st['running_company']}.", "job": st["running"]})
            lenses = max(1, min(10, int(req.get("lenses") or 4)))
            job = start(company, str(req.get("steer", ""))[:500], lenses, dry)
        return self._json(200, {"job": job["id"]})

    def log_message(self, fmt, *args):
        if "/api/scout/" not in (args[0] if args else ""):
            super().log_message(fmt, *args)


if __name__ == "__main__":
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8765
    handler = functools.partial(Handler, directory=str(WEB))
    print(f"Hindsight on http://127.0.0.1:{port}  (scouts: {'ready' if status()['claude'] else 'need Claude credentials'})")
    http.server.ThreadingHTTPServer(("127.0.0.1", port), handler).serve_forever()
