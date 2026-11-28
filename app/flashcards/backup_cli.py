"""バックアップの確認・作成・復元のコマンド（server.py の --list-backups / --verify-backup / --backup-now / --restore）。

入出力は引数で差し替えられる（テストでは input / print の代わりを渡す）。
"""
from __future__ import annotations

import sqlite3
from pathlib import Path

from . import storage

CONFIRM_WORD = "yes"


def _fmt_size(n: int) -> str:
    return f"{n / 1024 / 1024:.1f}MB" if n >= 1024 * 1024 else f"{max(1, n // 1024)}KB"


def _summary(info: dict) -> str:
    return (f"カード {info['cards']}枚・評価 {info['reviews']}件・画像 {info['images']}枚・メモ {info['memos']}件"
            f"（最後の評価: {info.get('last_review_at') or 'なし'}）")


def list_backups(bdir: Path, out=print, limit: int = 30) -> list[dict]:
    items = storage.list_backups(bdir)
    out(f"バックアップの保存先: {bdir}")
    if not items:
        out("  バックアップはまだありません")
    for i, b in enumerate(items[:limit], start=1):
        out(f"  {i:>2}. {b['name']}  ({_fmt_size(b['size'])})")
    if len(items) > limit:
        out(f"  …ほか {len(items) - limit} 個")
    return items[:limit]


def verify(path: Path, out=print) -> int:
    try:
        info = storage.inspect_db(Path(path))
    except storage.BackupError as e:
        out(f"異常があります: {e}")
        return 1
    out(f"正常です: {path}")
    out("  " + _summary(info))
    if info.get("backup"):
        out(f"  バックアップの種類: {info['backup'].get('label')}（作成 {info['backup'].get('created_at')}）")
    return 0


def backup_now(db_file: Path, bdir: Path, out=print) -> int:
    if not db_file.exists():
        out(f"データファイルがありません: {db_file}")
        return 1
    conn = sqlite3.connect(str(db_file))
    try:
        path = storage.make_backup(conn, bdir, "manual")
    except storage.BackupError as e:
        out(str(e))
        return 1
    finally:
        conn.close()
    out(f"バックアップを作りました: {path}")
    return 0


def restore(db_file: Path, bdir: Path, source: str, ask=input, out=print) -> int:
    """復元。source が空なら一覧から番号で選ぶ。最後に yes と入力しないと実行しない。"""
    if not source:
        items = list_backups(bdir, out)
        if not items:
            return 1
        ans = ask("復元するバックアップの番号を入力してください（やめるときは Enter）: ").strip()
        if not ans:
            out("復元を取りやめました")
            return 1
        if not ans.isdigit() or not 1 <= int(ans) <= len(items):
            out("番号が正しくありません。復元を取りやめました")
            return 1
        src = items[int(ans) - 1]["path"]
    else:
        src = Path(source)

    def confirm(src_info, current):
        out("")
        out("■ 復元元")
        out(f"  {src}")
        out("  " + _summary(src_info))
        out("■ 現在のデータ（復元すると、この内容は下のバックアップに移ります）")
        out(f"  {db_file}")
        if current is None:
            out("  （まだありません）")
        elif "error" in current:
            out(f"  {current['error']}")
        else:
            out("  " + _summary(current))
        out("")
        out("現在のデータは復元の前に自動でバックアップします（before-restore）。")
        return ask(f"復元する場合は {CONFIRM_WORD} と入力してください: ").strip().lower() == CONFIRM_WORD

    try:
        result = storage.restore_backup(db_file, src, bdir, confirm=confirm)
    except storage.BackupError as e:
        out(f"復元できませんでした: {e}")
        return 1
    if not result.get("restored"):
        out("復元を取りやめました（データは変更していません）")
        return 1
    out("復元しました。")
    out(f"  カード {result['cards']}枚・評価 {result['reviews']}件")
    if result.get("before_restore"):
        out(f"  復元前のデータ: {result['before_restore']}")
    out("アプリを起動し直してください。")
    return 0
