"""要求ごとの安全確認（運用モードごとの Host・転送ヘッダー・Origin の扱い、応答のセキュリティヘッダー）。

運用モード
    local … PC 専用。127.0.0.1 だけで待ち受け、認証なし。中継（プロキシ・Tailscale など）経由は拒否
    lan   … 同じ Wi-Fi の iPad など。認証必須（127.0.0.1 からでも）。中継経由は拒否
    cloud … Tailscale の HTTPS（tailscale serve）の後ろで使う。認証必須。
            転送ヘッダーは「信頼するプロキシ」からのときだけ、ログイン試行の制限の接続元判定に使う
            （認証の可否には一切使わない）。Funnel（一般のインターネットへの公開）経由は拒否
"""
from __future__ import annotations

import ipaddress
from urllib.parse import urlsplit

from .lan import host_allowed

#: 中継を示すヘッダー（local / lan モードでは、これが付いた要求を受け付けない）
FORWARD_HEADERS = ("Forwarded", "X-Forwarded-For", "X-Forwarded-Host", "X-Forwarded-Proto", "X-Real-IP",
                   "Via", "CF-Connecting-IP", "True-Client-IP", "Tailscale-User-Login", "Tailscale-User-Name",
                   "Tailscale-Headers-Info", "Tailscale-Funnel-Request")
#: Tailscale Funnel（インターネットへの公開）経由の要求に付くヘッダー（推定。付いていたら拒否）
FUNNEL_HEADER = "Tailscale-Funnel-Request"
LOOPBACK_NAMES = ("127.0.0.1", "localhost", "::1")


def forwarded(headers) -> list[str]:
    return [h for h in FORWARD_HEADERS if headers.get(h) is not None]


def is_loopback_addr(addr: str) -> bool:
    try:
        return ipaddress.ip_address(str(addr).split("%")[0]).is_loopback
    except ValueError:
        return False


def split_host(host_header: str) -> tuple[str, str]:
    host = (host_header or "").strip().lower()
    if host.startswith("["):
        name, _, rest = host[1:].partition("]")
        return name, rest[1:] if rest.startswith(":") else ""
    if host.count(":") == 1:
        name, _, port = host.partition(":")
        return name, port
    return host, ""


def cloud_host_allowed(host_header: str, port: int, allowed: list) -> bool:
    """クラウド: 設定した名前（例: yakushi.xxxx.ts.net）か、この機械自身（127.0.0.1:ポート）だけ。"""
    name, p = split_host(host_header)
    if not name:
        return False
    if name in LOOPBACK_NAMES:
        return p == str(port)
    return name.rstrip(".") in allowed and p in ("", "443")


def mode_host_allowed(mode: str, host_header: str, port: int, allowed: list) -> bool:
    if mode == "cloud":
        return cloud_host_allowed(host_header, port, allowed)
    return host_allowed(host_header, port, mode == "lan")


def client_ip(peer: str, headers, trusted_proxies: list, use_forwarded: bool) -> str:
    """ログイン試行の制限に使う接続元。信頼するプロキシから来た要求のときだけ X-Forwarded-For を見る。

    X-Forwarded-For は右（プロキシに近い側）から見て、信頼するプロキシ以外の最初のアドレスを使う
    （利用者が左側に偽のアドレスを書き足しても影響しない）。
    """
    if not use_forwarded or peer not in trusted_proxies:
        return peer
    chain = [x.strip() for x in (headers.get("X-Forwarded-For") or "").split(",") if x.strip()]
    for addr in reversed(chain):
        try:
            ip = str(ipaddress.ip_address(addr))
        except ValueError:
            return peer   # 形式がおかしいときは使わない
        if ip not in trusted_proxies:
            return ip
    return peer


def same_origin(headers, scheme: str) -> bool:
    """GET 以外の要求の CSRF 対策（独自ヘッダーに加えて）: Origin が付いていれば、このサイト自身であること。"""
    site = (headers.get("Sec-Fetch-Site") or "").lower()
    if site in ("cross-site", "same-site"):
        return False
    origin = headers.get("Origin")
    if origin is None:
        return True    # ブラウザ以外（テスト・コマンド）。独自ヘッダーの確認は別に行う
    parts = urlsplit(origin)
    if parts.scheme not in ("http", "https") or not parts.netloc:
        return False   # "null" など
    if scheme == "https" and parts.scheme != "https":
        return False

    def norm(netloc: str, sch: str) -> tuple[str, str]:
        name, port = split_host(netloc)
        default = "443" if sch == "https" else "80"
        return name, ("" if port == default else port)

    return norm(parts.netloc, parts.scheme) == norm(headers.get("Host") or "", parts.scheme)


CSP = ("default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; "
       "connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'")


def security_headers(mode: str) -> dict:
    h = {"Content-Security-Policy": CSP, "X-Frame-Options": "DENY", "Referrer-Policy": "no-referrer",
         "Cross-Origin-Opener-Policy": "same-origin", "Cross-Origin-Resource-Policy": "same-origin"}
    if mode == "cloud":
        h["Strict-Transport-Security"] = "max-age=31536000"
    return h
