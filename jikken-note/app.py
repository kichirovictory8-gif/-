# -*- coding: utf-8 -*-
"""実験ノート印刷ツール（ローカル専用サーバ）

Python に最初から入っている機能だけで動きます（追加インストール不要）。
  - データ: data/notebook.db （SQLite 1ファイル）
  - 画面:   static/ フォルダ
起動すると自動でブラウザが開きます。この黒い画面を閉じると終了します。
"""
import base64
import hashlib
import hmac
import json
import secrets
import unicodedata
import os
import socket
import subprocess
import shutil
import sqlite3
import sys
import threading
import urllib.request
import webbrowser
from datetime import datetime
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse

HOST = "127.0.0.1"   # 自分のPCからだけ接続できる（--share のときは研究室のネットワークからも）
PORT = 8765
SHARE = "--share" in sys.argv
PASSWORD = ""        # 共有モードの合言葉（password.txt に保存）
BASE = os.path.dirname(os.path.abspath(__file__))
STATIC = os.path.join(BASE, "static")
DATA_DIR = os.path.join(BASE, "data")
DB_PATH = os.path.join(DATA_DIR, "notebook.db")
PASSWORD_FILE = os.path.join(DATA_DIR, "password.txt")
LOGIN_DAYS = 400     # 合言葉を入れたPCで、入力不要にしておく日数（開くたびにここから数え直す）
SECRET_FILE = os.path.join(DATA_DIR, "secret.txt")
COOKIE = "jn_auth"

LOGIN_HTML = """<!doctype html><html lang="ja"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>実験ノート印刷</title>
<link rel="icon" href="/icon.ico"><style>
body{margin:0;font-family:"Yu Gothic UI","Meiryo",system-ui,sans-serif;background:#eef1f4;color:#222}
.box{max-width:380px;margin:12vh auto;background:#fff;border:1px solid #ccd3db;border-radius:10px;padding:28px 26px;text-align:center}
h1{font-size:20px;margin:10px 0 6px}p{font-size:14px;color:#555;margin:0 0 16px}
input{font:inherit;font-size:18px;width:100%;box-sizing:border-box;padding:10px;border:1px solid #9aa7b4;border-radius:6px}
button{font:inherit;font-size:16px;margin-top:14px;width:100%;padding:10px;border:none;border-radius:6px;background:#1f5fa8;color:#fff;cursor:pointer}
.err{color:#b00020;font-size:14px;min-height:1.4em;margin-top:10px}.note{font-size:12px;color:#888;margin-top:18px;text-align:left}
</style></head><body><form class="box" id="f">
<img src="/icon.png" width="56" height="56" alt=""><h1>実験ノート印刷</h1>
<p>合言葉を入力してください</p>
<input type="password" id="pw" autocomplete="current-password" autofocus>
<button type="submit">開く</button><div class="err" id="err"></div>
<div class="note">合言葉は、このツールを管理している人に聞いてください。<br>一度入力すると、このPCでは次から入力不要です（400日間開かなかったときだけ、もう一度入力）。</div>
</form><script>
document.getElementById('f').onsubmit=async e=>{e.preventDefault();
 const err=document.getElementById('err');err.textContent='確認中…';
 try{const r=await fetch('/api/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({password:document.getElementById('pw').value})});
 if(r.ok){location.reload();}else{err.textContent='合言葉が違います（半角英数字か、大文字・小文字も確認してください）';}}
 catch(x){err.textContent='ツールを起動しているPCにつながりません。黒い画面が開いているか確認してください';}};
</script></body></html>"""


def auth_token():
    """合言葉から作る確認用の値（合言葉そのものはブラウザに保存しない）"""
    os.makedirs(DATA_DIR, exist_ok=True)
    if not os.path.exists(SECRET_FILE):
        with open(SECRET_FILE, "w", encoding="utf-8") as f:
            f.write(secrets.token_hex(32))
    key = open(SECRET_FILE, encoding="utf-8").read().strip().encode()
    return hmac.new(key, PASSWORD.encode("utf-8"), hashlib.sha256).hexdigest()
BACKUP_DIR = os.path.join(BASE, "backup")
AUTO_BACKUP_KEEP = 14
UPDATE_BACKUP_KEEP = 5   # 更新前のバックアップ（before_update_日時.db）は新しい順にこれだけ残す
LOG_OWNERS = ["浅田", "大山", "須賀"]   # 実験ログのフォルダ（人）

MIME = {
    ".html": "text/html; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".png": "image/png",
    ".svg": "image/svg+xml",
    ".ico": "image/x-icon",
}


def location_warning():
    """データが壊れやすい置き場所（クラウド同期・ダウンロード・ネットワーク上）なら注意文を返す"""
    low = BASE.lower().replace("/", "\\")
    if any(k in low for k in ("onedrive", "dropbox", "google drive", "googledrive", "icloud", "box sync")):
        return "このツールはクラウド同期フォルダ（OneDrive など）の中にあります。同期の途中でデータが壊れることがあるので、同期されないフォルダ（例：C:\\jikken-note）に移すことをおすすめします。"
    if "\\downloads\\" in low + "\\" or "\\ダウンロード\\" in low + "\\":
        return "このツールは「ダウンロード」フォルダの中にあります。整理のときに消してしまわないよう、別のフォルダ（例：C:\\jikken-note）に移すことをおすすめします。"
    if low.startswith("\\\\"):
        return "このツールはネットワーク上のフォルダにあります。データが壊れることがあるので、自分のPCのフォルダに置いてください。"
    return ""


def app_version():
    """ツール本体のファイルの更新日時。変わったら開いている画面に「再読み込み」を出す"""
    latest = os.path.getmtime(os.path.abspath(__file__))
    for root, _, files in os.walk(STATIC):
        for f in files:
            latest = max(latest, os.path.getmtime(os.path.join(root, f)))
    return str(int(latest))


def lan_addresses():
    """他のPCから開くときのアドレス候補"""
    names = [socket.gethostname()]
    ips = set()
    try:
        for info in socket.getaddrinfo(socket.gethostname(), None, socket.AF_INET):
            ips.add(info[4][0])
    except Exception:
        pass
    try:
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        s.connect(("10.255.255.255", 1))   # 実際には送信しない（使用中のIPを調べるだけ）
        ips.add(s.getsockname()[0])
        s.close()
    except Exception:
        pass
    ips.discard("127.0.0.1")
    # Tailscale のアドレス（100.64.0.0/10）は「研究室の外から」の方に出すので、ここには入れない
    ips = {ip for ip in ips if not (ip.startswith("100.") and 64 <= int(ip.split(".")[1]) <= 127)}
    return [f"http://{h}:{PORT}/" for h in names + sorted(ips)]


_ts_cache = {"t": 0, "v": []}


def tailscale_addresses():
    """Tailscale でつながっているときの、外からも開けるアドレス（名前 → IP の順）。入っていなければ空"""
    import time
    if time.time() - _ts_cache["t"] < 60:
        return _ts_cache["v"]
    out = []
    exe = None
    for c in ("tailscale", os.path.join(os.environ.get("ProgramFiles", r"C:\Program Files"), "Tailscale", "tailscale.exe")):
        if shutil.which(c) or os.path.isfile(c):
            exe = c
            break
    if exe:
        try:
            r = subprocess.run([exe, "status", "--json"], capture_output=True, timeout=4,
                               creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
            st = json.loads(r.stdout.decode("utf-8", "replace") or "{}")
            me = st.get("Self") or {}
            name = (me.get("DNSName") or "").rstrip(".")
            if name:
                out.append(f"http://{name}:{PORT}/")
            for ip in me.get("TailscaleIPs") or []:
                if ":" not in ip:
                    out.append(f"http://{ip}:{PORT}/")
        except Exception:
            pass
    if not out:   # コマンドが使えなくても、100.64.0.0/10 のIPがあれば Tailscale
        try:
            for info in socket.getaddrinfo(socket.gethostname(), None, socket.AF_INET):
                a = [int(x) for x in info[4][0].split(".")]
                if a[0] == 100 and 64 <= a[1] <= 127:
                    out.append(f"http://{info[4][0]}:{PORT}/")
        except Exception:
            pass
    out = list(dict.fromkeys(out))
    _ts_cache.update(t=time.time(), v=out)
    return out


def now():
    return datetime.now().strftime("%Y-%m-%d %H:%M:%S.%f")


def connect():
    con = sqlite3.connect(DB_PATH)
    con.row_factory = sqlite3.Row
    return con


def init_db():
    os.makedirs(DATA_DIR, exist_ok=True)
    fresh = not os.path.exists(DB_PATH)
    con = connect()
    con.executescript(
        """
        CREATE TABLE IF NOT EXISTS protocols (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            name TEXT NOT NULL,
            sort INTEGER NOT NULL DEFAULT 0,
            data TEXT NOT NULL,
            created TEXT NOT NULL,
            updated TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS records (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            protocol_id INTEGER,
            protocol_name TEXT NOT NULL DEFAULT '',
            exp_date TEXT NOT NULL DEFAULT '',
            data TEXT NOT NULL,
            created TEXT NOT NULL,
            updated TEXT NOT NULL,
            printed TEXT
        );
        CREATE TABLE IF NOT EXISTS notes (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            data TEXT NOT NULL,
            created TEXT NOT NULL,
            updated TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS settings (
            key TEXT PRIMARY KEY,
            value TEXT NOT NULL,
            updated TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS feedback (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            author TEXT NOT NULL DEFAULT '',
            body TEXT NOT NULL DEFAULT '',
            reply TEXT NOT NULL DEFAULT '',
            done INTEGER NOT NULL DEFAULT 0,
            created TEXT NOT NULL,
            updated TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS logs (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            owner TEXT NOT NULL DEFAULT '',
            date TEXT NOT NULL DEFAULT '',
            title TEXT NOT NULL DEFAULT '',
            page TEXT NOT NULL DEFAULT '',
            prev INTEGER,
            created TEXT NOT NULL,
            updated TEXT NOT NULL
        );
        """
    )
    seed_protocols = []
    if fresh:
        try:
            import seed
            seed_protocols = seed.PROTOCOLS
        except Exception as e:  # noqa  登録データが無い・壊れている場合は空で始める
            print("最初の登録データを読み込めませんでした（プロトコル0件で開始）:", e)
    if fresh:
        for i, p in enumerate(seed_protocols):
            con.execute(
                "INSERT INTO protocols(name, sort, data, created, updated) VALUES (?,?,?,?,?)",
                (p["name"], (i + 1) * 10, json.dumps(p, ensure_ascii=False), now(), now()),
            )
    con.commit()
    ensure_builtin_culture(con)
    con.close()


# 本培養（IPTG誘導）のひな型プロトコルを、1回だけ用意する。
# 新規DBにも既存DBにも入り、settings のフラグで「一度きり」にする（利用者が消したら戻らない）。
CULTURE_TMPL_FLAG = "builtin_culture_v1"
CULTURE_STEPS = "\n".join([
    "1. 前培養の OD を測定し、植菌量を算出",
    "2. 本培養培地（抗生物質を添加）へ植菌",
    "3. 37 ℃・200 rpm で振盪培養し、経時的に OD を測定",
    "4. 倍加時間から到達予測時刻を確認し、目標 OD で誘導前サンプリング",
    "5. IPTG を終濃度 1 mM で添加し、18 ℃・160 rpm で 15.5 h 誘導",
    "6. 誘導後サンプリング後、残りを遠心（例 5000 ×g, 10 min, 4 ℃）して菌体を回収",
    "7. ペレット用体積を OD でそろえて分注・遠心",
    "8. 上清を除去し、菌体ペレットを −80 ℃ で凍結保存",
])


def ensure_builtin_culture(con):
    try:
        flag = con.execute("SELECT value FROM settings WHERE key=?", (CULTURE_TMPL_FLAG,)).fetchone()
        if flag is not None:
            return
        doc = {
            "name": "大腸菌 本培養〜IPTG誘導〜菌体回収",
            "title": "大腸菌 本培養 → IPTG誘導 → 菌体回収・凍結保存",
            "folder": "実験操作",
            "builtin": "culture",
            "tags": ["本培養", "IPTG", "無菌操作"],
            "blocks": [
                {"type": "heading", "style": "【】", "text": "本培養〜IPTG誘導〜回収", "extra": ""},
                {"type": "culture"},
                {"type": "heading", "style": "【】", "text": "操作手順", "extra": ""},
                {"type": "steps", "text": CULTURE_STEPS},
                {"type": "heading", "style": "【】", "text": "記入欄", "extra": ""},
                {"type": "table", "header_row": False, "header_col": True,
                 "rows": [["気づいたこと・逸脱", ""], ["記入者", ""], ["確認者", ""]]},
            ],
            "memo": {"text": "", "print": False},
        }
        srt = con.execute("SELECT COALESCE(MAX(sort),0)+10 FROM protocols").fetchone()[0]
        con.execute("INSERT INTO protocols(name, sort, data, created, updated) VALUES (?,?,?,?,?)",
                    (doc["name"], srt, json.dumps(doc, ensure_ascii=False), now(), now()))
        con.execute("INSERT INTO settings(key, value, updated) VALUES (?,?,?)",
                    (CULTURE_TMPL_FLAG, json.dumps(True), now()))
        con.commit()
    except Exception as e:  # noqa  失敗しても起動は続ける
        print("本培養ひな型の用意に失敗:", e)


def backup(auto=False):
    """データベースを backup/ にコピー。auto=True のときは1日1回まで・古いものは削除。"""
    os.makedirs(BACKUP_DIR, exist_ok=True)
    if not os.path.exists(DB_PATH):
        return None
    if auto:
        today = datetime.now().strftime("%Y%m%d")
        if any(f.startswith("auto_" + today) for f in os.listdir(BACKUP_DIR)):
            return None
        name = "auto_" + datetime.now().strftime("%Y%m%d_%H%M%S") + ".db"
    else:
        name = "notebook_" + datetime.now().strftime("%Y%m%d_%H%M%S") + ".db"
    dest = os.path.join(BACKUP_DIR, name)
    src = sqlite3.connect(DB_PATH)
    dst = sqlite3.connect(dest)
    with dst:
        src.backup(dst)   # 使用中でも安全にコピーできる方法
    src.close()
    dst.close()
    if auto:
        autos = sorted(f for f in os.listdir(BACKUP_DIR) if f.startswith("auto_"))
        for f in autos[:-AUTO_BACKUP_KEEP]:
            os.remove(os.path.join(BACKUP_DIR, f))
    return dest


def prune_update_backups():
    """更新前のバックアップ（起動時の自動更新・更新.bat が作る before_update_日時.db）を、
    新しいものから UPDATE_BACKUP_KEEP 個だけ残して、古いものから消す。消したファイル名の一覧を返す。"""
    if not os.path.isdir(BACKUP_DIR):
        return []
    # 名前の日時（before_update_YYYYMMDD_HHMMSS.db）で並べるので、古い順になる
    olds = sorted(f for f in os.listdir(BACKUP_DIR)
                  if f.startswith("before_update_") and f.endswith(".db"))[:-UPDATE_BACKUP_KEEP]
    removed = []
    for f in olds:
        try:
            os.remove(os.path.join(BACKUP_DIR, f))
            removed.append(f)
        except OSError:
            pass   # 開かれているなどで消せないものは、次の起動のときにまた試す
    return removed


def windows_ocr(png_bytes):
    """Windows に入っている文字認識（日本語）で画像を読む。使えないときは None"""
    if os.name != "nt":
        return None
    import subprocess
    import tempfile
    script = os.path.join(BASE, "ocr_windows.ps1")
    tmp = tempfile.mkdtemp(prefix="jn_ocr_")
    img, out = os.path.join(tmp, "in.png"), os.path.join(tmp, "out.json")
    try:
        with open(img, "wb") as f:
            f.write(png_bytes)
        subprocess.run(["powershell", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass",
                        "-File", script, img, out],
                       timeout=90, capture_output=True, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        if not os.path.exists(out):
            return None
        res = json.loads(open(out, encoding="utf-8-sig").read())
        return None if res.get("error") else res
    except Exception:
        return None
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


def row_protocol(r, full=True):
    data = json.loads(r["data"])
    d = {"id": r["id"], "name": r["name"], "sort": r["sort"], "updated": r["updated"],
         "folder": data.get("folder") or "", "kana": data.get("kana") or ""}
    if full:
        d["data"] = data
    return d


def row_record(r, full=True):
    d = {
        "id": r["id"], "protocol_id": r["protocol_id"], "protocol_name": r["protocol_name"],
        "exp_date": r["exp_date"], "created": r["created"], "updated": r["updated"],
        "printed": r["printed"],
    }
    data = json.loads(r["data"])
    d["title"] = (data.get("doc") or {}).get("title", "")
    if full:
        d["data"] = data
    return d


class Handler(BaseHTTPRequestHandler):
    server_version = "JikkenNote/1.0"

    def log_message(self, fmt, *args):   # 画面をすっきりさせるため通常のログは出さない
        pass

    # ---------- helpers ----------
    def send_json(self, obj, status=200):
        body = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def read_json(self):
        n = int(self.headers.get("Content-Length") or 0)
        if not n:
            return {}
        return json.loads(self.rfile.read(n).decode("utf-8"))

    def serve_static(self, path):
        if path in ("", "/"):
            path = "/index.html"
        full = os.path.normpath(os.path.join(STATIC, path.lstrip("/")))
        if not full.startswith(STATIC) or not os.path.isfile(full):
            self.send_error(404)
            return
        with open(full, "rb") as f:
            body = f.read()
        self.send_response(200)
        self.send_header("Content-Type", MIME.get(os.path.splitext(full)[1], "application/octet-stream"))
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        if getattr(self, "_renew_cookie", False):   # 画面を開くたびに、ログインの期限を延ばす
            self.send_header("Set-Cookie", self.login_cookie())
        self.end_headers()
        self.wfile.write(body)

    def is_local(self):
        return self.client_address[0] in ("127.0.0.1", "::1")

    def authed(self):
        if not PASSWORD or self.is_local():
            return True
        for part in (self.headers.get("Cookie") or "").split(";"):
            k, _, v = part.strip().partition("=")
            if k == COOKIE and same(v, auth_token()):
                return True
        h = self.headers.get("Authorization", "")
        if h.startswith("Basic "):
            try:
                if base64.b64decode(h[6:]).decode("utf-8").split(":", 1)[1] == PASSWORD:
                    return True
            except Exception:
                pass
        return False

    def auth_ok(self):
        """共有モードで合言葉が設定されているとき、他のPCからの接続には合言葉を求める（ツール独自の入力画面）"""
        if self.authed():
            return True
        path = urlparse(self.path).path
        if self.command == "GET" and path in ("/icon.png", "/icon.ico"):
            self.serve_static(path)
            return False
        if path.startswith("/api/"):
            self.send_json({"error": "合言葉を入力し直してください（ページを再読み込みします）", "login": True}, 401)
            return False
        body = LOGIN_HTML.encode("utf-8")
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)
        return False

    def login(self):
        body = self.read_json()
        typed = norm_pw(body.get("password", ""))
        if PASSWORD and same(typed, PASSWORD):
            out = b'{"ok": true}'
            self.send_response(200)
            self.send_header("Set-Cookie", self.login_cookie())
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(out)))
            self.end_headers()
            self.wfile.write(out)
        else:
            why = "（かな・漢字が入っていました。半角英数字に切り替えて入力）" if not pw_ok(typed) else ""
            print(f"[{datetime.now():%H:%M}] {self.client_address[0]} から合言葉が違うログインがありました{why}")
            self.send_json({"error": "合言葉が違います"}, 403)

    def login_cookie(self):
        return f"{COOKIE}={auth_token()}; Max-Age={LOGIN_DAYS * 86400}; Path=/; HttpOnly; SameSite=Lax"

    def cookie_authed(self):
        for part in (self.headers.get("Cookie") or "").split(";"):
            k, _, v = part.strip().partition("=")
            if k == COOKIE and same(v, auth_token()):
                return True
        return False

    def shortcut(self):
        host = self.headers.get("Host") or f"{HOST}:{PORT}"
        body = (f"[InternetShortcut]\r\nURL=http://{host}/\r\n"
                f"IconFile=http://{host}/icon.ico\r\nIconIndex=0\r\n").encode("utf-8")
        self.send_response(200)
        self.send_header("Content-Type", "application/octet-stream")
        self.send_header("Content-Disposition", "attachment; filename*=UTF-8''%E5%AE%9F%E9%A8%93%E3%83%8E%E3%83%BC%E3%83%88%E5%8D%B0%E5%88%B7.url")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def parts(self):
        u = urlparse(self.path)
        return u, [p for p in u.path.split("/") if p]

    # ---------- routes ----------
    def do_GET(self):
        self._renew_cookie = False   # 同じ接続で前のリクエストの値が残らないように
        if not self.auth_ok():
            return
        u, p = self.parts()
        if u.path == "/shortcut.url":
            return self.shortcut()
        self._renew_cookie = u.path in ("/", "/index.html") and bool(PASSWORD) and not self.is_local() and self.cookie_authed()
        if not p or p[0] != "api":
            return self.serve_static(u.path)
        try:
            con = connect()
            if p[1:] == ["ping"]:
                return self.send_json({"app": "jikken-note"})
            if p[1] == "protocols":
                if len(p) == 2:
                    rows = con.execute("SELECT * FROM protocols ORDER BY sort, id").fetchall()
                    # 並べ替え用：作成日・記録の数・最後に使った日
                    use = {u["protocol_id"]: u for u in con.execute(
                        "SELECT protocol_id, COUNT(*) AS n, MAX(exp_date) AS last FROM records GROUP BY protocol_id").fetchall()}
                    out = []
                    for r in rows:
                        d = row_protocol(r, False)
                        u = use.get(r["id"])
                        d.update({"created": r["created"], "uses": u["n"] if u else 0, "last_used": (u["last"] if u else "") or ""})
                        out.append(d)
                    return self.send_json(out)
                r = con.execute("SELECT * FROM protocols WHERE id=?", (int(p[2]),)).fetchone()
                return self.send_json(row_protocol(r)) if r else self.send_json({"error": "not found"}, 404)
            if p[1] == "records":
                if len(p) == 2:
                    q = (parse_qs(u.query).get("q") or [""])[0].strip()
                    rows = con.execute("SELECT * FROM records ORDER BY exp_date DESC, id DESC").fetchall()
                    out = [row_record(r, False) for r in rows]
                    if q:
                        raw = {r["id"]: r["data"] for r in rows}
                        out = [o for o in out if q in o["protocol_name"] or q in o["title"]
                               or q in o["exp_date"] or q in raw[o["id"]]]
                    return self.send_json(out)
                r = con.execute("SELECT * FROM records WHERE id=?", (int(p[2]),)).fetchone()
                return self.send_json(row_record(r)) if r else self.send_json({"error": "not found"}, 404)
            if p[1] == "settings" and len(p) == 3:
                # 全員で共有する設定（予測変換の単語など）
                r = con.execute("SELECT value FROM settings WHERE key=?", (p[2],)).fetchone()
                return self.send_json({"value": json.loads(r["value"]) if r else None})
            if p[1] == "notes":
                if len(p) == 2:
                    rows = con.execute("SELECT * FROM notes ORDER BY id DESC").fetchall()
                    return self.send_json([{"id": r["id"], "updated": r["updated"], "data": json.loads(r["data"])} for r in rows])
                r = con.execute("SELECT * FROM notes WHERE id=?", (int(p[2]),)).fetchone()
                if not r:
                    return self.send_json({"error": "見つかりません（削除された可能性があります）"}, 404)
                return self.send_json({"id": r["id"], "updated": r["updated"], "data": json.loads(r["data"])})
            if p[1] == "feedback":
                # 他の人からのツールへのご要望ボード
                if len(p) == 3 and p[2] == "count":
                    n = con.execute("SELECT COUNT(*) FROM feedback WHERE done=0").fetchone()[0]
                    return self.send_json({"open": n})
                rows = con.execute("SELECT * FROM feedback ORDER BY done, id DESC").fetchall()
                return self.send_json([{"id": r["id"], "author": r["author"], "body": r["body"],
                                        "reply": r["reply"], "done": bool(r["done"]),
                                        "created": r["created"], "updated": r["updated"]} for r in rows])
            if p[1] == "logs":
                # 実験ログ：owner（人）ごとの行を日付・id の昇順で返す
                owner = (parse_qs(u.query).get("owner") or [""])[0]
                rows = con.execute("SELECT * FROM logs WHERE owner=? ORDER BY date, id", (owner,)).fetchall()
                return self.send_json([{"id": r["id"], "owner": r["owner"], "date": r["date"],
                                        "title": r["title"], "page": r["page"], "prev": r["prev"],
                                        "updated": r["updated"]} for r in rows])
            if p[1] == "tags":
                # 注意点・プロトコルで使われているタグと件数
                cnt = {}
                for table, key in (("notes", "n"), ("protocols", "p")):
                    for r in con.execute(f"SELECT data FROM {table}").fetchall():
                        for t in set(json.loads(r["data"]).get("tags") or []):
                            cnt.setdefault(t, {"n": 0, "p": 0})[key] += 1
                return self.send_json([{"tag": t, "notes": c["n"], "protocols": c["p"]} for t, c in sorted(cnt.items())])
            if p[1] == "info":
                return self.send_json({"db": DB_PATH, "backup_dir": BACKUP_DIR, "share": SHARE,
                                       "local": self.is_local(), "password": bool(PASSWORD), "version": app_version(),
                                       "warn": location_warning() if self.is_local() else "",
                                       "addresses": lan_addresses() if SHARE else [],
                                       "tailscale": tailscale_addresses() if SHARE else [],
                                       "host": self.headers.get("Host") or ""})
            self.send_json({"error": "not found"}, 404)
        except Exception as e:  # noqa
            self.send_json({"error": str(e)}, 500)

    def do_POST(self):
        if urlparse(self.path).path == "/api/login":
            return self.login()
        if not self.auth_ok():
            return
        u, p = self.parts()
        try:
            con = connect()
            body = self.read_json()
            if p[1:] == ["import"]:
                # Word（.docx）を読み取って段落・表・画像の並びを返す（PDF は画面側で読む）
                name = (body.get("name") or "").lower()
                if not name.endswith(".docx"):
                    return self.send_json({"error": "Word は .docx 形式のファイルにしてください（古い .doc は Word で開いて「名前を付けて保存」→ .docx）"}, 400)
                import importer
                try:
                    items = importer.read_docx(base64.b64decode(body.get("data") or ""))
                except Exception as e:  # noqa
                    return self.send_json({"error": "Word ファイルを読み取れませんでした: " + str(e)}, 400)
                return self.send_json({"items": items})
            if p[1] == "notes" and len(p) == 2:
                cur = con.execute("INSERT INTO notes(data, created, updated) VALUES (?,?,?)",
                                  (json.dumps(body["data"], ensure_ascii=False), now(), now()))
                con.commit()
                return self.send_json({"id": cur.lastrowid})
            if p[1:] == ["tags", "rename"]:
                # タグの名前を変える（to が空なら削除）。注意点・プロトコル・記録のすべてに反映
                old, new = str(body.get("from", "")).strip(), str(body.get("to", "")).strip().lstrip("#＃").strip()
                changed = 0
                for table in ("notes", "protocols", "records"):
                    for r in con.execute(f"SELECT id, data FROM {table}").fetchall():
                        d = json.loads(r["data"])
                        tags = d.get("tags") or []
                        if old not in tags:
                            continue
                        out = []
                        for t in tags:
                            t = new if t == old else t
                            if t and t not in out:
                                out.append(t)
                        d["tags"] = out
                        con.execute(f"UPDATE {table} SET data=?, updated=? WHERE id=?",
                                    (json.dumps(d, ensure_ascii=False), now(), r["id"]))
                        changed += 1
                con.commit()
                return self.send_json({"ok": True, "changed": changed})
            if p[1] == "settings" and len(p) == 3:
                con.execute("INSERT INTO settings(key, value, updated) VALUES (?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated=excluded.updated",
                            (p[2], json.dumps(body.get("value"), ensure_ascii=False), now()))
                con.commit()
                return self.send_json({"ok": True})
            if p[1] == "feedback":
                if len(p) == 2:
                    author = str(body.get("author") or "").strip()[:40]
                    text = str(body.get("body") or "").strip()
                    if not text:
                        return self.send_json({"error": "内容が空です"}, 400)
                    cur = con.execute(
                        "INSERT INTO feedback(author, body, reply, done, created, updated) VALUES (?,?,?,?,?,?)",
                        (author, text, "", 0, now(), now()))
                    con.commit()
                    return self.send_json({"id": cur.lastrowid})
                if len(p) == 4 and p[3] == "done":
                    con.execute("UPDATE feedback SET done=?, updated=? WHERE id=?",
                                (1 if body.get("done") else 0, now(), int(p[2])))
                    con.commit()
                    return self.send_json({"ok": True})
                if len(p) == 4 and p[3] == "reply":
                    con.execute("UPDATE feedback SET reply=?, updated=? WHERE id=?",
                                (str(body.get("reply") or "").strip(), now(), int(p[2])))
                    con.commit()
                    return self.send_json({"ok": True})
            if p[1] == "logs" and len(p) == 2:
                # 実験ログの行を1つ追加
                owner = str(body.get("owner") or "")
                if owner not in LOG_OWNERS:
                    return self.send_json({"error": "フォルダが不正です"}, 400)
                prev = body.get("prev")
                prev = int(prev) if prev not in (None, "", 0) else None
                cur = con.execute(
                    "INSERT INTO logs(owner, date, title, page, prev, created, updated) VALUES (?,?,?,?,?,?,?)",
                    (owner, str(body.get("date") or ""), str(body.get("title") or ""),
                     str(body.get("page") or ""), prev, now(), now()))
                con.commit()
                return self.send_json({"id": cur.lastrowid, "updated": now()})
            if p[1:] == ["ocr"]:
                # 画像（スクリーンショット）の文字を読む。Windows の文字認識が使えなければ、ブラウザ側で読む
                res = windows_ocr(base64.b64decode(body.get("data", "")))
                return self.send_json(res or {"unavailable": True})
            if p[1:] == ["backup"]:
                if not self.is_local():
                    return self.send_json({"error": "バックアップはツールを起動しているPCで行ってください"}, 403)
                return self.send_json({"path": backup()})
            if p[1] == "protocols":
                if len(p) == 2:
                    data = body["data"]
                    srt = con.execute("SELECT COALESCE(MAX(sort),0)+10 FROM protocols").fetchone()[0]
                    cur = con.execute(
                        "INSERT INTO protocols(name, sort, data, created, updated) VALUES (?,?,?,?,?)",
                        (data.get("name") or "無題", srt, json.dumps(data, ensure_ascii=False), now(), now()))
                    con.commit()
                    return self.send_json({"id": cur.lastrowid})
                if len(p) == 4 and p[3] == "folder":
                    # フォルダの移動: body = {"folder": "培地"}
                    r = con.execute("SELECT data FROM protocols WHERE id=?", (int(p[2]),)).fetchone()
                    if r is None:
                        return self.send_json({"error": "見つかりません（削除された可能性があります）"}, 404)
                    data = json.loads(r["data"])
                    data["folder"] = str(body.get("folder") or "")
                    con.execute("UPDATE protocols SET data=?, updated=? WHERE id=?", (json.dumps(data, ensure_ascii=False), now(), int(p[2])))
                    con.commit()
                    return self.send_json({"ok": True})
                if len(p) == 4 and p[3] == "duplicate":
                    r = con.execute("SELECT * FROM protocols WHERE id=?", (int(p[2]),)).fetchone()
                    data = json.loads(r["data"])
                    data["name"] = data.get("name", "") + "（コピー）"
                    cur = con.execute(
                        "INSERT INTO protocols(name, sort, data, created, updated) VALUES (?,?,?,?,?)",
                        (data["name"], r["sort"] + 1, json.dumps(data, ensure_ascii=False), now(), now()))
                    con.commit()
                    return self.send_json({"id": cur.lastrowid})
                if len(p) == 4 and p[3] == "move":
                    # 並べ替え: body = {"dir": -1 or 1}。同じフォルダの中の隣と入れ替える
                    rows = con.execute("SELECT id, data FROM protocols ORDER BY sort, id").fetchall()
                    ids = [r["id"] for r in rows]
                    fol = [json.loads(r["data"]).get("folder") or "" for r in rows]
                    i = ids.index(int(p[2]))
                    d = 1 if int(body.get("dir", 0)) > 0 else -1
                    j = i + d
                    while 0 <= j < len(ids) and fol[j] != fol[i]:
                        j += d
                    if 0 <= j < len(ids):
                        ids[i], ids[j] = ids[j], ids[i]
                        for k, pid in enumerate(ids):
                            con.execute("UPDATE protocols SET sort=? WHERE id=?", ((k + 1) * 10, pid))
                        con.commit()
                    return self.send_json({"ok": True})
            if p[1] == "records":
                if len(p) == 2:
                    data = body["data"]
                    cur = con.execute(
                        "INSERT INTO records(protocol_id, protocol_name, exp_date, data, created, updated) "
                        "VALUES (?,?,?,?,?,?)",
                        (data.get("protocol_id"), data.get("protocol_name", ""), data.get("exp_date", ""),
                         json.dumps(data, ensure_ascii=False), now(), now()))
                    con.commit()
                    return self.send_json({"id": cur.lastrowid})
                if len(p) == 4 and p[3] == "printed":
                    con.execute("UPDATE records SET printed=? WHERE id=?", (now(), int(p[2])))
                    con.commit()
                    return self.send_json({"ok": True})
                if len(p) == 4 and p[3] == "duplicate":
                    r = con.execute("SELECT * FROM records WHERE id=?", (int(p[2]),)).fetchone()
                    data = json.loads(r["data"])
                    data["exp_date"] = datetime.now().strftime("%Y-%m-%d")
                    cur = con.execute(
                        "INSERT INTO records(protocol_id, protocol_name, exp_date, data, created, updated) "
                        "VALUES (?,?,?,?,?,?)",
                        (r["protocol_id"], r["protocol_name"], data["exp_date"],
                         json.dumps(data, ensure_ascii=False), now(), now()))
                    con.commit()
                    return self.send_json({"id": cur.lastrowid})
            self.send_json({"error": "not found"}, 404)
        except Exception as e:  # noqa
            self.send_json({"error": str(e)}, 500)

    def do_PUT(self):
        if not self.auth_ok():
            return
        u, p = self.parts()
        try:
            con = connect()
            body = self.read_json()
            data = body["data"]
            table = {"protocols": "protocols", "records": "records", "notes": "notes", "logs": "logs"}[p[1]]
            cur = con.execute(f"SELECT updated FROM {table} WHERE id=?", (int(p[2]),)).fetchone()
            if cur is None:
                return self.send_json({"error": "見つかりません（削除された可能性があります）"}, 404)
            # 同時編集の上書き防止：開いた後に別の人が保存していたら知らせる
            if body.get("base") and body["base"] != cur["updated"] and not body.get("force"):
                return self.send_json({"conflict": True, "updated": cur["updated"]}, 409)
            if p[1] == "protocols":
                con.execute("UPDATE protocols SET name=?, data=?, updated=? WHERE id=?",
                            (data.get("name") or "無題", json.dumps(data, ensure_ascii=False), now(), int(p[2])))
            elif p[1] == "records":
                con.execute("UPDATE records SET protocol_name=?, exp_date=?, data=?, updated=? WHERE id=?",
                            (data.get("protocol_name", ""), data.get("exp_date", ""),
                             json.dumps(data, ensure_ascii=False), now(), int(p[2])))
            elif p[1] == "notes":
                con.execute("UPDATE notes SET data=?, updated=? WHERE id=?",
                            (json.dumps(data, ensure_ascii=False), now(), int(p[2])))
            elif p[1] == "logs":
                prev = data.get("prev")
                prev = int(prev) if prev not in (None, "", 0) else None
                con.execute("UPDATE logs SET date=?, title=?, page=?, prev=?, updated=? WHERE id=?",
                            (str(data.get("date") or ""), str(data.get("title") or ""),
                             str(data.get("page") or ""), prev, now(), int(p[2])))
            con.commit()
            new = con.execute(f"SELECT updated FROM {table} WHERE id=?", (int(p[2]),)).fetchone()["updated"]
            self.send_json({"ok": True, "updated": new})
        except Exception as e:  # noqa
            self.send_json({"error": str(e)}, 500)

    def do_DELETE(self):
        if not self.auth_ok():
            return
        u, p = self.parts()
        try:
            con = connect()
            if p[1] == "logs":
                # 削除する行の「続き」の鎖がつながったまま残るよう、子の prev を付け替える
                r = con.execute("SELECT prev FROM logs WHERE id=?", (int(p[2]),)).fetchone()
                parent = r["prev"] if r else None
                con.execute("UPDATE logs SET prev=?, updated=? WHERE prev=?", (parent, now(), int(p[2])))
                con.execute("DELETE FROM logs WHERE id=?", (int(p[2]),))
                con.commit()
                return self.send_json({"ok": True})
            table = {"protocols": "protocols", "records": "records", "notes": "notes", "feedback": "feedback"}[p[1]]
            con.execute(f"DELETE FROM {table} WHERE id=?", (int(p[2]),))
            con.commit()
            self.send_json({"ok": True})
        except Exception as e:  # noqa
            self.send_json({"error": str(e)}, 500)


def already_running():
    try:
        with urllib.request.urlopen(f"http://{HOST}:{PORT}/api/ping", timeout=1) as r:
            return b"jikken-note" in r.read()
    except Exception:
        return False


def norm_pw(s):
    """全角の英数字は半角にそろえる（ｋｋｋ → kkk）"""
    return unicodedata.normalize("NFKC", str(s or "")).strip()


def same(a, b):
    """かな・漢字が入っていても止まらないよう、バイト列で比べる"""
    return hmac.compare_digest(str(a).encode("utf-8"), str(b).encode("utf-8"))


def pw_ok(s):
    return all(" " < ch <= "~" for ch in s)


def setup_password():
    global PASSWORD
    if os.path.exists(PASSWORD_FILE):
        # メモ帳で保存したときに付く BOM も取り除く
        PASSWORD = norm_pw(open(PASSWORD_FILE, encoding="utf-8-sig").read())
        if PASSWORD and not pw_ok(PASSWORD):
            print("【注意】合言葉に日本語や空白が入っています。ブラウザの合言葉の欄では日本語を入力できないので、")
            print("　　　　data\\password.txt を半角英数字の合言葉に書き換えて、起動し直してください。")
        return
    print("共有モードを初めて使います。")
    print("他のPCから開くときに入力する「合言葉」を決めてください（半角の英数字。例：orc2lab25）。")
    print("（何も入力せずに Enter を押すと合言葉なしになります。研究室外の人も開ける可能性があるので、設定をおすすめします）")
    while True:
        try:
            PASSWORD = norm_pw(input("合言葉: "))
        except EOFError:
            PASSWORD = ""
        if pw_ok(PASSWORD):
            break
        print("日本語や空白は使えません（ブラウザの合言葉の欄では日本語を入力できないため）。半角の英数字で入力してください。")
    with open(PASSWORD_FILE, "w", encoding="utf-8") as f:
        f.write(PASSWORD)
    print("合言葉を保存しました（変えるときは data\\password.txt をメモ帳で書き換えるか、消して起動し直す）")


def main():
    url = f"http://127.0.0.1:{PORT}/"
    no_browser = "--no-browser" in sys.argv
    if already_running():
        print("すでに起動しています。ブラウザを開きます。")
        if not no_browser:
            webbrowser.open(url)
        return
    sys.path.insert(0, BASE)
    init_db()
    try:
        b = backup(auto=True)
        if b:
            print("自動バックアップ:", b)
    except Exception as e:  # noqa
        print("自動バックアップに失敗:", e)
    try:
        gone = prune_update_backups()
        if gone:
            print(f"古い更新前のバックアップを {len(gone)} 個削除しました（新しい {UPDATE_BACKUP_KEEP} 個を残しています）")
    except Exception as e:  # noqa
        print("古いバックアップの整理に失敗:", e)
    bind = HOST
    if SHARE:
        setup_password()
        bind = "0.0.0.0"
    try:
        server = ThreadingHTTPServer((bind, PORT), Handler)
    except OSError as e:
        print("起動できませんでした（ポート", PORT, "が使用中の可能性）:", e)
        return
    if location_warning():
        print("【注意】" + location_warning())
    print("=" * 50)
    print(" 実験ノート印刷ツール 起動中" + ("（共有モード）" if SHARE else ""))
    print(" ブラウザで", url, "を開いています")
    if SHARE:
        print(" 他のPCからは、次のどれかのアドレスをブラウザで開いてください:")
        for a in lan_addresses():
            print("   ", a)
        ts = tailscale_addresses()
        if ts:
            print(" 研究室の外からは（Tailscale を起動したPCで）:")
            for a in ts:
                print("   ", a)
        print(" 合言葉:", "あり" if PASSWORD else "なし")
        print(" ※Windowsの「アクセスを許可しますか」が出たら「許可」を押してください")
    print(" 終了するときは、この画面を閉じてください")
    print("=" * 50)
    if not no_browser:
        threading.Timer(0.8, lambda: webbrowser.open(url)).start()
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
