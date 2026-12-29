"""Production API & isolated SSH-tunnel review backend for jincheng.archay.cc.

Architecture:
- Public API listener (default 127.0.0.1:8876, proxied by Nginx behind Cloudflare Tunnel):
  * GET  /__health
  * GET  /__tdt/*
  * GET  /_AMapService/*
  * GET  /__amap              (read-only JS API key; POST /__amap is removed)
  * POST /__match             (read-only duplicate check)
  * POST /__corrections       (requires Turnstile when configured)
  * POST /__photos            (requires Turnstile when configured + disk free guard)
  * POST /__new               (requires Turnstile when configured + disk free guard)
- Isolated Review listener (default 127.0.0.1:8877, NEVER proxied by Nginx; accessed via SSH -L):
  * GET  /__review
  * GET  /corrections.js, /new-entry.js
  * POST /__inbox, /__decide, /__picture, /__mail, /__retry (requires X-Review-Key)

Reuses existing business modules (corrections, photo_submissions, new_entries, receipts, tdt)
without modifying local_preview.py or any frontend/data files.
"""

from __future__ import annotations

import json
import os
import re
import shutil
import signal
import sqlite3
import ssl
import sys
import threading
from http.client import HTTPException, HTTPSConnection
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qsl, unquote, urlencode, urlsplit

SITES_DIR = Path(__file__).resolve().parent
if str(SITES_DIR) not in sys.path:
    sys.path.insert(0, str(SITES_DIR))

import corrections
import photo_submissions as photos
import tdt

PUBLIC_ORIGIN = os.environ.get("JINCHENG_PUBLIC_ORIGIN", "https://jincheng.archay.cc").rstrip("/")
PUBLIC_HOST = urlsplit(PUBLIC_ORIGIN).netloc
PUBLIC_ROOT = Path(
    os.environ.get(
        "JINCHENG_PUBLIC_ROOT",
        str(SITES_DIR / "jincheng-inscriptions-public" / "dist"),
    )
)
PRIVATE_DIR = Path(
    os.environ.get(
        "JINCHENG_PRIVATE_DIR",
        "/srv/jincheng/private",
    )
)
AMAP_FILE = Path(os.environ.get("JINCHENG_AMAP_KEY_FILE", str(PRIVATE_DIR / "amap.key")))
TIANDITU_FILE = Path(os.environ.get("JINCHENG_TIANDITU_KEY_FILE", str(PRIVATE_DIR / "tianditu.key")))
SMTP_FILE = Path(os.environ.get("JINCHENG_SMTP_FILE", str(PRIVATE_DIR / "smtp.json")))
TURNSTILE_SECRET_FILE = Path(
    os.environ.get("JINCHENG_TURNSTILE_SECRET_FILE", str(PRIVATE_DIR / "turnstile.secret"))
)
ALLOW_NO_TURNSTILE = os.environ.get("JINCHENG_ALLOW_NO_TURNSTILE", "0") == "1"
TURNSTILE_HOSTNAMES = {
    h.strip().lower()
    for h in os.environ.get("JINCHENG_TURNSTILE_HOSTNAMES", PUBLIC_HOST).split(",")
    if h.strip()
}
MIN_FREE_BYTES = int(os.environ.get("JINCHENG_MIN_FREE_MB", "2048")) * 1024 * 1024

PUBLIC_BIND_HOST, PUBLIC_BIND_PORT = (
    os.environ.get("JINCHENG_PUBLIC_BIND", "127.0.0.1:8876").rsplit(":", 1)
)
PUBLIC_BIND_PORT = int(PUBLIC_BIND_PORT)

REVIEW_BIND_HOST, REVIEW_BIND_PORT = (
    os.environ.get("JINCHENG_REVIEW_BIND", "127.0.0.1:8877").rsplit(":", 1)
)
REVIEW_BIND_PORT = int(REVIEW_BIND_PORT)
REVIEW_HOST = f"{REVIEW_BIND_HOST}:{REVIEW_BIND_PORT}"
REVIEW_ORIGIN = f"http://{REVIEW_HOST}"

# Point tdt module to production key path without modifying tdt.py
tdt.KEY_FILE = TIANDITU_FILE

TLS = ssl.create_default_context()
if Path("/etc/ssl/cert.pem").is_file():
    TLS.load_verify_locations("/etc/ssl/cert.pem")

PUBLIC_WRITE_PATHS = ("/__corrections", "/__photos", "/__new")
PUBLIC_API_PATHS = (*PUBLIC_WRITE_PATHS, "/__match")
REVIEW_API_PATHS = ("/__inbox", "/__decide", "/__picture", "/__mail", "/__retry")
REVIEW_STATIC_FILES = {
    "/corrections.js": "application/javascript; charset=utf-8",
    "/new-entry.js": "application/javascript; charset=utf-8",
}


def read_secret_file(path: Path) -> str:
    try:
        return path.read_text(encoding="utf-8").strip()
    except OSError:
        return ""


def amap_config() -> dict:
    try:
        data = json.loads(AMAP_FILE.read_text(encoding="utf-8"))
        if isinstance(data, dict) and data.get("key") and data.get("security"):
            return data
    except (OSError, ValueError):
        pass
    return {}


def turnstile_secret() -> str:
    env_val = os.environ.get("TURNSTILE_SECRET", "").strip()
    if env_val:
        return env_val
    return read_secret_file(TURNSTILE_SECRET_FILE)


def verify_turnstile(token: str, remote_ip: str) -> tuple[bool, str]:
    secret = turnstile_secret()
    if not secret:
        if ALLOW_NO_TURNSTILE:
            return True, ""
        return False, "人机验证服务尚未就绪，请稍后再试。"
    if not token or len(token) > 4096:
        return False, "请先完成人机验证后再提交。"
    payload = {"secret": secret, "response": token}
    if remote_ip:
        payload["remoteip"] = remote_ip
    body = urlencode(payload).encode("utf-8")
    conn = HTTPSConnection("challenges.cloudflare.com", timeout=8, context=TLS)
    try:
        conn.request(
            "POST",
            "/turnstile/v0/siteverify",
            body=body,
            headers={"Content-Type": "application/x-www-form-urlencoded"},
        )
        resp = conn.getresponse()
        raw = resp.read(65536)
        if resp.status != 200:
            return False, "人机验证服务暂时不可用，请稍后重试。"
        outcome = json.loads(raw)
    except (OSError, HTTPException, ValueError):
        return False, "人机验证超时，请稍后重试。"
    finally:
        conn.close()

    if outcome.get("success") is not True:
        return False, "人机验证未通过，请刷新页面后重试。"
    hostname = str(outcome.get("hostname", "")).lower()
    if hostname not in TURNSTILE_HOSTNAMES:
        return False, "人机验证来源域名不匹配，请从正式站点提交。"
    return True, ""


def enable_sqlite_wal(db_path: Path) -> None:
    conn = sqlite3.connect(db_path)
    try:
        conn.execute("PRAGMA journal_mode=WAL;")
        conn.execute("PRAGMA synchronous=NORMAL;")
        conn.execute("PRAGMA busy_timeout=5000;")
    finally:
        conn.close()


def load_optional_smtp(inbox: corrections.Inbox) -> None:
    if not SMTP_FILE.is_file():
        return
    try:
        data = json.loads(SMTP_FILE.read_text(encoding="utf-8"))
        if isinstance(data, dict) and data.get("host") and data.get("sender") and data.get("password"):
            inbox.outbox.configure(data)
            print("[prod_server] SMTP outbox configured from file.", flush=True)
    except Exception as exc:
        print(f"[prod_server] Warning: failed to load SMTP config ({type(exc).__name__})", flush=True)


def has_sufficient_disk() -> bool:
    try:
        return shutil.disk_usage(PRIVATE_DIR).free >= MIN_FREE_BYTES
    except OSError:
        return False


def send_bytes(
    handler: BaseHTTPRequestHandler,
    status: int,
    content_type: str,
    body: bytes,
    extra_headers: dict[str, str] | None = None,
) -> None:
    handler.send_response(status)
    handler.send_header("Content-Type", content_type)
    handler.send_header("Content-Length", str(len(body)))
    handler.send_header("Cache-Control", "no-store")
    handler.send_header("X-Content-Type-Options", "nosniff")
    if extra_headers:
        for k, v in extra_headers.items():
            handler.send_header(k, v)
    handler.end_headers()
    if handler.command != "HEAD":
        handler.wfile.write(body)


def send_json(handler: BaseHTTPRequestHandler, status: int, payload: dict) -> None:
    body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
    send_bytes(handler, status, "application/json; charset=utf-8", body)


def dispatch_inbox_post(
    handler: BaseHTTPRequestHandler,
    inbox: corrections.Inbox,
    require_turnstile: bool,
) -> None:
    length = handler.headers.get("Content-Length", "")
    upload = handler.path == "/__photos"
    limit = photos.LIMIT if upload else 1024 * 1024
    if handler.path == "/__new":
        limit = photos.LIMIT + 128 * 1024
    if not length.isdecimal() or not 0 < int(length) <= limit:
        return send_json(handler, 413, {"error": "提交内容超过大小限制。"})

    if handler.path in ("/__photos", "/__new") and not has_sufficient_disk():
        return send_json(handler, 503, {"error": "服务器存储空间紧张，暂缓接收图片投稿。"})

    try:
        raw = handler.rfile.read(int(length))
        if handler.path == "/__new":
            header, sep, raw = raw.partition(b"\n")
            if not sep or len(header) > 128 * 1024:
                raise ValueError()
            data = json.loads(header)
        else:
            data = json.loads(unquote(handler.headers.get("X-Photo-Info", "")) if upload else raw)
        if not isinstance(data, dict):
            raise ValueError()
    except (ValueError, KeyError, TypeError):
        return send_json(handler, 400, {"error": "请核对提交内容格式后重试。"})

    if require_turnstile:
        ts_token = (
            handler.headers.get("X-Turnstile-Token", "").strip()
            or str(data.get("turnstileToken", "")).strip()
        )
        client_ip = (
            handler.headers.get("CF-Connecting-IP", "").strip()
            or handler.headers.get("X-Real-IP", "").strip()
        )
        ok, err_msg = verify_turnstile(ts_token, client_ip)
        if not ok:
            return send_json(handler, 403, {"error": err_msg})

    try:
        status, result = inbox.handle(
            handler.path,
            data,
            handler.headers.get("X-Review-Key", ""),
            raw,
        )
    except photos.PhotoError as exc:
        status, result = 400, {"error": str(exc)}
    except (ValueError, KeyError, TypeError, AttributeError, OverflowError, RecursionError):
        status, result = 400, {"error": "请核对字段、原文和建议内容，必要时刷新条目再试。"}
    except (sqlite3.Error, OSError):
        status, result = 503, {"error": "服务暂时不可用，请稍后重试。"}

    if isinstance(result, bytes):
        send_bytes(handler, status, "image/jpeg", result)
    else:
        send_json(handler, status, result)


class PublicAPIHandler(BaseHTTPRequestHandler):
    inbox: corrections.Inbox

    def same_origin_ok(self, require_origin_header: bool = False) -> bool:
        host = (self.headers.get("Host") or "").strip().lower()
        if host != PUBLIC_HOST.lower():
            return False
        sec_fetch = self.headers.get("Sec-Fetch-Site")
        if sec_fetch and sec_fetch != "same-origin":
            return False
        origin = self.headers.get("Origin")
        if require_origin_header:
            return origin == PUBLIC_ORIGIN
        if origin and origin != PUBLIC_ORIGIN:
            return False
        return True

    def do_HEAD(self):
        self.do_GET()

    def do_GET(self):
        parsed = urlsplit(self.path)
        path = parsed.path

        if path == "/__health":
            return send_json(
                self,
                200,
                {
                    "ok": True,
                    "turnstile_configured": bool(turnstile_secret()),
                    "amap_configured": bool(amap_config()),
                    "tdt_configured": bool(read_secret_file(TIANDITU_FILE)),
                    "disk_ok": has_sufficient_disk(),
                },
            )

        if path.startswith("/__tdt/"):
            if not self.same_origin_ok(require_origin_header=False):
                return send_bytes(self, 403, "text/plain", b"")
            status, mime, body = tdt.relay(path, parsed.query, TLS, PUBLIC_ORIGIN)
            return send_bytes(
                self,
                status,
                mime,
                body,
                {"Cross-Origin-Resource-Policy": "same-origin"},
            )

        if path == "/__amap":
            if not self.same_origin_ok(require_origin_header=False):
                return send_bytes(self, 403, "text/plain", b"")
            key = amap_config().get("key", "").encode("utf-8")
            return send_bytes(
                self,
                200,
                "text/plain; charset=utf-8",
                key,
                {"Cross-Origin-Resource-Policy": "same-origin"},
            )

        if path.startswith("/_AMapService/"):
            return self.handle_amap_proxy(parsed)

        return send_bytes(self, 404, "text/plain", b"Not Found")

    def handle_amap_proxy(self, parsed):
        subpath = parsed.path[len("/_AMapService") :]
        if (
            not self.same_origin_ok(require_origin_header=False)
            or not re.fullmatch(r"/[a-zA-Z0-9_./-]+", subpath)
            or ".." in subpath
            or "//" in subpath
        ):
            return send_bytes(self, 403, "text/plain", b"")
        cfg = amap_config()
        args = dict(parse_qsl(parsed.query, keep_blank_values=True))
        if not cfg or args.get("key") != cfg["key"]:
            return send_bytes(self, 403, "text/plain", b"")
        args["jscode"] = cfg["security"]
        upstream_host = "webapi.amap.com" if subpath == "/v4/map/styles" else "restapi.amap.com"
        conn = HTTPSConnection(upstream_host, timeout=12, context=TLS)
        try:
            conn.request(
                "GET",
                subpath + "?" + urlencode(args),
                headers={"Referer": PUBLIC_ORIGIN + "/"},
            )
            response = conn.getresponse()
            data = response.read(4 * 1024 * 1024)
            if cfg["security"].encode("utf-8") in data:
                return send_bytes(self, 502, "text/plain", b"")
            return send_bytes(
                self,
                response.status,
                response.getheader("Content-Type", "application/json"),
                data,
            )
        except (OSError, HTTPException):
            return send_bytes(self, 502, "text/plain", b"")
        finally:
            conn.close()

    def do_POST(self):
        if self.path not in PUBLIC_API_PATHS:
            return send_bytes(self, 404, "text/plain", b"Not Found")
        if not self.same_origin_ok(require_origin_header=True):
            return send_json(handler=self, status=403, payload={"error": "非法请求来源。"})
        require_ts = self.path in PUBLIC_WRITE_PATHS
        dispatch_inbox_post(self, self.inbox, require_turnstile=require_ts)

    def log_request(self, code="-", size="-"):
        if not self.path.startswith(("/__tdt/", "/_AMapService/", "/__amap", "/__health")):
            super().log_request(code, size)


class ReviewAdminHandler(BaseHTTPRequestHandler):
    """Isolated review workbench listener, bound strictly to loopback for SSH -L."""

    inbox: corrections.Inbox

    def review_origin_ok(self, require_origin_header: bool = False) -> bool:
        if (self.headers.get("Host") or "").strip() != REVIEW_HOST:
            return False
        sec_fetch = self.headers.get("Sec-Fetch-Site")
        if sec_fetch and sec_fetch != "same-origin":
            return False
        origin = self.headers.get("Origin")
        if require_origin_header:
            return origin == REVIEW_ORIGIN
        if origin and origin != REVIEW_ORIGIN:
            return False
        return True

    def do_GET(self):
        path = urlsplit(self.path).path
        if not self.review_origin_ok(require_origin_header=False):
            return send_bytes(self, 403, "text/plain", b"Forbidden")

        if path == "/__review":
            body = (SITES_DIR / "correction_review.html").read_bytes()
            return send_bytes(
                self,
                200,
                "text/html; charset=utf-8",
                body,
                {"X-Frame-Options": "DENY", "Referrer-Policy": "no-referrer"},
            )

        if path in REVIEW_STATIC_FILES:
            target = PUBLIC_ROOT / path.lstrip("/")
            if not target.is_file():
                return send_bytes(self, 404, "text/plain", b"Not Found")
            return send_bytes(self, 200, REVIEW_STATIC_FILES[path], target.read_bytes())

        return send_bytes(self, 404, "text/plain", b"Not Found")

    def do_POST(self):
        if self.path not in REVIEW_API_PATHS:
            return send_bytes(self, 404, "text/plain", b"Not Found")
        if not self.review_origin_ok(require_origin_header=True):
            return send_json(self, 403, {"error": "请从本机 SSH 隧道审核入口打开。"})
        dispatch_inbox_post(self, self.inbox, require_turnstile=False)


def main() -> None:
    PRIVATE_DIR.mkdir(mode=0o700, parents=True, exist_ok=True)
    inbox = corrections.Inbox(PUBLIC_ROOT, PRIVATE_DIR)
    enable_sqlite_wal(inbox.db)
    load_optional_smtp(inbox)

    PublicAPIHandler.inbox = inbox
    ReviewAdminHandler.inbox = inbox

    public_server = ThreadingHTTPServer((PUBLIC_BIND_HOST, PUBLIC_BIND_PORT), PublicAPIHandler)
    review_server = ThreadingHTTPServer((REVIEW_BIND_HOST, REVIEW_BIND_PORT), ReviewAdminHandler)

    threading.Thread(target=inbox.outbox.run, daemon=True, name="receipt-outbox").start()
    review_thread = threading.Thread(
        target=review_server.serve_forever, daemon=True, name="review-admin"
    )
    review_thread.start()

    def shutdown_handler(signum, _frame):
        print(f"[prod_server] Received signal {signum}, shutting down...", flush=True)
        threading.Thread(target=public_server.shutdown, daemon=True).start()
        threading.Thread(target=review_server.shutdown, daemon=True).start()

    signal.signal(signal.SIGTERM, shutdown_handler)
    signal.signal(signal.SIGINT, shutdown_handler)

    print(
        f"[prod_server] Public API listening on http://{PUBLIC_BIND_HOST}:{PUBLIC_BIND_PORT} "
        f"(origin={PUBLIC_ORIGIN}); Review admin on http://{REVIEW_HOST}",
        flush=True,
    )
    try:
        public_server.serve_forever()
    finally:
        public_server.server_close()
        review_server.server_close()


if __name__ == "__main__":
    main()
