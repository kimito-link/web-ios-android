"""2026-12-25: a failed attempt's leftover branch/worktree no longer blocks the retry (#474), and a free-only PC
falls back to local (the company PC's GPU over Tailscale) before handing the job back."""
import importlib.util, os, shutil, subprocess, tempfile, unittest

HERE = os.path.dirname(os.path.abspath(__file__))
spec = importlib.util.spec_from_file_location("job_runner", os.path.join(HERE, "job-runner.py"))
jr = importlib.util.module_from_spec(spec)
spec.loader.exec_module(jr)


def git(cwd, *args):
    subprocess.run(["git", "-C", cwd, "-c", "user.name=t", "-c", "user.email=t@example.com",
                    "-c", "commit.gpgsign=false", *args], check=True, capture_output=True)


class RetireStaleAttempt(unittest.TestCase):
    def setUp(self):
        self.root = tempfile.mkdtemp()
        self.repo = os.path.join(self.root, "repo")
        os.makedirs(self.repo)
        git(self.repo, "init", "-q", "-b", "main")
        git(self.repo, "commit", "-q", "--allow-empty", "-m", "base")
        self.job = "gh-o-r-7.md"
        self.wt = jr.worktree_path(self.repo, "gh-o-r-7")

    def tearDown(self):
        shutil.rmtree(self.root, ignore_errors=True)

    def heads(self):
        return set(jr.branch_heads(self.repo))

    def test_leftover_worktree_and_branch_move_aside(self):
        git(self.repo, "worktree", "add", "-q", "-b", "agy/issue-7", self.wt, "main")
        open(os.path.join(self.wt, "half-done.txt"), "w").write("x")
        done = jr.retire_stale_attempt(self.repo, self.job, "agy/issue-7", stamp="S")
        self.assertEqual(len(done), 2, done)
        self.assertFalse(os.path.exists(self.wt))
        self.assertTrue(os.path.exists(os.path.join(self.wt + "-old-S", "half-done.txt")))  # nothing thrown away
        self.assertNotIn("refs/heads/agy/issue-7", self.heads())
        self.assertIn("refs/heads/agy-old/issue-7-S", self.heads())
        self.assertEqual(jr.own_refs(jr.branch_heads(self.repo)), {})  # the retry's branch check no longer sees it
        path, err = jr.make_worktree(self.repo, self.job, "main", branch="agy/issue-7")
        self.assertIsNone(err)

    def test_published_branch_is_left_alone(self):
        git(self.repo, "branch", "agy/issue-7")
        git(self.repo, "update-ref", "refs/remotes/origin/agy/issue-7", "HEAD")
        self.assertEqual(jr.retire_stale_attempt(self.repo, self.job, "agy/issue-7", stamp="S"), [])
        self.assertIn("refs/heads/agy/issue-7", self.heads())

    def test_nothing_left_is_a_no_op(self):
        self.assertEqual(jr.retire_stale_attempt(self.repo, self.job, "agy/issue-7"), [])


class BrainsToTry(unittest.TestCase):
    def test_free_then_local_only_when_allowed(self):
        self.assertEqual(jr.brains_to_try("free", {"free", "muse", "local"}), ["free", "local"])
        self.assertEqual(jr.brains_to_try("free", {"free", "muse"}), ["free"])
        self.assertEqual(jr.brains_to_try("free", set()), ["free"])
        self.assertEqual(jr.brains_to_try("grok", {"grok", "local"}), ["grok"])

    def test_free_then_codex_only_for_verified_work(self):
        # 2026-12-29 notebook: Codex ran there with quota left, but auto was read as free and never reached it
        allowed = {"free", "codex", "muse", "local"}
        self.assertEqual(jr.brains_to_try("free", allowed, verified=True), ["free", "codex", "local"])
        self.assertEqual(jr.brains_to_try("free", allowed), ["free", "local"])
        self.assertEqual(jr.brains_to_try("free", {"free", "local"}, verified=True), ["free", "local"])

    def test_codex_as_fallback_keeps_rinku_share(self):
        self.assertEqual(jr.fallback_flags("codex", 1), ["--keep-rinku-share"])
        self.assertEqual(jr.fallback_flags("codex", 0), [])
        self.assertEqual(jr.fallback_flags("local", 2), [])


if __name__ == "__main__":
    unittest.main()
