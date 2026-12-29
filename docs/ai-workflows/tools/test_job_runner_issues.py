"""job-runner.py の「Issue にラベル agy を付けるだけで Antigravity が作業し、合否のコマンドが通ったら下書きPRまで出る」部分の単体テスト。
実行: python -m unittest docs/ai-workflows/tools/test_job_runner_issues.py
なぜ要るか（2026-12-02 りんく「アンチグラビティも使えるので有効活用して」）: これまで Antigravity へ回すには、
クラウドの Claude がキューのファイルを書き、会社PCの Claude Code（Remote Control）が1件ずつ投げて差分を読み PR を作っていた。
Claude の週枠が尽きかけているのに、Antigravity（定額の Gemini 枠）を使うたびに Claude の枠も減っていた。
Issue のラベルだけを入口にし、取り込み・実行・push・下書きPR をスクリプトがやれば、Claude は最後の検品とマージだけになる。
頭脳（Antigravity）は今までどおり push できない。push はスクリプトが、合否のコマンドが通ったときだけ行う。"""
import importlib.util, os, sys, unittest
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import git_test_isolation  # noqa: E402  手元の git の署名設定などに左右されないように（#485）
git_test_isolation.isolate()

spec = importlib.util.spec_from_file_location("job_runner", os.path.join(os.path.dirname(__file__), "job-runner.py"))
jr = importlib.util.module_from_spec(spec)
spec.loader.exec_module(jr)

ISSUE = {
    "number": 270,
    "title": "Vercel判定: ブランチ最初のデプロイの比較元が広すぎる疑い",
    "body": "目的: 比較元を本番ブランチとの分かれ目にする\n\n```\nverify: node --test templates/vercel/\nbrain: neon\n```\n\n## 事実\n- 浅い clone の一番古いコミットと比べている\n",
    "repository_url": "https://api.github.com/repos/kimito-link/web-ios-android",
}


class IssueMeta(unittest.TestCase):
    def test_backticked_value_is_unwrapped(self):
        # 2026-12-29 #587: 「verify: `python -m pytest …`」を囲いごと cmd に渡し、どの直しも不合格になった
        meta, _ = jr.parse_issue_meta("verify: `python -m pytest docs/ai-workflows/tools/test_job_runner_retry.py -q`\nbrain: ``neon``\n")
        self.assertEqual(meta["verify"], "python -m pytest docs/ai-workflows/tools/test_job_runner_retry.py -q")
        self.assertEqual(meta["brain"], "neon")

    def test_backtick_inside_value_is_kept(self):
        meta, _ = jr.parse_issue_meta("verify: node -e `x` --check\n")
        self.assertEqual(meta["verify"], "node -e `x` --check")

    def test_reads_known_keys_and_removes_them_from_the_body(self):
        meta, rest = jr.parse_issue_meta(ISSUE["body"])
        self.assertEqual(meta, {"verify": "node --test templates/vercel/", "brain": "neon"})
        self.assertNotIn("verify:", rest)
        self.assertIn("浅い clone", rest)

    def test_unknown_keys_and_prose_with_colons_stay_in_the_body(self):
        meta, rest = jr.parse_issue_meta("目的: なにか\nverify: npm test\nnote: keep me")
        self.assertEqual(meta, {"verify": "npm test"})
        self.assertIn("目的: なにか", rest)
        self.assertIn("note: keep me", rest)

    def test_repo_full_name_from_api_url(self):
        self.assertEqual(jr.repo_of(ISSUE), "kimito-link/web-ios-android")


class IssueToJob(unittest.TestCase):
    def test_job_name_is_stable_and_safe(self):
        self.assertEqual(jr.job_name("kimito-link/web-ios-android", 270), "gh-kimito-link-web-ios-android-270.md")

    def test_job_text_has_the_meta_the_runner_needs(self):
        name, text = jr.issue_to_job(ISSUE, r"C:\gh\web-ios-android")
        self.assertEqual(name, "gh-kimito-link-web-ios-android-270.md")
        meta, task = jr.parse_job(text)
        self.assertEqual(meta["cwd"], r"C:\gh\web-ios-android")
        self.assertEqual(meta["brain"], "neon")
        self.assertEqual(meta["verify"], "node --test templates/vercel/")
        self.assertEqual(meta["base"], "origin/HEAD")
        self.assertEqual(meta["expect"], "commit")
        self.assertEqual(meta["issue"], "kimito-link/web-ios-android#270")
        self.assertEqual(meta["publish"], "draft-pr")
        self.assertIn(ISSUE["title"], task)
        self.assertIn("agy/issue-270", task)  # the brain is told the branch name to create
        self.assertNotIn("verify:", task)

    def test_default_brain_is_auto_and_override_wins(self):
        _, text = jr.issue_to_job(dict(ISSUE, body="verify: npm test\nbrain: agy\n直して"), "/r")
        self.assertEqual(jr.parse_job(text)[0]["brain"], "agy")
        _, text = jr.issue_to_job(dict(ISSUE, body="verify: npm test\n直して"), "/r")
        self.assertEqual(jr.parse_job(text)[0]["brain"], "auto")  # 2026-12-15: free models first via auto

    def test_issue_without_verify_is_refused_with_a_reason(self):
        name, reason = jr.issue_to_job(dict(ISSUE, body="直して"), "/r")
        self.assertIsNone(name)
        self.assertIn("verify", reason)

    def test_unsafe_brain_value_is_refused(self):
        name, reason = jr.issue_to_job(dict(ISSUE, body="verify: npm test\nbrain: neon --allow-outward"), "/r")
        self.assertIsNone(name)
        self.assertIn("brain", reason)


class Worktree(unittest.TestCase):
    def test_worktree_goes_under_github_worktrees_not_next_to_the_repo(self):
        # CLAUDE.md: worktree は github\_worktrees\<リポ名>\<作業名> に作る（直下に <リポ>-wt-* を作らない、2026-11-16）
        p = jr.worktree_path(os.path.join("gh", "line-bot"), "gh-x-1")
        self.assertEqual(p, os.path.join("gh", "_worktrees", "line-bot", "job-gh-x-1"))


class RunnerMadeBranch(unittest.TestCase):
    """2026-12-24 ノートPC: 頭脳が `git checkout -b` を打たないと、verify を通した作業でも捨てられていた (#452・#482)。"""

    def _repo(self, tmp):
        import subprocess
        repo = os.path.join(tmp, "repo")
        os.makedirs(repo)
        run = lambda *a, cwd=repo: subprocess.run(["git", *a], cwd=cwd, check=True, capture_output=True)
        run("init", "-q", "-b", "main")
        run("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "base")
        return repo, run

    def test_issue_worktree_starts_on_the_expected_branch_and_a_commit_counts(self):
        import tempfile
        with tempfile.TemporaryDirectory() as tmp:
            repo, run = self._repo(tmp)
            before = jr.own_refs(jr.branch_heads(repo))
            path, err = jr.make_worktree(repo, "gh-x-1.md", "main", branch="agy/issue-1")
            self.assertIsNone(err)
            base = jr.git(path, "rev-parse", "HEAD")[1].strip()
            self.assertEqual(jr.git(path, "symbolic-ref", "--short", "HEAD")[1].strip(), "agy/issue-1")
            # 何も commit しなければ「新しい枝」に数えない
            after = jr.drop_unmoved_new(before, jr.own_refs(jr.branch_heads(repo)), base)
            self.assertFalse(jr.classify(0, "", True, before, after)[0])
            run("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "work", cwd=path)
            after = jr.drop_unmoved_new(before, jr.own_refs(jr.branch_heads(repo)), base)
            self.assertEqual(jr.classify(0, "", True, before, after), (True, "commit on agy/issue-1"))

    def test_an_empty_worktree_takes_its_branch_with_it(self):
        import tempfile
        with tempfile.TemporaryDirectory() as tmp:
            repo, run = self._repo(tmp)
            path, err = jr.make_worktree(repo, "gh-x-2.md", "main", branch="agy/issue-2")
            self.assertIsNone(err)
            base = jr.git(path, "rev-parse", "HEAD")[1].strip()
            self.assertTrue(jr.drop_worktree_if_empty(repo, path, base))
            self.assertNotIn("refs/heads/agy/issue-2", jr.branch_heads(repo))


class Publish(unittest.TestCase):
    META = {"issue": "kimito-link/web-ios-android#270", "brain": "neon", "verify": "node --test templates/vercel/", "publish": "draft-pr"}

    def test_base_branch_name(self):
        self.assertEqual(jr.base_branch_name("origin/master"), "master")
        self.assertEqual(jr.base_branch_name("refs/remotes/origin/main"), "main")

    def test_pr_body_names_the_brain_and_the_real_run(self):
        # 2026-12-16 #468: "Antigravity" whoever did it and no 実地: line -> red on check-real-verification every time
        req = jr.pr_request(self.META, "agy/issue-464", "main", "x", did_brain="grok", host="besttrust", files=["a.mjs"])
        self.assertTrue(req["body"].startswith("担当AI: grok"))
        self.assertTrue(req["title"].startswith("[grok] "))
        self.assertIn("実地: besttrust の PC で job-runner が", req["body"])
        self.assertIn("a.mjs", req["body"])
        self.assertNotIn("実地:", jr.pr_request(self.META, "b", "main", "x")["body"])  # no files -> no claim
        self.assertEqual(jr.done_brain("[dispatch] DONE brain=free model=kilofree/x verify=ok"), "free/kilofree/x")
        self.assertEqual(jr.done_brain("[dispatch] DONE brain=grok model=None"), "grok")
        self.assertEqual(jr.done_brain("nothing"), "")

    def test_pr_body_carries_the_cross_review_line(self):
        # 2026-12-23 #513: drafts had no 別AIレビュー record and were red on check-cross-review
        req = jr.pr_request(self.META, "b", "main", "x", review_line="別AIレビュー: neon=指摘1 / codex=使えず (枠切れ)")
        self.assertIn("別AIレビュー: neon=指摘1", req["body"])
        self.assertIn("handled", req["body"])
        self.assertNotIn("別AIレビュー", jr.pr_request(self.META, "b", "main", "x")["body"])

    def test_cross_review_skips_when_the_workdir_is_on_another_branch(self):
        orig = jr.git
        try:
            jr.git = lambda cwd, *a, **k: (0, "main\n") if a[:2] == ("rev-parse", "--abbrev-ref") else (0, "")
            line, err = jr.cross_review("/w", "agy/issue-1", "main", "grok", "x", "o/r#1", run=lambda *a, **k: self.fail("must not run"))
            self.assertEqual(line, "")
            self.assertIn("review skipped", err)
        finally:
            jr.git = orig

    def test_publish_still_opens_the_draft_and_says_why_when_the_review_failed(self):
        orig_git, orig_cr, orig_api = jr.git, jr.cross_review, jr.gh_api
        sent = {}
        try:
            jr.git = lambda cwd, *a, **k: (0, "refs/remotes/origin/main") if a[:1] == ("symbolic-ref",) else (0, "a.mjs\n" if a[:1] == ("diff",) else "")
            jr.cross_review = lambda *a, **k: ("", "cross_review.py failed (rc=1): x")
            def fake_api(*args, **k):
                sent["body"] = next(x for x in args if isinstance(x, str) and x.startswith("body="))
                return 0, '{"html_url": "https://github.com/o/r/pull/9"}', ""
            jr.gh_api = fake_api
            url, err = jr.publish_draft_pr(self.META, "/c", "/w", ["agy/issue-270"], "x", did_brain="grok")
            self.assertEqual(url, "https://github.com/o/r/pull/9")
            self.assertIn("別AIレビュー: 走らせられなかった", sent["body"])
        finally:
            jr.git, jr.cross_review, jr.gh_api = orig_git, orig_cr, orig_api

    def test_cross_review_commits_the_record_and_returns_the_line(self):
        calls, orig = [], jr.git
        class R:
            returncode = 0
            stdout = "[cross-review] 記録: x\n別AIレビュー: neon=指摘なし / codex=使えず (枠切れ)\n"
            stderr = ""
        try:
            def fake_git(cwd, *a, **k):
                calls.append(a)
                return (0, "agy/issue-1\n") if a[:2] == ("rev-parse", "--abbrev-ref") else (0, "")
            jr.git = fake_git
            seen = {}
            def fake_run(cmd, **k):
                seen["cmd"] = cmd
                return R()
            line, err = jr.cross_review("/w", "agy/issue-1", "main", "grok/x", "直す", "o/r#1", run=fake_run)
            self.assertIsNone(err)
            self.assertTrue(line.startswith("別AIレビュー: neon=指摘なし"))
            self.assertIn("--fixed-by", seen["cmd"])
            self.assertEqual(seen["cmd"][seen["cmd"].index("--fixed-by") + 1], "grok")
            self.assertEqual(seen["cmd"][seen["cmd"].index("--base") + 1], "origin/main")
            self.assertIn(("add", ".cross-review"), calls)
            self.assertTrue(any(c and c[0] == "commit" for c in calls))
        finally:
            jr.git = orig

    def test_pr_request_is_a_draft_that_closes_the_issue(self):
        req = jr.pr_request(self.META, "agy/issue-270", "main", "Vercel判定の比較元")
        self.assertEqual(req["repo"], "kimito-link/web-ios-android")
        self.assertEqual(req["head"], "agy/issue-270")
        self.assertEqual(req["base"], "main")
        self.assertTrue(req["draft"])
        lines = req["body"].splitlines()
        # プロジェクトの決まり: PR本文の最初に4行（担当AI / 目的 / 状態 / 次にすること）
        self.assertTrue(lines[0].startswith("担当AI:"))
        self.assertTrue(lines[1].startswith("目的:"))
        self.assertTrue(lines[2].startswith("状態:"))
        self.assertTrue(lines[3].startswith("次にすること:"))
        self.assertIn("Closes #270", req["body"])
        self.assertIn("node --test templates/vercel/", req["body"])
        self.assertIn("Vercel判定の比較元", req["title"])

    def test_only_a_single_new_agy_branch_is_published(self):
        self.assertEqual(jr.branch_to_publish(["agy/issue-270"]), "agy/issue-270")
        self.assertIsNone(jr.branch_to_publish([]))
        self.assertIsNone(jr.branch_to_publish(["agy/issue-270", "other"]))
        self.assertIsNone(jr.branch_to_publish(["main"]))


class Trust(unittest.TestCase):
    def test_only_issues_written_by_members_are_taken(self):
        # verify: 行は PC でそのまま走る。外の人が立てた Issue は、ラベルが付いた後に本文を書き換えられる。
        for a in ("OWNER", "MEMBER", "COLLABORATOR"):
            self.assertTrue(jr.trusted_issue(dict(ISSUE, author_association=a)), a)
        for a in ("CONTRIBUTOR", "NONE", "FIRST_TIME_CONTRIBUTOR", None):
            self.assertFalse(jr.trusted_issue(dict(ISSUE, author_association=a)), a)


class Concurrent(unittest.TestCase):
    def test_other_sessions_branches_do_not_break_publishing(self):
        # 2026-12-02 PC 実走: 実行中に別セッションが claude/vercel-first-deploy-base を作り、合格した #270 が失敗扱いになった
        new = ["agy/issue-270", "claude/vercel-first-deploy-base"]
        self.assertEqual(jr.branch_to_publish(new, "agy/issue-270"), "agy/issue-270")
        self.assertIsNone(jr.branch_to_publish(["claude/x"], "agy/issue-270"))
        self.assertEqual(jr.expected_branch({"issue": "kimito-link/web-ios-android#270"}), "agy/issue-270")

    def test_classify_for_issue_jobs_only_looks_at_agy_branches(self):
        before = {"refs/heads/main": "a", "refs/heads/claude/x": "b"}
        after = {"refs/heads/main": "a", "refs/heads/claude/x": "c", "refs/heads/claude/y": "d", "refs/heads/agy/issue-270": "e"}
        ok, reason = jr.classify(0, "", True, jr.own_refs(before), jr.own_refs(after))
        self.assertTrue(ok, reason)
        self.assertIn("agy/issue-270", reason)


class Pause(unittest.TestCase):
    def test_pause_expires_so_one_quota_outage_does_not_stop_the_queue_forever(self):
        self.assertFalse(jr.pause_expired(mtime=1000, now=1000 + 3600, hours=6))
        self.assertTrue(jr.pause_expired(mtime=1000, now=1000 + 6 * 3600 + 1, hours=6))


if __name__ == "__main__":
    unittest.main()


class TwoPcs(unittest.TestCase):
    """2台（会社PC・レッツノート）で同じ Issue を取り合わない（2026-12-14）。"""
    NOW = 1_800_000_000

    def c(self, cid, secs_ago, body):
        import datetime
        at = datetime.datetime.fromtimestamp(self.NOW - secs_ago, datetime.timezone.utc).isoformat().replace("+00:00", "Z")
        return {"id": cid, "created_at": at, "body": body}

    def test_earliest_claim_in_the_window_wins(self):
        cs = [self.c(1, 30, "job-runner claim: host=NOTE id=bbb"), self.c(2, 20, "job-runner claim: host=PC id=aaa"),
              self.c(3, 10, "ふつうのコメント")]
        self.assertEqual(jr.claim_winner(cs, self.NOW), "bbb")

    def test_old_claims_from_an_earlier_round_do_not_win(self):
        cs = [self.c(1, 3600, "job-runner claim: host=NOTE id=old"), self.c(2, 5, "job-runner claim: host=PC id=new")]
        self.assertEqual(jr.claim_winner(cs, self.NOW), "new")
        self.assertIsNone(jr.claim_winner([self.c(1, 3600, "job-runner claim: host=X id=old")], self.NOW))

    def test_same_second_is_decided_by_comment_id(self):
        cs = [self.c(9, 5, "job-runner claim: host=PC id=later"), self.c(4, 5, "job-runner claim: host=NOTE id=first")]
        self.assertEqual(jr.claim_winner(cs, self.NOW), "first")

    def test_a_pc_only_takes_brains_it_can_run(self):
        self.assertTrue(jr.runnable_here("codex", set()))
        self.assertTrue(jr.runnable_here("free", {"free", "muse", "local"}))
        self.assertFalse(jr.runnable_here("codex", {"free", "muse", "local"}))
