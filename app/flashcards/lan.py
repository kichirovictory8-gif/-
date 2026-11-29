"""iPad など同じ Wi-Fi の機器から使うための仕組み（パスコード・端末の登録・接続先の判定）。

- 登録用のパスコード（6桁）は初回に自動で作り、データフォルダの settings.json に保存する
  （PC の黒い画面に表示するため、パスコードだけは元の値で保存する。Web 画面には表示しない）
- パスコードを入れた端末を「登録済みの端末」として、ログイン用の合言葉（トークン）を発行し Cookie で覚えさせる
  （settings.json にはトークンそのものではなくハッシュ値だけを保存する）
- PC（127.0.0.1）から開いた場合も同じく、登録していなければパスコードの入力が必要
- 登録済みの端末は1台ずつ解除できる。新しい端末の登録を止めることもできる
- 間違いが続いた接続元（と、全体で間違いが多すぎるとき）は、しばらく受け付けない。記録は再起動しても残る

以前の版との互換
    以前の版の settings.json（lan_passcode と lan_tokens だけ）を読み込むと、登録済みの端末を
    「以前に登録した端末」として引き継ぐ（再入力は不要）。lan_tokens も更新し続けるので、
    以前の版に戻しても、そのとき登録済みの端末はそのまま使える。
"""
from __future__ import annotations

import hmac
import ipaddress
import secrets
import socket
import time
from pathlib import Path

from .auth import TokenAuth
from .config import LoginPolicy

SETTINGS_NAME = "settings.json"
COOKIE_NAME = "yf_token"
COOKIE_MAX_AGE = 400 * 24 * 3600   # ブラウザが許す最長（約400日）
MAX_FAILURES = 5
LOCK_SECONDS = 10 * 60
LEGACY_NAME = "以前に登録した端末"


def _hash(token: str) -> str:
    from .auth import token_hash
    return token_hash(token)


def new_passcode() -> str:
    return f"{secrets.randbelow(10**6):06d}"


class LanAuth(TokenAuth):
    prefix = "lan"

    def __init__(self, settings_path: Path, clock=time.time, policy: LoginPolicy | None = None,
                 session_days: float = 400, wall=None):
        self.idle_days = session_days
        super().__init__(settings_path, clock, policy, wall)
        changed = False
        if not self.settings.get("lan_passcode"):
            self.settings["lan_passcode"] = new_passcode()
            self.settings["lan_tokens"] = []
            changed = True
        known = {s["hash"] for s in self.sessions}
        now = self.wall()
        for h in self.settings.get("lan_tokens", []):   # 以前の版で登録した端末を引き継ぐ
            if isinstance(h, str) and h not in known:
                self.sessions.append({"id": secrets.token_hex(8), "hash": h, "name": LEGACY_NAME,
                                      "created": now, "last_used": now, "max": None, "legacy": True})
                known.add(h)
                changed = True
        if changed:
            self._save()

    def _before_save(self) -> None:
        self.settings["lan_tokens"] = [s["hash"] for s in self.sessions]

    # ---- パスコード ----
    @property
    def passcode(self) -> str:
        return self.settings["lan_passcode"]

    def verify(self, secret: str) -> bool:
        return hmac.compare_digest(str(secret).strip(), self.passcode)

    def change_passcode(self) -> str:
        """パスコードを変え、登録済みの端末をすべて解除する（以前からの動作）。"""
        with self.lock:
            self.settings["lan_passcode"] = new_passcode()
            self.sessions.clear()
            self._save()
            return self.passcode

    def reissue_passcode(self) -> str:
        """パスコードだけを変える（登録済みの端末はそのまま。新しく登録するときは新しいパスコードが必要）。"""
        with self.lock:
            self.settings["lan_passcode"] = new_passcode()
            self._save()
            return self.passcode

    # ---- 新しい端末の登録の受付 ----
    @property
    def registration_open(self) -> bool:
        return self.settings.get("lan_registration", True) is not False

    def set_registration(self, enabled: bool) -> None:
        with self.lock:
            self.settings["lan_registration"] = bool(enabled)
            self._save()

    def login(self, client: str, passcode: str, name: str = "") -> str | None:
        """正しければ新しいトークンを返す。間違い・受付停止中・登録停止中なら None。"""
        if not self.registration_open:
            return None
        return super().login(client, passcode, name)


def is_loopback(client_ip: str) -> bool:
    try:
        return ipaddress.ip_address(client_ip.split("%")[0]).is_loopback
    except ValueError:
        return False


def host_allowed(host_header: str, port: int, lan: bool) -> bool:
    """Host ヘッダーの確認（悪意あるサイトからの DNS リバインディング対策）。

    通常モード: 127.0.0.1 / localhost のみ。
    iPad モード: それに加えて IP アドレスでの指定と、この PC の名前（.local 含む）。
    """
    host = (host_header or "").strip().lower()
    if not host:
        return False
    if host.startswith("["):              # IPv6 [::1]:8765
        name, _, rest = host[1:].partition("]")
        port_part = rest[1:] if rest.startswith(":") else ""
    else:
        name, _, port_part = host.rpartition(":") if ":" in host else (host, "", "")
    if port_part != str(port):
        return False
    if name in ("127.0.0.1", "localhost", "::1"):
        return True
    if not lan:
        return False
    try:
        ipaddress.ip_address(name)
        return True
    except ValueError:
        pass
    pc = socket.gethostname().lower()
    return name in (pc, pc + ".local")


def local_ips() -> list[str]:
    """iPad から入力するための、この PC の LAN 内アドレス（推定）。"""
    found: list[str] = []
    try:   # 実際には送信しない（経路の選択だけ）
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
            s.connect(("192.168.255.255", 1))
            found.append(s.getsockname()[0])
    except OSError:
        pass
    try:
        for ip in socket.gethostbyname_ex(socket.gethostname())[2]:
            if ip not in found:
                found.append(ip)
    except OSError:
        pass
    out = []
    for ip in found:
        try:
            a = ipaddress.ip_address(ip)
        except ValueError:
            continue
        if a.is_private and not a.is_loopback and not a.is_link_local:
            out.append(ip)
    return out
