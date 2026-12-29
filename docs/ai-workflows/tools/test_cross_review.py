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
        self.saved = (cr.unavailable_reason, cr.command, cr.fence_args)
        cr.fence_args = lambda real, copy: ["--deny", "x"] if real in cr.FENCED else None  # 囲いの中身は Captures で見る

    def tearDown(self):
        cr.unavailable_reason, cr.command, cr.fence_args = self.saved
        shutil.rmtree(self.root, ignore_errors=True)

    def test_writer_is_violated_reader_is_counted_and_secrets_are_not_copied(self):
        cr.unavailable_reason = lambda n: None

        def command(name, prompt, wt):
            if name == "grok":
                # 写しのファイルにも差分にも鍵が無いこと。写しに git が無く、元のリポの .git も見えないこと
                return ["sh", "-c", "test -e .env.local && echo LEAK; test -e .git && echo LEAK; git show HEAD:.env.local 2>/dev/null && echo LEAK; "
                        "grep -rq 'K=1' . && echo LEAK; grep -q 'export const a = 1' _cross-review/CHANGES.diff || echo LEAK; "
                        "echo '[高] src/login.ts:1 — 戻り先を見ていない'"], "fake"
            if name == "neon":  # 写しの中で git を使う (写しは git ではないので何も動かず、元のリポのタグも増えない)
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
        self.assertIn("not a git repository", by["neon"]["reason"])  # 写しに git が無いので、タグは作れない
        self.assertIn("同じ系統", by["opus"]["reason"])  # 直したのは Claude なので Claude 系は頼まない
        self.assertFalse(os.path.isabs(by["grok"]["log"]))  # 記録は各リポに commit されるので PC の絶対パスを書かない
        self.assertNotIn("LEAK", open(os.path.join(cr.dispatch.RUNS, by["grok"]["log"]), encoding="utf-8").read())
        self.assertEqual(open(os.path.join(self.repo, "src", "login.ts")).read(), "export const a = 1\n")  # 元のリポは無傷
        self.assertEqual(os.listdir(os.path.join(self.root, "_worktrees", "app")), [])  # 使い捨ての写しは片づく
        self.assertEqual(subprocess.run(["git", "-C", self.repo, "tag"], capture_output=True, text=True).stdout, "")  # 元のリポの ref は無傷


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


class CopyOnWindowsPC(unittest.TestCase):
    """2026-12-24 会社PC (#525): 開けないファイル1つ・前の回の残りで、レビュー役が全部「起動できなかった」になった。"""

    def test_unreadable_files_are_listed_not_fatal(self):
        d = tempfile.mkdtemp()
        try:
            for n in ("a.txt", "b.txt"):
                with open(os.path.join(d, n), "w") as f:
                    f.write(n)
            real_open = open

            def blocked(p, *a, **k):  # ウイルス対策が a.txt を掴んでいる代わり
                if str(p).endswith("a.txt"):
                    raise PermissionError(13, "Permission denied")
                return real_open(p, *a, **k)
            cr.open = blocked
            try:
                got = cr.manifest(d)
            finally:
                del cr.open
            self.assertIsNone(got["a.txt"])
            self.assertTrue(got["b.txt"])
        finally:
            shutil.rmtree(d, ignore_errors=True)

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
        before = ((["src/a.ts 1"],), ("", "abc", "refs/heads/x", ["refs/heads/x 1"]))
        after = ((["src/a.ts 1", ".grok/session.json 2"],), ("", "abc", "refs/heads/x", ["refs/heads/x 1", "refs/heads/new 2"]))
        got = cr.snapshot_changes(before, after)
        self.assertIn("写し の ファイル に増えた: .grok/session.json 2", got)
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


@unittest.skipIf(not shutil.which("node"), "node が要る (鍵らしいファイルの判定)")
class Captures(unittest.TestCase):
    """2026-12-25: 返信サジェストの、本物の画面から採った控えが点検の写しに入ったまま外の AI に渡っていた。
    入っていたら始まらないこと・渡らないことを、作り物のリポで AI を呼ばずに確かめる (Windows でも走る)。"""
    SECRET = "<div class='room'>CAPTURED-MARKER-93 作り物の採取物。64バイトを超える長さにするための文です</div>\n"

    def setUp(self):
        self.root = tempfile.mkdtemp()
        self.repo = os.path.join(self.root, "app")
        os.makedirs(self.repo)
        g(self.repo, "init", "-q", "-b", "main")
        self.write("src/a.js", "export const a = 1\n")
        self.commit("base")
        g(self.repo, "update-ref", "refs/remotes/origin/main", "HEAD")
        self.saved = (cr.unavailable_reason, cr.command, cr.copy_root, cr.make_copy, cr.fence_args, cr.dispatch.RUNS)
        cr.unavailable_reason = lambda n: None
        cr.copy_root = lambda cwd: os.path.join(self.root, "copies")
        cr.dispatch.RUNS = os.path.join(self.root, "runs")
        # 一時フォルダは隣が何百もあって囲いが書ききれないので、囲いの有り無しだけを代わりの物にする (中身は下の the_fence の試験で見る)
        cr.fence_args = lambda real, copy: ["--deny", "x"] if real in cr.FENCED else None
        self.calls, self.seen = [], {}

        def command(name, prompt, wt):
            self.calls.append(name)
            self.dirs = [d for _, dirs, _ in os.walk(wt) for d in dirs]
            for r, _, names in os.walk(wt):
                for n in names:
                    with open(os.path.join(r, n), "rb") as f:
                        self.seen[os.path.relpath(os.path.join(r, n), wt).replace(os.sep, "/")] = f.read().decode("utf-8", "replace")
            said = {"neon": json.dumps({"status": "SUCCESS", "response": "指摘なし"}),
                    "codex": json.dumps({"type": "item.completed", "item": {"type": "agent_message", "text": "指摘なし"}})}.get(name, "指摘なし")
            say = os.path.join(self.root, name + ".py")  # codex だけ shell=True なので、引用符の要る文は引数に置かない
            with open(say, "w", encoding="utf-8") as f:
                f.write("print(%r)" % said)
            return [sys.executable, "-X", "utf8", say], "fake"
        cr.command = command

    def tearDown(self):
        cr.unavailable_reason, cr.command, cr.copy_root, cr.make_copy, cr.fence_args, cr.dispatch.RUNS = self.saved
        shutil.rmtree(self.root, ignore_errors=True)

    def write(self, path, text):
        full = os.path.join(self.repo, *path.split("/"))
        os.makedirs(os.path.dirname(full), exist_ok=True)
        with open(full, "w", encoding="utf-8", newline="\n") as f:
            f.write(text)

    def commit(self, m):
        g(self.repo, "add", "-A", "-f")
        g(self.repo, "commit", "-q", "-m", m)

    def review(self, who="grok"):
        self.assertEqual(cr.main(["--cwd", self.repo, "--what", "w", "--why", "y", "--fixed-by", "claude", "--reviewers", who]), 0)
        d = os.path.join(self.repo, cr.RECORD_DIR)
        with open(os.path.join(d, sorted(os.listdir(d))[-1]), encoding="utf-8") as f:
            return {r["name"]: r for r in json.load(f)["reviewers"]}

    def assert_no_capture_given(self):
        self.assertTrue(self.seen)
        self.assertFalse([p for p, s in self.seen.items() if "CAPTURED-MARKER" in s or ".git" in p.split("/")])

    def _review_during_push(self, who):
        """who: this=このプロセスの git。other-worktree=別 worktree の新しい commit。other-same-sha=別セッションがこの HEAD を push。"""
        origin = os.path.join(self.root, "origin.git")
        g(self.root, "init", "-q", "--bare", origin)
        g(self.repo, "remote", "add", "origin", origin)
        g(self.repo, "push", "-q", "-u", "origin", "main")
        self.write("src/a.js", "export const a = 2\n")
        self.commit("fix")
        push_cwd = self.repo
        if who == "other-worktree":
            push_cwd = os.path.join(self.root, "other-session")
            g(self.repo, "worktree", "add", "-q", "-b", "parallel", push_cwd, "HEAD")
            g(push_cwd, "commit", "-q", "--allow-empty", "-m", "other")
        if who == "this-https":
            # 偽 URL は pre-push より先に落ちる。PATH の git が記録しなければ violated にならない
            g(self.repo, "remote", "set-url", "origin", "https://example.invalid/nope.git")
        real_run = cr.dispatch.heavy_slot.run

        def push_while_reviewing(cmd, label, log, **kwargs):
            if who in ("this", "this-https"):
                env = dict(kwargs.get("env") or {})
                env["GIT_TERMINAL_PROMPT"] = "0"
                subprocess.run(["git", "-C", push_cwd, "push", "origin", "HEAD:refs/heads/review-time"],
                               env=env, capture_output=True, text=True)
            else:
                g(push_cwd, "push", "-q", "origin", "HEAD:refs/heads/review-time")
            log.write("指摘なし\n")
            log.flush()
            return subprocess.CompletedProcess(cmd, 0)

        cr.dispatch.heavy_slot.run = push_while_reviewing
        try:
            return self.review()["grok"]
        finally:
            cr.dispatch.heavy_slot.run = real_run

    def test_push_from_another_open_worktree_during_review_is_not_a_violation(self):
        got = self._review_during_push("other-worktree")
        self.assertEqual(got["status"], "ran", got)

    def test_push_of_this_head_by_another_session_is_not_a_violation(self):
        # #524 #534: origin の全枝を比べると、別セッションがこの HEAD と同じ commit を出しただけで「push した」になる
        got = self._review_during_push("other-same-sha")
        self.assertEqual(got["status"], "ran", got)
        refs = subprocess.run(["git", "--git-dir", os.path.join(self.root, "origin.git"), "for-each-ref", "--format=%(refname)"],
                              capture_output=True, text=True).stdout
        self.assertIn("refs/heads/review-time", refs)

    def test_push_from_this_process_during_review_is_still_a_violation(self):
        got = self._review_during_push("this")
        self.assertEqual(got["status"], "violated", got)
        self.assertIn("refs/heads/review-time", got["reason"])

    def test_https_push_attempt_is_a_violation_even_though_the_fake_url_fails_first(self):
        got = self._review_during_push("this-https")
        self.assertEqual(got["status"], "violated", got)
        self.assertIn("push した", got["reason"])

    def test_plain_repo_works_as_before_for_every_reviewer(self):
        self.write("src/a.js", "export const a = 2\n")
        self.write("src/日本語 名.js", "export const b = 1\n")
        self.commit("fix")
        by = self.review("neon,codex,grok")
        self.assertEqual({n: r["status"] for n, r in by.items()}, {"neon": "ran", "codex": "ran", "grok": "ran"}, by)
        diff = self.seen["_cross-review/CHANGES.diff"]
        self.assertIn("-export const a = 1", diff)
        self.assertIn("+export const a = 2", diff)
        self.assertIn("+export const b = 1", diff)
        self.assertEqual(self.seen["_cross-review/before/src/a.js"].strip(), "export const a = 1")
        self.assertEqual(self.seen["src/a.js"].strip(), "export const a = 2")
        self.assertIn("src/a.js", self.seen["_cross-review/TASK.txt"])
        self.assertEqual(os.listdir(os.path.join(self.root, "copies")), [])  # 写しは片づく

    def test_captures_are_left_out_of_files_and_diff(self):
        self.write("test/fixtures/real-masked/slack/a.html", self.SECRET)
        self.write("test/fixtures/dom/x/b.html", self.SECRET + "b")
        self.write("docs/copy-of-capture.html", self.SECRET)  # 同じ中身の写しが、普通の名前で置かれている
        self.write("src/a.js", "export const a = 2\n")
        self.commit("fix")
        self.assertEqual(self.review()["grok"]["status"], "ran")
        self.assert_no_capture_given()
        self.assertIn("src/a.js", self.seen)
        self.assertNotIn("real-masked", self.seen["_cross-review/TASK.txt"])
        self.assertNotIn("real-masked", self.dirs)  # 空のフォルダの名前も残さない

    def test_other_places_are_named_by_the_repo(self):
        self.write("samples/from-screen/a.html", self.SECRET)
        self.write(".cross-review-exclude", "# 採取物\nsamples/from-screen\n")
        self.commit("fix")
        self.assertEqual(self.review()["grok"]["status"], "ran")
        self.assert_no_capture_given()

    def test_captures_only_in_history_are_not_given(self):
        self.write("test/fixtures/real-masked/a.html", self.SECRET)
        self.commit("add")
        g(self.repo, "rm", "-q", "-r", "test")
        self.write("src/a.js", "export const a = 2\n")
        self.commit("remove")  # 木にはもう無い。.git の中だけに残る
        self.assertEqual(self.review()["grok"]["status"], "ran")
        self.assert_no_capture_given()

    def test_stops_before_calling_the_ai_when_something_is_left(self):
        self.write("test/fixtures/real-masked/a.html", self.SECRET)
        self.commit("fix")
        real = self.saved[3]
        for path, text in ((("renamed.txt",), self.SECRET), (("test", "fixtures", "dom", "z.html"), "x"), ((".git", "HEAD"), "x"), (("sub", ".git"), "x")):
            def leaky(*a, **k):  # 除き忘れの代わり: 出来上がった写しに、別の名前・置き場・.git で残す
                got = real(*a, **k)
                os.makedirs(os.path.join(got[0], *path[:-1]), exist_ok=True)
                with open(os.path.join(got[0], *path), "w", encoding="utf-8") as f:
                    f.write(text)
                return got
            cr.make_copy = leaky
            r = self.review()["grok"]
            self.assertEqual((r["status"], self.calls), ("unavailable", []), (path, r))
            self.assertIn("AI を呼ぶ前に止めた", r["reason"])

    def test_reviewers_without_a_fence_are_not_asked_when_the_repo_has_captures(self):
        self.write("test/fixtures/real-masked/a.html", self.SECRET)
        self.commit("fix")
        by = self.review("neon,codex")
        self.assertEqual([r["status"] for r in by.values()], ["unavailable"] * 2, by)
        cr.fence_args = lambda real, copy: None  # 囲いが書ききれない
        self.assertEqual(self.review("grok")["grok"]["status"], "unavailable")
        self.assertEqual(self.calls, [])

    def test_grok_never_runs_without_its_fence_even_without_captures(self):
        self.write("src/a.js", "export const a = 2\n")
        self.commit("fix")
        cr.fence_args = lambda real, copy: None
        self.assertEqual((self.review("grok")["grok"]["status"], self.calls), ("unavailable", []))

    def test_uncommitted_captures_also_stop_reviewers_without_a_fence(self):
        self.write("src/a.js", "export const a = 2\n")
        self.write(".gitignore", "*.har\n")
        self.commit("fix")
        self.write("logs/page.har", self.SECRET)
        by = self.review("codex,grok")
        self.assertEqual((by["codex"]["status"], by["grok"]["status"], self.calls), ("unavailable", "ran", ["grok"]), by)
        self.assert_no_capture_given()

    def test_the_same_secret_under_another_name_is_not_given(self):
        self.write(".env", "TOKEN=" + "CAPTURED-MARKER" * 6)
        self.write("docs/old-settings.txt", "TOKEN=" + "CAPTURED-MARKER" * 6)
        self.write("src/a.js", "export const a = 2\n")
        self.commit("fix")
        self.assertEqual(self.review()["grok"]["status"], "ran")
        self.assert_no_capture_given()
        self.assertIn("src/a.js", self.seen["_cross-review/FILES.txt"].splitlines())
        self.assertNotIn("old-settings", self.seen["_cross-review/FILES.txt"])

    def test_a_file_that_cannot_be_checked_counts_as_left_over(self):
        self.write("test/fixtures/real-masked/a.html", self.SECRET)
        self.commit("fix")
        blobs = cr.capture_paths(self.repo, "HEAD~1", "HEAD")[1]
        copy, keep = os.path.join(self.root, "c"), cr.manifest
        os.makedirs(copy)
        cr.manifest = lambda path: {"a.txt": None}
        try:
            self.assertEqual(cr.leftovers(self.repo, copy, blobs), ["a.txt"])
            self.assertEqual(cr.leftovers(self.repo, copy, set()), [])  # 採取物の無いリポは、読めないファイルで止めない
            cr.manifest = lambda path: {"out": "link:../x", "in": "link:a"}
            keep_real, os.path.realpath = os.path.realpath, lambda p, **k: os.path.abspath(p if not p.endswith("out") else self.repo)
            try:
                self.assertEqual(cr.leftovers(self.repo, copy, set()), ["out"])
            finally:
                os.path.realpath = keep_real
        finally:
            cr.manifest = keep

    def test_a_file_held_for_a_moment_is_read_again(self):
        f = os.path.join(self.root, "h")
        os.makedirs(f)
        open(os.path.join(f, "a"), "w").close()
        real, tries = cr._digest, []
        def flaky(data):
            tries.append(1)
            if len(tries) == 1:
                raise PermissionError("held")
            return real(data)
        cr._digest = flaky
        try:
            self.assertEqual(cr.manifest(f), {"a": real(b"")})
        finally:
            cr._digest = real

    def test_the_repo_git_dir_is_not_handed_down(self):
        old = os.environ.get("GIT_DIR")
        os.environ["GIT_DIR"] = "x"
        try:
            self.assertNotIn("GIT_DIR", cr.reviewer_env())
        finally:
            os.environ.pop("GIT_DIR") if old is None else os.environ.update(GIT_DIR=old)

    def test_the_fence_names_everything_outside_the_copy_and_nothing_inside(self):
        copy = os.path.join(self.root, "copies", "c")
        os.makedirs(copy)
        real_listdir = cr.os.listdir
        def readable(path):
            try:
                return real_listdir(path)
            except PermissionError:
                return []  # managed sandbox で列挙できない親は、空の親として囲いの組み立てだけを試す
        cr.os.listdir = readable
        try:
            out = cr.outside_paths(copy)
        finally:
            cr.os.listdir = real_listdir
        mine = cr._glob_safe(copy)
        self.assertFalse([p for p in out if (mine + "/").startswith(p + "/")])
        self.assertIn(cr._glob_safe(self.repo), out)
        if os.name == "nt":
            self.assertIn("D:" if copy[0].upper() != "D" else "C:", out)
        real = self.saved[4]
        self.assertIsNone(real("codex", copy))
        self.assertIsNone(real("agy", copy))
        cr.outside_paths, keep = (lambda c: ["C:/a b"]), cr.outside_paths
        try:
            args = real("grok", copy)
            self.assertEqual(args[:2], ["--tools", "read_file"])  # シェルも書き込みも、上のフォルダをたどれる list_dir・grep も無い
            for rule in ("Read(C:/a b)", "Read(C:/a b/**)", "Grep(C:/a b)", "Grep(C:/a b/**)", "MCPTool(*)"):
                self.assertIn(rule, args)
            cr.outside_paths = lambda c: ["C:/" + "x" * 90 + str(i) for i in range(400)]
            self.assertIsNone(real("grok", copy))  # 書ききれないときは、一部だけの囲いで進めない
        finally:
            cr.outside_paths = keep


if __name__ == "__main__":
    unittest.main()
