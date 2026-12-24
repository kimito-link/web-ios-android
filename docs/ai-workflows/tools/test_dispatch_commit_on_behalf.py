"""dispatch が頭脳の代わりに commit する仕組みの単体テスト（本物の git を一時フォルダで使う）。
実行: python -m unittest docs/ai-workflows/tools/test_dispatch_commit_on_behalf.py
なぜ要るか: Codex の Windows サンドボックスは作業フォルダにしか書かせず、worktree の index は本体の
.git/worktrees/<名前>/ にあるので `git commit` が index.lock で断られる（2026-12-05）。.git を開けるのではなく、
--verify が通った差分だけ dispatch が commit する。通らない・頭脳が自分で commit した・main の上、では commit しない。"""
import importlib.util, os, subprocess, sys, tempfile, unittest
from unittest import mock
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import git_test_isolation  # noqa: E402  手元の git の署名設定などに左右されないように（#485）
git_test_isolation.isolate()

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


class NoSigningKeyOnThisPC(Repo):
    """署名する設定なのに鍵ファイルが無い PC（ノートPC・#454）: 手元の commit ではなく GitHub 側の commit に回す。"""

    def test_goes_through_the_github_api_and_keeps_secrets_out(self):
        self.write("src/new.py")
        self.write(".env", "TOKEN=1\n")
        calls = []

        def fake(cwd, branch, base, msg):
            _, staged, _ = dispatch._git(cwd, "diff", "--cached", "--name-only")
            calls.append((branch, base, msg, staged.split()))
            return "f" * 40, None
        with mock.patch.object(dispatch.gh_commit, "signing_key_missing", return_value=True), \
                mock.patch.object(dispatch.gh_commit, "commit_via_api", side_effect=fake):
            note = dispatch.commit_on_behalf(self.d, self.base, "free", "Add it")
        self.assertIn("via the GitHub API", note)
        self.assertEqual(len(calls), 1)
        branch, base, msg, staged = calls[0]
        self.assertEqual((branch, base), ("codex/work", self.base))
        self.assertIn("担当AI: free", msg)
        self.assertEqual(staged, ["src/new.py"])  # .env は index に入れない
        self.assertIn("left out as secret-like: .env", note)

    def test_api_failure_is_a_failure(self):
        self.write("src/new.py")
        with mock.patch.object(dispatch.gh_commit, "signing_key_missing", return_value=True), \
                mock.patch.object(dispatch.gh_commit, "commit_via_api", return_value=(None, "tree create failed")):
            note = dispatch.commit_on_behalf(self.d, self.base, "free", "Add it")
        self.assertIn("# FAILED: COMMIT ON BEHALF", note)
        self.assertEqual(self.head(), self.base)


class RunOne(Repo):
    """run_one end to end with a fake brain: writes a file, then prints the sandbox's index.lock refusal."""

    def run_brain(self, verify, lock=True, commit=False):
        runs = tempfile.TemporaryDirectory()
        self.addCleanup(runs.cleanup)
        script = os.path.join(runs.name, "brain.py")  # outside the repo, and gone with its own folder
        lines = ["import subprocess", "open('work.py','w').write('x=1\\n')"]
        if commit:
            lines += ["subprocess.run(['git','add','-A']); subprocess.run(['git','commit','-q','-m','self'])"]
        if lock:
            lines += ["print(\"fatal: Unable to create '.git/worktrees/w/index.lock': Permission denied\")"]
        open(script, "w").write("\n".join(lines) + "\n")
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



class CodexLimitWithWorkLeft(Repo):
    """2026-12-05 会社PC: Codex が仕事をほぼ終えたところで "Your workspace is out of credits" で止まり、
    --verify と同じ検査は通るのに「枠切れ＝失敗」で commit されず変更が残った。検査に合格すれば代行 commit する。"""

    def run_codex(self, verify, write=True):
        runs = tempfile.TemporaryDirectory()
        self.addCleanup(runs.cleanup)
        script = os.path.join(runs.name, "brain.py")
        lines = ["import json, sys"]
        if write:
            lines += ["open('work.py','w').write('x=1\\n')", "open('.gitignore','a').write('')"]
            lines += ["import os; os.makedirs('.npm-cache/_cacache', exist_ok=True); open('.npm-cache/_cacache/x','w').write('c')"]
        lines += ["print(json.dumps({'type':'turn.failed','error':{'message':'Your workspace is out of credits. Ask your workspace owner to refill in order to continue.'}}))",
                  "sys.exit(1)"]
        open(script, "w").write("\n".join(lines) + "\n")
        with open(os.path.join(self.d, ".gitignore"), "a") as f:
            f.write(".npm-cache/\n")
        git(self.d, "commit", "-qam", "ignore npm cache")
        self.base = self.head()
        quota = os.path.join(runs.name, "codex-quota.json")
        with mock.patch.object(dispatch, "build", return_value=([sys.executable, script], dict(os.environ), "m")), \
                mock.patch.object(dispatch, "RUNS", runs.name), mock.patch.object(dispatch, "VERIFY_CMD", verify), \
                mock.patch.object(dispatch, "ALLOW_OUTWARD", True), mock.patch.object(dispatch, "CODEX_NAMED", True), \
                mock.patch.object(dispatch, "CODEX_QUOTA_FILE", quota), \
                mock.patch.object(dispatch, "CODEX_RUN_USE_FILE", os.path.join(runs.name, "use.jsonl")), \
                mock.patch.object(dispatch, "codex_usage", return_value=None), \
                mock.patch.object(dispatch, "codex_open_acl_inheritance", return_value=None):
            ok, info, out, _ = dispatch.run_one("codex", "Write work.py", self.d, "", 60)
            limited = dispatch.quota_wait(quota) > 0
        return ok, out, limited

    def test_verify_pass_commits_and_still_keeps_codex_off(self):
        ok, out, limited = self.run_codex('python -c "import sys; sys.exit(0)"')
        self.assertTrue(ok, out[-1500:])
        self.assertIn("枠切れで終わったが検査に合格したので commit を代行", out)
        self.assertTrue(limited)  # 止めの記録は従来どおり
        self.assertEqual(git(self.d, "show", "--name-only", "--format=", "HEAD").split(), ["work.py"])  # キャッシュは入らない
        self.assertIn("担当AI: codex", git(self.d, "log", "-1", "--format=%B"))

    def test_verify_fail_stays_failed_and_keeps_the_diff(self):
        ok, out, limited = self.run_codex('python -c "import sys; sys.exit(1)"')
        self.assertFalse(ok)
        self.assertTrue(limited)
        self.assertEqual(self.head(), self.base)
        self.assertIn("work.py", git(self.d, "status", "--porcelain"))

    def test_no_verify_stays_failed(self):
        ok, out, _ = self.run_codex(None)
        self.assertFalse(ok)
        self.assertEqual(self.head(), self.base)

    def test_limit_with_nothing_changed_is_a_plain_failure(self):
        ok, out, limited = self.run_codex('python -c "import sys; sys.exit(0)"', write=False)
        self.assertFalse(ok)
        self.assertTrue(limited)
        self.assertNotIn("commit を代行", out)


if __name__ == "__main__":
    unittest.main()
