"""dispatch.py の --brain codex（OpenAI Codex CLI）の単体テスト。実行: python -m unittest docs/ai-workflows/tools/test_dispatch_codex.py
codex は起動しない（コマンドの組み立て・順番・失敗の合図・push 止めだけを見る）。
なぜ要るか: Codex は Claude の週間上限と別の財布（ChatGPT の定額）で動く「手を動かす係」の先頭。
既定モデルが外れる（PC の config.toml の既定は ChatGPT ログインで model_not_found）・安全装置を外すフラグが
混ざる・push 止めが Codex の環境変数フィルタで消える、のどれかが起きると、黙って失敗するか、勝手に push される。"""
import importlib.util, json, os, shlex, subprocess, sys, tempfile, time, unittest, unittest.mock

spec = importlib.util.spec_from_file_location("dispatch", os.path.join(os.path.dirname(__file__), "dispatch.py"))
dispatch = importlib.util.module_from_spec(spec)
spec.loader.exec_module(dispatch)


class CodexBuild(unittest.TestCase):
    def test_pins_a_chatgpt_login_model(self):
        # The model comes from this login's catalog (~/.codex/models_cache.json); it is always pinned with -m.
        # A fake home keeps the result off this PC's real catalog.
        with tempfile.TemporaryDirectory() as home:
            os.makedirs(os.path.join(home, ".codex"))
            with open(os.path.join(home, ".codex", "models_cache.json"), "w", encoding="utf-8") as f:
                json.dump({"models": [{"slug": "gpt-reserve"}, {"slug": "gpt-5.6-luna"}]}, f)
            with unittest.mock.patch.dict(os.environ, {"HOME": home, "USERPROFILE": home}):
                cmd, _, model = dispatch.build("codex", "do x", "", None)
        self.assertEqual(model, "gpt-5.6-luna")
        self.assertEqual(cmd[:4], ["codex", "exec", "-m", model])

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
        # 2026-11-12: Claude の週枠を空けるため、定額で別財布の Codex を先頭に置いた。
        # 2026-12-15: お金のかからない free を先頭へ。Codex は free が通せなかった仕事を受ける2番目。
        # 2026-12-16: 期限で戻る Grok の枠が先頭、free が2番目、Codex は3番目。
        # 2026-12-25: さくらの無料枠（月で消え・課金しない）を free の次へ。Codex は4番目。
        self.assertEqual(dispatch.AUTO_CHAIN[3], "codex")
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


def _rollout(home, lines, day=("2026", "12", "05"), name="rollout-2026-12-05T09-00-00-x.jsonl"):
    d = os.path.join(home, "sessions", *day)
    os.makedirs(d, exist_ok=True)
    p = os.path.join(d, name)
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
        self.saved_use = dispatch.CODEX_RUN_USE_FILE
        dispatch.CODEX_RUN_USE_FILE = os.path.join(self.home, "codex-run-use.jsonl")  # この PC の実測を読まない

    def tearDown(self):
        dispatch.CODEX_RUN_USE_FILE = self.saved_use
        self.tmp.cleanup()
        for k in ("DISPATCH_CODEX_SHORT_MAX_PCT", "DISPATCH_CODEX_WEEKLY_MAX_PCT"):
            os.environ.pop(k, None)

    def test_default_line_leaves_room_for_one_job(self):
        # 2026-12-05 会社PC: 1件（約14分）で5時間枠 59% → 100%。70% 弱で始めると、りんくの分が残らなかった。
        self.assertEqual(dispatch.codex_short_cap()[0], 50.0)
        _rollout(self.home, [self.snap(55, 10)])
        self.assertIn("5時間", dispatch.codex_share_reason(dispatch.codex_usage(self.now, self.home)))
        _rollout(self.home, [self.snap(45, 10)])
        self.assertIsNone(dispatch.codex_share_reason(dispatch.codex_usage(self.now, self.home)))

    def test_line_follows_measured_use_per_job(self):
        u = lambda x: {"short": {"used": x, "window_minutes": 300, "resets_at": 111}}
        self.assertEqual(dispatch.codex_run_use_record(u(59), u(100)), 41.0)
        self.assertEqual(dispatch.codex_short_cap()[1], "既定")  # 1件では決めない
        dispatch.codex_run_use_record(u(10), u(20))
        dispatch.codex_run_use_record(u(20), u(30))
        cap, how = dispatch.codex_short_cap()
        self.assertEqual(cap, 60.0)  # 100 - 30（りんくの分）- 中央値 10
        self.assertIn("中央値", how)
        # 窓がまたいだ・読めない回は記録しない
        self.assertIsNone(dispatch.codex_run_use_record(u(90), {"short": {"used": 5, "window_minutes": 300, "resets_at": 999}}))
        self.assertIsNone(dispatch.codex_run_use_record(None, u(5)))
        os.environ["DISPATCH_CODEX_SHORT_MAX_PCT"] = "40"
        self.assertEqual(dispatch.codex_short_cap(), (40.0, "環境変数"))

    def test_run_use_is_read_like_quota(self):
        # #393 2026-12-05 会社PC: --quota は前 0%・後 13% なのに、記録は 80 → 80（古い枠の値）だった。
        t0 = self.now
        iso = lambda e: time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(e))
        stale = self.snap(80, 10, short_reset=-60)  # 前の窓は戻り時刻を過ぎている＝0%
        stale["timestamp"] = iso(t0 - 3600)
        _rollout(self.home, [stale])
        before = dispatch.codex_usage(t0, self.home)
        self.assertEqual(before["short"]["used"], 0.0)
        # 終わった直後に Codex がまだ新しい値を書いていない（同じ古い記録しか読めない）→ 記録しない
        self.assertIsNone(dispatch.codex_run_use_record(before, dispatch.codex_usage(t0 + 900, self.home), started=t0))
        # 仕事中に新しい窓の値（13%）が書かれた → 0 → 13 を記録
        later = self.snap(13, 12, short_reset=18000)
        later["timestamp"] = iso(t0 + 600)
        _rollout(self.home, [stale, later])
        after = dispatch.codex_usage(t0 + 900, self.home)
        self.assertEqual(dispatch.codex_run_use_record(before, after, started=t0), 13.0)
        # 仕事の途中で窓が切り替わった（前は 80% のまま有効だった）→ 差に意味が無いので記録しない
        mid = dict(before["short"], used=80.0, reset_passed=False)
        self.assertIsNone(dispatch.codex_run_use_record({"short": mid}, after, started=t0))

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
        os.environ["DISPATCH_CODEX_SHORT_MAX_PCT"] = "nonsense"  # 読めない値は既定（50%）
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

    def iso(self, offset):
        return time.strftime("%Y-%m-%dT%H:%M:%S.123Z", time.gmtime(self.now + offset))

    def test_stale_mtime_file_with_newer_timestamp_wins(self):
        # 2026-12-05 会社PC: デスクトップが開きっぱなしの rollout は Windows で更新時刻が進まない。
        # 更新時刻の新しい5件だけを見ると外れて「読めない」になった。行の timestamp で選ぶ。
        old = self.snap(5, 16)
        old["timestamp"] = self.iso(-60)
        desk = _rollout(self.home, [old], name="rollout-2026-12-05T02-33-49-desktop.jsonl")
        os.utime(desk, (self.now - 6 * 3600, self.now - 6 * 3600))
        for i in range(6):  # 新しく更新された exec の rollout（中身は古い記録）
            s = self.snap(90, 90)
            s["timestamp"] = self.iso(-3600 - i)
            _rollout(self.home, [s], name="rollout-2026-12-05T0%d-00-00-exec.jsonl" % (3 + i))
        u = dispatch.codex_usage(self.now, self.home)
        self.assertEqual((u["short"]["used"], u["weekly"]["used"]), (5.0, 16.0))

    def test_null_only_newest_files_fall_back_and_report_reached(self):
        good = self.snap(0, 16)
        good["timestamp"] = self.iso(-1800)
        _rollout(self.home, [good], name="rollout-2026-12-05T02-33-49-desktop.jsonl")
        for i in range(6):
            _rollout(self.home, [{"timestamp": self.iso(-60 + i), "type": "event_msg", "payload": {"type": "token_count", "rate_limits": {
                "limit_id": "premium", "primary": None, "secondary": None,
                "rate_limit_reached_type": "workspace_owner_credits_depleted"}}}],
                name="rollout-2026-12-05T1%d-00-00-exec.jsonl" % i)
        u = dispatch.codex_usage(self.now, self.home)
        self.assertEqual((u["short"]["used"], u["weekly"]["used"]), (0.0, 16.0))
        rec = dispatch.codex_rate_limit_records(self.home)
        self.assertEqual(rec["reached"][0], "workspace_owner_credits_depleted")
        saved = dispatch.CODEX_QUOTA_FILE
        try:
            dispatch.CODEX_QUOTA_FILE = os.path.join(self.home, "none.json")
            lines = dispatch.quota_report(self.now, self.home)
        finally:
            dispatch.CODEX_QUOTA_FILE = saved
        self.assertTrue(any("workspace_owner_credits_depleted" in l for l in lines))
        self.assertTrue(any("週枠 16%" in l for l in lines))

    def test_reached_older_than_usable_is_not_reported(self):
        cut = {"timestamp": self.iso(-3600), "type": "event_msg", "payload": {"type": "token_count", "rate_limits": {
            "primary": None, "secondary": None, "rate_limit_reached_type": "workspace_owner_credits_depleted"}}}
        good = self.snap(3, 4)
        good["timestamp"] = self.iso(-60)
        _rollout(self.home, [cut, good])
        self.assertIsNone(dispatch.codex_rate_limit_records(self.home)["reached"])

    def test_iso_timestamps(self):
        self.assertEqual(dispatch._iso_epoch("1970-01-01T00:00:10.500Z"), 10.5)
        self.assertEqual(dispatch._iso_epoch("1970-01-01T09:00:10+09:00"), 10.0)
        self.assertIsNone(dispatch._iso_epoch("x"))
        self.assertIsNone(dispatch._iso_epoch(None))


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


def ev(**kw):
    return json.dumps(kw, ensure_ascii=False)


def cmd_item(output, exit_code=0):
    return ev(type="item.completed", item={"id": "i1", "type": "command_execution", "command": "x",
                                           "aggregated_output": output, "exit_code": exit_code,
                                           "status": "completed" if exit_code == 0 else "failed"})


# dispatch.py の CODEX_LIMIT_MARKS の行を Codex が表示したときの、実際のログ 1782 行目と同じ形（2026-12-05 16:56 PC）。
SOURCE_LINE = 'CODEX_LIMIT_MARKS = ["hit your usage limit", "Your workspace is out of credits", "hit your spend cap",\n' \
              '              "model_not_found", "hit your usage limit",\n' \
              '              "index.lock\': Permission denied",'


class CodexOwnWordsOnly(unittest.TestCase):
    """#339: Codex が読んだファイルの中身・コマンドの出力・Codex の作文は「枠切れ」「失敗」の印にしない。
    印にするのは codex exec --json の error / turn.failed イベント（openai/codex exec_events.rs）と、JSON でない行だけ。"""

    def success_reading_source(self):
        return "\n".join([ev(type="thread.started", thread_id="t"), ev(type="turn.started"), cmd_item(SOURCE_LINE),
                          ev(type="item.completed", item={"id": "i2", "type": "agent_message",
                                                          "text": "hit your usage limit の判定を直した。model_not_found も見る。"}),
                          ev(type="turn.completed", usage={"input_tokens": 1, "cached_input_tokens": 0, "output_tokens": 1})])

    def test_reading_dispatch_source_is_not_a_limit(self):
        out = self.success_reading_source()
        self.assertFalse(dispatch.codex_limit_hit(out))
        self.assertFalse(dispatch.fail_marked("codex", out))

    def test_real_limit_event_is_caught(self):
        for out in (ev(type="error", message="You\u2019ve hit your usage limit. Try again at 3:07 PM."),
                    ev(type="turn.failed", error={"message": "Your workspace is out of credits. Ask your workspace owner to refill in order to continue."})):
            out = self.success_reading_source() + "\n" + out
            self.assertTrue(dispatch.codex_limit_hit(out), out)  # run_one は codex_limit_hit 側で失敗にする
            self.assertIn("usage limit" if "usage" in out.splitlines()[-1] else "out of credits",
                          dispatch.codex_limit_reason(dispatch.codex_own_text(out)))

    def test_startup_error_on_stderr_is_caught(self):
        # --json でも、セッション前のエラー（認証・モデル）は JSON でない行で出る。
        self.assertTrue(dispatch.fail_marked("codex", 'Error: unexpected status 404: {"error":{"code":"model_not_found"}}'))

    def test_tool_only_mark_needs_a_failed_command(self):
        self.assertFalse(dispatch.fail_marked("codex", cmd_item("fatal: Unable to create '.git/index.lock': Permission denied", 0)))
        self.assertTrue(dispatch.fail_marked("codex", cmd_item("fatal: Unable to create '.git/index.lock': Permission denied", 128)))

    def test_human_format_log_reads_error_lines_and_the_end(self):
        human = "exec\ncat dispatch.py\n succeeded in 3ms:\n" + SOURCE_LINE + "\ncodex\ndone\ntokens used\n120"
        self.assertFalse(dispatch.codex_limit_hit(human))
        self.assertTrue(dispatch.codex_limit_hit(human + "\nERROR: You've hit your usage limit. Try again later."))

    def test_write_failures_and_final_message(self):
        out = "\n".join([ev(type="item.completed", item={"id": "f", "type": "file_change", "status": "failed",
                                                          "changes": [{"path": "docs/ai-workflows/tools/x.py", "kind": "add"}]}),
                         ev(type="item.completed", item={"id": "f2", "type": "file_change", "status": "completed",
                                                         "changes": [{"path": "ok.txt", "kind": "add"}]}),
                         ev(type="item.completed", item={"id": "m", "type": "agent_message", "text": "done"})])
        self.assertEqual(dispatch.codex_write_failures(out), ["docs/ai-workflows/tools/x.py"])
        self.assertEqual(dispatch.codex_final_message(out), "done")
        self.assertEqual(dispatch.codex_write_failures(self.success_reading_source()), [])

    def test_runs_with_json_events(self):
        cmd, _, _ = dispatch.build("codex", "do x", "", None)
        self.assertIn("--json", cmd)
        self.assertEqual(cmd[-1], "do x")


class CodexRunOneOwnWords(unittest.TestCase):
    """run_one 全体で: ソースを読んだ成功は成功のまま・止めない／書き込み拒否は失敗だが枠切れにしない。"""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.saved = (dispatch.CODEX_QUOTA_FILE, dispatch.CODEX_NAMED, dispatch.RUNS, dispatch.codex_usage, dispatch.build)
        dispatch.CODEX_QUOTA_FILE = os.path.join(self.tmp.name, "codex-quota.json")
        dispatch.RUNS = self.tmp.name
        dispatch.CODEX_NAMED = True
        dispatch.codex_usage = lambda *a, **k: None

    def tearDown(self):
        (dispatch.CODEX_QUOTA_FILE, dispatch.CODEX_NAMED, dispatch.RUNS, dispatch.codex_usage, dispatch.build) = self.saved
        self.tmp.cleanup()

    def fake(self, lines):
        dispatch.build = lambda brain, task, allowed, model=None, cwd=None: (
            [sys.executable, "-c", "import sys; sys.stdout.write(%r)" % ("\n".join(lines) + "\n")], dict(os.environ), "gpt-test")

    def test_success_that_read_the_source_stays_a_success(self):
        self.fake([cmd_item(SOURCE_LINE), ev(type="item.completed", item={"id": "m", "type": "agent_message", "text": "done"})])
        ok, _, out, _ = dispatch.run_one("codex", "do x", self.tmp.name, "", 60)
        self.assertTrue(ok)
        self.assertFalse(os.path.exists(dispatch.CODEX_QUOTA_FILE))
        self.assertIn("# codex final message:\ndone", out)

    def test_refused_write_fails_without_a_limit_record(self):
        self.fake([ev(type="item.completed", item={"id": "f", "type": "file_change", "status": "failed",
                                                   "changes": [{"path": ".claude/hooks/x.mjs", "kind": "add"}]})])
        ok, _, out, _ = dispatch.run_one("codex", "do x", self.tmp.name, "", 60)
        self.assertFalse(ok)
        self.assertIn("WRITE REFUSED", out)
        self.assertFalse(os.path.exists(dispatch.CODEX_QUOTA_FILE))

    def test_limit_event_is_recorded_with_codex_words_as_reason(self):
        self.fake([cmd_item(SOURCE_LINE), ev(type="turn.failed", error={"message": "You've hit your usage limit. Try again at 3:07 PM."})])
        ok, _, _, _ = dispatch.run_one("codex", "do x", self.tmp.name, "", 60)
        self.assertFalse(ok)
        rec = dispatch.quota_record_read(dispatch.CODEX_QUOTA_FILE)
        self.assertTrue(rec["known"])
        self.assertTrue(rec["reason"].startswith("You've hit your usage limit"), rec["reason"])


class CodexWriteProbe(unittest.TestCase):
    """#340 の切り分け道具は Windows 専用。ほかの OS では何も作らずに終わる。"""

    @unittest.skipIf(os.name == "nt", "Windows では本当に codex を動かすため")
    def test_does_nothing_off_windows(self):
        r = subprocess.run([sys.executable, os.path.join(os.path.dirname(__file__), "codex-write-probe.py")],
                           capture_output=True, text=True, timeout=60)
        self.assertEqual(r.returncode, 0)
        self.assertIn("skipped", json.loads(r.stdout))


if __name__ == "__main__":
    unittest.main()
