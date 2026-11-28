"""起動スクリプト: ローカルサーバーを立ち上げてブラウザで開く。

    python server.py               # 通常起動
    python server.py --no-browser  # ブラウザを開かない
    python server.py --port 8800   # ポートを指定
    python server.py --lan         # iPad など同じ Wi-Fi の機器からも使う（パスコード必須）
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
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse

sys.path.insert(0, str(Path(__file__).resolve().parent))

from flashcards import APP_ID, VERSION, cloze, config, db, gen, io_json, lan, past, shortcut, srs, stats, storage, timeutil  # noqa: E402
from flashcards import applog, backup_cli  # noqa: E402
from flashcards.applog import logger  # noqa: E402
from flashcards.bulk import parse_bulk  # noqa: E402
from flashcards.subjects import SUBJECTS  # noqa: E402

STATIC_DIR = Path(__file__).resolve().parent / "static"
DEFAULT_PORT = 8765
MAX_BODY = 200 * 1024 * 1024
CSRF_HEADER = "X-Yakushi-Flash"


class App:
    """サーバー全体で共有する状態。SQLite へのアクセスはロックで1本化する。"""

    def __init__(self, db_file: Path, lan_mode: bool = False, cfg: config.Config | None = None):
        self.db_file = db_file
        self.cfg = cfg or config.Config()
        self.conn = db.connect(db_file, threadsafe=True)
        self.lock = threading.Lock()
        self.store = db.Store(self.conn)
        self.lan = lan_mode
        self.auth = lan.LanAuth(db_file.parent / lan.SETTINGS_NAME) if lan_mode else None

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

    def log_message(self, fmt, *args):  # 静かにする（エラーだけ表示）
        pass

    # ---- 共通 ----
    def _host_ok(self) -> bool:
        return lan.host_allowed(self.headers.get("Host") or "", self.port, self.app.lan)

    def _client_ip(self) -> str:
        return self.client_address[0]

    def _is_local(self) -> bool:
        """この PC 自身からのアクセスか（PC からはパスコード不要）。"""
        return lan.is_loopback(self._client_ip())

    def _cookie(self, name: str) -> str | None:
        for part in (self.headers.get("Cookie") or "").split(";"):
            k, _, v = part.strip().partition("=")
            if k == name:
                return v
        return None

    def _authorized(self) -> bool:
        if self._is_local():
            return True
        return bool(self.app.auth and self.app.auth.check(self._cookie(lan.COOKIE_NAME)))

    def _send(self, status: int, body: bytes, ctype: str, extra: dict | None = None):
        extra = dict(extra or {})
        self.send_response(status)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", extra.pop("Cache-Control", "no-store"))
        self.send_header("X-Content-Type-Options", "nosniff")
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
        if not self._host_ok():
            self._json({"error": "許可されていないアクセスです"}, 403)
            return
        url = urlparse(self.path)
        path = url.path
        query = {k: v[-1] for k, v in parse_qs(url.query).items()}
        try:
            if path.startswith("/api/"):
                if method != "GET" and self.headers.get(CSRF_HEADER) != "1":
                    raise ApiError(403, "許可されていないアクセスです")
                name = path[len("/api/"):].strip("/")
                if name not in ("ping", "login") and not self._authorized():
                    return self._json({"error": "パスコードを入力してください", "auth": True}, 401)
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
        except Exception as e:  # 想定外
            traceback.print_exc()
            self._json({"error": f"内部エラー: {e}"}, 500)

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
            return self._json({"app": APP_ID, "version": VERSION, "lan": app.lan})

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
            }
            if app.lan and self._is_local():
                meta["passcode"] = app.auth.passcode
                meta["lan_urls"] = [f"http://{ip}:{self.port}/" for ip in lan.local_ips()]
            return self._json(meta)

        if route == ("POST", "lan") and parts[1:] == ["passcode"]:
            if not (app.lan and self._is_local()):
                raise ApiError(403, "パスコードの変更は PC からだけできます")
            return self._json({"passcode": app.auth.change_passcode()})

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
            if not self._is_local():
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
        auth = self.app.auth
        if auth is None:
            raise ApiError(400, "iPad から使うモードで起動していません")
        client = self._client_ip()
        wait = auth.locked_for(client)
        if wait:
            raise ApiError(429, f"間違いが続いたため、あと{(wait + 59) // 60}分ほど待ってから入力してください")
        token = auth.login(client, str(body.get("passcode", "")))
        if token is None:
            if auth.locked_for(client):
                raise ApiError(429, f"間違いが続いたため、{lan.LOCK_SECONDS // 60}分ほど待ってから入力してください")
            raise ApiError(403, "パスコードが違います")
        cookie = (f"{lan.COOKIE_NAME}={token}; Max-Age={lan.COOKIE_MAX_AGE}; Path=/; "
                  "HttpOnly; SameSite=Strict")
        return self._json({"ok": True}, 200, {"Set-Cookie": cookie})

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


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description="薬剤師国試 フラッシュカード")
    ap.add_argument("--port", type=int, default=DEFAULT_PORT)
    ap.add_argument("--no-browser", action="store_true")
    ap.add_argument("--lan", action="store_true", help="同じ Wi-Fi の機器（iPad など）からも使う")
    ap.add_argument("--create-shortcut", action="store_true", help="デスクトップにショートカットを作って終了")
    ap.add_argument("--list-backups", action="store_true", help="バックアップの一覧を表示して終了")
    ap.add_argument("--verify-backup", metavar="FILE", help="バックアップ（またはデータファイル）を検査して終了")
    ap.add_argument("--backup-now", action="store_true", help="今すぐバックアップを作って終了")
    ap.add_argument("--restore", nargs="?", const="", metavar="FILE",
                    help="バックアップから復元して終了（確認あり。FILE を省くと一覧から選ぶ）")
    args = ap.parse_args(argv)

    data = storage.data_dir()
    applog.setup(data)
    try:
        cfg = config.load(data)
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
        busy = [p for p in range(args.port, args.port + 20) if running_instance(p)]
        if busy:
            print(f"アプリが起動中です（ポート {busy[0]}）。黒い画面を閉じてアプリを終了してから、もう一度実行してください。")
            return 1
        return backup_cli.restore(db_file, bdir, args.restore)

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
        if args.lan and not running.get("lan"):
            print("PC 専用モード（start.bat）ですでに起動しています。")
            print("iPad から使うには、いま開いている黒い画面を閉じてから start_ipad.bat を起動してください。")
            return 1
        print("すでに起動しています。ブラウザで開きます。")
        if not args.no_browser:
            webbrowser.open(f"http://127.0.0.1:{args.port}/")
        return 0

    marker = storage.backup_marker(db_file)
    if marker is not None:
        print(f"{db_file} はバックアップのファイルです（{marker.get('label', '')}、作成 {marker.get('created_at', '')}）。")
        print("バックアップを通常のデータファイルとして使い始めると、取り違えの原因になるため起動しません。")
        print("バックアップから戻すときは restore.bat（python server.py --restore）を使ってください。")
        logger.error("バックアップの印が付いたファイルを通常の DB として開こうとしたため起動を中止しました: %s", db_file)
        return 1
    app = App(db_file, lan_mode=args.lan, cfg=cfg)
    auto = (app.scheduled_backup() or {}).get("created")
    app.store.cleanup_images()

    server = None
    port = args.port
    for port in range(args.port, args.port + 20):
        try:
            server = ThreadingHTTPServer(("0.0.0.0" if args.lan else "127.0.0.1", port), Handler)
            break
        except OSError:
            continue
    if server is None:
        print("使えるポートが見つかりませんでした。")
        return 1
    server.daemon_threads = True
    Handler.app = app
    Handler.port = port

    url = f"http://127.0.0.1:{port}/"
    print("=" * 60)
    print(" 薬剤師国試 フラッシュカード")
    print(f"  画面        : {url}")
    print(f"  データファイル: {db_file}")
    print(f"  バックアップ  : {app.backups}")
    if auto:
        print(f"  自動バックアップ: {auto.name}")
    if args.lan:
        ips = lan.local_ips()
        print("-" * 60)
        print(" iPad から使うモード（同じ Wi-Fi の機器から開けます）")
        if ips:
            for ip in ips:
                print(f"  iPad の Safari で開くアドレス: http://{ip}:{port}/")
        else:
            print("  この PC のアドレスが見つかりませんでした。Wi-Fi につながっているか確認してください。")
        print(f"  パスコード: {app.auth.passcode}")
        print("  ※初回は Windows のファイアウォールの確認が出ます。「プライベート ネットワーク」に")
        print("    チェックを入れて「アクセスを許可する」を押してください。")
    print("  終了するには、この黒い画面を閉じるか Ctrl+C を押してください。")
    print("=" * 60)
    if not args.no_browser:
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
    return 0


if __name__ == "__main__":
    sys.exit(main())
