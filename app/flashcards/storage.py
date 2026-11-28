"""データファイルの場所とバックアップ・復元。

バックアップ
    - SQLite のバックアップ機能（使用中でも整合したコピーになる）で一時ファイルに書き、
      「バックアップである印」（meta の backup_info）を付け、整合性を検査してから正式な名前にする。
      途中で失敗したファイルが正式なバックアップに見えることはない。
    - 自動バックアップは起動時と、起動中は定期的に（既定 24 時間ごと）作り、
      日次・週次・月次の世代を残す（自動以外＝手動・取り込み前・復元前は自動では消さない）。
    - 印の付いたファイルを flashcards.db として置いても、サーバーは起動しない
      （誤ってバックアップを通常の DB として使い始めないため）。復元は --restore で行う。

復元（restore_backup）
    1. 復元元を検査（SQLite として正常・このアプリの DB・版が新しすぎない）
    2. 確認（呼び出し側が渡す confirm）
    3. 現在の DB を before-restore としてバックアップ
    4. 復元元を一時ファイルに写し、印を外して再検査
    5. 一時ファイルで現在の DB を置き換える（os.replace。途中で失敗しても元の DB は残る）
    6. 置き換え後に再検査。異常なら before-restore から元に戻す
"""
from __future__ import annotations

import json
import os
import re
import shutil
import sqlite3
import sys
from datetime import datetime, timedelta
from pathlib import Path

from . import APP_ID, timeutil
from .applog import logger

DB_NAME = "flashcards.db"
DIR_NAME = "yakushi-flash"
ENV_DIR = "YAKUSHI_FLASH_DIR"
AUTO_BACKUP_KEEP = 14
BACKUP_KEY = "backup_info"
SQLITE_HEADER = b"SQLite format 3\x00"
NAME_RE = re.compile(r"^flashcards_(\d{8})_(\d{6})_([a-z-]+?)(?:_(\d+))?\.db$")
REQUIRED_TABLES = {"meta", "cards", "reviews"}


class BackupError(Exception):
    """バックアップ・復元の失敗（理由は日本語のメッセージ）。"""


def documents_dir() -> Path:
    """「ドキュメント」フォルダ。Windows では OneDrive への移動にも追従する。"""
    if sys.platform == "win32":
        try:
            import ctypes
            from ctypes import wintypes

            buf = ctypes.create_unicode_buffer(wintypes.MAX_PATH)
            # CSIDL_PERSONAL = 5（ドキュメント）
            if ctypes.windll.shell32.SHGetFolderPathW(None, 5, None, 0, buf) == 0 and buf.value:
                return Path(buf.value)
        except Exception:
            pass
    return Path.home() / "Documents"


def data_dir() -> Path:
    override = os.environ.get(ENV_DIR)
    d = Path(override) if override else documents_dir() / DIR_NAME
    d.mkdir(parents=True, exist_ok=True)
    return d


def db_path() -> Path:
    return data_dir() / DB_NAME


def backup_dir(base: Path, override: str = "") -> Path:
    d = Path(override) if override else base / "backups"
    d.mkdir(parents=True, exist_ok=True)
    return d


def restrict_permissions(path: Path) -> None:
    """本人だけが読めるようにする（Windows ではユーザーフォルダの権限に任せる）。"""
    if os.name == "posix":
        try:
            os.chmod(path, 0o600)
        except OSError:
            pass


# ---------------------------------------------------------------- 検査
def _ro_connect(path: Path) -> sqlite3.Connection:
    uri = Path(path).resolve().as_uri() + "?mode=ro"
    conn = sqlite3.connect(uri, uri=True)
    conn.row_factory = sqlite3.Row
    return conn


def backup_marker(path: Path) -> dict | None:
    """バックアップの印（なければ None）。ファイルは書き換えない。"""
    path = Path(path)
    if not path.is_file() or path.stat().st_size == 0:
        return None
    try:
        conn = _ro_connect(path)
        try:
            row = conn.execute("SELECT value FROM meta WHERE key = ?", (BACKUP_KEY,)).fetchone()
        finally:
            conn.close()
    except sqlite3.Error:
        return None
    if not row:
        return None
    try:
        info = json.loads(row[0])
    except ValueError:
        info = {}
    return info if isinstance(info, dict) else {}


def inspect_db(path: Path) -> dict:
    """このアプリの DB として正常か検査し、中身の概要を返す。異常なら BackupError。ファイルは書き換えない。"""
    from .db import SCHEMA_VERSION

    path = Path(path)
    if not path.is_file():
        raise BackupError(f"ファイルが見つかりません: {path}")
    with open(path, "rb") as f:
        if f.read(16) != SQLITE_HEADER:
            raise BackupError(f"SQLite のファイルではありません（壊れているか、別の種類のファイルです）: {path.name}")
    try:
        conn = _ro_connect(path)
        try:
            check = [r[0] for r in conn.execute("PRAGMA integrity_check")]
            if check != ["ok"]:
                raise BackupError(f"整合性の検査で異常が見つかりました: {path.name}（{'; '.join(check[:3])}）")
            tables = {r[0] for r in conn.execute("SELECT name FROM sqlite_master WHERE type = 'table'")}
            if not REQUIRED_TABLES <= tables:
                raise BackupError(f"このアプリのデータファイルではありません: {path.name}")
            meta = dict(conn.execute("SELECT key, value FROM meta").fetchall())
            try:
                version = int(meta.get("schema_version", "0"))
            except ValueError:
                version = 0
            if version > SCHEMA_VERSION:
                raise BackupError(f"新しい版のアプリで作られたファイルです（schema_version={version}）。アプリを更新してください")

            def count(table):
                return conn.execute(f"SELECT COUNT(*) FROM {table}").fetchone()[0] if table in tables else 0

            last = conn.execute("SELECT MAX(reviewed_at) FROM reviews").fetchone()[0]
            info = {"path": str(path), "size": path.stat().st_size, "schema_version": version,
                    "cards": count("cards"), "reviews": count("reviews"), "images": count("images"),
                    "memos": count("memos"), "last_review_at": last}
        finally:
            conn.close()
    except sqlite3.DatabaseError as e:
        raise BackupError(f"データファイルを読み取れませんでした: {path.name}（{e}）") from None
    info["backup"] = backup_marker(path)
    return info


# ---------------------------------------------------------------- 作成
def _final_name(dest_dir: Path, now: datetime, label: str) -> Path:
    stem = f"flashcards_{now:%Y%m%d_%H%M%S}_{label}"
    path = dest_dir / f"{stem}.db"
    n = 1
    while path.exists():
        n += 1
        path = dest_dir / f"{stem}_{n}.db"
    return path


def _copy_db(src: sqlite3.Connection, dst_path: Path, marker: dict | None) -> None:
    """src を dst_path に写す。marker があれば印を付け、None なら印を外す。"""
    dst = sqlite3.connect(str(dst_path))
    try:
        src.backup(dst)
        dst.execute("CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)")
        if marker is None:
            dst.execute("DELETE FROM meta WHERE key = ?", (BACKUP_KEY,))
        else:
            dst.execute("INSERT INTO meta(key, value) VALUES (?, ?)"
                        " ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                        (BACKUP_KEY, json.dumps(marker, ensure_ascii=False)))
        dst.commit()
    finally:
        dst.close()


def make_backup(conn: sqlite3.Connection, dest_dir: Path, label: str = "manual",
                now: datetime | None = None) -> Path:
    """SQLite のバックアップ機能で、使用中でも安全にコピーする（検査に通ったものだけを残す）。"""
    now = now or timeutil.now()
    dest_dir.mkdir(parents=True, exist_ok=True)
    path = _final_name(dest_dir, now, label)
    partial = path.with_name(path.name + ".partial")
    marker = {"app": APP_ID, "label": label, "created_at": now.isoformat(timespec="seconds")}
    try:
        _copy_db(conn, partial, marker)
        inspect_db(partial)
        os.replace(partial, path)
    except Exception as e:
        try:
            partial.unlink()
        except OSError:
            pass
        logger.error("バックアップに失敗しました（%s）: %s", label, e)
        if isinstance(e, BackupError):
            raise
        raise BackupError(f"バックアップに失敗しました: {e}") from e
    restrict_permissions(path)
    logger.info("バックアップを作りました: %s", path)
    return path


def auto_backup(conn: sqlite3.Connection, dest_dir: Path, now: datetime | None = None,
                keep: int = AUTO_BACKUP_KEEP) -> Path | None:
    """起動時の自動バックアップ（1日1回）。古い自動バックアップは keep 個だけ残す。

    （以前からの関数。サーバーは scheduled_backup を使い、こちらは互換のために残している）
    """
    now = now or timeutil.now()
    dest_dir.mkdir(parents=True, exist_ok=True)
    if list(dest_dir.glob(f"flashcards_{now:%Y%m%d}_*_auto*.db")):
        return None
    if conn.execute("SELECT COUNT(*) FROM cards").fetchone()[0] == 0:
        return None
    path = make_backup(conn, dest_dir, "auto", now)
    autos = sorted(dest_dir.glob("flashcards_*_auto*.db"))
    for old in autos[:-keep]:
        try:
            old.unlink()
        except OSError:
            pass
    return path


# ---------------------------------------------------------------- 一覧・世代管理
def parse_name(path: Path) -> tuple[datetime, str] | None:
    m = NAME_RE.match(Path(path).name)
    if not m:
        return None
    try:
        at = datetime.strptime(m.group(1) + m.group(2), "%Y%m%d%H%M%S")
    except ValueError:
        return None
    return at, m.group(3)


def list_backups(dest_dir: Path) -> list[dict]:
    """バックアップの一覧（新しい順）。"""
    out = []
    if not Path(dest_dir).is_dir():
        return out
    for p in Path(dest_dir).glob("flashcards_*.db"):
        parsed = parse_name(p)
        if parsed:
            out.append({"path": p, "name": p.name, "at": parsed[0], "label": parsed[1], "size": p.stat().st_size})
    out.sort(key=lambda b: (b["at"], b["name"]), reverse=True)
    return out


def retained(autos: list[dict], policy) -> set[str]:
    """自動バックアップのうち残すもの（日・週・月ごとの最新を、それぞれ指定の数だけ）。"""
    keep: set[str] = set()
    ordered = sorted(autos, key=lambda b: (b["at"], b["name"]), reverse=True)
    for key_fn, n in ((lambda d: d.date(), policy.keep_daily),
                      (lambda d: tuple(d.isocalendar())[:2], policy.keep_weekly),
                      (lambda d: (d.year, d.month), policy.keep_monthly)):
        seen: list = []
        for b in ordered:
            k = key_fn(b["at"])
            if k in seen:
                continue
            if len(seen) >= n:
                break
            seen.append(k)
            keep.add(b["name"])
    return keep


def prune(dest_dir: Path, policy) -> list[Path]:
    """世代管理で不要になった自動バックアップを消す（自動以外は消さない）。"""
    autos = [b for b in list_backups(dest_dir) if b["label"] == "auto"]
    keep = retained(autos, policy)
    deleted = []
    for b in autos:
        if b["name"] not in keep:
            try:
                b["path"].unlink()
                deleted.append(b["path"])
            except OSError as e:
                logger.warning("古いバックアップを消せませんでした: %s（%s）", b["path"], e)
    if deleted:
        logger.info("古い自動バックアップを %d 個削除しました", len(deleted))
    return deleted


def backup_due(dest_dir: Path, policy, now: datetime) -> bool:
    autos = [b for b in list_backups(dest_dir) if b["label"] == "auto"]
    if not autos:
        return True
    latest = autos[0]["at"]
    if now - latest >= timedelta(hours=policy.interval_hours):
        return True
    return policy.interval_hours <= 24 and latest.date() != now.date()   # 1日1回（従来どおり）も守る


def scheduled_backup(conn: sqlite3.Connection, dest_dir: Path, policy, now: datetime | None = None) -> dict:
    """起動時・定期の自動バックアップ。必要なときだけ作り、世代管理をする。"""
    now = now or timeutil.now()
    dest_dir.mkdir(parents=True, exist_ok=True)
    if conn.execute("SELECT COUNT(*) FROM cards").fetchone()[0] == 0:
        return {"created": None, "deleted": [], "reason": "empty"}
    if not backup_due(dest_dir, policy, now):
        return {"created": None, "deleted": [], "reason": "not_due"}
    path = make_backup(conn, dest_dir, "auto", now)
    return {"created": path, "deleted": prune(dest_dir, policy), "reason": "created"}


# ---------------------------------------------------------------- 復元
def _recover_journal(db_file: Path) -> None:
    """前回の異常終了で残った書き込み途中の記録（-journal）を SQLite 自身に片付けさせる。"""
    if not any(Path(str(db_file) + s).exists() for s in ("-journal", "-wal")):
        return
    conn = sqlite3.connect(str(db_file))
    try:
        conn.execute("SELECT COUNT(*) FROM sqlite_master").fetchone()
    finally:
        conn.close()
    left = [s for s in ("-journal", "-wal") if Path(str(db_file) + s).exists()]
    if left:
        raise BackupError(f"データファイルが使用中の可能性があります（{db_file.name}{left[0]} があります）。"
                          "アプリをすべて終了してから、もう一度実行してください")


def _unmarked_copy(src_file: Path, dst_file: Path) -> None:
    src = _ro_connect(src_file)
    try:
        _copy_db(src, dst_file, None)
    finally:
        src.close()


def restore_backup(db_file: Path, source: Path, dest_dir: Path, confirm=None,
                   now: datetime | None = None) -> dict:
    """バックアップ（または別の flashcards.db）から復元する。

    confirm(source_info, current_info) が False を返したら何もしない。
    サーバーが動いていないことの確認は呼び出し側（server.py）で行う。
    """
    db_file, source = Path(db_file), Path(source)
    now = now or timeutil.now()
    if db_file.exists() and source.resolve() == db_file.resolve():
        raise BackupError("復元元が現在のデータファイルと同じです")
    src_info = inspect_db(source)                       # 復元元が正常か
    current = None
    if db_file.exists():
        _recover_journal(db_file)
        try:
            current = inspect_db(db_file)
        except BackupError as e:
            current = {"error": str(e)}
    if confirm is not None and not confirm(src_info, current):
        logger.info("復元を取りやめました: %s", source)
        return {"restored": False}

    pre = None                                          # 現在の DB を自動バックアップ
    if db_file.exists():
        try:
            conn = sqlite3.connect(str(db_file))
            try:
                pre = make_backup(conn, dest_dir, "before-restore", now)
            finally:
                conn.close()
        except (BackupError, sqlite3.Error) as e:   # 現在の DB が壊れていても、ファイルそのものは残す
            pre = _final_name(dest_dir, now, "before-restore-raw")
            shutil.copy2(db_file, pre)
            logger.warning("現在の DB を検査付きでバックアップできなかったため、そのままコピーしました: %s（%s）", pre, e)

    tmp = db_file.with_name(db_file.name + ".restoring")
    try:
        if tmp.exists():
            tmp.unlink()
        _unmarked_copy(source, tmp)                     # 印を外した複製
        inspect_db(tmp)
        if backup_marker(tmp) is not None:
            raise BackupError("復元用の複製からバックアップの印を外せませんでした")
        os.replace(tmp, db_file)                        # 置き換え（ここまで元の DB はそのまま）
    except Exception as e:
        try:
            tmp.unlink()
        except OSError:
            pass
        logger.error("復元に失敗しました（元のデータファイルは変更していません）: %s", e)
        if isinstance(e, BackupError):
            raise BackupError(f"{e}（元のデータファイルは変更していません）") from None
        raise BackupError(f"復元に失敗しました（元のデータファイルは変更していません）: {e}") from e

    try:                                                # 置き換え後の検査
        after = inspect_db(db_file)
        if after["cards"] != src_info["cards"] or after["reviews"] != src_info["reviews"]:
            raise BackupError("復元後の件数が復元元と一致しません")
    except BackupError as e:
        if pre is not None:
            back = db_file.with_name(db_file.name + ".rollback")
            if parse_name(pre) and parse_name(pre)[1] == "before-restore":
                _unmarked_copy(pre, back)
            else:
                shutil.copy2(pre, back)
            os.replace(back, db_file)
        logger.error("復元後の検査で異常が見つかったため、元に戻しました: %s", e)
        raise BackupError(f"復元後の検査で異常が見つかったため、元のデータに戻しました: {e}") from None
    restrict_permissions(db_file)
    logger.info("復元しました: %s → %s（カード %d 枚・評価 %d 件、復元前のバックアップ: %s）",
                source, db_file, after["cards"], after["reviews"], pre)
    return {"restored": True, "source": str(source), "before_restore": str(pre) if pre else None,
            "cards": after["cards"], "reviews": after["reviews"]}
