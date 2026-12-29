"""Production backend security integration tests for sites/prod_server.py and Nginx config.

Run with:
  python3 -m unittest discover -s sites -p 'test_*.py' -v
"""

from __future__ import annotations

import concurrent.futures
import gzip
import http.client
import json
import os
import sys
import tempfile
import threading
import unittest
from http.server import ThreadingHTTPServer
from io import BytesIO
from pathlib import Path
from unittest import mock
from urllib.parse import quote

SITES_DIR = Path(__file__).resolve().parent
ROOT_DIR = SITES_DIR.parent
if str(SITES_DIR) not in sys.path:
    sys.path.insert(0, str(SITES_DIR))

import corrections
import prod_server


class FakeHTTPSResponse:
    def __init__(self, status: int, body: bytes, content_type: str = "application/json"):
        self.status = status
        self._body = body
        self._content_type = content_type

    def read(self, _limit: int = -1) -> bytes:
        return self._body

    def getheader(self, name: str, default: str = "") -> str:
        if name.lower() == "content-type":
            return self._content_type
        return default


class FakeHTTPSConnection:
    def __init__(self, response: FakeHTTPSResponse | Exception):
        self._response = response
        self.requests: list[tuple[str, str, bytes | None, dict]] = []

    def request(self, method: str, path: str, body=None, headers=None):
        self.requests.append((method, path, body, headers or {}))
        if isinstance(self._response, Exception):
            raise self._response

    def getresponse(self):
        return self._response

    def close(self):
        pass


class ProdServerSecurityTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        base = Path(self.tmp.name)
        self.public_root = base / "public_dist"
        self.private_dir = base / "private"
        self.public_root.mkdir()
        self.private_dir.mkdir(mode=0o700)

        (self.public_root / "data.json").write_text('{"parts":["part1.json.gz"]}', encoding="utf-8")
        (self.public_root / "corrections.js").write_text("console.log('ok');", encoding="utf-8")
        (self.public_root / "new-entry.js").write_text("console.log('new');", encoding="utf-8")
        row = {
            "id": "JC-10001",
            "title": "重修玉皇庙碑记",
            "place": "泽州县大阳镇东街村",
            "transcripts": [{"body": "原始录文"}, {"body": "点校录文"}],
        }
        with gzip.open(self.public_root / "part1.json.gz", "wt", encoding="utf-8") as f:
            json.dump([row], f, ensure_ascii=False)

        self.amap_file = self.private_dir / "amap.key"
        self.amap_file.write_text(
            json.dumps({"key": "PUBLIC_AMAP_KEY_123", "security": "TOP_SECRET_JSCODE_999"}),
            encoding="utf-8",
        )
        self.ts_file = self.private_dir / "turnstile.secret"
        self.ts_file.write_text("TS_SECRET_KEY_ABC", encoding="utf-8")
        self.tdt_file = self.private_dir / "tianditu.key"
        self.tdt_file.write_text("TDT_SECRET_TOKEN_XYZ", encoding="utf-8")

        self.inbox = corrections.Inbox(self.public_root, self.private_dir)
        prod_server.enable_sqlite_wal(self.inbox.db)

        self.pub_srv = ThreadingHTTPServer(("127.0.0.1", 0), prod_server.PublicAPIHandler)
        self.rev_srv = ThreadingHTTPServer(("127.0.0.1", 0), prod_server.ReviewAdminHandler)
        self.pub_port = self.pub_srv.server_address[1]
        self.rev_port = self.rev_srv.server_address[1]

        self.patches = [
            mock.patch.object(prod_server, "PUBLIC_ROOT", self.public_root),
            mock.patch.object(prod_server, "PRIVATE_DIR", self.private_dir),
            mock.patch.object(prod_server, "AMAP_FILE", self.amap_file),
            mock.patch.object(prod_server, "TURNSTILE_SECRET_FILE", self.ts_file),
            mock.patch.object(prod_server, "TIANDITU_FILE", self.tdt_file),
            mock.patch.object(prod_server, "ALLOW_NO_TURNSTILE", False),
            mock.patch.object(prod_server, "PUBLIC_ORIGIN", "https://jincheng.archay.cc"),
            mock.patch.object(prod_server, "PUBLIC_HOST", "jincheng.archay.cc"),
            mock.patch.object(prod_server, "TURNSTILE_HOSTNAMES", {"jincheng.archay.cc"}),
            mock.patch.object(prod_server, "REVIEW_HOST", f"127.0.0.1:{self.rev_port}"),
            mock.patch.object(prod_server, "REVIEW_ORIGIN", f"http://127.0.0.1:{self.rev_port}"),
            mock.patch.object(prod_server.PublicAPIHandler, "inbox", self.inbox, create=True),
            mock.patch.object(prod_server.ReviewAdminHandler, "inbox", self.inbox, create=True),
            mock.patch.dict(os.environ, {"TURNSTILE_SECRET": ""}, clear=False),
        ]
        for p in self.patches:
            p.start()
            self.addCleanup(p.stop)

        threading.Thread(target=self.pub_srv.serve_forever, daemon=True).start()
        threading.Thread(target=self.rev_srv.serve_forever, daemon=True).start()
        self.addCleanup(self._stop_servers)

    def _stop_servers(self):
        self.pub_srv.shutdown()
        self.pub_srv.server_close()
        self.rev_srv.shutdown()
        self.rev_srv.server_close()

    def _req(self, port: int, method: str, path: str, body: bytes | None = None, headers: dict | None = None):
        conn = http.client.HTTPConnection("127.0.0.1", port, timeout=5)
        try:
            hdrs = dict(headers or {})
            if body is not None and "Content-Length" not in hdrs:
                hdrs["Content-Length"] = str(len(body))
            conn.request(method, path, body=body, headers=hdrs)
            resp = conn.getresponse()
            data = resp.read()
            return resp.status, dict(resp.getheaders()), data
        finally:
            conn.close()

    def _pub_headers(self, extra: dict | None = None) -> dict:
        h = {
            "Host": "jincheng.archay.cc",
            "Origin": "https://jincheng.archay.cc",
            "Sec-Fetch-Site": "same-origin",
            "Content-Type": "application/json",
            "CF-Connecting-IP": "203.0.113.10",
        }
        if extra:
            h.update(extra)
        return h

    def _rev_headers(self, extra: dict | None = None) -> dict:
        h = {
            "Host": f"127.0.0.1:{self.rev_port}",
            "Origin": f"http://127.0.0.1:{self.rev_port}",
            "Sec-Fetch-Site": "same-origin",
            "Content-Type": "application/json",
            "X-Review-Key": self.inbox.token,
        }
        if extra:
            h.update(extra)
        return h

    # 1. Port & route isolation
    def test_port_isolation_public_blocks_admin_routes(self):
        for path in ("/__review", "/__inbox", "/__decide", "/__picture", "/__mail", "/__retry"):
            status_get, _, _ = self._req(self.pub_port, "GET", path, headers=self._pub_headers())
            status_post, _, _ = self._req(
                self.pub_port, "POST", path, body=b"{}", headers=self._pub_headers()
            )
            self.assertEqual(status_get, 404, f"GET {path} on public port must be 404")
            self.assertEqual(status_post, 404, f"POST {path} on public port must be 404")

        # POST /__amap must be removed on production server
        status, _, _ = self._req(
            self.pub_port, "POST", "/__amap", body=b'{"key":"x"}', headers=self._pub_headers()
        )
        self.assertEqual(status, 404)

    def test_port_isolation_review_blocks_public_routes_and_enforces_headers(self):
        for path in ("/__health", "/__amap", "/__tdt/status"):
            status, _, _ = self._req(self.rev_port, "GET", path, headers=self._rev_headers())
            self.assertEqual(status, 404)
        for path in ("/__corrections", "/__photos", "/__new", "/__match"):
            status, _, _ = self._req(
                self.rev_port, "POST", path, body=b"{}", headers=self._rev_headers()
            )
            self.assertEqual(status, 404)

        # Valid review GET /__review must set strict security headers
        status, hdrs, body = self._req(self.rev_port, "GET", "/__review", headers=self._rev_headers())
        self.assertEqual(status, 200)
        hdrs_lower = {k.lower(): v for k, v in hdrs.items()}
        self.assertEqual(hdrs_lower.get("x-frame-options"), "DENY")
        self.assertEqual(hdrs_lower.get("referrer-policy"), "no-referrer")
        self.assertEqual(hdrs_lower.get("x-content-type-options"), "nosniff")
        self.assertEqual(hdrs_lower.get("cache-control"), "no-store")
        self.assertIn(b"<html", body.lower())

        # Wrong Host / cross-site / wrong review key rejected
        status, _, _ = self._req(
            self.rev_port, "GET", "/__review", headers={"Host": "jincheng.archay.cc"}
        )
        self.assertEqual(status, 403)
        status, _, _ = self._req(
            self.rev_port,
            "POST",
            "/__inbox",
            body=b"{}",
            headers=self._rev_headers({"X-Review-Key": "wrong-key"}),
        )
        self.assertEqual(status, 403)
        status, _, _ = self._req(
            self.rev_port,
            "POST",
            "/__inbox",
            body=b"{}",
            headers=self._rev_headers({"Origin": "https://evil.example"}),
        )
        self.assertEqual(status, 403)

    # 2. Origin / Host / Sec-Fetch-Site CSRF guards on Public API
    def test_public_origin_and_csrf_guards(self):
        payload = json.dumps(
            {"title": "玉皇庙碑", "county": "泽州县", "place": "东街村"}
        ).encode("utf-8")

        bad_header_cases = [
            {"Host": "evil.com", "Origin": "https://jincheng.archay.cc"},
            {"Host": "jincheng.archay.cc"},  # missing Origin on POST
            {"Host": "jincheng.archay.cc", "Origin": "http://jincheng.archay.cc"},  # http downgrade
            {"Host": "jincheng.archay.cc", "Origin": "https://jincheng.archay.cc.evil.com"},
            {
                "Host": "jincheng.archay.cc",
                "Origin": "https://jincheng.archay.cc",
                "Sec-Fetch-Site": "cross-site",
            },
        ]
        for hdrs in bad_header_cases:
            status, _, _ = self._req(self.pub_port, "POST", "/__match", body=payload, headers=hdrs)
            self.assertEqual(status, 403, f"Expected 403 for headers {hdrs}")

        # Valid same-origin /__match succeeds without Turnstile
        status, _, body = self._req(
            self.pub_port, "POST", "/__match", body=payload, headers=self._pub_headers()
        )
        self.assertEqual(status, 200)
        self.assertIn("matches", json.loads(body))

    # 3. Turnstile fail-closed & verification matrix
    def test_turnstile_fail_closed_and_verification(self):
        corr_body = json.dumps(
            {
                "entry": "JC-10001",
                "field": "transcript-1",
                "original": "点校录文",
                "suggestion": "点校修订录文",
                "evidence": "现场核对",
            }
        ).encode("utf-8")

        # 3a. Missing Turnstile secret -> fail closed (403)
        with mock.patch.object(prod_server, "TURNSTILE_SECRET_FILE", self.private_dir / "missing.secret"):
            status, _, _ = self._req(
                self.pub_port,
                "POST",
                "/__corrections",
                body=corr_body,
                headers=self._pub_headers({"X-Turnstile-Token": "tok-123"}),
            )
            self.assertEqual(status, 403)

        # 3b. Missing token or oversized token (>4096) -> 403 without calling Cloudflare
        for bad_tok in ("", "A" * 4097):
            status, _, _ = self._req(
                self.pub_port,
                "POST",
                "/__corrections",
                body=corr_body,
                headers=self._pub_headers({"X-Turnstile-Token": bad_tok}),
            )
            self.assertEqual(status, 403)

        # 3c. Cloudflare returns success=False -> 403
        fake_fail = FakeHTTPSConnection(
            FakeHTTPSResponse(200, json.dumps({"success": False}).encode())
        )
        with mock.patch.object(prod_server, "HTTPSConnection", return_value=fake_fail):
            status, _, _ = self._req(
                self.pub_port,
                "POST",
                "/__corrections",
                body=corr_body,
                headers=self._pub_headers({"X-Turnstile-Token": "bad-tok"}),
            )
            self.assertEqual(status, 403)

        # 3d. Cloudflare returns success=True but mismatched hostname -> 403
        fake_wrong_host = FakeHTTPSConnection(
            FakeHTTPSResponse(
                200, json.dumps({"success": True, "hostname": "phishing.example"}).encode()
            )
        )
        with mock.patch.object(prod_server, "HTTPSConnection", return_value=fake_wrong_host):
            status, _, _ = self._req(
                self.pub_port,
                "POST",
                "/__corrections",
                body=corr_body,
                headers=self._pub_headers({"X-Turnstile-Token": "wrong-host-tok"}),
            )
            self.assertEqual(status, 403)

        # 3e. Cloudflare timeout / network error -> 403
        fake_err = FakeHTTPSConnection(OSError("network unreachable"))
        with mock.patch.object(prod_server, "HTTPSConnection", return_value=fake_err):
            status, _, _ = self._req(
                self.pub_port,
                "POST",
                "/__corrections",
                body=corr_body,
                headers=self._pub_headers({"X-Turnstile-Token": "timeout-tok"}),
            )
            self.assertEqual(status, 403)

        # 3f. Valid Cloudflare response -> 201 and visible in isolated review inbox
        fake_ok = FakeHTTPSConnection(
            FakeHTTPSResponse(
                200, json.dumps({"success": True, "hostname": "jincheng.archay.cc"}).encode()
            )
        )
        with mock.patch.object(prod_server, "HTTPSConnection", return_value=fake_ok):
            status, _, body = self._req(
                self.pub_port,
                "POST",
                "/__corrections",
                body=corr_body,
                headers=self._pub_headers({"X-Turnstile-Token": "valid-tok"}),
            )
            self.assertEqual(status, 201)
            receipt = json.loads(body)["receipt"]

        status, _, rev_body = self._req(
            self.rev_port, "POST", "/__inbox", body=b"{}", headers=self._rev_headers()
        )
        self.assertEqual(status, 200)
        rows = json.loads(rev_body)["rows"]
        self.assertEqual(len(rows), 1)
        self.assertEqual(rows[0]["receipt"], receipt)

    # 4. Disk guard, size limits, malformed payloads
    def test_disk_guard_and_malformed_inputs(self):
        # Disk low -> /__health disk_ok=False, /__photos & /__new return 503
        with mock.patch.object(prod_server, "has_sufficient_disk", return_value=False):
            status, _, hbody = self._req(self.pub_port, "GET", "/__health")
            self.assertEqual(status, 200)
            self.assertFalse(json.loads(hbody)["disk_ok"])

            status, _, _ = self._req(
                self.pub_port,
                "POST",
                "/__photos",
                body=b"1234",
                headers=self._pub_headers({"X-Photo-Info": quote('{"entry":"JC-10001"}')}),
            )
            self.assertEqual(status, 503)

            status, _, _ = self._req(
                self.pub_port, "POST", "/__new", body=b"{}\n", headers=self._pub_headers()
            )
            self.assertEqual(status, 503)

        # Oversized Content-Length -> 413
        status, _, _ = self._req(
            self.pub_port,
            "POST",
            "/__corrections",
            body=b"",
            headers=self._pub_headers({"Content-Length": str(2 * 1024 * 1024)}),
        )
        self.assertEqual(status, 413)

        # Non-dict JSON & invalid JSON -> 400
        for bad_body in (b"not-json", b"[1,2,3]", b'"string"', b"123"):
            status, _, _ = self._req(
                self.pub_port, "POST", "/__match", body=bad_body, headers=self._pub_headers()
            )
            self.assertEqual(status, 400)

        # /__new missing newline separator -> 400
        status, _, _ = self._req(
            self.pub_port, "POST", "/__new", body=b'{"title":"x"}', headers=self._pub_headers()
        )
        self.assertEqual(status, 400)

    # 5. AMap proxy SSRF / path traversal / secret-leak protection
    def test_amap_proxy_security_and_secret_scrubbing(self):
        # GET /__amap exposes ONLY public key, never security jscode
        status, hdrs, body = self._req(
            self.pub_port, "GET", "/__amap", headers={"Host": "jincheng.archay.cc"}
        )
        self.assertEqual(status, 200)
        self.assertEqual(body, b"PUBLIC_AMAP_KEY_123")
        self.assertNotIn(b"TOP_SECRET_JSCODE_999", body)
        self.assertEqual({k.lower(): v for k, v in hdrs.items()}.get("cross-origin-resource-policy"), "same-origin")

        # Wrong Host -> 403
        status, _, _ = self._req(self.pub_port, "GET", "/__amap", headers={"Host": "evil.com"})
        self.assertEqual(status, 403)

        # Path traversal & illegal chars & wrong key -> 403
        bad_paths = [
            "/_AMapService/../etc/passwd?key=PUBLIC_AMAP_KEY_123",
            "/_AMapService/v3/..%2Fetc/passwd?key=PUBLIC_AMAP_KEY_123",
            "/_AMapService//evil.com/x?key=PUBLIC_AMAP_KEY_123",
            "/_AMapService/v3/geocode?key=WRONG_KEY",
            "/_AMapService/v3/geocode",
        ]
        for p in bad_paths:
            status, _, _ = self._req(
                self.pub_port, "GET", p, headers={"Host": "jincheng.archay.cc"}
            )
            self.assertEqual(status, 403, f"Expected 403 for {p}")

        # If upstream echoes jscode secret, prod_server MUST block with 502!
        fake_leak = FakeHTTPSConnection(
            FakeHTTPSResponse(200, b'{"error":"bad jscode TOP_SECRET_JSCODE_999"}')
        )
        with mock.patch.object(prod_server, "HTTPSConnection", return_value=fake_leak):
            status, _, body = self._req(
                self.pub_port,
                "GET",
                "/_AMapService/v3/geocode?key=PUBLIC_AMAP_KEY_123",
                headers={"Host": "jincheng.archay.cc"},
            )
            self.assertEqual(status, 502)
            self.assertNotIn(b"TOP_SECRET_JSCODE_999", body)

        # Normal upstream response succeeds and injects jscode only toward upstream
        fake_clean = FakeHTTPSConnection(FakeHTTPSResponse(200, b'{"status":"1"}'))
        with mock.patch.object(prod_server, "HTTPSConnection", return_value=fake_clean):
            status, _, body = self._req(
                self.pub_port,
                "GET",
                "/_AMapService/v3/geocode?key=PUBLIC_AMAP_KEY_123",
                headers={"Host": "jincheng.archay.cc"},
            )
            self.assertEqual(status, 200)
            self.assertEqual(body, b'{"status":"1"}')
            self.assertIn("jscode=TOP_SECRET_JSCODE_999", fake_clean.requests[0][1])

    # 6. Concurrent submissions under SQLite WAL
    def test_concurrent_submissions_wal_stability(self):
        def submit_one(i: int) -> int:
            payload = json.dumps(
                {
                    "entry": "JC-10001",
                    "field": "transcript-1",
                    "original": "点校录文",
                    "suggestion": f"并发修订版本-{i}",
                    "evidence": f"现场核对-{i}",
                }
            ).encode("utf-8")
            status, _, _ = self._req(
                self.pub_port,
                "POST",
                "/__corrections",
                body=payload,
                headers=self._pub_headers({"X-Turnstile-Token": f"tok-{i}"}),
            )
            return status

        with mock.patch.object(prod_server, "verify_turnstile", return_value=(True, "")):
            with concurrent.futures.ThreadPoolExecutor(max_workers=10) as pool:
                statuses = list(pool.map(submit_one, range(20)))

        self.assertEqual(statuses, [201] * 20)
        status, _, rev_body = self._req(
            self.rev_port, "POST", "/__inbox", body=b"{}", headers=self._rev_headers()
        )
        self.assertEqual(status, 200)
        self.assertEqual(len(json.loads(rev_body)["rows"]), 20)

    # 7. Static Nginx config security invariants
    def test_nginx_config_security_invariants(self):
        nginx_conf = (ROOT_DIR / "deploy" / "nginx" / "jincheng.archay.cc.conf").read_text(
            encoding="utf-8"
        )
        self.assertNotIn("8877", nginx_conf, "Nginx must NEVER proxy isolated review port 8877")
        self.assertIn("server_tokens off;", nginx_conf)
        self.assertIn('X-Frame-Options "DENY"', nginx_conf)
        self.assertIn('X-Content-Type-Options "nosniff"', nginx_conf)
        self.assertIn("limit_req_zone", nginx_conf)
        self.assertIn("limit_req_status 429;", nginx_conf)
        self.assertIn("location ~ /\\.", nginx_conf)
        self.assertIn("__review|__inbox|__decide|__picture|__mail|__retry", nginx_conf)


if __name__ == "__main__":
    unittest.main()
