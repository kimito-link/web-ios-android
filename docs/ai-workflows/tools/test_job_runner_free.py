"""2026-12-15: job-runner sends unnamed jobs to free/auto, keeps the free ranking fresh, and marks its checkout."""
import datetime, importlib.util, json, os, tempfile, unittest

HERE = os.path.dirname(os.path.abspath(__file__))
spec = importlib.util.spec_from_file_location("job_runner", os.path.join(HERE, "job-runner.py"))
jr = importlib.util.module_from_spec(spec)
spec.loader.exec_module(jr)
UTC = datetime.timezone.utc


class DefaultBrain(unittest.TestCase):
    def test_never_grok_by_default(self):
        # PC 12/01-12/15: 72 runs on a Grok balance that answered 402
        self.assertEqual(jr.default_job_brain({}), "free")
        self.assertEqual(jr.default_job_brain({"verify": "npm test"}), "auto")
        self.assertEqual(jr.parse_job("verify: npm test\n\nfix it")[0].get("brain") or jr.default_job_brain({"verify": "x"}), "auto")

    def test_keyless_pc_can_take_auto(self):
        self.assertTrue(jr.runnable_here("auto", {"free"}))
        self.assertFalse(jr.runnable_here("auto", {"neon"}))
        self.assertTrue(jr.runnable_here("auto", set()))


class FreeRanking(unittest.TestCase):
    def setUp(self):
        self.d = tempfile.mkdtemp()
        self.path = os.path.join(self.d, "free-models.json")
        self.now = datetime.datetime(2026, 12, 15, 0, 0, tzinfo=UTC)

    def write(self, hours_ago):
        at = (self.now - datetime.timedelta(hours=hours_ago)).isoformat()
        with open(self.path, "w", encoding="utf-8") as fh:
            json.dump({"at": at, "models": []}, fh)

    def test_missing_or_old_needs_refresh(self):
        self.assertTrue(jr.free_rank_needs_refresh(self.path, now=self.now))
        self.write(30)
        self.assertTrue(jr.free_rank_needs_refresh(self.path, now=self.now))

    def test_fresh_does_not(self):
        self.write(2)
        self.assertFalse(jr.free_rank_needs_refresh(self.path, now=self.now))

    def test_running_probe_is_not_started_twice(self):
        calls = []
        with open(self.path + ".lock", "w") as fh:
            fh.write("x")
        self.assertFalse(jr.free_rank_needs_refresh(self.path))  # lock just written = a probe is running
        os.remove(self.path + ".lock")
        self.assertTrue(jr.start_free_probe(self.path, popen=lambda *a, **k: calls.append(a)))
        self.assertEqual(len(calls), 1)
        self.assertFalse(jr.start_free_probe(self.path, popen=lambda *a, **k: calls.append(a)))
        self.assertEqual(len(calls), 1)


class KeepMarker(unittest.TestCase):
    def test_marks_the_repo_top(self):
        top = tempfile.mkdtemp()
        here = os.path.join(top, "docs", "ai-workflows", "tools")
        os.makedirs(here)
        self.assertTrue(jr.mark_checkout_kept(here))
        self.assertTrue(os.path.exists(os.path.join(top, jr.KEEP_MARKER)))

    def test_janitor_honours_the_marker(self):
        ps = open(os.path.join(HERE, "..", "..", "..", "templates", "pc-janitor", "disk-janitor.ps1"), encoding="utf-8").read()
        self.assertIn("'%s'" % jr.KEEP_MARKER, ps)


class SpentProbe(unittest.TestCase):
    """2026-12-16: an idle runner starts dispatch --probe-spent when a spent brain is due for a try."""
    def setUp(self):
        self.d = tempfile.mkdtemp()
        self.lock = os.path.join(self.d, "spent-probe.lock")
        self.started = []

    def popen(self, cmd, **kw):
        self.started.append(cmd)

    def test_due_starts_once(self):
        self.assertEqual(jr.start_spent_probe(popen=self.popen, due=["grok"], lock=self.lock), ["grok"])
        self.assertEqual(self.started[0][-1], "--probe-spent")
        self.assertEqual(jr.start_spent_probe(popen=self.popen, due=["grok"], lock=self.lock), [])  # lock held
        self.assertEqual(len(self.started), 1)

    def test_nothing_due_starts_nothing(self):
        self.assertEqual(jr.start_spent_probe(popen=self.popen, due=[], lock=self.lock), [])
        self.assertEqual(self.started, [])


if __name__ == "__main__":
    unittest.main()
