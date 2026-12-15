"""2026-12-16 #464: a PC limited to some brains (--brains free,muse) must not turn an Issue into agy-failed for everyone."""
import importlib.util, os, unittest

HERE = os.path.dirname(os.path.abspath(__file__))
spec = importlib.util.spec_from_file_location("job_runner", os.path.join(HERE, "job-runner.py"))
jr = importlib.util.module_from_spec(spec)
spec.loader.exec_module(jr)


class Handback(unittest.TestCase):
    def test_auto_runs_free_on_a_free_only_pc(self):
        self.assertEqual(jr.run_brain_here("auto", {"free", "muse"}), "free")
        self.assertEqual(jr.run_brain_here("auto", set()), "auto")
        self.assertEqual(jr.run_brain_here("muse", {"free", "muse"}), "muse")

    def test_tried_key_is_a_file_name(self):
        self.assertEqual(jr.tried_key("kimito-link/web-ios-android", 464), "kimito-link-web-ios-android-464")

    def test_dispatch_summary_keeps_only_dispatch_lines(self):
        out = "noise\n[dispatch] grok: skipped (not installed)\nmore\n[dispatch] ALL BRAINS FAILED - escalate\n"
        self.assertEqual(jr.dispatch_summary(out), "[dispatch] grok: skipped (not installed)\n[dispatch] ALL BRAINS FAILED - escalate")
        self.assertEqual(jr.dispatch_summary(""), "")


if __name__ == "__main__":
    unittest.main()
