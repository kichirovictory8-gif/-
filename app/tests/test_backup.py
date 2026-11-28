"""バックアップ・世代管理・復元。すべて一時フォルダの DB で行う（実際のデータには触れない）。"""
import io
import os
import sqlite3
import tempfile
import threading
import time
import unittest
from contextlib import redirect_stdout
from datetime import datetime, timedelta
from http.server import ThreadingHTTPServer
from pathlib import Path
from unittest import mock

from tests import helpers
import server
from flashcards import applog, backup_cli, config, db, storage


def _cards(conn, n=3):
    st = db.Store(conn, helpers.Clock(datetime(2026, 11, 20, 10)))
    ids = [st.add_card("薬理", "", f"Q{i}", f"A{i}") for i in range(n)]
    st.record_review(ids[0], "good")
    return ids


def _count(path, table="cards"):
    c = sqlite3.connect(str(path))
    try:
        return c.execute(f"SELECT COUNT(*) FROM {table}").fetchone()[0]
    finally:
        c.close()


class BackupTestBase(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.dir = Path(self.tmp.name)
        self.db_file = self.dir / "flashcards.db"
        self.conn = db.connect(self.db_file)
        self.addCleanup(self.conn.close)
        self.bdir = storage.backup_dir(self.dir)


class MakeBackupTest(BackupTestBase):
    def test_backup_is_marked_and_verified(self):
        _cards(self.conn)
        p = storage.make_backup(self.conn, self.bdir, "manual", datetime(2026, 11, 20, 9))
        info = storage.inspect_db(p)
        self.assertEqual((info["cards"], info["reviews"]), (3, 1))
        self.assertEqual(info["backup"]["label"], "manual")
        self.assertIsNone(storage.backup_marker(self.db_file))      # 元の DB には印を付けない
        self.assertEqual(list(self.bdir.glob("*.partial")), [])

    def test_failed_backup_leaves_nothing(self):
        _cards(self.conn)
        with mock.patch.object(storage, "inspect_db", side_effect=storage.BackupError("broken")):
            with self.assertRaises(storage.BackupError):
                storage.make_backup(self.conn, self.bdir, "manual")
        self.assertEqual(list(self.bdir.iterdir()), [])

    def test_inspect_rejects_bad_files(self):
        bad = self.dir / "bad.db"
        for content in (b"", b"hello world, not a database at all" * 10):
            bad.write_bytes(content)
            with self.assertRaises(storage.BackupError):
                storage.inspect_db(bad)
        other = self.dir / "other.db"          # SQLite だが別アプリのもの
        c = sqlite3.connect(str(other))
        c.execute("CREATE TABLE x (a)")
        c.commit()
        c.close()
        with self.assertRaises(storage.BackupError):
            storage.inspect_db(other)
        with self.assertRaises(storage.BackupError):
            storage.inspect_db(self.dir / "missing.db")

    def test_inspect_rejects_corrupted_backup(self):
        _cards(self.conn, 200)
        p = storage.make_backup(self.conn, self.bdir, "manual")
        corrupt(p)
        with self.assertRaises(storage.BackupError):
            storage.inspect_db(p)

    def test_inspect_does_not_modify(self):
        _cards(self.conn)
        p = storage.make_backup(self.conn, self.bdir, "manual")
        before = p.read_bytes()
        storage.inspect_db(p)
        storage.backup_marker(p)
        self.assertEqual(p.read_bytes(), before)


def corrupt(path: Path):
    """ヘッダーは残したまま、中のページを壊す。"""
    data = bytearray(path.read_bytes())
    page = int.from_bytes(data[16:18], "big") or 65536
    for off in range(page, len(data), page):
        data[off:off + 64] = b"\xff" * 64
    path.write_bytes(bytes(data))


class ScheduleTest(BackupTestBase):
    def policy(self, **kw):
        return config.BackupPolicy(**kw)

    def test_skip_when_empty(self):
        r = storage.scheduled_backup(self.conn, self.bdir, self.policy(), datetime(2026, 11, 20, 9))
        self.assertEqual(r["reason"], "empty")

    def test_interval_while_running(self):
        _cards(self.conn)
        p = self.policy()
        t = datetime(2026, 11, 20, 9)
        self.assertEqual(storage.scheduled_backup(self.conn, self.bdir, p, t)["reason"], "created")
        self.assertEqual(storage.scheduled_backup(self.conn, self.bdir, p, t + timedelta(hours=5))["reason"], "not_due")
        # 起動し続けていても、24時間たてば作る
        self.assertEqual(storage.scheduled_backup(self.conn, self.bdir, p, t + timedelta(hours=24))["reason"], "created")
        # 日付が変わったら（従来どおり1日1回）作る
        self.assertEqual(storage.scheduled_backup(self.conn, self.bdir, p, t + timedelta(hours=39))["reason"], "created")
        self.assertEqual(len(storage.list_backups(self.bdir)), 3)

    def test_long_interval_setting(self):
        _cards(self.conn)
        p = self.policy(interval_hours=72)
        t = datetime(2026, 11, 20, 9)
        storage.scheduled_backup(self.conn, self.bdir, p, t)
        self.assertEqual(storage.scheduled_backup(self.conn, self.bdir, p, t + timedelta(days=2))["reason"], "not_due")
        self.assertEqual(storage.scheduled_backup(self.conn, self.bdir, p, t + timedelta(days=3))["reason"], "created")

    def test_generations(self):
        """日次14・週次8・月次12（既定）で、1年分の毎日のバックアップを間引く。手動は消さない。"""
        _cards(self.conn)
        p = self.policy()
        start = datetime(2025, 12, 1, 9)
        storage.make_backup(self.conn, self.bdir, "manual", start)
        storage.make_backup(self.conn, self.bdir, "before-import", start)
        for day in range(365):
            storage.scheduled_backup(self.conn, self.bdir, p, start + timedelta(days=day))
        autos = [b for b in storage.list_backups(self.bdir) if b["label"] == "auto"]
        days = sorted({b["at"].date() for b in autos}, reverse=True)
        last = (start + timedelta(days=364)).date()
        # 直近14日はすべて残る
        self.assertEqual(days[:14], [last - timedelta(days=i) for i in range(14)])
        weeks = {tuple(b["at"].isocalendar())[:2] for b in autos}
        months = {(b["at"].year, b["at"].month) for b in autos}
        self.assertGreaterEqual(len(weeks), 8)
        self.assertEqual(len(months), 12)
        self.assertLessEqual(len(autos), 14 + 8 + 12)
        labels = [b["label"] for b in storage.list_backups(self.bdir)]
        self.assertEqual((labels.count("manual"), labels.count("before-import")), (1, 1))

    def test_custom_counts(self):
        _cards(self.conn)
        p = self.policy(keep_daily=3, keep_weekly=0, keep_monthly=0)
        for day in range(10):
            storage.scheduled_backup(self.conn, self.bdir, p, datetime(2026, 11, 1, 9) + timedelta(days=day))
        self.assertEqual(len(storage.list_backups(self.bdir)), 3)

    def test_failure_is_logged_and_server_keeps_running(self):
        app = server.App(self.dir / "app.db")
        self.addCleanup(app.conn.close)
        _cards(app.conn)
        with mock.patch.object(storage, "make_backup", side_effect=storage.BackupError("disk full")), \
                self.assertLogs("yakushi_flash", "ERROR") as logs, redirect_stdout(io.StringIO()):
            self.assertIsNone(app.scheduled_backup())
        self.assertIn("disk full", "\n".join(logs.output))

    def test_scheduler_thread(self):
        app = server.App(self.dir / "app.db")
        self.addCleanup(app.conn.close)
        _cards(app.conn)
        sch = server.BackupScheduler(app, check_seconds=0.05)
        with redirect_stdout(io.StringIO()):
            sch.start()
            deadline = time.time() + 5
            while time.time() < deadline and not storage.list_backups(app.backups):
                time.sleep(0.05)
            sch.stop()
            sch.join(2)
        self.assertEqual(len(storage.list_backups(app.backups)), 1)

    def test_configurable_dir(self):
        cfg = config.parse({"backup": {"dir": str(self.dir / "elsewhere")}})
        app = server.App(self.dir / "app.db", cfg=cfg)
        self.addCleanup(app.conn.close)
        self.assertEqual(app.backups, self.dir / "elsewhere")


class RestoreTest(BackupTestBase):
    def setUp(self):
        super().setUp()
        _cards(self.conn, 5)
        self.backup = storage.make_backup(self.conn, self.bdir, "manual", datetime(2026, 11, 20, 9))
        db.Store(self.conn).add_card("衛生", "", "後から追加", "x")     # 現在は6枚
        self.conn.close()
        self.original = self.db_file.read_bytes()

    def test_restore_ok(self):
        r = storage.restore_backup(self.db_file, self.backup, self.bdir, now=datetime(2026, 11, 21, 9))
        self.assertTrue(r["restored"])
        self.assertEqual(_count(self.db_file), 5)
        self.assertIsNone(storage.backup_marker(self.db_file))         # 通常の DB として使える
        pre = Path(r["before_restore"])
        self.assertEqual(_count(pre), 6)                                # 復元前のデータが残る
        self.assertEqual(storage.backup_marker(pre)["label"], "before-restore")
        self.assertEqual(storage.inspect_db(self.db_file)["cards"], 5)
        self.assertEqual(_count(self.backup), 5)                        # 復元元はそのまま
        conn = db.connect(self.db_file)                                 # 復元後もアプリで開ける
        self.assertEqual(db.Store(conn).list_cards()["total"], 5)
        conn.close()

    def test_corrupted_backup_refused(self):
        corrupt(self.backup)
        with self.assertRaises(storage.BackupError):
            storage.restore_backup(self.db_file, self.backup, self.bdir)
        self.assertEqual(self.db_file.read_bytes(), self.original)
        self.assertEqual([b for b in storage.list_backups(self.bdir) if b["label"] == "before-restore"], [])

    def test_not_a_backup_refused(self):
        junk = self.dir / "junk.db"
        junk.write_bytes(b"junk" * 100)
        with self.assertRaises(storage.BackupError):
            storage.restore_backup(self.db_file, junk, self.bdir)
        self.assertEqual(self.db_file.read_bytes(), self.original)

    def test_cancel(self):
        r = storage.restore_backup(self.db_file, self.backup, self.bdir, confirm=lambda s, c: False)
        self.assertFalse(r["restored"])
        self.assertEqual(self.db_file.read_bytes(), self.original)
        self.assertEqual(len(storage.list_backups(self.bdir)), 1)

    def test_failure_during_replace_keeps_original(self):
        with mock.patch.object(storage.os, "replace", side_effect=OSError("locked")):
            with self.assertRaises(storage.BackupError) as cm:
                storage.restore_backup(self.db_file, self.backup, self.bdir)
        self.assertIn("変更していません", str(cm.exception))
        self.assertEqual(self.db_file.read_bytes(), self.original)
        self.assertFalse((self.dir / "flashcards.db.restoring").exists())

    def test_failure_after_replace_rolls_back(self):
        real = storage.inspect_db
        calls = {"n": 0}

        def fake(path):
            info = real(path)
            if Path(path) == self.db_file:
                calls["n"] += 1
                if calls["n"] == 2:          # 1回目=復元前の現在の DB、2回目=置き換え後
                    info["cards"] = -1
            return info

        with mock.patch.object(storage, "inspect_db", side_effect=fake):
            with self.assertRaises(storage.BackupError) as cm:
                storage.restore_backup(self.db_file, self.backup, self.bdir)
        self.assertIn("元のデータに戻しました", str(cm.exception))
        self.assertEqual(_count(self.db_file), 6)
        self.assertIsNone(storage.backup_marker(self.db_file))

    def test_same_file_refused(self):
        with self.assertRaises(storage.BackupError):
            storage.restore_backup(self.db_file, self.db_file, self.bdir)

    def test_cli_select_and_confirm(self):
        out = []
        answers = iter(["1", "no"])
        rc = backup_cli.restore(self.db_file, self.bdir, "", ask=lambda _: next(answers), out=out.append)
        self.assertEqual(rc, 1)
        self.assertEqual(self.db_file.read_bytes(), self.original)
        answers = iter(["1", "yes"])
        rc = backup_cli.restore(self.db_file, self.bdir, "", ask=lambda _: next(answers), out=out.append)
        self.assertEqual(rc, 0)
        self.assertEqual(_count(self.db_file), 5)

    def test_cli_verify(self):
        out = []
        self.assertEqual(backup_cli.verify(self.backup, out.append), 0)
        corrupt(self.backup)
        self.assertEqual(backup_cli.verify(self.backup, out.append), 1)


class ServerGuardTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.dir = Path(self.tmp.name)
        patcher = mock.patch.dict(os.environ, {"YAKUSHI_FLASH_DIR": self.tmp.name})
        patcher.start()
        self.addCleanup(patcher.stop)
        self.addCleanup(applog.reset)     # main() が開いたログファイルを閉じる（Windows で一時フォルダを消せるように）

    def test_refuses_to_start_on_backup_file(self):
        conn = db.connect(self.dir / "src.db")
        _cards(conn)
        p = storage.make_backup(conn, self.dir, "manual")
        conn.close()
        os.replace(p, self.dir / "flashcards.db")        # 手作業で名前を変えて置いた場合
        before = (self.dir / "flashcards.db").read_bytes()
        with redirect_stdout(io.StringIO()) as out:
            rc = server.main(["--no-browser", "--port", "18999"])
        self.assertEqual(rc, 1)
        self.assertIn("restore", out.getvalue())
        self.assertEqual((self.dir / "flashcards.db").read_bytes(), before)   # 開いて書き換えたりしない

    def test_restore_refused_while_running(self):
        app = server.App(self.dir / "flashcards.db")
        httpd = ThreadingHTTPServer(("127.0.0.1", 0), server.Handler)
        server.Handler.app = app
        server.Handler.port = httpd.server_address[1]
        threading.Thread(target=httpd.serve_forever, daemon=True).start()
        try:
            with redirect_stdout(io.StringIO()) as out:
                rc = server.main(["--restore", "x.db", "--port", str(server.Handler.port)])
        finally:
            httpd.shutdown()
            httpd.server_close()
            app.conn.close()
        self.assertEqual(rc, 1)
        self.assertIn("起動中", out.getvalue())

    def test_config_validation(self):
        with self.assertRaises(ValueError):
            config.parse({"backup": {"keep_daily": 0}})
        with self.assertRaises(ValueError):
            config.parse({"backup": {"interval_hours": "x"}})
        with self.assertRaises(ValueError):
            config.parse({"cloud": {"trusted_proxies": ["not-an-ip"]}})
        (self.dir / "config.json").write_text("{bad json", encoding="utf-8")
        with redirect_stdout(io.StringIO()):
            self.assertEqual(server.main(["--list-backups"]), 1)


if __name__ == "__main__":
    unittest.main()
