"""2026-12-16: a leftover folder or a dead job's marker in running/ must not stop the runner for good.
line-bot's runner skipped every 10 minutes from 11/16 to 12/16 because running/ held a synced folder "_probe"."""
import importlib.util, os, tempfile, time, unittest

HERE = os.path.dirname(os.path.abspath(__file__))
spec = importlib.util.spec_from_file_location("job_runner", os.path.join(HERE, "job-runner.py"))
jr = importlib.util.module_from_spec(spec)
spec.loader.exec_module(jr)


class RunningState(unittest.TestCase):
    def test_folder_is_not_a_job(self):
        self.assertEqual(jr.running_state([("_probe", 0, "")], 10), ([], [], ["_probe"]))

    def test_fresh_marker_is_active(self):
        now = 100000
        self.assertEqual(jr.running_state([("a.md", now - 60, "brain: auto\n\nx")], now)[0], ["a.md"])

    def test_old_marker_is_stale_by_its_own_timeout(self):
        now = 100000
        short = ("s.md", now - 2000, "timeout: 600\n\nx")      # 600+120+900 = 1620 < 2000
        long_ = ("l.md", now - 2000, "timeout: 7200\n\nx")     # still within its time
        active, stale, _ = jr.running_state([short, long_], now)
        self.assertEqual((active, stale), (["l.md"], ["s.md"]))

    def test_bad_timeout_uses_default(self):
        now = 100000
        self.assertEqual(jr.running_state([("b.md", now - 10, "timeout: x\n\ny")], now)[0], ["b.md"])


class ScanRunning(unittest.TestCase):
    def test_moves_stale_and_ignores_folder(self):
        d = tempfile.mkdtemp()
        running, failed = os.path.join(d, "running"), os.path.join(d, "failed")
        os.makedirs(os.path.join(running, "_probe")); os.makedirs(failed)
        p = os.path.join(running, "old.md")
        open(p, "w", encoding="utf-8").write("brain: auto\n\nold job")
        t = time.time() - 6 * 3600
        os.utime(p, (t, t))
        self.assertEqual(jr.scan_running(running, failed), [])
        self.assertTrue(os.path.exists(os.path.join(failed, "old.md")))
        self.assertIn("stale running marker", open(os.path.join(failed, "old.result.md"), encoding="utf-8").read())
        self.assertTrue(os.path.isdir(os.path.join(running, "_probe")))  # never deleted


if __name__ == "__main__":
    unittest.main()
