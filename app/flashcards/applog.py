"""アプリのログ（データフォルダの logs/app.log）。

ログには、パスコード・パスワード・トークン・起動キーなどの秘密情報を書かない。
（呼び出し側で値を渡さないことを原則とし、ここでは書き込み先の設定だけを行う）
"""
from __future__ import annotations

import logging
from datetime import datetime
from logging.handlers import RotatingFileHandler
from pathlib import Path

from . import timeutil

logger = logging.getLogger("yakushi_flash")
logger.addHandler(logging.NullHandler())   # 設定前（テストなど）は何も出さない
logger.setLevel(logging.INFO)

LOG_DIR_NAME = "logs"
LOG_NAME = "app.log"


def setup(data_dir: Path) -> Path:
    d = Path(data_dir) / LOG_DIR_NAME
    d.mkdir(parents=True, exist_ok=True)
    path = d / LOG_NAME
    if not any(isinstance(h, RotatingFileHandler) for h in logger.handlers):
        h = RotatingFileHandler(path, maxBytes=1_000_000, backupCount=5, encoding="utf-8")
        fmt = logging.Formatter("%(asctime)s JST %(levelname)s %(message)s")
        fmt.converter = lambda secs: datetime.fromtimestamp(secs, timeutil.JST).timetuple()   # 日本時間で記録
        h.setFormatter(fmt)
        logger.addHandler(h)
    return path


def reset() -> None:
    """ファイルへの書き込みをやめる（テストの後片付け用）。"""
    for h in list(logger.handlers):
        if isinstance(h, RotatingFileHandler):
            logger.removeHandler(h)
            h.close()
