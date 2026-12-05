"""heavy_slot.py の回帰テスト: 枠の数を超えたら待つ・持ち主が消えた枠は取り戻す・低い優先度で走る・CLI は終了コードを返す。"""
import json, os, subprocess, sys, tempfile, threading, time, unittest

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import heavy_slot as hs


class HeavySlotTest(unittest.TestCase):
    def setUp(self):
        self.d = tempfile.mkdtemp(prefix="heavy-slot-test-")
        os.environ["HEAVY_SLOT_DIR"] = self.d

    def tearDown(self):
        os.environ.pop("HEAVY_SLOT_DIR", None)
        os.environ.pop("HEAVY_SLOTS", None)

    def test_slots_are_limited_and_released(self):
        a = hs.try_acquire(2, "a")
        b = hs.try_acquire(2, "b")
        self.assertIsNotNone(a)
        self.assertIsNotNone(b)
        self.assertIsNone(hs.try_acquire(2, "c"))  # 3つ目は待つ
        hs.release(a)
        self.assertIsNotNone(hs.try_acquire(2, "c"))

    def test_dead_holder_and_old_slot_are_reclaimed(self):
        p = os.path.join(self.d, "slot-0.json")
        with open(p, "w") as f:
            json.dump({"pid": 999999999, "name": "crashed", "t": time.time()}, f)
        self.assertEqual(hs.try_acquire(1, "next"), p)  # 持ち主が消えた枠は取り戻す
        hs.release(p)
        with open(p, "w") as f:
            json.dump({"pid": os.getpid(), "name": "old", "t": time.time() - hs.STALE_SECONDS - 1}, f)
        self.assertEqual(hs.try_acquire(1, "next"), p)  # 古すぎる枠も取り戻す
        hs.release(p)
        with open(p, "w") as f:
            f.write("broken")
        self.assertEqual(hs.try_acquire(1, "next"), p)  # 壊れた枠も

    def test_live_holder_is_not_taken(self):
        p = os.path.join(self.d, "slot-0.json")
        with open(p, "w") as f:
            json.dump({"pid": os.getpid(), "name": "me", "t": time.time()}, f)
        self.assertIsNone(hs.try_acquire(1, "other"))

    def test_slot_waits_then_runs(self):
        held = hs.try_acquire(1, "first")
        got = []

        def later():
            with open(os.devnull, "w") as quiet, hs.slot("second", n=1, wait_timeout=10, poll=0.05, log=quiet) as p:
                got.append(p)

        t = threading.Thread(target=later)
        t.start()
        time.sleep(0.3)
        self.assertEqual(got, [])  # 空くまで待っている
        hs.release(held)
        t.join(5)
        self.assertEqual(len(got), 1)
        self.assertIsNotNone(got[0])
        self.assertEqual(os.listdir(self.d), [])  # 終わったら返す

    def test_wait_timeout_runs_anyway_and_zero_slots_never_wait(self):
        hs.try_acquire(1, "stuck")
        with open(os.devnull, "w") as quiet, hs.slot("x", n=1, wait_timeout=0.2, poll=0.05, log=quiet) as p:
            self.assertIsNone(p)  # 待ちすぎたら枠なしで走る（止めない）
        with hs.slot("y", n=0) as p:
            self.assertIsNone(p)

    def test_orphaned_job_keeps_its_slot(self):
        # 包み（持ち主）が落ちても、起動した重い処理が生きている間は枠を空けない（Windows 実測 2026-12-05）
        p = os.path.join(self.d, "slot-0.json")
        child = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(30)"])
        try:
            with open(p, "w") as f:
                json.dump({"pid": 999999999, "child": child.pid, "name": "orphan", "t": time.time()}, f)
            self.assertIsNone(hs.try_acquire(1, "next"))
        finally:
            child.kill()
            child.wait()
        self.assertEqual(hs.try_acquire(1, "next"), p)  # 処理が終われば空く

    def test_run_records_child_and_raises_on_timeout(self):
        r = hs.run([sys.executable, "-c", "import sys; sys.exit(4)"], "t", n=1)
        self.assertEqual(r.returncode, 4)
        self.assertEqual(os.listdir(self.d), [])
        with self.assertRaises(subprocess.TimeoutExpired):
            hs.run([sys.executable, "-c", "import time; time.sleep(30)"], "t", n=1, timeout=0.5)
        self.assertEqual(os.listdir(self.d), [])

    def test_default_slots_env(self):
        os.environ["HEAVY_SLOTS"] = "0"
        self.assertEqual(hs.default_slots(), 0)
        os.environ["HEAVY_SLOTS"] = "x"
        self.assertGreaterEqual(hs.default_slots(), 2)

    @unittest.skipIf(os.name == "nt", "nice is POSIX")
    def test_child_runs_at_lower_priority_and_cli_returns_code(self):
        code = "import os,sys; sys.stdout.write(str(os.nice(0))); sys.exit(3)"
        r = subprocess.run([sys.executable, os.path.join(HERE, "heavy_slot.py"), "--slots", "1", "--", sys.executable, "-c", code],
                           capture_output=True, text=True, env={**os.environ, "HEAVY_SLOT_DIR": self.d})
        self.assertEqual(r.returncode, 3)
        self.assertGreaterEqual(int(r.stdout), os.nice(0) + 10 if os.nice(0) + 10 <= 19 else 19)
        os.environ["HEAVY_PRIORITY"] = "normal"
        try:
            self.assertEqual(hs.low_priority_kwargs(), {})
        finally:
            os.environ.pop("HEAVY_PRIORITY", None)


if __name__ == "__main__":
    unittest.main()
