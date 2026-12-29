"""win_subprocess: text=True の子の出力を、日本語の Windows でも落ちずに読む (2026-12-29 job-runner が毎回落ちた)。"""
import os
import sys
import unittest
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import win_subprocess  # noqa: E402


class TextKwargs(unittest.TestCase):
    def kwargs_of(self, *args, **kw):
        with mock.patch("subprocess.run") as run:
            win_subprocess.run(*args, **kw)
        return run.call_args.kwargs

    def test_git_text_is_utf8(self):
        kw = self.kwargs_of(["git", "rev-parse", "--show-toplevel"], capture_output=True, text=True)
        self.assertEqual(kw.get("encoding"), "utf-8")
        self.assertEqual(kw.get("errors"), "replace")

    def test_git_exe_path_is_utf8(self):
        kw = self.kwargs_of([r"C:\Program Files\Git\cmd\git.exe", "status"], text=True)
        self.assertEqual(kw.get("encoding"), "utf-8")

    def test_other_program_never_raises(self):
        kw = self.kwargs_of(["schtasks", "/Query"], text=True)
        self.assertNotIn("encoding", kw)
        self.assertEqual(kw.get("errors"), "replace")

    def test_explicit_encoding_is_kept(self):
        kw = self.kwargs_of(["git", "log"], text=True, encoding="cp932")
        self.assertEqual(kw.get("encoding"), "cp932")

    def test_bytes_mode_untouched(self):
        kw = self.kwargs_of(["git", "archive"], capture_output=True)
        self.assertNotIn("encoding", kw)
        self.assertNotIn("errors", kw)

    def test_utf8_path_decodes_with_the_kwargs_given(self):
        # 2026-12-29 の実物: git rev-parse --show-toplevel の「デスクトップ」(UTF-8) を cp932 で読んで落ちた
        raw = "C:/Users/x/デスクトップ/repo\n".encode("utf-8")
        with self.assertRaises(UnicodeDecodeError):
            raw.decode("cp932")
        kw = self.kwargs_of(["git", "rev-parse", "--show-toplevel"], capture_output=True, text=True)
        self.assertIn("デスクトップ", raw.decode(kw["encoding"], kw["errors"]))

if __name__ == "__main__":
    unittest.main()
