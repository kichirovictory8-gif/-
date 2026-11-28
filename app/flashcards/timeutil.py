"""時刻の扱い（日本時間）。

方針
    - 保存する日時は、これまでどおり「日本時間・タイムゾーン表記なし」の文字列
      （例: 2026-11-28T21:03:10）。既存データと同じ形式なので、並び順や比較は変わらない。
    - 学習日（午前2時区切り）は srs.study_date() がこの日本時間から決める。
    - OS の時刻帯（UTC のクラウドサーバー、海外設定の PC など）には左右されない。

タイムゾーンデータ
    標準ライブラリの zoneinfo で Asia/Tokyo を使う。Windows など tzdata が入っていない環境では
    ZoneInfo("Asia/Tokyo") が使えないため、固定の UTC+9 で代用する。
    日本は 1951 年以降夏時間がないので、現在・将来の日時では両者は同じ結果になる。
"""
from __future__ import annotations

from datetime import datetime, timedelta, timezone, tzinfo

TZ_NAME = "Asia/Tokyo"
FIXED_JST = timezone(timedelta(hours=9), "JST")


def _load_tz() -> tuple[tzinfo, str]:
    try:
        from zoneinfo import ZoneInfo, ZoneInfoNotFoundError
    except ImportError:   # 念のため（Python 3.9 以上なら通常は入っている）
        return FIXED_JST, "fixed"
    try:
        return ZoneInfo(TZ_NAME), "zoneinfo"
    except (ZoneInfoNotFoundError, ValueError, OSError):
        return FIXED_JST, "fixed"


JST, TZ_SOURCE = _load_tz()


def now() -> datetime:
    """日本時間の現在時刻（タイムゾーン表記なし）。保存・学習日の判定にはこれを使う。"""
    return datetime.now(JST).replace(tzinfo=None)


def os_is_jst(at: datetime | None = None) -> bool:
    """OS のローカル時刻が日本時間と同じか（起動時の注意表示用）。"""
    local = (at or datetime.now()).astimezone()
    return local.utcoffset() == timedelta(hours=9)


def describe() -> str:
    src = "zoneinfo(Asia/Tokyo)" if TZ_SOURCE == "zoneinfo" else "固定 UTC+9（tzdata なし）"
    return f"日本時間 [{src}]"
