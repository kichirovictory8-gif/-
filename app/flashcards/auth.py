"""認証の共通部分（端末ごとのセッション・ログイン試行の制限・パスワードのハッシュ化）。

構成（認証の段階を分けてあるので、将来 TOTP やパスキーを足すときは verify の後に段階を挟む）
    1. 試行の制限（RateLimit 相当: locked_for / _record_failure）… 端末（接続元）ごと＋全体
    2. 秘密の確認（verify）… LAN = 6桁パスコード、クラウド = 長いパスワード（scrypt）
    3. セッションの発行（issue）… 端末ごとのランダムなトークン。保存はハッシュ値のみ

保存
    JSON ファイル（LAN は settings.json、クラウドは cloud_auth.json）に、一時ファイル → 置き換えで書く。
    ログイン失敗の記録も保存するので、サーバーを再起動しても制限は解除されない。
    トークン・パスワード・パスコードはログに書かない。
"""
from __future__ import annotations

import base64
import hashlib
import hmac
import json
import secrets
import threading
import time
from datetime import datetime
from pathlib import Path

from . import timeutil
from .config import LoginPolicy
from .storage import restrict_permissions

TOKEN_BYTES = 32
MAX_SESSIONS = 50
TOUCH_SECONDS = 3600            # 最終利用日時の保存は1時間に1回まで（毎回ファイルに書かない）
SCRYPT_N, SCRYPT_R, SCRYPT_P = 2 ** 15, 8, 1
SCRYPT_MAXMEM = 64 * 1024 * 1024
DAY = 86400


def token_hash(token: str) -> str:
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def hash_secret(secret: str, n: int = SCRYPT_N, r: int = SCRYPT_R, p: int = SCRYPT_P) -> str:
    """scrypt でハッシュ化する。形式: scrypt$n$r$p$salt$hash（base64）。"""
    salt = secrets.token_bytes(16)
    dk = hashlib.scrypt(secret.encode("utf-8"), salt=salt, n=n, r=r, p=p, maxmem=SCRYPT_MAXMEM, dklen=32)
    b64 = lambda b: base64.b64encode(b).decode("ascii")  # noqa: E731
    return f"scrypt${n}${r}${p}${b64(salt)}${b64(dk)}"


def verify_secret(secret: str, stored: str) -> bool:
    try:
        algo, n, r, p, salt, dk = stored.split("$")
        if algo != "scrypt":
            return False
        expected = base64.b64decode(dk)
        got = hashlib.scrypt(secret.encode("utf-8"), salt=base64.b64decode(salt), n=int(n), r=int(r),
                             p=int(p), maxmem=SCRYPT_MAXMEM, dklen=len(expected))
    except (ValueError, TypeError, AttributeError):
        return False
    return hmac.compare_digest(got, expected)


def _iso(ts: float | None) -> str | None:
    if ts is None:
        return None
    return datetime.fromtimestamp(ts, timeutil.JST).replace(tzinfo=None).isoformat(timespec="seconds")


class TokenAuth:
    """端末ごとのセッションとログイン試行の制限。秘密の確認（verify）は派生クラスで決める。

    clock はログイン試行の制限に使う時計、wall はセッションの日時に使う時計（どちらも time.time と同じ秒の数値）。
    テストでは差し替える。
    """

    prefix = "auth"
    idle_days: float = 30
    max_days: float | None = None

    def __init__(self, path: Path, clock=time.time, policy: LoginPolicy | None = None, wall=None):
        self.path = Path(path)
        self.clock = clock
        self.wall = wall or time.time
        self.policy = policy or LoginPolicy()
        self.lock = threading.RLock()
        self.settings = self._load()
        self.failures: dict[str, list[float]] = self.settings.setdefault(f"{self.prefix}_failures", {})
        self.sessions: list[dict] = self.settings.setdefault(f"{self.prefix}_sessions", [])

    # ---- 保存 ----
    def _load(self) -> dict:
        try:
            data = json.loads(self.path.read_text(encoding="utf-8"))
            return data if isinstance(data, dict) else {}
        except (OSError, ValueError):
            return {}

    def _save(self) -> None:
        self._before_save()
        tmp = self.path.with_suffix(".tmp")
        tmp.write_text(json.dumps(self.settings, ensure_ascii=False, indent=1), encoding="utf-8")
        restrict_permissions(tmp)
        tmp.replace(self.path)

    def _before_save(self) -> None:
        """保存の直前に呼ぶ（LAN では古い版との互換用の項目をそろえる）。"""

    # ---- 試行の制限 ----
    def _recent(self, key: str, window: float) -> list[float]:
        now = self.clock()
        return [t for t in self.failures.get(key, []) if 0 <= now - t < window]

    def locked_for(self, client: str) -> int:
        """この接続元があと何秒受け付けないか（0 なら受け付ける）。端末ごと・全体の両方を見る。"""
        pol = self.policy
        now = self.clock()
        lock = pol.lock_minutes * 60
        mine = self._recent(client, lock)
        wait = 0
        if len(mine) >= pol.max_failures:
            wait = int(lock - (now - mine[-pol.max_failures])) + 1
        everyone = self._recent("*", pol.global_window_minutes * 60)
        if len(everyone) >= pol.global_max_failures:
            wait = max(wait, int(pol.global_lock_minutes * 60 - (now - everyone[-1])) + 1)
        return max(0, wait)

    def _record_failure(self, client: str) -> None:
        now = self.clock()
        keep = max(self.policy.lock_minutes, self.policy.global_window_minutes, self.policy.global_lock_minutes) * 60
        for key in (client, "*"):
            self.failures[key] = [t for t in self.failures.get(key, []) if now - t < keep] + [now]
        for key in [k for k, v in self.failures.items() if not v]:
            del self.failures[key]
        self._save()

    # ---- 秘密の確認（派生クラス） ----
    def verify(self, secret: str) -> bool:
        raise NotImplementedError

    def login(self, client: str, secret: str, name: str = "") -> str | None:
        """正しければ新しいトークンを返す。間違い・受付停止中なら None。"""
        with self.lock:
            if self.locked_for(client):
                return None
            if not self.verify(str(secret)):
                self._record_failure(client)
                return None
            self.failures.pop(client, None)
            # 将来の二要素認証は、ここで「第2段階待ち」の一時的な状態を返す形にする
            return self.issue(name)

    def confirm_secret(self, client: str, secret: str) -> bool:
        """設定の変更の前に、もう一度パスコード・パスワードを確かめる（間違いは試行の制限に数える）。"""
        with self.lock:
            if self.locked_for(client):
                return False
            if not self.verify(str(secret or "")):
                self._record_failure(client)
                return False
            return True

    def revoke_others(self, keep_id: str | None) -> int:
        with self.lock:
            before = len(self.sessions)
            self.sessions[:] = [s for s in self.sessions if s["id"] == keep_id]
            n = before - len(self.sessions)
            if n:
                self._save()
            return n

    # ---- セッション ----
    def issue(self, name: str = "") -> str:
        with self.lock:
            now = self.wall()
            token = secrets.token_urlsafe(TOKEN_BYTES)
            self.sessions.append({
                "id": secrets.token_hex(8), "hash": token_hash(token), "name": str(name or "端末")[:60],
                "created": now, "last_used": now,
                "max": now + self.max_days * DAY if self.max_days else None,
            })
            self.sessions.sort(key=lambda s: s.get("last_used", 0))
            del self.sessions[:-MAX_SESSIONS]   # 古いものから捨てる
            self._save()
            return token

    def _expired(self, s: dict, now: float) -> bool:
        if now - s.get("last_used", 0) > self.idle_days * DAY:
            return True
        return s.get("max") is not None and now > s["max"]

    def find(self, token: str | None) -> dict | None:
        """有効なセッション（なければ None）。使うたびに期限が延びる（最終利用から idle_days）。"""
        if not token:
            return None
        h = token_hash(token)
        with self.lock:
            now = self.wall()
            for s in self.sessions:
                if hmac.compare_digest(h, s["hash"]):
                    if self._expired(s, now):
                        self.sessions.remove(s)
                        self._save()
                        return None
                    if now - s.get("last_used", 0) > TOUCH_SECONDS:
                        s["last_used"] = now
                        self._save()
                    return s
        return None

    def check(self, token: str | None) -> bool:
        return self.find(token) is not None

    def revoke(self, session_id: str) -> bool:
        with self.lock:
            before = len(self.sessions)
            self.sessions[:] = [s for s in self.sessions if s["id"] != session_id]
            if len(self.sessions) != before:
                self._save()
                return True
            return False

    def revoke_all(self) -> int:
        with self.lock:
            n = len(self.sessions)
            self.sessions.clear()
            self._save()
            return n

    def logout(self, token: str | None) -> bool:
        s = self.find(token)
        return self.revoke(s["id"]) if s else False

    def list_sessions(self, current_token: str | None = None) -> list[dict]:
        cur = self.find(current_token)
        now = self.wall()
        with self.lock:
            out = []
            for s in sorted(self.sessions, key=lambda x: x.get("last_used", 0), reverse=True):
                if self._expired(s, now):
                    continue
                expires = s.get("last_used", now) + self.idle_days * DAY
                if s.get("max") is not None:
                    expires = min(expires, s["max"])
                out.append({"id": s["id"], "name": s.get("name", ""), "created_at": _iso(s.get("created")),
                            "last_used": _iso(s.get("last_used")), "expires_at": _iso(expires),
                            "legacy": bool(s.get("legacy")), "current": bool(cur and cur["id"] == s["id"])})
            return out


class CloudAuth(TokenAuth):
    """クラウドモード: 長いパスワード（scrypt）＋端末ごとのセッション（期限つき）。"""

    prefix = "cloud"
    MIN_LENGTH = 12

    def __init__(self, path: Path, clock=time.time, policy: LoginPolicy | None = None,
                 idle_days: float = 30, max_days: float = 90, wall=None):
        self.idle_days, self.max_days = idle_days, max_days
        super().__init__(path, clock, policy, wall)

    @property
    def has_password(self) -> bool:
        return bool(self.settings.get("cloud_password"))

    @classmethod
    def check_strength(cls, password: str) -> None:
        if len(password) < cls.MIN_LENGTH:
            raise ValueError(f"パスワードは{cls.MIN_LENGTH}文字以上にしてください")
        if len(set(password)) < 5:
            raise ValueError("同じ文字のくり返しなど、推測されやすいパスワードは使えません")

    def set_password(self, password: str) -> int:
        """パスワードを設定・変更する。登録済みの端末はすべてログアウトになる（戻り値はその数）。"""
        self.check_strength(password)
        with self.lock:
            self.settings["cloud_password"] = hash_secret(password)
            n = len(self.sessions)
            self.sessions.clear()
            self.failures.clear()
            self._save()
            return n

    def verify(self, secret: str) -> bool:
        stored = self.settings.get("cloud_password")
        if not stored:
            return False
        return verify_secret(secret, stored)


def device_label(user_agent: str) -> str:
    """ログイン時の端末名（User-Agent からの推定。秘密情報ではない）。"""
    ua = user_agent or ""
    if "iPad" in ua or ("Macintosh" in ua and "Mobile" in ua):
        dev = "iPad"
    elif "iPhone" in ua:
        dev = "iPhone"
    elif "Android" in ua:
        dev = "Android"
    elif "Windows" in ua:
        dev = "Windows"
    elif "Macintosh" in ua:
        dev = "Mac"
    elif "Linux" in ua:
        dev = "Linux"
    else:
        dev = "端末"
    for key, name in (("Edg/", "Edge"), ("Firefox/", "Firefox"), ("CriOS", "Chrome"), ("Chrome/", "Chrome"),
                      ("Safari/", "Safari")):
        if key in ua:
            return f"{dev}（{name}）"
    return dev
