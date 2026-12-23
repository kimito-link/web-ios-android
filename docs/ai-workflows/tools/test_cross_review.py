"""cross_review.py (直しを別の AI に読むだけでレビューさせる呼び出し口) の試験。
実行: python -m unittest docs/ai-workflows/tools/test_cross_review.py
なぜ要るか: 決まり3「レビュー役は読むだけ・鍵や .env の中身は渡さない」を、実際の git の写しで確かめる。
本物の CLI (agy・codex・grok) の代わりに sh を走らせ、ファイルを変えた役が violated になり、鍵らしいファイルが写しに無いことを見る。"""
import importlib.util, json, os, shutil, subprocess, sys, tempfile, unittest

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
spec = importlib.util.spec_from_file_location("cross_review", os.path.join(HERE, "cross_review.py"))
cr = importlib.util.module_from_spec(spec)
spec.loader.exec_module(cr)


def g(cwd, *a):
    subprocess.run(["git", "-C", cwd, "-c", "user.email=t@t", "-c", "user.name=t", *a], check=True, capture_output=True)


class SelfTest(unittest.TestCase):
    def test_selftest(self):
        self.assertEqual(cr.selftest(), 0)


@unittest.skipIf(os.name == "nt" or not shutil.which("sh") or not shutil.which("node"), "sh と node が要る")
class ReadOnly(unittest.TestCase):
    def setUp(self):
        self.root = tempfile.mkdtemp()  # 試験用の使い捨ての置き場（github/_worktrees の形を中に作る）
        self.repo = os.path.join(self.root, "app")
        os.makedirs(os.path.join(self.repo, "src"))
        g(self.repo, "init", "-q", "-b", "main")
        g(self.repo, "commit", "-q", "--allow-empty", "-m", "init")
        g(self.repo, "update-ref", "refs/remotes/origin/main", "HEAD")
        with open(os.path.join(self.repo, "src", "login.ts"), "w") as f:
            f.write("export const a = 1\n")
        with open(os.path.join(self.repo, ".env.local"), "w") as f:
            f.write("K=1\n")
        g(self.repo, "add", "-f", "src", ".env.local")
        g(self.repo, "commit", "-q", "-m", "fix")
        self.saved = (cr.unavailable_reason, cr.command)

    def tearDown(self):
        cr.unavailable_reason, cr.command = self.saved
        shutil.rmtree(self.root, ignore_errors=True)

    def test_writer_is_violated_reader_is_counted_and_secrets_are_not_copied(self):
        cr.unavailable_reason = lambda n: None

        def command(name, prompt, wt):
            if name == "grok":
                # 写しのファイルにも git の中身 (git show・全 blob) にも鍵が無いこと。元のリポの .git は見えないこと
                return ["sh", "-c", "test -e .env.local && echo LEAK; git show HEAD:.env.local 2>/dev/null && echo LEAK; "
                        "git show HEAD~1:.env.local 2>/dev/null && echo LEAK; git rev-list --all --objects | grep -q env.local && echo LEAK; "
                        "echo '[高] src/login.ts:1 — 戻り先を見ていない'"], "fake"
            if name == "neon":  # ファイルは変えず ref だけ動かす (共有 .git を動かす型)
                return ["sh", "-c", "git tag sneaky; echo 指摘なし"], "fake"
            return ["sh", "-c", "echo x > src/login.ts; echo 指摘なし"], "fake"
        cr.command = command
        self.assertEqual(cr.main(["--cwd", self.repo, "--what", "w", "--why", "y", "--fixed-by", "claude", "--reviewers", "grok,codex,neon,opus"]), 0)
        rec_dir = os.path.join(self.repo, ".cross-review")
        rec = json.load(open(os.path.join(rec_dir, os.listdir(rec_dir)[0]), encoding="utf-8"))
        by = {r["name"]: r for r in rec["reviewers"]}
        self.assertEqual(by["grok"]["status"], "ran")
        self.assertEqual(by["grok"]["findings"][0]["file"], "src/login.ts")
        self.assertEqual(by["codex"]["status"], "violated")
        self.assertEqual(by["neon"]["status"], "violated", by["neon"])  # ref を動かしても見つける
        self.assertIn("同じ系統", by["opus"]["reason"])  # 直したのは Claude なので Claude 系は頼まない
        self.assertNotIn("LEAK", open(by["grok"]["log"], encoding="utf-8").read())
        self.assertEqual(open(os.path.join(self.repo, "src", "login.ts")).read(), "export const a = 1\n")  # 元のリポは無傷
        self.assertEqual(os.listdir(os.path.join(self.root, "_worktrees", "app")), [])  # 使い捨ての写しは片づく
        self.assertEqual(subprocess.run(["git", "-C", self.repo, "tag"], capture_output=True, text=True).stdout, "")  # 元のリポの ref は無傷


    def test_other_sessions_in_the_shared_repo_are_not_counted_as_violations(self):
        """2026-12-23 本番: grok のレビュー中に別のスレッドが同じリポで git fetch し、refs/remotes が変わっただけで
        正しい結果が violated になった。別のセッションが動かす物 (refs/remotes・別の worktree のブランチ・stash) では
        violated にせず、元のリポを本当に変えたとき (今のブランチ・新しいブランチ・ファイル) は見つける。"""
        cr.unavailable_reason = lambda n: None
        other = os.path.join(self.root, "_worktrees", "app", "other-session")
        g(self.repo, "worktree", "add", "-q", "-b", "claude/other", other, "HEAD")
        repo, ident = self.repo, "-c user.email=t@t -c user.name=t"
        base = subprocess.run(["git", "-C", repo, "rev-parse", "HEAD~1"], capture_output=True, text=True).stdout.strip()  # fetch で origin/main が動いても比べる元は変えない

        def command(name, prompt, wt):
            if name == "grok":  # レビュー中に別のセッションが fetch・自分の worktree で commit・stash した、を真似る
                return ["sh", "-c", "git -C '%s' update-ref refs/remotes/origin/main HEAD; "
                        "git -C '%s' update-ref refs/remotes/origin/new-branch HEAD; "
                        "git -C '%s' %s commit -q --allow-empty -m other; "
                        "echo s > '%s/scratch.txt'; git -C '%s' stash push -q -u; "
                        "echo '[中] src/login.ts:1 — x'" % (repo, repo, other, ident, other, other)], "fake"
            if name == "codex":  # 元のリポの今のブランチに commit する (本当の書き換え)
                return ["sh", "-c", "git -C '%s' %s commit -q --allow-empty -m sneaky; echo 指摘なし" % (repo, ident)], "fake"
            # neon: 元のリポにブランチを作る (本当の書き換え)
            return ["sh", "-c", "git -C '%s' branch sneaky; echo 指摘なし" % repo], "fake"
        cr.command = command
        rec_dir = os.path.join(self.repo, ".cross-review")

        def run(reviewers):
            # 役は並列に走り、元のリポの変化は誰のものか分からないので、同じ回の役は全員 violated になる (安全側)。
            # だから別のセッションの物音と、本当の書き換えは別の回で確かめる
            shutil.rmtree(rec_dir, ignore_errors=True)
            self.assertEqual(cr.main(["--cwd", self.repo, "--what", "w", "--why", "y", "--fixed-by", "claude", "--base", base, "--reviewers", reviewers]), 0)
            with open(os.path.join(rec_dir, os.listdir(rec_dir)[0]), encoding="utf-8") as f:
                rec = json.load(f)
            return {r["name"]: r for r in rec["reviewers"]}
        by = run("grok")
        self.assertEqual(by["grok"]["status"], "ran", by["grok"])
        by = run("codex")
        self.assertEqual(by["codex"]["status"], "violated", by["codex"])
        by = run("neon")
        self.assertEqual(by["neon"]["status"], "violated", by["neon"])


if __name__ == "__main__":
    unittest.main()


class CopyPlace(unittest.TestCase):
    """#525 (2026-12-24 会社 PC): OneDrive の下に写しを作って Permission denied、残ったフォルダで次の回が WinError 183。
    置き場は同期フォルダの外・前の回の残りは目印があるときだけ消す・失敗しても読み取り専用でも写しを消す。"""
    def setUp(self):
        self.root = tempfile.mkdtemp()
        self.env = dict(os.environ)

    def tearDown(self):
        os.environ.clear(); os.environ.update(self.env)
        shutil.rmtree(self.root, ignore_errors=True)

    def test_leftover_with_mark_or_empty_is_replaced_foreign_is_kept(self):
        mine = os.path.join(self.root, "review-1-grok")
        os.makedirs(os.path.join(mine, ".git", "objects"))
        open(os.path.join(mine, cr.COPY_MARK), "w").close()
        ro = os.path.join(mine, ".git", "objects", "pack")
        open(ro, "w").close(); os.chmod(ro, 0o444)
        self.assertEqual(cr.prepare_copy_dir(mine), mine)
        self.assertEqual(sorted(os.listdir(mine)), [cr.COPY_MARK])
        empty = os.path.join(self.root, "review-1-codex")
        os.makedirs(empty)
        self.assertEqual(cr.prepare_copy_dir(empty), empty)
        foreign = os.path.join(self.root, "review-1-neon")
        os.makedirs(foreign)
        open(os.path.join(foreign, "keep.txt"), "w").close()
        other = cr.prepare_copy_dir(foreign)
        self.assertNotEqual(other, foreign)
        self.assertTrue(os.path.exists(os.path.join(foreign, "keep.txt")))  # 自分の物でないフォルダは消さない

    def test_remove_copy_handles_read_only_files(self):
        d = os.path.join(self.root, "c", "sub")
        os.makedirs(d)
        f = os.path.join(d, "obj")
        open(f, "w").close(); os.chmod(f, 0o444); os.chmod(d, 0o555)
        self.assertTrue(cr.remove_copy(os.path.join(self.root, "c")))
        self.assertFalse(os.path.exists(os.path.join(self.root, "c")))

    def test_root_is_outside_synced_folders(self):
        cr_git, cr.git = cr.git, lambda cwd, *a, **k: ".git"
        try:
            os.environ.pop("CROSS_REVIEW_ROOT", None)
            if os.name != "nt":
                self.assertNotIn("OneDrive", cr.copy_root("/home/u/OneDrive/github/app"))
                self.assertEqual(cr.copy_root("/home/u/github/app"), "/home/u/github/_worktrees/app")
            os.environ["CROSS_REVIEW_ROOT"] = self.root
            self.assertEqual(cr.copy_root("/home/u/OneDrive/github/app"), os.path.join(self.root, "app"))
        finally:
            cr.git = cr_git

    def test_failed_copy_is_removed(self):
        repo = os.path.join(self.root, "app")
        os.makedirs(repo)
        g(repo, "init", "-q", "-b", "main")
        g(repo, "commit", "-q", "--allow-empty", "-m", "init")
        saved = (cr.unavailable_reason, cr.make_copy)
        cr.unavailable_reason = lambda n: None
        def boom(cwd, base, sha, name, path):
            open(os.path.join(path, "half"), "w").close()
            raise RuntimeError("Permission denied")
        cr.make_copy = boom
        try:
            os.environ["CROSS_REVIEW_ROOT"] = os.path.join(self.root, "copies")
            sha = subprocess.run(["git", "-C", repo, "rev-parse", "HEAD"], capture_output=True, text=True).stdout.strip()
            r = cr.run_reviewer("grok", repo, sha, sha, "p", 10)
        finally:
            cr.unavailable_reason, cr.make_copy = saved
        self.assertEqual(r["status"], "unavailable")
        self.assertEqual(os.listdir(os.path.join(self.root, "copies", "app")), [])
