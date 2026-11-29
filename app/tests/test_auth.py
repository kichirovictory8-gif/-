"""認証・運用モードの安全性（PC 専用 / LAN / クラウド）。すべて一時フォルダで行う。"""
import io
import json
import os
import shutil
import socket
import tempfile
import threading
import unittest
import urllib.error
import urllib.request
from contextlib import redirect_stdout
from http.server import ThreadingHTTPServer
from pathlib import Path
from unittest import mock

from tests import helpers  # noqa: F401
import server
from flashcards import admin_cli, applog, auth, config, lan, websec

HOST = "yakushi.test-tailnet.ts.net"


class FakeTime:
    def __init__(self, t=1_800_000_000.0):
        self.t = t

    def __call__(self):
        return self.t


def start_server(app, bind="127.0.0.1"):
    class H(server.Handler):
        pass
    httpd = ThreadingHTTPServer((bind, 0), H)
    H.app = app
    H.port = httpd.server_address[1]
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    return httpd, H.port


class ClientMixin:
    port: int

    def call(self, method, path, body=None, cookie=None, host=None, headers=None, addr="127.0.0.1"):
        h = {"Content-Type": "application/json", "X-Yakushi-Flash": "1",
             "Host": host or f"127.0.0.1:{self.port}", **(headers or {})}
        if cookie:
            h["Cookie"] = cookie
        data = json.dumps(body).encode() if body is not None else None
        req = urllib.request.Request(f"http://{addr}:{self.port}{path}", data=data, method=method, headers=h)
        try:
            with urllib.request.urlopen(req, timeout=10) as r:
                return r.status, json.loads(r.read().decode() or "{}"), r.headers
        except urllib.error.HTTPError as e:
            return e.code, json.loads(e.read().decode() or "{}"), e.headers


# ---------------------------------------------------------------- PC 専用モード
class LocalModeTest(ClientMixin, unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.app = server.App(Path(self.tmp.name) / "flashcards.db")
        self.addCleanup(self.app.conn.close)
        self.httpd, self.port = start_server(self.app)
        self.addCleanup(self.httpd.server_close)
        self.addCleanup(self.httpd.shutdown)

    def test_bind_address_is_loopback_only(self):
        self.assertEqual(server.BIND["local"], "127.0.0.1")
        self.assertEqual(server.BIND["cloud"], "127.0.0.1")

    def test_unreachable_from_lan_address(self):
        """127.0.0.1 で待ち受けているので、この機械の LAN 側のアドレスからは接続できない。"""
        ips = lan.local_ips()
        if not ips:
            self.skipTest("この環境には LAN 側のアドレスがありません")
        with self.assertRaises(OSError):
            socket.create_connection((ips[0], self.port), timeout=2).close()

    def test_works_without_auth_from_this_pc(self):
        s, d, _ = self.call("GET", "/api/meta")
        self.assertEqual((s, d["mode"]), (200, "local"))

    def test_lan_host_rejected(self):
        s, _, _ = self.call("GET", "/api/meta", host=f"192.168.1.10:{self.port}")
        self.assertEqual(s, 403)

    def test_relayed_requests_rejected(self):
        """Tailscale・プロキシ経由（転送ヘッダー付き）は認証なしの PC 専用モードでは受け付けない。"""
        for hdr in ({"X-Forwarded-For": "100.64.0.5"}, {"Tailscale-User-Login": "someone@example.com"},
                    {"Forwarded": "for=1.2.3.4"}, {"X-Real-IP": "1.2.3.4"}, {"Via": "1.1 proxy"}):
            s, _, _ = self.call("GET", "/api/meta", headers=hdr)
            self.assertEqual(s, 403, hdr)

    def test_not_auth_free_if_bound_elsewhere(self):
        """誤って 0.0.0.0 で待ち受けても、PC 専用モードの「認証なし」は使えない（待ち受けアドレスも確認）。"""
        httpd, port = start_server(self.app, bind="0.0.0.0")
        try:
            self.port, saved = port, self.port
            s, _, _ = self.call("GET", "/api/meta")
            self.assertEqual(s, 403)
        finally:
            self.port = saved
            httpd.shutdown()
            httpd.server_close()

    def test_security_headers(self):
        _, _, h = self.call("GET", "/api/meta")
        self.assertIn("frame-ancestors 'none'", h["Content-Security-Policy"])
        self.assertEqual(h["X-Frame-Options"], "DENY")
        self.assertEqual(h["X-Content-Type-Options"], "nosniff")

    def test_csrf(self):
        body = {"subject": "薬理", "front": "a", "back": "b"}
        req = urllib.request.Request(f"http://127.0.0.1:{self.port}/api/cards", data=json.dumps(body).encode(),
                                     method="POST", headers={"Content-Type": "application/json"})
        with self.assertRaises(urllib.error.HTTPError) as cm:      # 独自ヘッダーなし
            urllib.request.urlopen(req)
        self.assertEqual(cm.exception.code, 403)
        s, _, _ = self.call("POST", "/api/cards", body, headers={"Origin": "http://evil.example"})
        self.assertEqual(s, 403)
        s, _, _ = self.call("POST", "/api/cards", body, headers={"Sec-Fetch-Site": "cross-site"})
        self.assertEqual(s, 403)
        s, _, _ = self.call("POST", "/api/cards", body, headers={"Origin": "null"})
        self.assertEqual(s, 403)
        s, _, _ = self.call("POST", "/api/cards", body, headers={"Origin": f"http://127.0.0.1:{self.port}",
                                                                 "Sec-Fetch-Site": "same-origin"})
        self.assertEqual(s, 201)

    def test_internal_error_hides_details(self):
        with mock.patch.object(self.app.store, "all_tags", side_effect=RuntimeError("C:/secret/path")), \
                redirect_stdout(io.StringIO()), mock.patch("traceback.print_exc"), self.assertLogs("yakushi_flash"):
            s, d, _ = self.call("GET", "/api/tags")
        self.assertEqual(s, 500)
        self.assertNotIn("secret", d["error"])

    def test_no_device_admin(self):
        s, _, _ = self.call("GET", "/api/devices")
        self.assertEqual(s, 400)


# ---------------------------------------------------------------- LAN モード
class LanModeTest(ClientMixin, unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.dir = Path(self.tmp.name)
        self.app = server.App(self.dir / "flashcards.db", mode="lan")
        self.addCleanup(self.app.conn.close)
        self.httpd, self.port = start_server(self.app)   # 本物の Handler（判定の上書きなし）
        self.addCleanup(self.httpd.server_close)
        self.addCleanup(self.httpd.shutdown)
        self.code = self.app.auth.passcode

    def login(self, ua="Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X) Safari/604.1"):
        s, _, h = self.call("POST", "/api/login", {"passcode": self.code}, headers={"User-Agent": ua})
        self.assertEqual(s, 200)
        return h["Set-Cookie"].split(";")[0]

    def test_loopback_requires_auth(self):
        """PC（127.0.0.1）から直接開いても、未登録なら認証が必要。"""
        s, d, _ = self.call("GET", "/api/meta")
        self.assertEqual((s, d["auth"], d["mode"]), (401, True, "lan"))
        for path in ("/api/cards", "/api/export", "/api/devices", "/api/images/1"):
            self.assertEqual(self.call("GET", path)[0], 401, path)
        # 画面（ログイン画面を出すための静的ファイル）は開ける
        with urllib.request.urlopen(urllib.request.Request(f"http://127.0.0.1:{self.port}/")) as r:
            self.assertEqual(r.status, 200)

    def test_cookie_and_meta(self):
        s, _, h = self.call("POST", "/api/login", {"passcode": self.code})
        cookie = h["Set-Cookie"]
        for attr in ("HttpOnly", "SameSite=Strict", "Path=/"):
            self.assertIn(attr, cookie)
        s, d, _ = self.call("GET", "/api/meta", cookie=cookie.split(";")[0])
        self.assertEqual(s, 200)
        self.assertNotIn("passcode", d)
        self.assertTrue(d["registration_open"])

    def test_unregistered_cannot_admin(self):
        for method, path, body in (("POST", "/api/lan/passcode", {"current_passcode": self.code}),
                                   ("POST", "/api/lan/registration", {"enabled": False}),
                                   ("POST", "/api/devices/revoke-others", {"current_passcode": self.code}),
                                   ("POST", "/api/shortcut", {})):
            self.assertEqual(self.call(method, path, body)[0], 401, path)
        self.assertEqual(self.call("GET", "/api/meta", cookie="yf_token=forged")[0], 401)
        self.assertEqual(self.app.auth.passcode, self.code)

    def test_registered_needs_passcode_to_reissue(self):
        c = self.login()
        self.assertEqual(self.call("POST", "/api/lan/passcode", {}, cookie=c)[0], 403)
        self.assertEqual(self.call("POST", "/api/lan/passcode", {"current_passcode": "000000x"}, cookie=c)[0], 403)
        with redirect_stdout(io.StringIO()):
            s, d, _ = self.call("POST", "/api/lan/passcode", {"current_passcode": self.code}, cookie=c)
        self.assertEqual((s, d["passcode"]), (200, self.app.auth.passcode))

    def test_revoke_device(self):
        ipad = self.login()
        pc = self.login("Mozilla/5.0 (Windows NT 10.0) Chrome/120 Safari/537.36")
        s, devices, _ = self.call("GET", "/api/devices", cookie=pc)
        self.assertEqual(len(devices), 2)
        me = [d for d in devices if d["current"]][0]
        other = [d for d in devices if not d["current"]][0]
        self.assertEqual((me["name"], other["name"]), ("Windows（Chrome）", "iPad（Safari）"))
        s, _, _ = self.call("DELETE", f"/api/devices/{other['id']}", cookie=pc)
        self.assertEqual(s, 200)
        self.assertEqual(self.call("GET", "/api/meta", cookie=ipad)[0], 401)   # 解除した iPad は使えない
        self.assertEqual(self.call("GET", "/api/meta", cookie=pc)[0], 200)
        s, d, h = self.call("POST", "/api/logout", {}, cookie=pc)
        self.assertIn("Max-Age=0", h["Set-Cookie"])
        self.assertEqual(self.call("GET", "/api/meta", cookie=pc)[0], 401)

    def test_keep_alive_connection(self):
        """同じ接続（keep-alive）で続けて要求しても、要求ごとにセッションを確かめる（ログイン後・解除後）。"""
        import http.client
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=10)
        self.addCleanup(conn.close)

        def req(method, path, body=None, cookie=None):
            h = {"Host": f"127.0.0.1:{self.port}", "X-Yakushi-Flash": "1", "Content-Type": "application/json"}
            if cookie:
                h["Cookie"] = cookie
            conn.request(method, path, json.dumps(body) if body is not None else None, h)
            r = conn.getresponse()
            r.read()
            return r.status, r.getheader("Set-Cookie")

        self.assertEqual(req("GET", "/api/meta")[0], 401)
        s, set_cookie = req("POST", "/api/login", {"passcode": self.code})
        cookie = set_cookie.split(";")[0]
        self.assertEqual(req("GET", "/api/meta", cookie=cookie)[0], 200)
        devices = self.call("GET", "/api/devices", cookie=cookie)[1]
        self.app.auth.revoke(devices[0]["id"])
        self.assertEqual(req("GET", "/api/meta", cookie=cookie)[0], 401)   # 解除はすぐに効く

    def test_revoke_others(self):
        a, b, c = self.login(), self.login(), self.login()
        self.assertEqual(self.call("POST", "/api/devices/revoke-others", {}, cookie=a)[0], 403)
        s, d, _ = self.call("POST", "/api/devices/revoke-others", {"current_passcode": self.code}, cookie=a)
        self.assertEqual((s, d["revoked"]), (200, 2))
        self.assertEqual([self.call("GET", "/api/meta", cookie=x)[0] for x in (a, b, c)], [200, 401, 401])

    def test_registration_off(self):
        c = self.login()
        s, d, _ = self.call("POST", "/api/lan/registration", {"enabled": False}, cookie=c)
        self.assertEqual((s, d["registration_open"]), (200, False))
        s, d, _ = self.call("POST", "/api/login", {"passcode": self.code})
        self.assertEqual(s, 403)                                   # 正しいパスコードでも新規登録できない
        self.assertEqual(self.call("GET", "/api/meta", cookie=c)[0], 200)   # 登録済みは使える
        self.assertEqual(self.call("POST", "/api/lan/registration", {"enabled": True}, cookie=c)[0], 403)
        s, d, _ = self.call("POST", "/api/lan/registration", {"enabled": True, "current_passcode": self.code}, cookie=c)
        self.assertTrue(d["registration_open"])
        self.assertTrue(lan.LanAuth(self.dir / lan.SETTINGS_NAME).registration_open)   # 再起動後も同じ

    def test_relayed_rejected(self):
        c = self.login()
        s, _, _ = self.call("GET", "/api/meta", cookie=c, headers={"X-Forwarded-For": "100.64.0.9"})
        self.assertEqual(s, 403)

    def test_lockout_survives_restart(self):
        for _ in range(lan.MAX_FAILURES):
            self.call("POST", "/api/login", {"passcode": "wrong"})
        self.assertEqual(self.call("POST", "/api/login", {"passcode": self.code})[0], 429)
        again = lan.LanAuth(self.dir / lan.SETTINGS_NAME)          # 再起動しても制限は残る
        self.assertGreater(again.locked_for("127.0.0.1"), 0)


# ---------------------------------------------------------------- 以前の版からの引き継ぎ
class LegacyTest(unittest.TestCase):
    def test_old_settings_keep_devices(self):
        """以前の版の settings.json（lan_passcode と lan_tokens のハッシュだけ）でも、登録済みの端末はそのまま。"""
        with tempfile.TemporaryDirectory() as d:
            p = Path(d) / "settings.json"
            token = "legacy-token-value"
            p.write_text(json.dumps({"lan_passcode": "123456", "lan_tokens": [lan._hash(token)]}), encoding="utf-8")
            a = lan.LanAuth(p)
            self.assertEqual(a.passcode, "123456")
            self.assertTrue(a.check(token))
            self.assertEqual(a.list_sessions()[0]["name"], lan.LEGACY_NAME)
            data = json.loads(p.read_text(encoding="utf-8"))
            self.assertEqual(data["lan_tokens"], [lan._hash(token)])   # 以前の版に戻しても使える
            self.assertNotIn(token, p.read_text(encoding="utf-8"))
            sid = a.list_sessions()[0]["id"]
            a.revoke(sid)
            self.assertEqual(json.loads(p.read_text(encoding="utf-8"))["lan_tokens"], [])


# ---------------------------------------------------------------- クラウドモード
class CloudModeTest(ClientMixin, unittest.TestCase):
    PASSWORD = "correct horse battery staple"

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.dir = Path(self.tmp.name)
        cfg = config.parse({"cloud": {"allowed_hosts": [HOST]}})
        auth.CloudAuth(self.dir / server.CLOUD_AUTH_NAME).set_password(self.PASSWORD)
        self.app = server.App(self.dir / "flashcards.db", cfg=cfg, mode="cloud")
        self.addCleanup(self.app.conn.close)
        self.httpd, self.port = start_server(self.app)
        self.addCleanup(self.httpd.server_close)
        self.addCleanup(self.httpd.shutdown)

    def c(self, method, path, body=None, cookie=None, headers=None):
        return self.call(method, path, body, cookie, host=HOST, headers=headers)

    def login(self, xff="100.64.0.2"):
        s, _, h = self.c("POST", "/api/login", {"password": self.PASSWORD}, headers={"X-Forwarded-For": xff})
        self.assertEqual(s, 200)
        return h["Set-Cookie"]

    def test_requires_auth_even_via_local_proxy(self):
        """tailscale serve などの中継は 127.0.0.1 から来るが、それだけでは通さない。"""
        for hdr in ({}, {"X-Forwarded-For": "127.0.0.1"}, {"Tailscale-User-Login": "me@example.com"},
                    {"X-Forwarded-For": "100.64.0.2", "X-Forwarded-Proto": "https"}):
            s, d, _ = self.c("GET", "/api/meta", headers=hdr)
            self.assertEqual((s, d.get("mode")), (401, "cloud"), hdr)

    def test_cookie_attributes(self):
        cookie = self.login()
        self.assertTrue(cookie.startswith(server.CLOUD_COOKIE + "="))
        for attr in ("Secure", "HttpOnly", "SameSite=Strict", "Path=/"):
            self.assertIn(attr, cookie)
        self.assertNotIn("Domain=", cookie)
        s, d, h = self.c("GET", "/api/meta", cookie=cookie.split(";")[0])
        self.assertEqual(s, 200)
        self.assertIn("max-age", h["Strict-Transport-Security"])

    def test_lan_cookie_name_not_accepted(self):
        token = self.login().split(";")[0].split("=", 1)[1]
        self.assertEqual(self.c("GET", "/api/meta", cookie=f"yf_token={token}")[0], 401)

    def test_host_header(self):
        cookie = self.login().split(";")[0]
        self.assertEqual(self.call("GET", "/api/meta", cookie=cookie, host="evil.example")[0], 403)
        self.assertEqual(self.call("GET", "/api/meta", cookie=cookie, host=f"{HOST}:8080")[0], 403)
        self.assertEqual(self.call("GET", "/api/meta", cookie=cookie, host=f"{HOST}:443")[0], 200)

    def test_funnel_rejected(self):
        cookie = self.login().split(";")[0]
        s, _, _ = self.c("GET", "/api/meta", cookie=cookie, headers={"Tailscale-Funnel-Request": "?1"})
        self.assertEqual(s, 403)

    def test_csrf_requires_https_origin(self):
        cookie = self.login().split(";")[0]
        body = {"subject": "薬理", "front": "a", "back": "b"}
        self.assertEqual(self.c("POST", "/api/cards", body, cookie, {"Origin": f"http://{HOST}"})[0], 403)
        self.assertEqual(self.c("POST", "/api/cards", body, cookie, {"Origin": "https://evil.example"})[0], 403)
        self.assertEqual(self.c("POST", "/api/cards", body, cookie, {"Origin": f"https://{HOST}"})[0], 201)

    def test_wrong_password_and_limits(self):
        # 端末ごと: 同じ接続元（X-Forwarded-For）から5回で停止。別の接続元はまだ入れる
        for _ in range(5):
            self.assertEqual(self.c("POST", "/api/login", {"password": "wrong wrong wrong"},
                                    headers={"X-Forwarded-For": "100.64.0.7"})[0], 403 if _ < 4 else 429)
        self.assertEqual(self.c("POST", "/api/login", {"password": self.PASSWORD},
                                headers={"X-Forwarded-For": "100.64.0.7"})[0], 429)
        self.login("100.64.0.8")
        # 全体: 接続元を変えながら間違え続けると、正しいパスワードでも全体を止める
        for i in range(20):
            self.c("POST", "/api/login", {"password": "x" * 12}, headers={"X-Forwarded-For": f"100.64.1.{i}"})
        self.assertEqual(self.c("POST", "/api/login", {"password": self.PASSWORD},
                                headers={"X-Forwarded-For": "100.64.2.1"})[0], 429)
        again = auth.CloudAuth(self.dir / server.CLOUD_AUTH_NAME)   # 再起動しても残る
        self.assertGreater(again.locked_for("100.64.9.9"), 0)

    def test_spoofed_forwarded_for_from_untrusted_peer(self):
        """信頼するプロキシ以外から来た X-Forwarded-For は接続元の判定にも使わない。"""
        self.assertEqual(websec.client_ip("100.64.0.5", {"X-Forwarded-For": "1.2.3.4"}, ["127.0.0.1"], True),
                         "100.64.0.5")
        # 信頼するプロキシからの要求でも、利用者が左に書き足した偽の値は使わない
        self.assertEqual(websec.client_ip("127.0.0.1", {"X-Forwarded-For": "6.6.6.6, 100.64.0.5"},
                                          ["127.0.0.1"], True), "100.64.0.5")
        self.assertEqual(websec.client_ip("127.0.0.1", {"X-Forwarded-For": "garbage"}, ["127.0.0.1"], True),
                         "127.0.0.1")
        self.assertEqual(websec.client_ip("127.0.0.1", {}, ["127.0.0.1"], True), "127.0.0.1")

    def test_revoke_and_logout(self):
        a = self.login().split(";")[0]
        b = self.login("100.64.0.3").split(";")[0]
        devices = self.c("GET", "/api/devices", cookie=a)[1]
        other = [d for d in devices if not d["current"]][0]
        self.assertEqual(self.c("DELETE", f"/api/devices/{other['id']}", cookie=a)[0], 200)
        self.assertEqual(self.c("GET", "/api/meta", cookie=b)[0], 401)
        self.assertEqual(self.c("POST", "/api/devices/revoke-others", {"password": "nope"}, cookie=a)[0], 403)

    def test_no_lan_admin(self):
        cookie = self.login().split(";")[0]
        self.assertEqual(self.c("POST", "/api/lan/passcode", {"current_passcode": "x"}, cookie)[0], 400)
        self.assertEqual(self.c("POST", "/api/shortcut", {}, cookie)[0], 403)


class CloudAuthUnitTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.path = Path(self.tmp.name) / "cloud_auth.json"
        self.wall = FakeTime()
        self.a = auth.CloudAuth(self.path, wall=self.wall, idle_days=30, max_days=90)

    def test_password_hashed(self):
        self.a.set_password("a long passphrase for test")
        text = self.path.read_text(encoding="utf-8")
        self.assertNotIn("a long passphrase for test", text)
        self.assertTrue(json.loads(text)["cloud_password"].startswith("scrypt$"))
        self.assertTrue(self.a.verify("a long passphrase for test"))
        self.assertFalse(self.a.verify("a long passphrase for tesT"))
        if os.name == "posix":
            self.assertEqual(self.path.stat().st_mode & 0o077, 0)   # 本人だけが読める

    def test_strength(self):
        for weak in ("short", "aaaaaaaaaaaaaaaa", ""):
            with self.assertRaises(ValueError):
                self.a.set_password(weak)

    def test_password_change_logs_out(self):
        self.a.set_password("first passphrase 123")
        t = self.a.login("c", "first passphrase 123")
        self.assertTrue(self.a.check(t))
        self.assertEqual(self.a.set_password("second passphrase 456"), 1)
        self.assertFalse(self.a.check(t))

    def test_session_expiry(self):
        self.a.set_password("first passphrase 123")
        t = self.a.login("c", "first passphrase 123")
        token_text = self.path.read_text(encoding="utf-8")
        self.assertNotIn(t, token_text)                       # トークンそのものは保存しない
        self.wall.t += 29 * auth.DAY
        self.assertTrue(self.a.check(t))                      # 使うと期限が延びる
        self.wall.t += 29 * auth.DAY
        self.assertTrue(self.a.check(t))
        self.wall.t += 31 * auth.DAY                          # 31日使わないと失効
        self.assertFalse(self.a.check(t))
        t2 = self.a.login("c", "first passphrase 123")
        for _ in range(4):                                    # 使い続けても最長90日で失効
            self.wall.t += 25 * auth.DAY
            self.a.check(t2)
        self.assertFalse(self.a.check(t2))

    def test_unknown_hash_format(self):
        self.assertFalse(auth.verify_secret("x", "md5$abc"))
        self.assertFalse(auth.verify_secret("x", "garbage"))


class ModeStartupTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.dir = Path(self.tmp.name)
        patcher = mock.patch.dict(os.environ, {"YAKUSHI_FLASH_DIR": self.tmp.name})
        patcher.start()
        self.addCleanup(patcher.stop)
        self.addCleanup(applog.reset)

    def run_main(self, *args):
        with redirect_stdout(io.StringIO()) as out:
            rc = server.main(list(args))
        return rc, out.getvalue()

    def test_cloud_refuses_without_password_or_host(self):
        rc, out = self.run_main("--mode", "cloud", "--port", "18991", "--allowed-host", HOST)
        self.assertEqual(rc, 1)
        self.assertIn("--set-password", out)
        auth.CloudAuth(self.dir / server.CLOUD_AUTH_NAME).set_password("a long passphrase for test")
        rc, out = self.run_main("--mode", "cloud", "--port", "18991")
        self.assertEqual(rc, 1)
        self.assertIn("allowed-host", out)

    def test_conflicting_mode_flags(self):
        self.assertEqual(self.run_main("--lan", "--mode", "cloud")[0], 1)

    def test_admin_commands(self):
        rc, out = self.run_main("--devices")
        self.assertEqual(rc, 1)                                   # PC 専用モードには端末がない
        with mock.patch("getpass.getpass", side_effect=["a long passphrase 1", "a long passphrase 1"]):
            rc, out = self.run_main("--set-password", "--port", "18992")
        self.assertEqual(rc, 0)
        self.assertTrue(auth.CloudAuth(self.dir / server.CLOUD_AUTH_NAME).verify("a long passphrase 1"))
        rc, out = self.run_main("--lan", "--reset-passcode", "--port", "18992")
        code = lan.LanAuth(self.dir / lan.SETTINGS_NAME).passcode
        self.assertEqual(rc, 0)
        self.assertIn(code, out)
        self.assertEqual(self.run_main("--lan", "--registration", "off", "--port", "18992")[0], 0)
        self.assertFalse(lan.LanAuth(self.dir / lan.SETTINGS_NAME).registration_open)
        self.assertEqual(self.run_main("--mode", "cloud", "--reset-passcode")[0], 1)

    def test_set_password_mismatch(self):
        a = auth.CloudAuth(self.dir / "c.json")
        answers = iter(["a long passphrase 1", "a different one 22"])
        self.assertEqual(admin_cli.set_password(a, ask_secret=lambda _: next(answers), out=lambda *_: None), 1)
        self.assertFalse(a.has_password)

    def test_legacy_settings_from_reference(self):
        """以前の版で作った settings.json（コピー）を読み込んでも、登録済みの端末が使える。"""
        ref = os.environ.get("YF_LEGACY_SETTINGS")
        if not ref:
            self.skipTest("以前の版で作った settings.json の場所（YF_LEGACY_SETTINGS）が指定されていません")
        shutil.copy(ref, self.dir / "settings.json")
        token = Path(ref).with_name("legacy_token.txt").read_text().strip()
        self.assertTrue(lan.LanAuth(self.dir / "settings.json").check(token))


class UnitTest(unittest.TestCase):
    def test_same_origin(self):
        ok = websec.same_origin
        self.assertTrue(ok({"Host": "127.0.0.1:8765"}, "http"))
        self.assertTrue(ok({"Host": "127.0.0.1:8765", "Origin": "http://127.0.0.1:8765"}, "http"))
        self.assertFalse(ok({"Host": "127.0.0.1:8765", "Origin": "http://127.0.0.1:9999"}, "http"))
        self.assertTrue(ok({"Host": f"{HOST}", "Origin": f"https://{HOST}"}, "https"))
        self.assertTrue(ok({"Host": f"{HOST}:443", "Origin": f"https://{HOST}"}, "https"))
        self.assertFalse(ok({"Host": f"{HOST}", "Origin": f"http://{HOST}"}, "https"))
        self.assertFalse(ok({"Host": "a", "Origin": "null"}, "http"))

    def test_device_label(self):
        self.assertEqual(auth.device_label("Mozilla/5.0 (iPad; CPU OS 17_0) Version/17 Mobile Safari/604.1"),
                         "iPad（Safari）")
        self.assertEqual(auth.device_label("Mozilla/5.0 (Windows NT 10.0) AppleWebKit Chrome/120 Safari/537 Edg/120"),
                         "Windows（Edge）")
        self.assertEqual(auth.device_label(""), "端末")


if __name__ == "__main__":
    unittest.main()
