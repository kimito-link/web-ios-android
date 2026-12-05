"""dispatch が頭脳の代わりに commit する仕組みの単体テスト（本物の git を一時フォルダで使う）。
実行: python -m unittest docs/ai-workflows/tools/test_dispatch_commit_on_behalf.py
なぜ要るか: Codex の Windows サンドボックスは作業フォルダにしか書かせず、worktree の index は本体の
.git/worktrees/<名前>/ にあるので `git commit` が index.lock で断られる（2026-12-05）。.git を開けるのではなく、
--verify が通った差分だけ dispatch が commit する。通らない・頭脳が自分で commit した・main の上、では commit しない。"""
import importlib.util, os, subprocess, sys, tempfile, unittest
from unittest import mock

spec = importlib.util.spec_from_file_location("dispatch", os.path.join(os.path.dirname(__file__), "dispatch.py"))
dispatch = importlib.util.module_from_spec(spec)
spec.loader.exec_module(dispatch)


def git(cwd, *args):
    return subprocess.run(["git", *args], cwd=cwd, capture_output=True, text=True, encoding="utf-8", check=True).stdout


class Repo(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.d = self.tmp.name
        git(self.d, "init", "-q", "-b", "main")
        git(self.d, "config", "user.name", "Test User")
        git(self.d, "config", "user.email", "test@example.invalid")
        self.hooks = tempfile.TemporaryDirectory()  # an empty hooks folder: the user's global hooks must not judge this
        git(self.d, "config", "core.hooksPath", self.hooks.name)
        open(os.path.join(self.d, "a.txt"), "w").write("a\n")
        open(os.path.join(self.d, ".gitignore"), "w").write("ignored.log\n")
        git(self.d, "add", "-A")
        git(self.d, "commit", "-q", "-m", "init")
        git(self.d, "checkout", "-q", "-b", "codex/work")
        self.base = git(self.d, "rev-parse", "HEAD").strip()

    def tearDown(self):
        self.tmp.cleanup()
        self.hooks.cleanup()

    def write(self, name, text="x\n"):
        p = os.path.join(self.d, name)
        os.makedirs(os.path.dirname(p), exist_ok=True)
        with open(p, "w", encoding="utf-8") as f:
            f.write(text)

    def head(self):
        return git(self.d, "rev-parse", "HEAD").strip()


class CommitOnBehalf(Repo):
    def test_commits_leftover_changes_with_brain_in_body(self):
        self.write("src/new.py")
        self.write("ignored.log")
        note = dispatch.commit_on_behalf(self.d, self.base, "codex", "Add the new module\nmore detail")
        self.assertIn("committed on behalf of codex", note)
        self.assertNotEqual(self.head(), self.base)
        msg = git(self.d, "log", "-1", "--format=%B")
        self.assertTrue(msg.startswith("Add the new module\n"))
        self.assertIn("担当AI: codex（commit は dispatch が代行）", msg)
        self.assertEqual(git(self.d, "log", "-1", "--format=%an").strip(), "Test User")
        files = git(self.d, "show", "--name-only", "--format=", "HEAD").split()
        self.assertEqual(files, ["src/new.py"])  # .gitignore honoured
        self.assertEqual(git(self.d, "status", "--porcelain").strip(), "")

    def test_secret_like_files_are_left_out(self):
        self.write("src/ok.py")
        self.write(".env", "TOKEN=1\n")
        self.write("certs/k.pem")
        self.write(".env.example", "TOKEN=\n")
        note = dispatch.commit_on_behalf(self.d, self.base, "codex", "t")
        files = sorted(git(self.d, "show", "--name-only", "--format=", "HEAD").split())
        self.assertEqual(files, [".env.example", "src/ok.py"])
        self.assertIn(".env", note)
        self.assertIn("certs/k.pem", git(self.d, "status", "--porcelain", "-uall"))

    def test_brain_already_committed_means_no_second_commit(self):
        self.write("b.txt")
        git(self.d, "add", "-A")
        git(self.d, "commit", "-q", "-m", "brain did it")
        self.write("c.txt")
        after = self.head()
        self.assertEqual(dispatch.commit_on_behalf(self.d, self.base, "codex", "t"), "")
        self.assertEqual(self.head(), after)

    def test_never_on_main(self):
        git(self.d, "checkout", "-q", "main")
        self.write("d.txt")
        note = dispatch.commit_on_behalf(self.d, self.base, "codex", "t")
        self.assertIn("NOT COMMITTED", note)
        self.assertEqual(self.head(), self.base)
        self.assertIn("d.txt", git(self.d, "status", "--porcelain"))

    def test_clean_tree_and_text_brains_do_nothing(self):
        self.assertEqual(dispatch.commit_on_behalf(self.d, self.base, "codex", "t"), "")
        self.write("e.txt")
        self.assertEqual(dispatch.commit_on_behalf(self.d, self.base, "gemini", "t"), "")
        self.assertEqual(self.head(), self.base)

    def test_secret_check_unavailable_commits_nothing(self):
        self.write("f.txt")
        with mock.patch.object(dispatch, "secret_like", return_value=None):
            note = dispatch.commit_on_behalf(self.d, self.base, "codex", "t")
        self.assertIn("NOT COMMITTED", note)
        self.assertEqual(self.head(), self.base)
        self.assertEqual(git(self.d, "diff", "--cached", "--name-only"), "")  # nothing left staged


class RunOne(Repo):
    """run_one end to end with a fake brain: writes a file, then prints the sandbox's index.lock refusal."""

    def run_brain(self, verify, lock=True, commit=False):
        script = os.path.join(self.d, "..", os.path.basename(self.d) + "-brain.py")
        lines = ["import subprocess", "open('work.py','w').write('x=1\\n')"]
        if commit:
            lines += ["subprocess.run(['git','add','-A']); subprocess.run(['git','commit','-q','-m','self'])"]
        if lock:
            lines += ["print(\"fatal: Unable to create '.git/worktrees/w/index.lock': Permission denied\")"]
        open(script, "w").write("\n".join(lines) + "\n")
        self.addCleanup(os.remove, script)
        runs = tempfile.TemporaryDirectory()
        self.addCleanup(runs.cleanup)
        with mock.patch.object(dispatch, "build", return_value=([sys.executable, script], dict(os.environ), "m")), \
                mock.patch.object(dispatch, "RUNS", runs.name), mock.patch.object(dispatch, "VERIFY_CMD", verify), \
                mock.patch.object(dispatch, "ALLOW_OUTWARD", True):
            ok, info, out, _ = dispatch.run_one("oc", "Write work.py", self.d, "", 60)
        return ok, out

    def test_verify_pass_after_lock_refusal_commits(self):
        ok, out = self.run_brain('python -c "import sys; sys.exit(0)"')
        self.assertTrue(ok, out[-1500:])
        self.assertNotEqual(self.head(), self.base)
        self.assertIn("担当AI: oc", git(self.d, "log", "-1", "--format=%B"))

    def test_verify_fail_keeps_diff_uncommitted(self):
        ok, out = self.run_brain('python -c "import sys; sys.exit(1)"')
        self.assertFalse(ok)
        self.assertEqual(self.head(), self.base)
        self.assertIn("work.py", git(self.d, "status", "--porcelain"))

    def test_no_verify_lock_refusal_stays_failed_and_uncommitted(self):
        ok, out = self.run_brain(None)
        self.assertFalse(ok)
        self.assertIn("no --verify", out)
        self.assertEqual(self.head(), self.base)

    def test_brain_committed_itself_no_double_commit(self):
        ok, out = self.run_brain('python -c "import sys; sys.exit(0)"', lock=False, commit=True)
        self.assertTrue(ok, out[-1500:])
        self.assertEqual(git(self.d, "rev-list", "--count", self.base + "..HEAD").strip(), "1")
        self.assertEqual(git(self.d, "log", "-1", "--format=%s").strip(), "self")

    def test_on_main_lock_refusal_is_not_committed(self):
        git(self.d, "checkout", "-q", "main")
        ok, out = self.run_brain('python -c "import sys; sys.exit(0)"')
        self.assertFalse(ok)
        self.assertEqual(self.head(), self.base)


if __name__ == "__main__":
    unittest.main()
