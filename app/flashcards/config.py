"""設定（運用モード・バックアップ・ログイン制限など）。

設定ファイルはなくても動く（すべて既定値）。変えたい項目だけを、データフォルダの
config.json に書く（例は 運用手順書.md）。秘密情報（パスワード・パスコード）は書かない。

{
  "backup": {"interval_hours": 24, "keep_daily": 14, "keep_weekly": 8, "keep_monthly": 12, "dir": ""},
  "lan":    {"session_days": 400},
  "cloud":  {"allowed_hosts": ["yakushi.example-tailnet.ts.net"], "trusted_proxies": ["127.0.0.1", "::1"],
             "session_idle_days": 30, "session_max_days": 90},
  "login":  {"max_failures": 5, "lock_minutes": 10,
             "global_max_failures": 20, "global_window_minutes": 60, "global_lock_minutes": 30}
}
"""
from __future__ import annotations

import ipaddress
import json
from dataclasses import dataclass, field
from pathlib import Path

CONFIG_NAME = "config.json"
MODES = ("local", "lan", "cloud")


@dataclass
class BackupPolicy:
    interval_hours: float = 24
    keep_daily: int = 14
    keep_weekly: int = 8
    keep_monthly: int = 12
    dir: str = ""            # 空ならデータフォルダの backups


@dataclass
class LoginPolicy:
    max_failures: int = 5             # 接続元（端末）ごと
    lock_minutes: float = 10
    global_max_failures: int = 20     # 全体（接続元を問わない）
    global_window_minutes: float = 60
    global_lock_minutes: float = 30


@dataclass
class Config:
    backup: BackupPolicy = field(default_factory=BackupPolicy)
    login: LoginPolicy = field(default_factory=LoginPolicy)
    lan_session_days: float = 400
    allowed_hosts: list = field(default_factory=list)
    trusted_proxies: list = field(default_factory=lambda: ["127.0.0.1", "::1"])
    cloud_session_idle_days: float = 30
    cloud_session_max_days: float = 90


def _num(section: dict, key: str, default, kind, minimum):
    if key not in section:
        return default
    v = section[key]
    if isinstance(v, bool) or not isinstance(v, (int, float)) or (kind is int and not float(v).is_integer()):
        raise ValueError(f"config.json の {key} は数値で指定してください: {v!r}")
    v = kind(v)
    if v < minimum:
        raise ValueError(f"config.json の {key} は {minimum} 以上にしてください: {v!r}")
    return v


def _section(data: dict, name: str) -> dict:
    v = data.get(name, {})
    if not isinstance(v, dict):
        raise ValueError(f"config.json の {name} の形式が正しくありません")
    return v


def normalize_host(host: str) -> str:
    host = str(host or "").strip().lower().rstrip(".")
    if not host or any(c in host for c in "/ @") or host.startswith("http"):
        raise ValueError(f"ホスト名が正しくありません（例: yakushi.example.ts.net）: {host!r}")
    return host


def parse(data: dict) -> Config:
    if not isinstance(data, dict):
        raise ValueError("config.json の形式が正しくありません")
    cfg = Config()
    b = _section(data, "backup")
    cfg.backup = BackupPolicy(
        interval_hours=_num(b, "interval_hours", 24, float, 1),
        keep_daily=_num(b, "keep_daily", 14, int, 1),
        keep_weekly=_num(b, "keep_weekly", 8, int, 0),
        keep_monthly=_num(b, "keep_monthly", 12, int, 0),
        dir=str(b.get("dir") or ""),
    )
    lg = _section(data, "login")
    cfg.login = LoginPolicy(
        max_failures=_num(lg, "max_failures", 5, int, 1),
        lock_minutes=_num(lg, "lock_minutes", 10, float, 1),
        global_max_failures=_num(lg, "global_max_failures", 20, int, 1),
        global_window_minutes=_num(lg, "global_window_minutes", 60, float, 1),
        global_lock_minutes=_num(lg, "global_lock_minutes", 30, float, 1),
    )
    la = _section(data, "lan")
    cfg.lan_session_days = _num(la, "session_days", 400, float, 1)
    c = _section(data, "cloud")
    hosts = c.get("allowed_hosts", [])
    proxies = c.get("trusted_proxies", ["127.0.0.1", "::1"])
    if not isinstance(hosts, list) or not isinstance(proxies, list):
        raise ValueError("config.json の allowed_hosts / trusted_proxies はリストで指定してください")
    cfg.allowed_hosts = [normalize_host(h) for h in hosts]
    cfg.trusted_proxies = []
    for p in proxies:
        try:
            cfg.trusted_proxies.append(str(ipaddress.ip_address(str(p))))
        except ValueError:
            raise ValueError(f"trusted_proxies には IP アドレスを指定してください: {p!r}") from None
    cfg.cloud_session_idle_days = _num(c, "session_idle_days", 30, float, 1)
    cfg.cloud_session_max_days = _num(c, "session_max_days", 90, float, 1)
    if cfg.cloud_session_max_days < cfg.cloud_session_idle_days:
        raise ValueError("session_max_days は session_idle_days 以上にしてください")
    return cfg


def load(data_dir: Path) -> Config:
    path = Path(data_dir) / CONFIG_NAME
    if not path.exists():
        return Config()
    try:
        data = json.loads(path.read_text(encoding="utf-8-sig"))
    except (OSError, ValueError) as e:
        raise ValueError(f"{path} を読み取れませんでした: {e}") from None
    return parse(data)
