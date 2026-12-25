"""dispatch.py の --brain agy（Antigravity CLI headless）の単体テスト。実行: python -m unittest docs/ai-workflows/tools/test_dispatch_agy.py
agy は起動しない（コマンドの組み立てと結果の判定だけを見る）。
なぜ要るか: --dangerously-skip-permissions は拒否リストを無視して push まで通した（2026-10-21 PC 実測）。
誰かが「止まるから」と足した瞬間にここで落とす。"""
import importlib.util, os, unittest, unittest.mock

spec = importlib.util.spec_from_file_location("dispatch", os.path.join(os.path.dirname(__file__), "dispatch.py"))
dispatch = importlib.util.module_from_spec(spec)
spec.loader.exec_module(dispatch)


class AgyBuild(unittest.TestCase):
    def test_never_skips_permissions(self):
        cmd, _, _ = dispatch.build("agy", "do x", "", None)
        self.assertFalse(any("skip-permissions" in c or "always-approve" in c for c in cmd))

    def test_headless_json_with_default_model(self):
        cmd, _, model = dispatch.build("agy", "do x", "", None)
        self.assertEqual(model, dispatch.AGY_DEFAULT_MODEL)
        self.assertIn("-p", cmd)
        self.assertEqual(cmd[cmd.index("--model") + 1], dispatch.AGY_DEFAULT_MODEL)
        self.assertEqual(cmd[cmd.index("--output-format") + 1], "json")

    def test_task_gets_one_command_per_call_preamble(self):
        cmd, _, _ = dispatch.build("agy", "do x", "", None)
        prompt = cmd[cmd.index("-p") + 1]
        self.assertTrue(prompt.startswith(dispatch.AGY_PREAMBLE) and prompt.endswith("do x"))

    def test_prompt_is_one_line_for_cmd_exe(self):
        # 2026-11-18: cmd.exe cut the prompt at the first newline; the task body and --model never reached agy.
        cmd, _, _ = dispatch.build("agy", "line1\nline2\r\nline3", "", None)
        prompt = cmd[cmd.index("-p") + 1]
        self.assertNotIn("\n", prompt)
        self.assertNotIn("\r", prompt)
        self.assertTrue(prompt.endswith("line3"))

    def test_model_override(self):
        cmd, _, model = dispatch.build("agy", "do x", "", "gemini-4-argon-medium")
        self.assertEqual(model, "gemini-4-argon-medium")
        self.assertIn("gemini-4-argon-medium", cmd)

    def test_in_auto_chain_after_free_before_the_credit(self):
        # 2026-12-13: Claude 枠も AI Pro の定額。数日で戻り余りは消えるので、無料の free の後・月のクレジットより前
        # 2026-12-15: free が先頭に移り、agy は同じ定額の neon の次
        c = dispatch.AUTO_CHAIN
        self.assertGreater(c.index("agy"), c.index("free"))
        self.assertEqual(c.index("agy"), c.index("neon") + 1)
        self.assertLess(c.index("agy"), c.index("claude-api"))

    def test_outward_block_applies(self):
        env = {}
        dispatch.block_outward(env)
        self.assertIn("pushInsteadOf", " ".join(v for k, v in env.items() if k.startswith("GIT_CONFIG_KEY_")))


class AgyQuota(unittest.TestCase):
    # 2026-11-12 PC 実測の枠切れの文（全モデル同じ残り時間）。分かっている枠切れで毎回 20 秒使わず、すぐ次の頭脳へ回す。
    OUT = "Individual quota reached for this model. Resets in 76h3m. (429 RESOURCE_EXHAUSTED)"

    def test_pools_are_recorded_separately(self):
        # 2026-11-18 PC: Claude pool 429 while Gemini answered; the Gemini fallback must not be skipped by the Claude record.
        self.assertEqual(dispatch.agy_pool("claude-sonnet-5-5-medium"), "claude")
        self.assertEqual(dispatch.agy_pool("gemini-4-argon-medium"), "gemini-4-argon")
        self.assertEqual(dispatch.agy_pool("gemini-4-argon-high"), "gemini-4-argon")  # 考える深さは同じ枠
        self.assertEqual(dispatch.agy_pool(None), "claude")
        self.assertNotEqual(dispatch.agy_quota_file("claude-opus-5-5-medium"), dispatch.agy_quota_file("gemini-4-argon-medium"))

    def test_parse_reset(self):
        self.assertEqual(dispatch.agy_reset_seconds(self.OUT), 76 * 3600 + 3 * 60)
        self.assertEqual(dispatch.agy_reset_seconds("Resets in 45m"), 45 * 60)
        self.assertIsNone(dispatch.agy_reset_seconds("some other error"))

    def test_remember_then_skip_until_reset(self):
        import tempfile
        with tempfile.TemporaryDirectory() as d:
            path = os.path.join(d, "q.json")
            self.assertEqual(dispatch.agy_quota_wait(now=1000, path=path), 0)  # 記録なし＝止めない
            dispatch.agy_remember_reset(self.OUT, now=1000, path=path)
            self.assertEqual(dispatch.agy_quota_wait(now=1000 + 3600, path=path), 75 * 3600 + 3 * 60)
            self.assertEqual(dispatch.agy_quota_wait(now=1000 + 77 * 3600, path=path), 0)  # 戻ったら通す


class AgyStatus(unittest.TestCase):
    def test_success(self):
        self.assertEqual(dispatch.agy_status('{"status": "SUCCESS", "result": "ok"}'), "SUCCESS")

    def test_last_status_wins(self):
        self.assertEqual(dispatch.agy_status('{"status":"RUNNING"}\n{"status":"ERROR"}'), "ERROR")

    def test_success_with_denied_action_is_detected(self):
        # 2026-10-21 PC 実測の形（status は SUCCESS だが何もしていない）
        out = ('jetski: no output produced \u2014 a tool required the "command" permission that headless mode cannot '
               'prompt for, so it was auto-denied.\n'
               '{"status":"SUCCESS","response":"","num_turns":1,"denied_actions":[{"action":"command","display_name":"RunCommand"}]}')
        self.assertEqual(dispatch.agy_status(out), "SUCCESS")
        self.assertTrue(dispatch.agy_denied(out))
        self.assertTrue(any(m in out for m in dispatch.FAIL_MARKS))

    def test_empty_denied_list_is_fine(self):
        self.assertFalse(dispatch.agy_denied('{"status":"SUCCESS","denied_actions":[]}'))

    def test_claude_pool_exhaustion_falls_back_to_gemini(self):
        out = 'AGY_ERROR: {"status":"RESOURCE_EXHAUSTED","error_code":429}'  # 2026-10-21 PC 実測の形
        self.assertTrue(dispatch.agy_pool_exhausted(out, "claude-opus-5-5-medium"))
        self.assertFalse(dispatch.agy_pool_exhausted(out, "gemini-4-argon-medium"))  # Gemini 側も尽きたらやり直さない
        self.assertFalse(dispatch.agy_pool_exhausted('{"status":"ERROR"}', "claude-opus-5-5-medium"))
        self.assertTrue(dispatch.AGY_FALLBACK_MODEL.startswith("gemini-"))
        # 2026-11-25: Gemini 側のやり直しは Neon（Google が Argon の後継に指定・PC 実測で SUCCESS）。古い Argon に戻さない。
        self.assertTrue(dispatch.AGY_FALLBACK_MODEL.startswith("gemini-4-neon-"))

    def test_no_json_is_none(self):
        self.assertIsNone(dispatch.agy_status("plain text, rc 0"))



class NeonInAutoChain(unittest.TestCase):
    """2026-11-27: Neon on the AI Pro flat fee goes 2nd in auto (after codex), as an alias of agy with a fixed model."""

    def test_right_after_codex(self):
        c = dispatch.AUTO_CHAIN
        self.assertEqual(c.index("neon"), c.index("codex") + 1)
        self.assertLess(c.index("neon"), c.index("claude-api"))

    def test_alias_is_agy_on_the_gemini_pool(self):
        real, model = dispatch.BRAIN_ALIASES["neon"]
        self.assertEqual(real, "agy")
        self.assertTrue(model.startswith("gemini-4-neon-"))
        self.assertTrue(dispatch.agy_pool(model).startswith("gemini-4-neon"))
        self.assertIn(real, dispatch.TIMEOUTS)

    def test_argon_429_does_not_stop_neon(self):
        # 2026-11-27 PC: an Argon 429 kept in the one "gemini" record skipped Neon for days while Neon was free
        self.assertNotEqual(dispatch.agy_quota_file("gemini-4-argon-medium"), dispatch.agy_quota_file("gemini-4-neon-medium"))
        import tempfile
        with tempfile.TemporaryDirectory() as d, unittest.mock.patch.object(dispatch, "RUNS", d):
            dispatch.agy_remember_reset("RESOURCE_EXHAUSTED ... Resets in 162h", model="gemini-4-argon-medium", now=1000)
            self.assertGreater(dispatch.agy_quota_wait(model="gemini-4-argon-medium", now=1000 + 60), 0)
            self.assertEqual(dispatch.agy_quota_wait(model="gemini-4-neon-medium", now=1000 + 60), 0)

    def test_not_skipped_by_the_claude_pool_record(self):
        # the dashboard's "agy" row follows the Claude pool; a spent Claude pool must not skip Neon
        self.assertNotEqual(dispatch.BRAIN_RECORD_ID.get("neon"), "agy")

    def test_main_runs_agy_with_the_neon_model(self):
        import sys
        from unittest import mock
        calls = []

        def fake_run_one(brain, task, cwd, allowed, timeout, model=None):
            calls.append((brain, model))
            return True, "ok", "done", model

        argv = ["dispatch.py", "--brain", "neon", "--cwd", os.getcwd(), "--verify", "true", "add a unit test for x"]
        with mock.patch.object(dispatch, "run_one", fake_run_one), mock.patch.object(sys, "argv", argv):
            rc = dispatch.main()
        self.assertEqual(rc, 0)
        self.assertEqual(calls, [("agy", dispatch.BRAIN_ALIASES["neon"][1])])



class AgyUsageWins(unittest.TestCase):
    """2026-12-25 PC: records said Neon/Carbon were spent until 12/29 while `agy usage` showed Gemini at 100% (both
    answered SUCCESS), and the Claude record had expired while that pool was at 0%. The live usage line wins."""

    USAGE = ("Gemini Models\tWeekly Limit Remaining\t100%\t2026-12-29T09:31:00Z\n"
             "Gemini Models\tFive Hour Limit Remaining\t100%\t2026-12-25T07:13:40Z\n"
             "Claude and GPT models\tWeekly Limit Remaining\t0%\t2026-12-29T09:31:39Z\n"
             "Claude and GPT models\tFive Hour Limit Remaining\tdisabled\n")

    def test_parse(self):
        p = dispatch.agy_usage_parse(self.USAGE)
        self.assertEqual(p["gemini"]["remaining"], 100.0)
        self.assertEqual(p["claude"]["remaining"], 0.0)
        self.assertGreater(p["claude"]["reset"], 0)
        self.assertEqual(dispatch.agy_usage_parse("garbage"), {})

    def test_stale_gemini_record_is_dropped(self):
        import tempfile
        with tempfile.TemporaryDirectory() as d, unittest.mock.patch.object(dispatch, "RUNS", d):
            dispatch.agy_remember_reset("RESOURCE_EXHAUSTED Resets in 100h", model="gemini-4-neon-medium", now=1000)
            usage = dispatch.agy_usage_parse(self.USAGE)
            self.assertEqual(dispatch.agy_quota_wait_live("gemini-4-neon-medium", now=2000, usage=usage), 0)
            self.assertEqual(dispatch.agy_quota_wait(model="gemini-4-neon-medium", now=2000), 0)  # record removed

    def test_spent_claude_pool_without_record_is_skipped(self):
        import tempfile
        with tempfile.TemporaryDirectory() as d, unittest.mock.patch.object(dispatch, "RUNS", d):
            usage = dispatch.agy_usage_parse(self.USAGE)
            now = usage["claude"]["reset"] - 3600
            self.assertEqual(dispatch.agy_quota_wait_live("claude-opus-5-5-medium", now=now, usage=usage), 3600)
            self.assertGreater(dispatch.agy_quota_wait(model="claude-opus-5-5-medium", now=now), 0)  # recorded

    def test_family_429_after_the_reading_is_kept(self):
        # Cross review 12/25: one Gemini row covers every family, so a neon 429 inside the cache window must not be
        # erased by the older reading; a reading taken after the record may drop it.
        import tempfile
        import time as _t
        with tempfile.TemporaryDirectory() as d, unittest.mock.patch.object(dispatch, "RUNS", d):
            now = _t.time()
            usage = dict(dispatch.agy_usage_parse(self.USAGE), _at=now - 60)
            dispatch.agy_remember_reset("RESOURCE_EXHAUSTED Resets in 5h", model="gemini-4-neon-medium", now=now)
            self.assertGreater(dispatch.agy_quota_wait_live("gemini-4-neon-medium", now=now, usage=usage), 0)
            usage["_at"] = now + 60
            self.assertEqual(dispatch.agy_quota_wait_live("gemini-4-neon-medium", now=now + 61, usage=usage), 0)

    def test_reset_counts_only_the_spent_limits(self):
        text = ("Claude and GPT models\tWeekly Limit Remaining\t40%\t2026-12-29T09:31:39Z\n"
                "Claude and GPT models\tFive Hour Limit Remaining\t0%\t2026-12-25T07:00:00Z\n")
        p = dispatch.agy_usage_parse(text)["claude"]
        self.assertEqual(p["remaining"], 0.0)
        self.assertEqual(p["reset"], dispatch.datetime.datetime(2026, 12, 25, 7, tzinfo=dispatch.datetime.timezone.utc).timestamp())

    def test_unreadable_usage_keeps_the_record(self):
        import tempfile
        with tempfile.TemporaryDirectory() as d, unittest.mock.patch.object(dispatch, "RUNS", d):
            dispatch.agy_remember_reset("RESOURCE_EXHAUSTED Resets in 2h", model="claude-opus-5-5-medium", now=1000)
            self.assertGreater(dispatch.agy_quota_wait_live("claude-opus-5-5-medium", now=1060, usage={}), 0)

    def test_usage_is_cached_and_failures_give_empty(self):
        import tempfile
        calls = []

        class R:
            returncode = 0
            stdout = AgyUsageWins.USAGE

        def fake(*a, **k):
            calls.append(1)
            return R()
        with tempfile.TemporaryDirectory() as d, unittest.mock.patch.object(dispatch, "RUNS", d):
            self.assertIn("gemini", dispatch.agy_usage(now=1000, run=fake))
            dispatch.agy_usage(now=1100, run=fake)
            self.assertEqual(len(calls), 1)

            def boom(*a, **k):
                raise OSError("no agy")
            self.assertEqual(dispatch.agy_usage(now=1000 + dispatch.AGY_USAGE_CACHE_SEC + 1, run=boom), {})


class AgyGeminiFallbacks(unittest.TestCase):
    def test_every_free_gemini_family_is_tried_after_a_claude_429(self):
        fams = [dispatch.agy_pool(m) for m in dispatch.AGY_GEMINI_FALLBACKS]
        self.assertEqual(dispatch.AGY_GEMINI_FALLBACKS[0], dispatch.AGY_FALLBACK_MODEL)
        self.assertEqual(len(set(fams)), len(fams))  # one try per quota family
        self.assertIn("gemini-helium-medium", dispatch.AGY_GEMINI_FALLBACKS)  # helium's slug has no "4-" (agy models, 12/25)
        self.assertTrue(all(m.startswith("gemini-") for m in dispatch.AGY_GEMINI_FALLBACKS))

    def test_main_walks_the_fallbacks_until_one_runs(self):
        import sys
        from unittest import mock
        calls = []

        def fake_run_one(brain, task, cwd, allowed, timeout, model=None):
            calls.append(model)
            if model is None or model.startswith("claude"):
                return False, "429", 'AGY_ERROR: {"status":"RESOURCE_EXHAUSTED"}', model or dispatch.AGY_DEFAULT_MODEL
            if model == dispatch.AGY_GEMINI_FALLBACKS[0]:
                return None, "Antigravity quota spent", "", None
            return True, "done", '{"status":"SUCCESS"}', model
        argv = ["dispatch.py", "--brain", "agy", "--verify", "true", "task"]
        with mock.patch.object(dispatch, "run_one", side_effect=fake_run_one), mock.patch.object(sys, "argv", argv):
            try:
                dispatch.main()
            except SystemExit:
                pass
        self.assertEqual(calls[1:3], dispatch.AGY_GEMINI_FALLBACKS[:2])
        self.assertEqual(len(calls), 3)


class AgyReReview(unittest.TestCase):
    """Second cross review (12/25, neon + grok on fb32310)."""

    def _main(self, fake):
        import sys
        from unittest import mock
        argv = ["dispatch.py", "--brain", "agy", "--verify", "true", "task"]
        with mock.patch.object(dispatch, "run_one", side_effect=fake), mock.patch.object(sys, "argv", argv):
            try:
                dispatch.main()
            except SystemExit:
                pass

    def test_a_skipped_claude_pool_still_walks_the_gemini_families(self):
        calls = []

        def fake(brain, task, cwd, allowed, timeout, model=None):
            calls.append(model)
            if model is None or model.startswith("claude"):
                return None, "Antigravity quota spent, resets in 96h00m", "", None
            return True, "done", '{"status":"SUCCESS"}', model
        self._main(fake)
        self.assertEqual(calls[1], dispatch.AGY_GEMINI_FALLBACKS[0])
        self.assertEqual(len(calls), 2)

    def test_the_word_in_the_task_or_verify_is_not_a_429(self):
        out = ("# brain=agy model=gemini-4-neon-medium cwd=x\n# task: handle RESOURCE_EXHAUSTED\n\n"
               '{"status":"SUCCESS"}\n# verify (pytest): rc=1\nRESOURCE_EXHAUSTED test failed\n')
        self.assertFalse(dispatch.agy_quota_hit(out))
        self.assertTrue(dispatch.agy_quota_hit('# brain=agy\n# task: t\n\nAGY_ERROR: {"status":"RESOURCE_EXHAUSTED"}'))
        calls = []

        def fake(brain, task, cwd, allowed, timeout, model=None):
            calls.append(model)
            if model is None or model.startswith("claude"):
                return False, "429", 'AGY_ERROR: {"status":"RESOURCE_EXHAUSTED"}', model or dispatch.AGY_DEFAULT_MODEL
            return False, "verify failed", out, model
        self._main(fake)
        self.assertEqual(len(calls), 2)  # a real failure on neon stops the walk

    def test_a_passed_reset_does_not_keep_the_pool_stopped(self):
        import tempfile
        with tempfile.TemporaryDirectory() as d, unittest.mock.patch.object(dispatch, "RUNS", d):
            dispatch.agy_remember_reset("RESOURCE_EXHAUSTED Resets in 100h", model="claude-opus-5-5-medium", now=1000)
            usage = {"claude": {"remaining": 0.0, "reset": 1500}}
            self.assertEqual(dispatch.agy_quota_wait_live("claude-opus-5-5-medium", now=2000, usage=usage), 0)
            self.assertEqual(dispatch.agy_quota_wait(model="claude-opus-5-5-medium", now=2000), 0)

    def test_an_old_cache_file_without_the_reading_time_still_has_it(self):
        import tempfile
        import os
        with tempfile.TemporaryDirectory() as d, unittest.mock.patch.object(dispatch, "RUNS", d):
            dispatch.quota_record_write(os.path.join(d, "agy-usage.json"),
                                        {"at": 1000, "pools": {"gemini": {"remaining": 100.0, "reset": 0}}})
            self.assertEqual(dispatch.agy_usage(now=1100)["_at"], 1000)


if __name__ == "__main__":
    unittest.main()
