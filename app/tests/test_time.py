"""日本時間の扱い（OS の時刻帯に左右されないこと、既存の保存形式と同じこと）。"""
import os
import subprocess
import sys
import time
import unittest
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from unittest import mock

from tests import helpers  # noqa: F401
from flashcards import db, srs, timeutil

APP_DIR = Path(__file__).resolve().parents[1]


class JapanTimeTest(unittest.TestCase):
    def test_now_matches_utc_plus_9(self):
        expected = datetime.now(timezone.utc).replace(tzinfo=None) + timedelta(hours=9)
        self.assertLess(abs((timeutil.now() - expected).total_seconds()), 2)
        self.assertIsNone(timeutil.now().tzinfo)          # 保存形式は今までどおりタイムゾーン表記なし

    def test_independent_of_os_timezone(self):
        """OS の時刻帯を変えて別プロセスで実行しても、同じ日本時間・同じ学習日になる。"""
        code = ("import sys; sys.path.insert(0, '.'); from flashcards import timeutil, srs; "
                "n = timeutil.now(); print(n.strftime('%Y-%m-%dT%H:%M'), srs.study_date().isoformat())")
        outs = set()
        for tz in ("Asia/Tokyo", "UTC", "America/Los_Angeles"):
            env = {**os.environ, "TZ": tz}
            r = subprocess.run([sys.executable, "-c", code], cwd=APP_DIR, env=env,
                               capture_output=True, text=True, check=True)
            outs.add(r.stdout.strip())
        if len(outs) > 1:   # 分の境目をまたいだ場合だけ1回やり直す
            time.sleep(1)
            outs = set()
            for tz in ("Asia/Tokyo", "UTC", "America/Los_Angeles"):
                env = {**os.environ, "TZ": tz}
                r = subprocess.run([sys.executable, "-c", code], cwd=APP_DIR, env=env,
                                   capture_output=True, text=True, check=True)
                outs.add(r.stdout.strip())
        self.assertEqual(len(outs), 1, outs)

    def test_same_as_local_time_on_japanese_pc(self):
        """日本時間の PC では、これまでの datetime.now() と同じ値（既存データと互換）。"""
        code = ("import sys; sys.path.insert(0, '.'); from datetime import datetime; from flashcards import timeutil; "
                "print(abs((timeutil.now() - datetime.now()).total_seconds()) < 2)")
        r = subprocess.run([sys.executable, "-c", code], cwd=APP_DIR, env={**os.environ, "TZ": "Asia/Tokyo"},
                           capture_output=True, text=True, check=True)
        self.assertEqual(r.stdout.strip(), "True")

    def test_boundary_2am_in_jst(self):
        # 日本時間 1:59 は前日、2:00 は当日（UTC では 16:59 / 17:00）
        jst = timezone(timedelta(hours=9))
        for utc_h, utc_m, expected in ((16, 59, date(2026, 11, 20)), (17, 0, date(2026, 11, 21))):
            utc = datetime(2026, 11, 20, utc_h, utc_m, tzinfo=timezone.utc)
            local = utc.astimezone(jst).replace(tzinfo=None)
            self.assertEqual(srs.study_date(local), expected)

    def test_store_default_clock_is_jst(self):
        conn = db.connect(":memory:")
        self.assertIs(db.Store(conn).clock, timeutil.now)
        fake = datetime(2026, 11, 21, 1, 30)   # 日本時間 1:30 → 学習日は前日
        with mock.patch.object(timeutil, "now", return_value=fake):
            st = db.Store(conn)
            self.assertEqual(st.today(), date(2026, 11, 20))
            self.assertEqual(srs.study_date(), date(2026, 11, 20))
        conn.close()

    def test_fallback_without_tzdata(self):
        """zoneinfo のデータがない環境（tzdata のない Windows など）でも固定 UTC+9 で動く。"""
        from zoneinfo import ZoneInfoNotFoundError

        with mock.patch("zoneinfo.ZoneInfo", side_effect=ZoneInfoNotFoundError("none")):
            tz, src = timeutil._load_tz()
        self.assertEqual(src, "fixed")
        self.assertEqual(tz.utcoffset(None), timedelta(hours=9))
        # zoneinfo の Asia/Tokyo と固定 +9 は、現在以降の日時で一致する
        if timeutil.TZ_SOURCE == "zoneinfo":
            for d in (datetime(2026, 1, 1), datetime(2026, 7, 1), datetime(2040, 3, 31)):
                self.assertEqual(timeutil.JST.utcoffset(d), timedelta(hours=9))


if __name__ == "__main__":
    unittest.main()
