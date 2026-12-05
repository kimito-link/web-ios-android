"""dispatch.py の --brain codex（OpenAI Codex CLI）の単体テスト。実行: python -m unittest docs/ai-workflows/tools/test_dispatch_codex.py
codex は起動しない（コマンドの組み立て・順番・失敗の合図・push 止めだけを見る）。
なぜ要るか: Codex は Claude の週間上限と別の財布（ChatGPT の定額）で動く「手を動かす係」の先頭。
既定モデルが外れる（PC の config.toml の既定は ChatGPT ログインで model_not_found）・安全装置を外すフラグが
混ざる・push 止めが Codex の環境変数フィルタで消える、のどれかが起きると、黙って失敗するか、勝手に push される。"""
import importlib.util, json, os, shlex, subprocess, sys, tempfile, time, unittest

spec = importlib.util.spec_from_file_location("dispatch", os.path.join(os.path.dirname(__file__), "dispatch.py"))
dispatch = importlib.util.module_from_spec(spec)
spec.loader.exec_module(dispatch)


class CodexBuild(unittest.TestCase):
    def test_pins_a_chatgpt_login_model(self):
        cmd, _, model = dispatch.build("codex", "do x", "", None)
        self.assertEqual(model, "gpt-5.6-sol")
        self.assertEqual(cmd[:4], ["codex", "exec", "-m", "gpt-5.6-sol"])

    def test_sandbox_stays_on(self):
        cmd, _, _ = dispatch.build("codex", "do x", "", None)
        self.assertIn("workspace-write", cmd)
        for bad in ("--dangerously-bypass-approvals-and-sandbox", "danger-full-access", "--yolo"):
            self.assertNotIn(bad, cmd)

    def test_screen_tools_are_switched_off(self):
        # 2026-11-12 PC: 書き込みを断られた Codex が computer-use で git-gui.exe を動かそうとした。無人では画面に触らせない。
        cmd, _, _ = dispatch.build("codex", "do x", "", None)
        self.assertEqual(cmd[cmd.index("--disable") + 1], "plugins")
        self.assertIn("mcp_servers.node_repl.enabled=false", cmd)
        self.assertEqual(cmd[-1], "do x")

    def test_runs_in_the_real_repo_with_C(self):
        # -C が無いと .git への書き込みを断られ、Codex が .git-codex に偽のコミットを作って「済み」と言った（2026-11-12 PC）。
        with tempfile.TemporaryDirectory() as d:
            cmd, _, _ = dispatch.build("codex", "do x", "", None, d)
            self.assertEqual(cmd[cmd.index("-C") + 1], os.path.abspath(d))

    def test_fake_git_copy_is_a_failure(self):
        with tempfile.TemporaryDirectory() as d:
            self.assertFalse(dispatch.codex_fake_git(d))
            os.mkdir(os.path.join(d, ".git-copy"))
            self.assertTrue(dispatch.codex_fake_git(d))

    def test_first_in_auto_chain(self):
        # 2026-11-12: Claude の週枠を空けるため、定額で別財布の Codex を先頭に置く。
        self.assertEqual(dispatch.AUTO_CHAIN[0], "codex")
        self.assertIn("codex", dispatch.TIMEOUTS)

    def test_codex_failures_fall_through(self):
        for msg in ('{"error":{"code":"model_not_found"}}', "You've hit your usage limit. Try again at 13:07."):
            self.assertTrue(any(m in msg for m in dispatch.FAIL_MARKS), msg)


class LocalOllamaUrl(unittest.TestCase):
    def test_default_is_this_pc_and_can_point_at_the_company_gpu(self):
        os.environ.pop("DISPATCH_OLLAMA_URL", None)
        _, env, _ = dispatch.build("local", "do x", "", None)
        self.assertEqual(env["ANTHROPIC_BASE_URL"], "http://127.0.0.1:11434")
        os.environ["DISPATCH_OLLAMA_URL"] = "http://besttrust:11434"
        try:
            _, env, _ = dispatch.build("local", "do x", "", None)
            self.assertEqual(env["ANTHROPIC_BASE_URL"], "http://besttrust:11434")
        finally:
            os.environ.pop("DISPATCH_OLLAMA_URL", None)


class PushBlockSurvivesEnvFilter(unittest.TestCase):
    def test_git_config_parameters_alone_blocks_push(self):
        # Codex は名前に KEY を含む環境変数（GIT_CONFIG_KEY_n）を落としてからコマンドを打つ。
        # それが落ちても GIT_CONFIG_PARAMETERS だけで push 先が潰れることを、本物の git で確かめる。
        env = {}
        dispatch.block_outward(env)
        filtered = {k: v for k, v in env.items() if not any(w in k.upper() for w in ("KEY", "TOKEN", "SECRET"))}
        self.assertIn("GIT_CONFIG_PARAMETERS", filtered)
        run_env = dict(os.environ, **filtered)
        for k in [k for k in run_env if k.startswith("GIT_CONFIG_KEY_") or k.startswith("GIT_CONFIG_VALUE_") or k == "GIT_CONFIG_COUNT"]:
            run_env.pop(k)
        with tempfile.TemporaryDirectory() as d:
            subprocess.run(["git", "init", "-q", d], check=True)
            r = subprocess.run(["git", "-C", d, "config", "--get-regexp", "pushinsteadof"], env=run_env, capture_output=True, text=True)
            self.assertIn("no-push-from-dispatch", r.stdout)


class CodexLimitRecord(unittest.TestCase):
    """2026-12-05 りんく「Codex もバランスよく使いたい」: 枠切れの Codex を毎回起動して1〜2分空回りさせず、
    戻ったら自動で先頭に戻す。文面は openai/codex codex-rs/protocol/src/error.rs（UsageLimitReachedError）から取った。"""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.path = os.path.join(self.tmp.name, "codex-quota.json")
        self.now = time.mktime((2026, 12, 5, 10, 0, 0, 0, 0, -1))  # 手元の時刻で 12/5 10:00

    def tearDown(self):
        self.tmp.cleanup()

    def test_limit_texts_english_and_japanese(self):
        for msg in ("You’ve hit your usage limit. Try again at 3:07 PM.",
                    "You've hit your usage limit. To get more access now, send a request to your admin or try again later.",
                    "Your workspace is out of credits. Ask your workspace owner to refill in order to continue.",
                    "You hit your spend cap set by the owner of your workspace. Ask an owner to increase your spend cap to continue.",
                    "使用制限に達しました。続行するには、ワークスペースの利用設定を確認してください"):
            self.assertTrue(dispatch.codex_limit_hit(msg), msg)
        self.assertFalse(dispatch.codex_limit_hit("All tests passed. Committed abc123."))

    def test_task_text_is_not_a_limit(self):
        # codex exec は依頼文をそのまま出力に写す。Codex の枠の話をする仕事が「枠切れ」に見えてはいけない。
        prompt = "Task: handle the case where Codex says 使用制限に達しました"
        self.assertFalse(dispatch.codex_limit_hit("user\n" + prompt + "\ncodex\ndone", prompt))

    def test_reset_time_same_day_and_other_day(self):
        at = dispatch.codex_reset_at("You’ve hit your usage limit. Try again at 3:07 PM.", self.now)
        self.assertEqual(time.localtime(at)[:5], (2026, 12, 5, 15, 7))
        at = dispatch.codex_reset_at("... or try again at Dec 8th, 2026 9:30 AM.", self.now)
        self.assertEqual(time.localtime(at)[:5], (2026, 12, 8, 9, 30))
        at = dispatch.codex_reset_at("Try again at 13:07.", self.now)  # 古い版の24時間表記（既存テストの文）
        self.assertEqual(time.localtime(at)[:5], (2026, 12, 5, 13, 7))
        at = dispatch.codex_reset_at("Try again at 9:00 AM.", self.now)  # 今日の時刻を過ぎている = 明日
        self.assertEqual(time.localtime(at)[:5], (2026, 12, 6, 9, 0))
        self.assertIsNone(dispatch.codex_reset_at("Try again later.", self.now))

    def test_known_reset_skips_until_then_back_to_first(self):
        until, known = dispatch.codex_remember_limit("You’ve hit your usage limit. Try again at 3:07 PM.", self.now, self.path)
        self.assertTrue(known)
        self.assertGreater(dispatch.codex_quota_wait(self.now + 60, self.path), 0)
        self.assertGreater(dispatch.codex_quota_wait(self.now + 60, self.path, named=True), 0)  # Codex が出した時刻は名指しでも待つ
        self.assertEqual(dispatch.codex_quota_wait(until + 1, self.path), 0)  # 過ぎたら何もしなくても使える

    def test_backoff_grows_and_has_a_cap(self):
        msg = "Your workspace is out of credits. Ask your workspace owner to refill in order to continue."
        waits, now = [], self.now
        for _ in range(7):
            until, known = dispatch.codex_remember_limit(msg, now, self.path)
            self.assertFalse(known)
            waits.append(until - now)
            now = until + 60  # 戻り時刻のあとにもう一度試してまた止まった
        self.assertEqual(waits[:5], [1800, 3600, 7200, 14400, 28800])
        self.assertEqual(waits[5:], [28800, 28800])

    def test_backoff_starts_over_after_a_quiet_day(self):
        msg = "You hit your spend cap set in your workspace."
        dispatch.codex_remember_limit(msg, self.now, self.path)
        dispatch.codex_remember_limit(msg, self.now + 1900, self.path)
        until, _ = dispatch.codex_remember_limit(msg, self.now + 3 * 86400, self.path)
        self.assertEqual(until - (self.now + 3 * 86400), 1800)

    def test_guessed_wait_does_not_stop_a_named_codex(self):
        dispatch.codex_remember_limit("You’ve hit your usage limit. Try again later.", self.now, self.path)
        self.assertGreater(dispatch.codex_quota_wait(self.now + 60, self.path), 0)
        self.assertEqual(dispatch.codex_quota_wait(self.now + 60, self.path, named=True), 0)

    def test_full_window_reset_from_usage_when_text_has_none(self):
        usage = {"short": {"used": 100.0, "window_minutes": 300, "resets_at": self.now + 5000}, "weekly": None}
        until, known = dispatch.codex_remember_limit("You’ve hit your usage limit. Try again later.", self.now, self.path, usage)
        self.assertTrue(known)
        self.assertEqual(until, self.now + 5000)

    def test_success_clears_the_record(self):
        dispatch.codex_remember_limit("Try again later. hit your usage limit", self.now, self.path)
        dispatch.codex_clear_limit(self.path)
        self.assertEqual(dispatch.codex_quota_wait(self.now, self.path), 0)


def _rollout(home, lines, day=("2026", "12", "05")):
    d = os.path.join(home, "sessions", *day)
    os.makedirs(d, exist_ok=True)
    p = os.path.join(d, "rollout-2026-12-05T09-00-00-x.jsonl")
    with open(p, "w", encoding="utf-8") as f:
        f.write("\n".join(json.dumps(x) for x in lines) + "\n")
    return p


class CodexShareForRinku(unittest.TestCase):
    """自動が Codex の枠を食い尽くして、りんくが Codex アプリを手で使う分が無くならないように。
    形は openai/codex codex-rs/protocol/src/protocol.rs の TokenCountEvent.rate_limits（primary/secondary の
    used_percent・window_minutes・resets_at）。"""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.home = self.tmp.name
        self.now = time.time()

    def tearDown(self):
        self.tmp.cleanup()
        for k in ("DISPATCH_CODEX_SHORT_MAX_PCT", "DISPATCH_CODEX_WEEKLY_MAX_PCT"):
            os.environ.pop(k, None)

    def snap(self, short, weekly, short_reset=3600, weekly_reset=86400):
        return {"timestamp": "x", "type": "event_msg", "payload": {"type": "token_count", "info": None, "rate_limits": {
            "primary": {"used_percent": short, "window_minutes": 300, "resets_at": int(self.now + short_reset)},
            "secondary": {"used_percent": weekly, "window_minutes": 10080, "resets_at": int(self.now + weekly_reset)}}}}

    def test_reads_latest_snapshot(self):
        _rollout(self.home, [self.snap(10, 20), {"type": "event_msg", "payload": {"type": "token_count", "rate_limits": None}}, self.snap(42, 55)])
        u = dispatch.codex_usage(self.now, self.home)
        self.assertEqual((u["short"]["used"], u["weekly"]["used"]), (42.0, 55.0))
        self.assertIsNone(dispatch.codex_share_reason(u))

    def test_over_the_line_leaves_codex_to_rinku(self):
        _rollout(self.home, [self.snap(75, 10)])
        self.assertIn("5時間", dispatch.codex_share_reason(dispatch.codex_usage(self.now, self.home)))
        _rollout(self.home, [self.snap(10, 85)])
        self.assertIn("週", dispatch.codex_share_reason(dispatch.codex_usage(self.now, self.home)))

    def test_lines_can_be_changed_by_env(self):
        _rollout(self.home, [self.snap(75, 10)])
        os.environ["DISPATCH_CODEX_SHORT_MAX_PCT"] = "90"
        self.assertIsNone(dispatch.codex_share_reason(dispatch.codex_usage(self.now, self.home)))
        os.environ["DISPATCH_CODEX_SHORT_MAX_PCT"] = "nonsense"  # 読めない値は既定（70%）
        self.assertIsNotNone(dispatch.codex_share_reason(dispatch.codex_usage(self.now, self.home)))

    def test_passed_reset_counts_as_empty(self):
        _rollout(self.home, [self.snap(99, 99, short_reset=-60, weekly_reset=-60)])
        u = dispatch.codex_usage(self.now, self.home)
        self.assertEqual((u["short"]["used"], u["weekly"]["used"]), (0.0, 0.0))

    def test_unreadable_usage_changes_nothing(self):
        self.assertIsNone(dispatch.codex_usage(self.now, self.home))  # sessions フォルダが無い
        _rollout(self.home, [{"type": "event_msg", "payload": {"type": "token_count", "rate_limits": {"primary": None}}}, "not json"])
        self.assertIsNone(dispatch.codex_usage(self.now, self.home))
        self.assertIsNone(dispatch.codex_share_reason(None))


class CodexRunOne(unittest.TestCase):
    """run_one の中で: 止め中は0秒で飛ばす／しきい値は auto だけ／枠切れの出力を記録する。Codex 本体は起動しない。"""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.saved = (dispatch.CODEX_QUOTA_FILE, dispatch.CODEX_NAMED, dispatch.RUNS, dispatch.codex_usage, dispatch.build)
        dispatch.CODEX_QUOTA_FILE = os.path.join(self.tmp.name, "codex-quota.json")
        dispatch.RUNS = self.tmp.name
        dispatch.codex_usage = lambda *a, **k: None

    def tearDown(self):
        (dispatch.CODEX_QUOTA_FILE, dispatch.CODEX_NAMED, dispatch.RUNS, dispatch.codex_usage, dispatch.build) = self.saved
        self.tmp.cleanup()

    def fake_codex(self, text):
        dispatch.build = lambda brain, task, allowed, model=None, cwd=None: (
            [sys.executable, "-c", "print(%r)" % text], dict(os.environ), "gpt-test")

    def test_limited_codex_is_skipped_without_starting(self):
        dispatch.quota_record_write(dispatch.CODEX_QUOTA_FILE, {"until": time.time() + 3600, "known": True})
        dispatch.build = lambda *a, **k: self.fail("Codex must not start while it is limited")
        ok, info, _, _ = dispatch.run_one("codex", "do x", self.tmp.name, "", 60)
        self.assertIsNone(ok)
        self.assertIn("usage limit", info)

    def test_share_line_only_for_auto(self):
        dispatch.codex_usage = lambda *a, **k: {"short": {"used": 80.0, "window_minutes": 300, "resets_at": None}, "weekly": None}
        dispatch.CODEX_NAMED = False
        dispatch.build = lambda *a, **k: self.fail("auto must leave Codex to rinku above the line")
        ok, info, _, _ = dispatch.run_one("codex", "do x", self.tmp.name, "", 60)
        self.assertIsNone(ok)
        self.assertIn("手作業", info)
        dispatch.CODEX_NAMED = True  # りんくが --brain codex と名指しした
        self.fake_codex("done")
        ok, _, _, _ = dispatch.run_one("codex", "do x", self.tmp.name, "", 60)
        self.assertTrue(ok)

    def test_limit_output_is_recorded_and_success_clears(self):
        self.fake_codex("You\u2019ve hit your usage limit. To get more access now, send a request to your admin or try again later.")
        ok, _, _, _ = dispatch.run_one("codex", "do x", self.tmp.name, "", 60)
        self.assertFalse(ok)
        self.assertGreater(dispatch.codex_quota_wait(path=dispatch.CODEX_QUOTA_FILE), 0)
        dispatch.quota_record_write(dispatch.CODEX_QUOTA_FILE, {"until": time.time() - 1, "known": False, "strikes": 1})
        self.fake_codex("done")
        ok, _, _, _ = dispatch.run_one("codex", "do x", self.tmp.name, "", 60)
        self.assertTrue(ok)
        self.assertFalse(os.path.exists(dispatch.CODEX_QUOTA_FILE))

    def test_quota_report_lists_codex(self):
        dispatch.quota_record_write(dispatch.CODEX_QUOTA_FILE, {"until": time.time() + 600, "known": False, "strikes": 1, "reason": "x"})
        lines = dispatch.quota_report()
        self.assertTrue(lines[0].startswith("codex: 止め中"))
        self.assertTrue(any(l.startswith("claude-api") for l in lines))


class CodexSandboxWriteDenied(unittest.TestCase):
    """#340: Codex の Windows サンドボックスが作業フォルダの下への書き込みを断った（rc=0・変更なし）。
    枠切れと混ぜず権限の失敗として記録し、Windows では公式の代わり（unelevated）で1回だけやり直す。"""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.saved = (dispatch.CODEX_QUOTA_FILE, dispatch.CODEX_NAMED, dispatch.RUNS, dispatch.codex_usage, dispatch.build,
                      dispatch.CODEX_WINDOWS_SANDBOX)
        dispatch.CODEX_QUOTA_FILE = os.path.join(self.tmp.name, "codex-quota.json")
        dispatch.RUNS = self.tmp.name
        dispatch.codex_usage = lambda *a, **k: None
        dispatch.CODEX_NAMED = True
        dispatch.CODEX_WINDOWS_SANDBOX = None
        self.work = os.path.join(self.tmp.name, "work")
        os.mkdir(self.work)
        subprocess.run(["git", "init", "-q", self.work], check=True)
        subprocess.run(["git", "-C", self.work, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q",
                        "--allow-empty", "-m", "base"], check=True)

    def tearDown(self):
        (dispatch.CODEX_QUOTA_FILE, dispatch.CODEX_NAMED, dispatch.RUNS, dispatch.codex_usage, dispatch.build,
         dispatch.CODEX_WINDOWS_SANDBOX) = self.saved
        self.tmp.cleanup()

    def fake_codex(self, text, touch=None):
        code = "print(%r)" % text
        if touch:
            code += "; open(%r, 'w').write('x')" % touch
        dispatch.build = lambda brain, task, allowed, model=None, cwd=None: (
            [sys.executable, "-c", code], dict(os.environ), "gpt-test")

    DENIED = "apply_patch: Failed to write file C:\\w\\docs\\ai-workflows\\tools\\dispatch.py"

    def test_denied_write_with_nothing_changed_fails_as_permission_not_limit(self):
        self.fake_codex(self.DENIED)
        ok, _, out, _ = dispatch.run_one("codex", "do x", self.work, "", 60)
        self.assertFalse(ok)
        self.assertIn(dispatch.CODEX_DENIED_TAG, out)
        self.assertFalse(os.path.exists(dispatch.CODEX_QUOTA_FILE), "a refused write is not a usage limit")
        recs = dispatch.codex_recent_denied()
        self.assertEqual(len(recs), 1)
        self.assertEqual(recs[0]["sandbox"], "default")
        self.assertIn("Failed to write file", recs[0]["lines"][0])
        self.assertTrue(any("書き込み拒否" in l for l in dispatch.quota_report()))

    def test_denied_line_then_real_change_is_left_to_verify(self):
        # Codex が一度断られても別の手で書けたなら、権限の失敗にしない（合否は --verify が決める）。
        self.fake_codex(self.DENIED, touch=os.path.join(self.work, "done.txt"))
        ok, _, out, _ = dispatch.run_one("codex", "do x", self.work, "", 60)
        self.assertTrue(ok)
        self.assertNotIn(dispatch.CODEX_DENIED_TAG, out)

    def test_task_text_is_not_a_denial(self):
        self.assertFalse(dispatch.codex_write_denied("Task: fix 'Failed to write file' in dispatch",
                                                     "Task: fix 'Failed to write file' in dispatch"))
        self.assertTrue(dispatch.codex_write_denied("error: Failed to write file x"))

    def test_retry_only_once_and_only_on_windows(self):
        out = "x\n" + dispatch.codex_denied_note(self.work, None)
        self.assertTrue(dispatch.codex_should_retry_unelevated(out, None, is_windows=True))
        self.assertFalse(dispatch.codex_should_retry_unelevated(out, None, is_windows=False))
        self.assertFalse(dispatch.codex_should_retry_unelevated(out, "unelevated", is_windows=True))
        self.assertFalse(dispatch.codex_should_retry_unelevated("usage limit", None, is_windows=True))

    def test_fallback_mode_reaches_the_command_and_keeps_the_sandbox(self):
        dispatch.build = self.saved[4]
        cmd, _, _ = dispatch.build("codex", "do x", "", None, self.work)
        self.assertNotIn("windows.sandbox=unelevated", cmd)
        dispatch.CODEX_WINDOWS_SANDBOX = "unelevated"
        cmd, _, _ = dispatch.build("codex", "do x", "", None, self.work)
        self.assertEqual(cmd[cmd.index("windows.sandbox=unelevated") - 1], "-c")
        self.assertIn("workspace-write", cmd)
        self.assertEqual(cmd[-1], "do x")
        for bad in ("--dangerously-bypass-approvals-and-sandbox", "danger-full-access"):
            self.assertNotIn(bad, cmd)

    def test_main_retries_once_with_unelevated(self):
        seen = []
        saved = (dispatch.run_one, dispatch.codex_should_retry_unelevated)
        def fake_run_one(brain, task, cwd, allowed, timeout, model=None):
            seen.append(dispatch.CODEX_WINDOWS_SANDBOX)
            if dispatch.CODEX_WINDOWS_SANDBOX is None:
                return False, "rc=0", dispatch.codex_denied_note(cwd, None), "gpt-test"
            return True, "rc=0", "done", "gpt-test"
        dispatch.run_one = fake_run_one
        dispatch.codex_should_retry_unelevated = lambda out, mode=None: saved[1](out, mode, is_windows=True)
        argv = sys.argv
        sys.argv = ["dispatch.py", "--brain", "codex", "--cwd", self.work, "--verify", "true", "add a test"]
        try:
            rc = dispatch.main()
        finally:
            sys.argv = argv
            dispatch.run_one, dispatch.codex_should_retry_unelevated = saved
        self.assertEqual(rc, 0)
        self.assertEqual(seen, [None, "unelevated"])


if __name__ == "__main__":
    unittest.main()
