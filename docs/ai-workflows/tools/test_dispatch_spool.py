"""dispatch.py の spool_task が、Windows の cmd.exe が特別に読む文字を含む本文をファイルで渡すかの単体テスト。
実行: python -m unittest docs/ai-workflows/tools/test_dispatch_spool.py
なぜ要るか: 2026-12-02 会社PC で、本文の "gh-<owner>-<repo>.md" が cmd.exe（shell=True）で入力リダイレクトに化け、
agy が1秒で落ちた。Issue 本文をそのまま Antigravity に渡す job-runner --issues では、こうした文字は普通に出てくる。"""
import importlib.util, os, unittest

spec = importlib.util.spec_from_file_location("dispatch", os.path.join(os.path.dirname(__file__), "dispatch.py"))
dispatch = importlib.util.module_from_spec(spec)
spec.loader.exec_module(dispatch)


class Spool(unittest.TestCase):
    def test_plain_short_task_goes_as_is(self):
        self.assertEqual(dispatch.spool_task("fix the test", "agy", nt=True), "fix the test")

    def test_cmd_special_characters_go_through_a_file_on_windows(self):
        for t in ('name "gh-<owner>.md"', "a | b", "a & b", "100%", "x^y", "wow!"):
            out = dispatch.spool_task(t, "agy", nt=True)
            self.assertTrue(out.startswith("Read the file "), t)
            path = out.split("Read the file ", 1)[1].split(" (UTF-8)", 1)[0]
            self.assertEqual(open(path, encoding="utf-8").read(), t)
            os.remove(path)

    def test_other_os_keeps_short_tasks_inline(self):
        self.assertEqual(dispatch.spool_task('a "b" <c>', "agy", nt=False), 'a "b" <c>')


if __name__ == "__main__":
    unittest.main()
