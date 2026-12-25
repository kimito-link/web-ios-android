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


class SaidNone(unittest.TestCase):
    """partnership_program_website#518: grok が「…照合します。指摘なし」で締めたのに「答えの形が合わない」で捨てていた。"""
    def test_trailing_none_after_sentence_counts(self):
        for text in ("差分と呼び出し元を読み、変更前後を照合します。指摘なし",
                     "git diff HEAD~1 HEAD を読みました。\n照合します。指摘なし。",
                     "確認しました: `指摘なし`",
                     "指摘なし"):
            findings, said_none = cr.parse_findings(text)
            self.assertEqual(findings, [], text)
            self.assertTrue(said_none, text)

    def test_prompt_and_mid_line_none_do_not_count(self):
        prompt = cr.build_prompt(["src/a.ts"], "x", "y", cr.DEFAULT_FOCUS)
        self.assertFalse(cr.parse_findings(prompt)[1])
        self.assertFalse(cr.parse_findings("指摘なしとは言えないので続けて読みます")[1])

    def test_findings_win_over_trailing_none(self):
        findings, said_none = cr.parse_findings("[中] src/a.ts:3 — 型が合わない\nほかは照合します。指摘なし")
        self.assertEqual(len(findings), 1)
        self.assertFalse(said_none)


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
        self.assertFalse(os.path.isabs(by["grok"]["log"]))  # 記録は各リポに commit されるので PC の絶対パスを書かない
        self.assertNotIn("LEAK", open(os.path.join(cr.dispatch.RUNS, by["grok"]["log"]), encoding="utf-8").read())
        self.assertEqual(open(os.path.join(self.repo, "src", "login.ts")).read(), "export const a = 1\n")  # 元のリポは無傷
        self.assertEqual(os.listdir(os.path.join(self.root, "_worktrees", "app")), [])  # 使い捨ての写しは片づく
        self.assertEqual(subprocess.run(["git", "-C", self.repo, "tag"], capture_output=True, text=True).stdout, "")  # 元のリポの ref は無傷

    def test_grok_trailing_none_is_ran_with_zero_findings(self):
        # partnership_program_website#518 の再レビューで grok が返した締め方
        cr.unavailable_reason = lambda n: None
        cr.command = lambda name, prompt, wt: (["sh", "-c", "echo 'git diff HEAD~1 HEAD を読み、呼び出し元と照合します。指摘なし'"], "fake")
        self.assertEqual(cr.main(["--cwd", self.repo, "--what", "w", "--why", "y", "--fixed-by", "claude", "--reviewers", "grok"]), 0)
        rec_dir = os.path.join(self.repo, ".cross-review")
        rec = json.load(open(os.path.join(rec_dir, os.listdir(rec_dir)[0]), encoding="utf-8"))
        grok = rec["reviewers"][0]
        self.assertEqual(grok["status"], "ran", grok)
        self.assertEqual(grok["findings"], [])
        self.assertEqual(cr.summary_line(rec["reviewers"]), "別AIレビュー: grok=指摘なし")


    def test_a_finding_that_quotes_a_limit_word_still_counts_as_ran(self):
        # 2026-12-25 PR #546: grok が RESOURCE_EXHAUSTED を扱う直しに指摘3件を返したのに、指摘の中のその語で「使えず」になった。
        # 決まった形で答えたら動いている。決まった形の答えが無い本物の枠切れ (402) はこれまでどおり「使えず」
        cr.unavailable_reason = lambda n: None

        def command(name, prompt, wt):
            return ["sh", "-c", "echo '[高] src/login.ts:1 — RESOURCE_EXHAUSTED の記録を消してしまう'" + self.tail], "fake"
        cr.command = command
        for tail, want in (("", "ran"), ("; echo 'API error (status 402 Payment Required): usage balance exhausted'", "unavailable")):
            self.tail = tail
            shutil.rmtree(os.path.join(self.repo, ".cross-review"), ignore_errors=True)
            self.assertEqual(cr.main(["--cwd", self.repo, "--what", "w", "--why", "y", "--fixed-by", "claude", "--reviewers", "grok"]), 0)
            rec_dir = os.path.join(self.repo, ".cross-review")
            rec = json.load(open(os.path.join(rec_dir, os.listdir(rec_dir)[0]), encoding="utf-8"))
            grok = rec["reviewers"][0]
            self.assertEqual(grok["status"], want, grok)
            if want == "unavailable":
                self.assertIn("402", grok["reason"])  # 指摘と混ざった本物の枠切れを見落とさない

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


class CopyOnWindowsPC(unittest.TestCase):
    """2026-12-24 会社PC (#525): 開けないファイル1つ・前の回の残りで、レビュー役が全部「起動できなかった」になった。"""

    def test_unreadable_files_are_picked_from_git_add_errors(self):
        err = ('error: open("packages/core/src/fileAnalysis/report.test.ts"): Permission denied\n'
               "error: unable to index file 'packages/core/src/fileAnalysis/report.test.ts'\n"
               'error: open("a/b.ts"): Invalid argument\n'
               "fatal: adding files failed\n")
        self.assertEqual(cr._unreadable_from(err), ["a/b.ts", "packages/core/src/fileAnalysis/report.test.ts"])
        self.assertEqual(cr._unreadable_from("fatal: not a git repository\n"), [])

    def test_leftover_folder_that_cannot_be_removed_gets_another_name(self):
        d = tempfile.mkdtemp()
        try:
            left = os.path.join(d, "review-7742ee34-grok")
            os.makedirs(left)
            real_rmtree = cr.shutil.rmtree
            cr.shutil.rmtree = lambda *a, **k: None  # 使用中で消せない
            try:
                got = cr._fresh_dir(left)
            finally:
                cr.shutil.rmtree = real_rmtree
            self.assertNotEqual(got, left)
            self.assertTrue(got.startswith(left + "-"))
            self.assertTrue(os.path.isdir(got) and not os.listdir(got))
            self.assertEqual(cr._fresh_dir(os.path.join(d, "new")), os.path.join(d, "new"))
        finally:
            shutil.rmtree(d, ignore_errors=True)

    def test_a_file_that_cannot_be_written_is_skipped_not_fatal(self):
        d = tempfile.mkdtemp()
        try:
            repo, dest = os.path.join(d, "repo"), os.path.join(d, "dest")
            os.makedirs(repo)
            g(repo, "init", "-q")
            for n in ("a.txt", "b.txt"):
                with open(os.path.join(repo, n), "w") as f:
                    f.write(n)
            g(repo, "add", "-A")
            g(repo, "commit", "-q", "-m", "x")
            os.makedirs(os.path.join(dest, "a.txt", "busy"))  # a.txt の場所に消せない物がある (使用中の代わり)
            failed = cr._extract(repo, "HEAD", dest, set())
            self.assertEqual(failed, ["a.txt"])
            self.assertEqual(open(os.path.join(dest, "b.txt")).read(), "b.txt")
        finally:
            shutil.rmtree(d, ignore_errors=True)

    def test_violation_says_what_changed(self):
        before = (("", "refs/heads/x 1", ""), ("", "abc", "refs/heads/x", ["refs/heads/x 1"]))
        after = (("?? .grok/session.json", "refs/heads/x 1", ""), ("", "abc", "refs/heads/x", ["refs/heads/x 1", "refs/heads/new 2"]))
        got = cr.snapshot_changes(before, after)
        self.assertIn("写し の status に増えた: ?? .grok/session.json", got)
        self.assertIn("元のリポ の ref に増えた: refs/heads/new 2", got)
        self.assertEqual(cr.snapshot_changes(before, before), [])

    def test_read_only_git_objects_are_removed(self):
        d = tempfile.mkdtemp()
        try:
            obj = os.path.join(d, "copy", ".git", "objects", "ab")
            os.makedirs(obj)
            f = os.path.join(obj, "cdef")
            open(f, "w").close()
            os.chmod(f, 0o444)
            cr._rmtree(os.path.join(d, "copy"))
            self.assertFalse(os.path.exists(os.path.join(d, "copy")))
            cr._rmtree(os.path.join(d, "none"))  # 無い場所でも落ちない
        finally:
            shutil.rmtree(d, ignore_errors=True)
