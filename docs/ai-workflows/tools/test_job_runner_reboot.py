"""再起動で切れた仕事を取り残さない（2026-12-29）。
会社PCが重くなり再起動したとき、running/ の印が残って次の回から約75分止まり、そのあと failed/ に移るだけで
Issue（web-health-check-app #439）は agy-queued のまま誰も取り直さなかった。
実行: python -m unittest docs/ai-workflows/tools/test_job_runner_reboot.py"""
import importlib.util, os, tempfile, unittest

HERE = os.path.dirname(os.path.abspath(__file__))
spec = importlib.util.spec_from_file_location("job_runner", os.path.join(HERE, "job-runner.py"))
jr = importlib.util.module_from_spec(spec)
spec.loader.exec_module(jr)

JOB = "cwd: C:\\gh\\app\nbrain: auto\nverify: npm test\nissue: kimito-link/app#7\n\n# 直す\n本文\n"


def dirs():
    d = tempfile.mkdtemp()
    out = [os.path.join(d, x) for x in ("running", "failed", "inbox")]
    for x in out:
        os.makedirs(x)
    return out


class MarkBoot(unittest.TestCase):
    def test_boot_is_written_and_meta_kept(self):
        meta, task = jr.parse_job(jr.mark_boot(JOB, 1000))
        self.assertEqual(meta["runner-boot"], "1000")
        self.assertEqual(meta["verify"], "npm test")
        self.assertEqual(task, "# 直す\n本文")

    def test_job_without_meta_gets_a_head(self):
        meta, task = jr.parse_job(jr.mark_boot("ただの依頼", 5))
        self.assertEqual((meta, task), ({"runner-boot": "5"}, "ただの依頼"))

    def test_same_boot_is_not_a_reboot(self):
        self.assertFalse(jr.started_before_reboot(jr.mark_boot(JOB, 1000), 1060))
        self.assertTrue(jr.started_before_reboot(jr.mark_boot(JOB, 1000), 9000))
        self.assertFalse(jr.started_before_reboot(JOB, 9000))  # 古い印（起動時刻なし）は今までどおり時間で見る
        self.assertFalse(jr.started_before_reboot(jr.mark_boot(JOB, 1000), None))


class ScanAfterReboot(unittest.TestCase):
    def test_job_cut_by_reboot_goes_back_to_inbox_once(self):
        running, failed, inbox = dirs()
        open(os.path.join(running, "j.md"), "w", encoding="utf-8").write(jr.mark_boot(JOB, 1000))
        self.assertEqual(jr.scan_running(running, failed, boot=9000, inbox=inbox), [])
        self.assertEqual(os.listdir(inbox), ["j.md"])
        meta, task = jr.parse_job(open(os.path.join(inbox, "j.md"), encoding="utf-8").read())
        self.assertNotIn("runner-boot", meta)
        self.assertEqual(meta["reboot-requeued"], "1")
        self.assertEqual(meta["issue"], "kimito-link/app#7")
        self.assertEqual(task, "# 直す\n本文")

    def test_second_reboot_moves_to_failed(self):
        running, failed, inbox = dirs()
        again = jr.mark_boot(jr.requeue_text(jr.mark_boot(JOB, 1000)), 5000)
        open(os.path.join(running, "j.md"), "w", encoding="utf-8").write(again)
        self.assertEqual(jr.scan_running(running, failed, boot=9000, inbox=inbox), [])
        self.assertEqual(os.listdir(inbox), [])
        self.assertIn("j.md", os.listdir(failed))

    def test_job_running_since_this_boot_stays(self):
        running, failed, inbox = dirs()
        open(os.path.join(running, "j.md"), "w", encoding="utf-8").write(jr.mark_boot(JOB, 1000))
        self.assertEqual(jr.scan_running(running, failed, boot=1030, inbox=inbox), ["j.md"])
        self.assertEqual(os.listdir(inbox), [])

    def test_main_marks_the_running_job_and_passes_boot(self):
        import inspect
        src = inspect.getsource(jr.main)
        self.assertIn("mark_boot(run_text, boot)", src)
        self.assertIn("scan_running(running, failed, boot=boot, inbox=inbox)", src)

    def test_boot_time_is_in_the_past(self):
        b = jr.boot_time()
        if b is not None:
            import time
            self.assertLess(b, time.time())


if __name__ == "__main__":
    unittest.main()
