"""起動スクリプト: ローカルサーバーを立ち上げてブラウザで開く。

    python server.py               # 通常起動
    python server.py --no-browser  # ブラウザを開かない
    python server.py --port 8800   # ポートを指定
    python server.py --lan         # iPad など同じ Wi-Fi の機器からも使う（PC からも含めパスコード必須）
    python server.py --mode cloud  # Tailscale の HTTPS の後ろで使う（パスワード必須。運用手順書.md）
    python server.py --set-password            # クラウドモードのパスワードを設定・変更する
    python server.py --lan --devices           # 登録済みの端末の一覧（--revoke-devices で全解除）
    python server.py --lan --reset-passcode    # 登録用パスコードを再発行する（登録済みの端末はそのまま）
    python server.py --lan --registration off  # 新しい端末の登録を止める（on で再開）
    python server.py --create-shortcut  # デスクトップにショートカットを作る（Windows）
    python server.py --list-backups     # バックアップの一覧
    python server.py --verify-backup F  # バックアップ F を検査する
    python server.py --backup-now       # 今すぐバックアップを作る
    python server.py --restore [F]      # バックアップから復元する（確認あり。F を省くと一覧から選ぶ）

データの場所は環境変数 YAKUSHI_FLASH_DIR で変更できる。
"""
from __future__ import annotations

import argparse
import json
import mimetypes
import sys
import threading
import traceback
import urllib.request
import webbrowser
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse

sys.path.insert(0, str(Path(__file__).resolve().parent))

from flashcards import APP_ID, VERSION, cloze, config, db, gen, io_json, lan, past, shortcut, srs, stats, storage, timeutil  # noqa: E402
from flashcards import admin_cli, applog, auth, backup_cli, websec  # noqa: E402
from flashcards.applog import logger  # noqa: E402
from flashcards.bulk import parse_bulk  # noqa: E402
from flashcards.subjects import SUBJECTS  # noqa: E402

STATIC_DIR = Path(__file__).resolve().parent / "static"
DEFAULT_PORT = 8765
MAX_BODY = 200 * 1024 * 1024
CSRF_HEADER = "X-Yakushi-Flash"
CLOUD_COOKIE = "__Host-yf_session"


class App:
    """サーバー全体で共有する状態。SQLite へのアクセスはロックで1本化する。"""

    def __init__(self, db_file: Path, lan_mode: bool = False, cfg: config.Config | None = None,
                 mode: str | None = None):
        self.db_file = db_file
        self.cfg = cfg or config.Config()
        self.mode = mode or ("lan" if lan_mode else "local")
        if self.mode not in config.MODES:
            raise ValueError(f"運用モードが正しくありません: {self.mode}")
        self.conn = db.connect(db_file, threadsafe=True)
        self.lock = threading.Lock()
        self.store = db.Store(self.conn)
        self.lan = self.mode == "lan"
        self.auth = make_auth(self.mode, db_file.parent, self.cfg)

    @property
    def cookie_name(self) -> str:
        return CLOUD_COOKIE if self.mode == "cloud" else lan.COOKIE_NAME

    @property
    def backups(self) -> Path:
        return storage.backup_dir(self.db_file.parent, self.cfg.backup.dir)

    def scheduled_backup(self) -> dict | None:
        """起動時・定期の自動バックアップ。失敗してもサーバーは止めない（ログと画面に出す）。"""
        try:
            with self.lock:
                return storage.scheduled_backup(self.conn, self.backups, self.cfg.backup)
        except Exception as e:   # バックアップの失敗で学習を止めない
            logger.error("自動バックアップに失敗しました: %s", e)
            print(f"  ※ 自動バックアップに失敗しました: {e}")
            return None


def make_auth(mode: str, data: Path, cfg: config.Config):
    """運用モードに応じた認証（local は認証なし = None）。"""
    if mode == "lan":
        return lan.LanAuth(data / lan.SETTINGS_NAME, policy=cfg.login, session_days=cfg.lan_session_days)
    if mode == "cloud":
        return auth.CloudAuth(data / CLOUD_AUTH_NAME, policy=cfg.login, idle_days=cfg.cloud_session_idle_days,
                              max_days=cfg.cloud_session_max_days)
    return None


CLOUD_AUTH_NAME = "cloud_auth.json"


class BackupScheduler(threading.Thread):
    """起動中も定期的に自動バックアップを確認する（既定 1 時間ごとに確認し、必要なときだけ作る）。"""

    def __init__(self, app: App, check_seconds: float = 3600):
        super().__init__(daemon=True, name="backup-scheduler")
        self.app = app
        self.check_seconds = check_seconds
        self.stop_event = threading.Event()

    def run(self):
        while not self.stop_event.wait(self.check_seconds):
            r = self.app.scheduled_backup()
            if r and r.get("created"):
                print(f"  自動バックアップ: {Path(r['created']).name}")

    def stop(self):
        self.stop_event.set()


class ApiError(Exception):
    def __init__(self, status: int, message: str):
        super().__init__(message)
        self.status = status


def _int(value, name="id") -> int:
    try:
        return int(value)
    except (TypeError, ValueError):
        raise ApiError(400, f"{name} が正しくありません") from None


def weak_with_plain(data: dict) -> dict:
    for c in data["cards"]:
        c["front_plain"] = cloze.plain(c["front"])
    return data


class Handler(BaseHTTPRequestHandler):
    app: App  # 起動時に設定
    port: int
    protocol_version = "HTTP/1.1"
    timeout = 60
    server_version = "yakushi-flash"   # 応答ヘッダーに Python の版を出さない
    sys_version = ""

    def log_message(self, fmt, *args):  # 静かにする（エラーだけ表示）
        pass

    # ---- 共通 ----
    def _host_ok(self) -> bool:
        return websec.mode_host_allowed(self.app.mode, self.headers.get("Host") or "", self.port,
                                        self.app.cfg.allowed_hosts)

    def _client_ip(self) -> str:
        return self.client_address[0]

    def _client_key(self) -> str:
        """ログイン試行の制限に使う接続元（認証の可否には使わない）。"""
        return websec.client_ip(self._client_ip(), self.headers, self.app.cfg.trusted_proxies,
                                self.app.mode == "cloud")

    def _is_local(self) -> bool:
        """この PC 自身からのアクセスか（ショートカットの作成など PC だけの操作の判定。認証の省略には使わない）。"""
        return lan.is_loopback(self._client_ip())

    def _transport_problem(self) -> str | None:
        """運用モードに合わない経路の要求なら理由を返す。"""
        mode = self.app.mode
        if mode == "cloud":
            if self.headers.get(websec.FUNNEL_HEADER) is not None:
                return "インターネットへの公開（Tailscale Funnel）経由では使えません"
            return None
        if websec.forwarded(self.headers):
            return "中継（プロキシ・Tailscale など）経由のアクセスは、このモードでは使えません"
        if mode == "local":
            bound = self.server.server_address[0] if getattr(self, "server", None) else ""
            if not (websec.is_loopback_addr(bound) and websec.is_loopback_addr(self._client_ip())):
                return "PC 専用モードは、この PC からだけ使えます"
        return None

    def _cookie(self, name: str) -> str | None:
        for part in (self.headers.get("Cookie") or "").split(";"):
            k, _, v = part.strip().partition("=")
            if k == name:
                return v
        return None

    _NO_SESSION = object()
    _session_cache = _NO_SESSION

    def _session(self) -> dict | None:
        """この要求のセッション。1つの接続で複数の要求が来る（keep-alive）ので、要求ごとに調べ直す。"""
        if self.app.auth is None:
            return None
        if self._session_cache is self._NO_SESSION:
            self._session_cache = self.app.auth.find(self._cookie(self.app.cookie_name))
        return self._session_cache

    def _authorized(self) -> bool:
        """PC 専用モード（127.0.0.1 だけで待ち受け、中継なし。_transport_problem で確認済み）だけ認証なし。
        LAN・クラウドは接続元に関係なく（127.0.0.1 からでも）登録済みの端末のセッションが必要。"""
        if self.app.mode == "local":
            return self._transport_problem() is None
        return self._session() is not None

    def _send(self, status: int, body: bytes, ctype: str, extra: dict | None = None):
        extra = dict(extra or {})
        self.send_response(status)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", extra.pop("Cache-Control", "no-store"))
        self.send_header("X-Content-Type-Options", "nosniff")
        for k, v in websec.security_headers(self.app.mode).items():
            self.send_header(k, v)
        for k, v in extra.items():
            self.send_header(k, v)
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def _json(self, data, status: int = 200, extra: dict | None = None):
        body = json.dumps(data, ensure_ascii=False).encode("utf-8")
        self._send(status, body, "application/json; charset=utf-8", extra)

    def _body(self) -> dict:
        length = int(self.headers.get("Content-Length") or 0)
        if length > MAX_BODY:
            raise ApiError(413, "データが大きすぎます")
        raw = self.rfile.read(length) if length else b"{}"
        try:
            data = json.loads(raw.decode("utf-8-sig"))
        except (UnicodeDecodeError, json.JSONDecodeError):
            raise ApiError(400, "JSON の形式が正しくありません") from None
        if not isinstance(data, dict):
            raise ApiError(400, "JSON の形式が正しくありません")
        return data

    def _dispatch(self, method: str):
        self._session_cache = self._NO_SESSION   # 前の要求の結果を使い回さない
        if not self._host_ok():
            self._json({"error": "許可されていないアクセスです"}, 403)
            return
        problem = self._transport_problem()
        if problem:
            logger.warning("受け付けなかった要求（%s）: 接続元=%s", problem, self._client_ip())
            self._json({"error": problem}, 403)
            return
        url = urlparse(self.path)
        path = url.path
        query = {k: v[-1] for k, v in parse_qs(url.query).items()}
        try:
            if path.startswith("/api/"):
                if method != "GET" and (self.headers.get(CSRF_HEADER) != "1" or not websec.same_origin(
                        self.headers, "https" if self.app.mode == "cloud" else "http")):
                    raise ApiError(403, "許可されていないアクセスです")
                name = path[len("/api/"):].strip("/")
                if name not in ("ping", "login") and not self._authorized():
                    msg = "パスワードを入力してください" if self.app.mode == "cloud" else "パスコードを入力してください"
                    return self._json({"error": msg, "auth": True, "mode": self.app.mode}, 401)
                body = self._body() if method in ("POST", "PUT") else {}
                with self.app.lock:
                    self._api(method, path[len("/api/"):].strip("/").split("/"), query, body)
            elif method == "GET":
                self._static(path)
            else:
                raise ApiError(404, "見つかりません")
        except ApiError as e:
            self._json({"error": str(e)}, e.status)
        except KeyError as e:
            self._json({"error": e.args[0] if e.args else "見つかりません"}, 404)
        except ValueError as e:
            self._json({"error": str(e)}, 400)
        except storage.BackupError as e:
            self._json({"error": str(e)}, 500)
        except Exception:  # 想定外（詳しい内容は画面に返さず、黒い画面とログにだけ出す）
            traceback.print_exc()
            logger.exception("想定外のエラー: %s %s", method, urlparse(self.path).path)
            self._json({"error": "内部エラーが起きました（詳しくは PC の黒い画面かログを確認してください）"}, 500)

    def do_GET(self):
        self._dispatch("GET")

    def do_HEAD(self):
        self._dispatch("GET")

    def do_POST(self):
        self._dispatch("POST")

    def do_PUT(self):
        self._dispatch("PUT")

    def do_DELETE(self):
        self._dispatch("DELETE")

    # ---- 静的ファイル ----
    def _static(self, path: str):
        if path in ("", "/"):
            path = "/index.html"
        target = (STATIC_DIR / path.lstrip("/")).resolve()
        if STATIC_DIR.resolve() not in target.parents or not target.is_file():
            raise ApiError(404, "見つかりません")
        ctype = mimetypes.guess_type(target.name)[0] or "application/octet-stream"
        if ctype.startswith("text/") or ctype in ("application/javascript",):
            ctype += "; charset=utf-8"
        self._send(200, target.read_bytes(), ctype)

    # ---- API ----
    def _api(self, method: str, parts: list[str], q: dict, body: dict):
        app = self.app
        st = app.store
        conn = app.conn
        route = (method, parts[0] if parts else "")

        if route == ("GET", "ping"):
            return self._json({"app": APP_ID, "version": VERSION, "lan": app.lan, "mode": app.mode})

        if route == ("POST", "login"):
            return self._login(body)

        if route == ("GET", "meta"):
            meta = {
                "app": APP_ID, "version": VERSION, "subjects": SUBJECTS,
                "intervals": srs.INTERVALS, "mature_days": srs.MATURE_DAYS,
                "mature_stage": srs.MATURE_STAGE, "day_boundary_hour": srs.DAY_BOUNDARY_HOUR,
                "today": st.today().isoformat(), "db_path": str(app.db_file),
                "backup_dir": str(app.backups), "lan": app.lan, "is_local": self._is_local(),
                "can_shortcut": sys.platform == "win32" and self._is_local(),
                "past_available": past.available(), "flag_tag": db.FLAG_TAG,
                "leech_tag": db.LEECH_TAG, "leech_threshold": db.LEECH_THRESHOLD,
                "gen_reasons": gen.REASONS, "gen_kinds": gen.KIND_LABELS, "gen_tag": gen.GEN_TAG,
                "gen_daily_limit": gen.DAILY_LIMIT, "gen_pending_limit": gen.PENDING_LIMIT,
                "hint_fade_days": cloze.HINT_FADE_DAYS, "overload_holes": gen.MAX_HOLES + 1,
                "mode": app.mode, "backup_policy": vars(app.cfg.backup),
            }
            if app.lan:   # パスコードそのものは Web 画面に返さない（PC の黒い画面にだけ表示）
                meta["lan_urls"] = [f"http://{ip}:{self.port}/" for ip in lan.local_ips()]
                meta["registration_open"] = app.auth.registration_open
            if app.auth is not None:
                meta["session"] = {"name": self._session()["name"]} if self._session() else None
            return self._json(meta)

        if parts[0] == "lan" and method == "POST":
            return self._lan_admin(parts[1:], body)

        if parts[0] in ("devices", "logout"):
            return self._devices(method, parts, body)

        if route == ("GET", "dashboard"):
            d = stats.dashboard(conn, st.today())
            d["memos"] = conn.execute("SELECT COUNT(*) FROM memos").fetchone()[0]
            for key, tag in (("flagged", db.FLAG_TAG), ("leech", db.LEECH_TAG)):
                d[key] = conn.execute("SELECT COUNT(*) FROM card_tags WHERE tag = ?", (tag,)).fetchone()[0]
            return self._json(d)

        if parts[0] == "generated":
            return self._generated(method, parts[1:], q, body)

        if parts[0] == "memos":
            if method == "GET" and len(parts) == 1:
                return self._json(st.list_memos())
            if method == "POST" and len(parts) == 1:
                return self._json(st.add_memo(str(body.get("text", "")), str(body.get("subject", ""))), 201)
            if len(parts) == 2 and method == "GET":
                return self._json(st.get_memo(_int(parts[1])))
            if len(parts) == 2 and method == "DELETE":
                st.delete_memo(_int(parts[1]))
                return self._json({"deleted": _int(parts[1])})

        if parts[0] == "past" and method == "GET":
            kind = parts[1] if len(parts) > 1 else ""
            if kind == "":
                return self._json(past.search(
                    conn, subject=q.get("subject", ""), theme=q.get("theme", ""), q=q.get("q", ""),
                    hide_made=q.get("hide_made") == "1",
                    limit=max(1, min(100, _int(q.get("limit", 30), "limit"))),
                    offset=max(0, _int(q.get("offset", 0), "offset"))))
            if kind == "themes":
                return self._json(past.themes(q.get("subject", "")))
            if kind == "draft":
                return self._json(past.draft(q.get("id", ""), q.get("style", "qa") or "qa"))
            if kind == "coverage":
                return self._json(past.coverage(conn, q.get("subject", "")))

        if parts[0] == "session" and method == "GET" and parts[1:] in (["next"], ["count"]):
            filt = {"subject": q.get("subject", ""), "tags": q.get("tags", ""),
                    "tag_mode": q.get("tag_mode", "or") or "or"}
            if parts[1] == "count":
                return self._json(st.session_counts(**filt))
            return self._json(st.next_card(**filt, order=q.get("order", "due") or "due",
                                           session=q.get("session") or None))

        if route == ("POST", "review"):
            result = st.record_review(_int(body.get("card_id")), str(body.get("rating", "")),
                                      session=body.get("session") or None)
            return self._json(result)

        if route == ("GET", "tags"):
            return self._json(st.all_tags())

        if parts[0] == "cards":
            return self._cards(method, parts[1:], q, body)

        if parts[0] == "images":
            return self._images(method, parts[1:], body)

        if route == ("POST", "render"):   # 追加・編集画面のプレビュー
            front = str(body.get("front", ""))
            masks = cloze.normalize_masks(body.get("masks"), front)
            return self._json({
                "question_html": cloze.render_front(front, masks),
                "back_html": cloze.render_back(str(body.get("back", ""))),
                "masks": masks,
                "image_ids": cloze.image_ids(front),
            })

        if route == ("GET", "units"):
            return self._json(st.units(q.get("subject", "")))

        if parts[0] == "stats" and method == "GET":
            kind = parts[1] if len(parts) > 1 else ""
            if kind == "subjects":
                return self._json(stats.by_subject(conn))
            if kind == "units":
                return self._json(stats.by_unit(conn, q.get("subject", "")))

        if route == ("GET", "weak"):
            days = max(1, min(365, _int(q.get("days", 14), "days")))
            min_again = max(1, min(50, _int(q.get("min", 2), "min")))
            return self._json(weak_with_plain(stats.weak(conn, st.today(), days, min_again)))

        if route == ("POST", "shortcut"):
            if not self._is_local() or app.mode == "cloud":
                raise ApiError(403, "ショートカットは PC からだけ作れます")
            try:
                return self._json({"created": shortcut.create_desktop_shortcuts()})
            except RuntimeError as e:
                raise ApiError(400, str(e)) from None

        if route == ("POST", "backup"):
            path = storage.make_backup(conn, app.backups, "manual")
            return self._json({"path": str(path)})

        if route == ("GET", "export"):
            data = io_json.export_data(conn)
            name = f"yakushi-flash_{timeutil.now():%Y%m%d_%H%M%S}.json"
            body_bytes = json.dumps(data, ensure_ascii=False, indent=1).encode("utf-8")
            return self._send(200, body_bytes, "application/json; charset=utf-8",
                              {"Content-Disposition": f'attachment; filename="{name}"'})

        if route == ("POST", "import"):
            mode = str(body.get("mode", ""))
            if mode not in io_json.MODES:
                raise ApiError(400, "取り込み方法（追加／全置き換え）を選んでください")
            backup = storage.make_backup(conn, app.backups, "before-import")
            result = io_json.import_data(conn, body.get("data"), mode)
            result["backup"] = str(backup)
            return self._json(result)

        raise ApiError(404, "見つかりません")

    def _login(self, body: dict):
        a = self.app.auth
        if a is None:
            raise ApiError(400, "PC 専用モードではログインは不要です")
        client = self._client_key()
        wait = a.locked_for(client)
        if wait:
            logger.warning("ログインを受け付けませんでした（試行の制限中）: 接続元=%s", client)
            raise ApiError(429, f"間違いが続いたため、あと{(wait + 59) // 60}分ほど待ってから入力してください")
        if self.app.lan and not a.registration_open:
            raise ApiError(403, "新しい端末の登録は停止中です。PC の「データ」画面か、黒い画面のコマンドで再開してください")
        secret = str(body.get("password" if self.app.mode == "cloud" else "passcode") or "")
        name = str(body.get("device_name") or "").strip()[:40] or auth.device_label(self.headers.get("User-Agent", ""))
        token = a.login(client, secret, name)
        if token is None:
            logger.warning("ログインに失敗しました: 接続元=%s モード=%s", client, self.app.mode)
            if a.locked_for(client):
                raise ApiError(429, f"間違いが続いたため、{int(a.policy.lock_minutes)}分ほど待ってから入力してください")
            raise ApiError(403, "パスワードが違います" if self.app.mode == "cloud" else "パスコードが違います")
        logger.info("ログインしました: 端末=%s 接続元=%s モード=%s", name, client, self.app.mode)
        return self._json({"ok": True}, 200, {"Set-Cookie": self._cookie_header(token)})

    def _cookie_header(self, token: str, max_age: int | None = None) -> str:
        if self.app.mode == "cloud":
            age = int(self.app.cfg.cloud_session_idle_days * 86400) if max_age is None else max_age
            return f"{CLOUD_COOKIE}={token}; Max-Age={age}; Path=/; Secure; HttpOnly; SameSite=Strict"
        age = lan.COOKIE_MAX_AGE if max_age is None else max_age
        return f"{lan.COOKIE_NAME}={token}; Max-Age={age}; Path=/; HttpOnly; SameSite=Strict"

    def _require_secret(self, body: dict) -> None:
        """設定の変更の前の再確認（パスコード・パスワードをもう一度入れてもらう）。"""
        key = "password" if self.app.mode == "cloud" else "current_passcode"
        if not self.app.auth.confirm_secret(self._client_key(), str(body.get(key) or "")):
            logger.warning("設定の変更で確認に失敗しました: 接続元=%s", self._client_key())
            raise ApiError(403, "確認のためのパスワードが違います" if self.app.mode == "cloud"
                           else "確認のためのパスコードが違います（PC の黒い画面に表示されています）")

    def _lan_admin(self, rest: list[str], body: dict):
        a = self.app.auth
        if not self.app.lan:
            raise ApiError(400, "iPad から使うモード（start_ipad.bat）で起動していません")
        if rest == ["passcode"]:              # 再発行（登録済みの端末はそのまま）
            self._require_secret(body)
            code = a.reissue_passcode()
            logger.info("登録用パスコードを再発行しました（端末=%s）", self._session()["name"])
            print("  登録用パスコードを再発行しました。新しいパスコード:", code)
            return self._json({"passcode": code})
        if rest == ["registration"]:
            enabled = bool(body.get("enabled"))
            if enabled:                        # 再開するときだけ確認する（止めるのはいつでもできる）
                self._require_secret(body)
            a.set_registration(enabled)
            logger.info("新しい端末の登録を%sしました", "再開" if enabled else "停止")
            return self._json({"registration_open": a.registration_open})
        raise ApiError(404, "見つかりません")

    def _devices(self, method: str, parts: list[str], body: dict):
        a = self.app.auth
        if a is None:
            raise ApiError(400, "PC 専用モードでは端末の登録はありません")
        cur = self._session()
        clear = {"Set-Cookie": self._cookie_header("", 0)}
        if parts == ["logout"] and method == "POST":
            a.revoke(cur["id"])
            logger.info("ログアウトしました: 端末=%s", cur["name"])
            return self._json({"ok": True}, 200, clear)
        if parts == ["devices"] and method == "GET":
            return self._json(a.list_sessions(self._cookie(self.app.cookie_name)))
        if parts == ["devices", "revoke-others"] and method == "POST":
            self._require_secret(body)
            n = a.revoke_others(cur["id"])
            logger.info("この端末以外の %d 台の登録を解除しました（端末=%s）", n, cur["name"])
            return self._json({"revoked": n})
        if len(parts) == 2 and method == "DELETE":
            if not a.revoke(parts[1]):
                raise ApiError(404, "その端末は見つかりません（すでに解除されています）")
            logger.info("端末の登録を解除しました: id=%s（操作した端末=%s）", parts[1], cur["name"])
            return self._json({"revoked": parts[1], "self": parts[1] == cur["id"]},
                              200, clear if parts[1] == cur["id"] else None)
        raise ApiError(404, "見つかりません")

    def _generated(self, method: str, rest: list[str], q: dict, body: dict):
        st, conn = self.app.store, self.app.conn
        if method == "GET" and not rest:
            return self._json(st.list_generated(q.get("status", "pending") or "pending"))
        if method == "GET" and rest == ["count"]:
            return self._json({"pending": gen.pending_count(conn)})
        if method == "GET" and rest == ["style"]:
            return self._json({"style": gen.Style(conn).summary(), "weak": gen.weak_themes(conn, st.today())[:8]})
        if method == "POST" and rest == ["run"]:
            trigger = str(body.get("trigger", "manual"))
            if trigger not in ("daily", "session", "manual"):
                raise ApiError(400, "trigger が正しくありません")
            return self._json(gen.run(conn, st.now(), st.today(), trigger))
        if method == "POST" and len(rest) == 2 and rest[1] == "add":
            ids = st.add_generated(_int(rest[0]), body.get("subject"), body.get("unit"), body.get("front"),
                                   body.get("back"), body.get("masks"), body.get("tags"), bool(body.get("split")))
            return self._json({"card_ids": ids, "pending": gen.pending_count(conn)})
        if method == "POST" and len(rest) == 2 and rest[1] == "discard":
            st.discard_generated(_int(rest[0]), body.get("reason") or None)
            return self._json({"pending": gen.pending_count(conn)})
        raise ApiError(404, "見つかりません")

    def _images(self, method: str, rest: list[str], body: dict):
        st = self.app.store
        if not rest and method == "POST":
            return self._json(st.add_image(body.get("data"), body.get("thumb"),
                                           _int(body.get("width", 0), "width"),
                                           _int(body.get("height", 0), "height")), 201)
        if method == "GET" and 1 <= len(rest) <= 2 and rest[1:] in ([], ["thumb"]):
            data, mime = st.get_image(_int(rest[0]), thumb=rest[1:] == ["thumb"])
            # 画像の中身は id ごとに変わらないので、ブラウザに長く覚えさせてよい
            return self._send(200, data, mime, {"Cache-Control": "private, max-age=31536000, immutable"})
        raise ApiError(404, "見つかりません")

    def _cards(self, method: str, rest: list[str], q: dict, body: dict):
        st = self.app.store
        if not rest:
            if method == "GET":
                limit = max(1, min(500, _int(q.get("limit", 50), "limit")))
                offset = max(0, _int(q.get("offset", 0), "offset"))
                unit = q.get("unit")
                return self._json(st.list_cards(
                    q=q.get("q", "").strip(), subject=q.get("subject", ""),
                    unit=unit if "unit" in q else None, level=q.get("level", ""), tag=q.get("tag", ""),
                    due=q.get("due", ""), sort=q.get("sort", "due"), limit=limit, offset=offset,
                ))
            if method == "POST":
                card_id = st.add_card(body.get("subject", ""), body.get("unit", ""),
                                      body.get("front", ""), body.get("back", ""), body.get("masks"),
                                      body.get("tags"), str(body.get("source") or ""))
                return self._json(st.get_card(card_id), 201)
        if rest == ["split"] and method == "POST":   # 穴ごとに分けて追加（replace_id があれば元のカードを消す）
            ids = st.split_add(body.get("subject", ""), body.get("unit", ""), body.get("front", ""),
                               body.get("back", ""), body.get("masks"), body.get("tags"), str(body.get("source") or ""))
            if body.get("replace_id"):
                st.delete_card(_int(body["replace_id"]))
            return self._json({"card_ids": ids}, 201)
        if rest == ["bulk"] and method == "POST":
            parsed = parse_bulk(str(body.get("text", "")))
            preview = {
                "count": len(parsed.cards),
                "errors": [{"line": n, "message": m} for n, m in parsed.errors],
                "samples": [{"front": f, "back": b, "question_html": cloze.render_front(f),
                             "back_html": cloze.render_back(b)}
                            for f, b in parsed.cards[:5]],
            }
            if body.get("dry_run"):
                return self._json(preview)
            if parsed.errors:
                raise ApiError(400, f"{len(parsed.errors)}行に問題があります。直してから追加してください")
            if not parsed.cards:
                raise ApiError(400, "追加するカードがありません")
            ids = st.add_many(body.get("subject", ""), body.get("unit", ""), parsed.cards, body.get("tags"))
            return self._json({**preview, "added": len(ids)}, 201)
        card_id = _int(rest[0])
        if len(rest) == 1:
            if method == "GET":
                return self._json(st.get_card(card_id))
            if method == "PUT":
                st.update_card(card_id, body.get("subject", ""), body.get("unit", ""),
                               body.get("front", ""), body.get("back", ""), body.get("masks"),
                               body.get("tags"))
                return self._json(st.get_card(card_id))
            if method == "DELETE":
                st.delete_card(card_id)
                return self._json({"deleted": card_id})
        if rest[1:] == ["note"] and method == "POST":
            return self._json(st.append_note(card_id, str(body.get("text", ""))))
        if rest[1:] == ["flag"] and method == "POST":
            return self._json({"tags": st.set_flag(card_id, bool(body.get("on")))})
        if rest[1:] == ["reset"] and method == "POST":
            st.reset_card(card_id)
            return self._json(st.get_card(card_id))
        if rest[1:] == ["history"] and method == "GET":
            return self._json(st.card_history(card_id))
        raise ApiError(404, "見つかりません")


def running_instance(port: int) -> dict | None:
    """すでに起動しているこのアプリの情報（なければ None）。"""
    try:
        with urllib.request.urlopen(f"http://127.0.0.1:{port}/api/ping", timeout=1) as r:
            info = json.loads(r.read().decode("utf-8"))
            return info if info.get("app") == APP_ID else None
    except Exception:
        return None


BIND = {"local": "127.0.0.1", "lan": "0.0.0.0", "cloud": "127.0.0.1"}   # 待ち受けアドレスはモードで固定
MODE_LABEL = {"local": "PC 専用モード（start.bat）", "lan": "iPad から使うモード（start_ipad.bat）",
              "cloud": "クラウドモード（--mode cloud）"}


def _busy_port(port: int) -> int | None:
    for p in range(port, port + 20):
        if running_instance(p):
            return p
    return None


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description="薬剤師国試 フラッシュカード")
    ap.add_argument("--port", type=int, default=DEFAULT_PORT)
    ap.add_argument("--no-browser", action="store_true")
    ap.add_argument("--mode", choices=config.MODES, help="local（PC 専用）/ lan（iPad から使う）/ cloud（Tailscale）")
    ap.add_argument("--lan", action="store_true", help="同じ Wi-Fi の機器（iPad など）からも使う（--mode lan と同じ）")
    ap.add_argument("--allowed-host", action="append", default=[], metavar="NAME",
                    help="クラウドモードで受け付けるホスト名（例: yakushi.xxxx.ts.net）。config.json でも指定できる")
    ap.add_argument("--create-shortcut", action="store_true", help="デスクトップにショートカットを作って終了")
    ap.add_argument("--list-backups", action="store_true", help="バックアップの一覧を表示して終了")
    ap.add_argument("--verify-backup", metavar="FILE", help="バックアップ（またはデータファイル）を検査して終了")
    ap.add_argument("--backup-now", action="store_true", help="今すぐバックアップを作って終了")
    ap.add_argument("--restore", nargs="?", const="", metavar="FILE",
                    help="バックアップから復元して終了（確認あり。FILE を省くと一覧から選ぶ）")
    ap.add_argument("--set-password", action="store_true", help="クラウドモードのパスワードを設定・変更して終了")
    ap.add_argument("--devices", action="store_true", help="登録済みの端末の一覧（--lan か --mode cloud と一緒に）")
    ap.add_argument("--revoke-devices", action="store_true", help="登録済みの端末をすべて解除（確認あり）")
    ap.add_argument("--reset-passcode", action="store_true", help="LAN の登録用パスコードを再発行（端末はそのまま）")
    ap.add_argument("--registration", choices=("on", "off"), help="LAN で新しい端末の登録を受け付けるか")
    args = ap.parse_args(argv)
    if args.lan and args.mode not in (None, "lan"):
        print("--lan と --mode は一緒に使えません")
        return 1
    mode = "lan" if args.lan else (args.mode or "local")
    if args.set_password:
        mode = "cloud"

    data = storage.data_dir()
    applog.setup(data)
    try:
        cfg = config.load(data)
        cfg.allowed_hosts = cfg.allowed_hosts + [config.normalize_host(h) for h in args.allowed_host]
    except ValueError as e:
        print(e)
        return 1
    db_file = storage.db_path()
    bdir = storage.backup_dir(data, cfg.backup.dir)
    if args.list_backups:
        backup_cli.list_backups(bdir)
        return 0
    if args.verify_backup:
        return backup_cli.verify(Path(args.verify_backup))
    if args.backup_now:
        return backup_cli.backup_now(db_file, bdir)
    if args.restore is not None:
        busy = _busy_port(args.port)
        if busy:
            print(f"アプリが起動中です（ポート {busy}）。黒い画面を閉じてアプリを終了してから、もう一度実行してください。")
            return 1
        return backup_cli.restore(db_file, bdir, args.restore)

    admin = args.set_password or args.devices or args.revoke_devices or args.reset_passcode or args.registration
    if admin:
        if mode == "local":
            print("PC 専用モードには端末の登録がありません。--lan（iPad から使うモード）か --mode cloud を付けてください。")
            return 1
        if (args.reset_passcode or args.registration) and mode != "lan":
            print("--reset-passcode と --registration は --lan と一緒に使います。")
            return 1
        busy = _busy_port(args.port)
        if busy:
            print(f"アプリが起動中です（ポート {busy}）。設定を確実に反映するため、黒い画面を閉じてから実行してください。")
            return 1
        a = make_auth(mode, data, cfg)
        if args.set_password:
            return admin_cli.set_password(a)
        if args.reset_passcode:
            return admin_cli.reset_passcode(a)
        if args.registration:
            return admin_cli.registration(a, args.registration)
        if args.revoke_devices:
            return admin_cli.revoke_devices(a)
        return admin_cli.devices(a)

    if args.create_shortcut:
        try:
            paths = shortcut.create_desktop_shortcuts()
        except RuntimeError as e:
            print(e)
            return 1
        print("デスクトップにショートカットを作りました：")
        for path in paths:
            print("  " + path)
        print("今後は、デスクトップのアイコンをダブルクリックすると起動できます。")
        return 0

    running = running_instance(args.port)
    if running:
        running_mode = running.get("mode") or ("lan" if running.get("lan") else "local")
        if running_mode != mode:
            print(f"{MODE_LABEL.get(running_mode, running_mode)}ですでに起動しています。")
            print(f"{MODE_LABEL[mode]}で使うには、いま開いている黒い画面を閉じてから起動し直してください。")
            return 1
        print("すでに起動しています。" + ("ブラウザで開きます。" if mode != "cloud" else ""))
        if not args.no_browser and mode != "cloud":
            webbrowser.open(f"http://127.0.0.1:{args.port}/")
        return 0

    if mode == "cloud":
        problems = []
        if not auth.CloudAuth(data / CLOUD_AUTH_NAME).has_password:
            problems.append("パスワードが設定されていません。先に  python server.py --set-password  を実行してください。")
        if not cfg.allowed_hosts:
            problems.append("受け付けるホスト名がありません。--allowed-host（例: yakushi.xxxx.ts.net）か config.json の"
                            " cloud.allowed_hosts で指定してください。")
        if problems:
            print("クラウドモードで起動できません:")
            for msg in problems:
                print("  - " + msg)
            return 1

    marker = storage.backup_marker(db_file)
    if marker is not None:
        print(f"{db_file} はバックアップのファイルです（{marker.get('label', '')}、作成 {marker.get('created_at', '')}）。")
        print("バックアップを通常のデータファイルとして使い始めると、取り違えの原因になるため起動しません。")
        print("バックアップから戻すときは restore.bat（python server.py --restore）を使ってください。")
        logger.error("バックアップの印が付いたファイルを通常の DB として開こうとしたため起動を中止しました: %s", db_file)
        return 1
    app = App(db_file, cfg=cfg, mode=mode)
    auto = (app.scheduled_backup() or {}).get("created")
    app.store.cleanup_images()

    server = None
    port = args.port
    ports = [args.port] if mode == "cloud" else range(args.port, args.port + 20)   # クラウドは中継先が決まっているので固定
    for port in ports:
        try:
            server = ThreadingHTTPServer((BIND[mode], port), Handler)
            break
        except OSError:
            continue
    if server is None:
        print(f"ポート {args.port} が使えませんでした。" if mode == "cloud" else "使えるポートが見つかりませんでした。")
        app.conn.close()
        return 1
    server.daemon_threads = True
    Handler.app = app
    Handler.port = port

    url = f"http://127.0.0.1:{port}/"
    logger.info("起動しました: モード=%s 待ち受け=%s:%d %s", mode, BIND[mode], port, timeutil.describe())
    print("=" * 60)
    print(" 薬剤師国試 フラッシュカード　―　" + MODE_LABEL[mode])
    if mode != "cloud":
        print(f"  画面        : {url}")
    print(f"  データファイル: {db_file}")
    print(f"  バックアップ  : {app.backups}")
    if auto:
        print(f"  自動バックアップ: {auto.name}")
    if not timeutil.os_is_jst():
        print(f"  ※ この PC の時刻帯は日本時間ではありませんが、学習日は日本時間で判定します（{timeutil.describe()}）")
    if mode == "lan":
        ips = lan.local_ips()
        print("-" * 60)
        print(" iPad から使うモード（同じ Wi-Fi の機器から開けます。この PC で開くときもパスコードが必要です）")
        if ips:
            for ip in ips:
                print(f"  iPad の Safari で開くアドレス: http://{ip}:{port}/")
        else:
            print("  この PC のアドレスが見つかりませんでした。Wi-Fi につながっているか確認してください。")
        n = len(app.auth.list_sessions())
        if app.auth.registration_open:
            print(f"  登録用パスコード: {app.auth.passcode}　（登録済みの端末: {n} 台。登録済みなら入力不要）")
        else:
            print(f"  新しい端末の登録は停止中です（登録済みの端末: {n} 台）。再開は「データ」画面か --registration on")
        print("  ※初回は Windows のファイアウォールの確認が出ます。「プライベート ネットワーク」に")
        print("    チェックを入れて「アクセスを許可する」を押してください。")
    if mode == "cloud":
        print("-" * 60)
        print(f"  待ち受け    : 127.0.0.1:{port}（この機械の中だけ。外からは Tailscale の HTTPS 経由で開きます）")
        for h in cfg.allowed_hosts:
            print(f"  開くアドレス: https://{h}/")
        print(f"  Tailscale の設定例: tailscale serve --bg {port}")
        print("  ※ tailscale funnel（インターネットへの公開）は使わないでください。")
        print(f"  登録済みの端末: {len(app.auth.list_sessions())} 台")
    print("  終了するには、この黒い画面を閉じるか Ctrl+C を押してください。")
    print("=" * 60)
    if not args.no_browser and mode != "cloud":
        threading.Timer(0.5, lambda: webbrowser.open(url)).start()
    scheduler = BackupScheduler(app)
    scheduler.start()
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        scheduler.stop()
        server.server_close()
        with app.lock:
            app.conn.close()
        logger.info("終了しました")
    return 0


if __name__ == "__main__":
    sys.exit(main())
