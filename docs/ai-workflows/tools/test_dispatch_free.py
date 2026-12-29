"""dispatch.py の --brain free（今タダのモデルを probe の順位で使う）の単体テスト。実行: python -m unittest docs/ai-workflows/tools/test_dispatch_free.py
opencode は起動しない。なぜ要るか: free は「無料の名前だけ」「試して通った順」が前提。有料の名前が混ざると気づかず課金され、
順位ファイルが古いまま使い続けると消えたモデルを呼び続ける。"""
import datetime, importlib.util, json, os, tempfile, unittest

spec = importlib.util.spec_from_file_location("dispatch", os.path.join(os.path.dirname(__file__), "dispatch.py"))
dispatch = importlib.util.module_from_spec(spec)
spec.loader.exec_module(dispatch)
UTC = datetime.timezone.utc
NOW = datetime.datetime(2026, 12, 10, 3, 0, tzinfo=UTC)


def rank_file(at, models):
    f = tempfile.NamedTemporaryFile("w", suffix=".json", delete=False, encoding="utf-8")
    json.dump({"at": at, "models": models}, f)
    f.close()
    return f.name


class FreePool(unittest.TestCase):
    def test_uses_passing_models_in_rank_order(self):
        p = rank_file("2026-12-10T01:00:00Z", [{"model": "opencode/a-free", "ok": True}, {"model": "openrouter/b:free", "ok": False},
                                               {"model": "openrouter/c:free", "ok": True}])
        self.assertEqual(dispatch.free_pool(NOW, p), ["opencode/a-free", "openrouter/c:free"])

    def test_stale_or_missing_rank_falls_back(self):
        p = rank_file("2026-11-01T00:00:00Z", [{"model": "opencode/a-free", "ok": True}])
        self.assertEqual(dispatch.free_pool(NOW, p), dispatch.FREE_FALLBACK_POOL)
        self.assertEqual(dispatch.free_pool(NOW, "/nonexistent.json"), dispatch.FREE_FALLBACK_POOL)

    def test_fallback_pool_is_free_names_only(self):
        self.assertTrue(all(dispatch.is_free_model(m) for m in dispatch.FREE_FALLBACK_POOL))

    def test_paid_model_name_is_refused(self):
        ok, info, _, _ = dispatch.run_one("free", "x", ".", "", 10, "openrouter/z-ai/glm-5.3-flash")
        self.assertIsNone(ok)
        self.assertIn("not a free model", info)

    def test_auto_never_moves_to_pay_per_token_glm(self):
        # 2026-12-20: 無料の頭脳が全部落ちても、従量課金の glm へは自動で移らない（名指しのときだけ）
        self.assertIn("glm", dispatch.AUTO_CHAIN)
        dispatch.ALLOW_METERED = False
        ok, info, _, _ = dispatch.run_one("glm", "x", ".", "", 10)
        self.assertIsNone(ok)
        self.assertIn("pay-per-token", info)

    def test_build_uses_opencode(self):
        cmd, _, model = dispatch.build("free", "do x", "", "opencode/a-free")
        self.assertEqual(cmd[:4], ["opencode", "run", "-m", "opencode/a-free"])


class AIHubMixFree(unittest.TestCase):
    """AIHubMix は鍵を渡す接続先。-free で終わる名前以外を通すと課金の道が開くので、名前と設定の両方で止める。"""
    def test_only_dash_free_names_count_as_free(self):
        self.assertTrue(dispatch.is_free_model("aihubmix/coding-glm-5.4-free"))
        self.assertFalse(dispatch.is_free_model("aihubmix/coding-glm-5.4"))
        self.assertFalse(dispatch.is_free_model("aihubmix/gpt-5.5"))

    def test_paid_name_is_refused_before_running(self):
        ok, info, _, _ = dispatch.run_one("free", "x", ".", "", 5, model="aihubmix/glm-5.3")
        self.assertIsNone(ok)
        self.assertIn("refusing", info)

    def test_config_references_the_key_and_never_inlines_it(self):
        os.environ["AIHUBMIX_API_KEY"] = "sk-should-not-appear"
        try:
            conf = dispatch.aihubmix_opencode_config("coding-glm-5.4-free")
        finally:
            os.environ.pop("AIHUBMIX_API_KEY")
        prov = conf["provider"]["aihubmix"]
        self.assertEqual(prov["options"]["apiKey"], "{env:AIHUBMIX_API_KEY}")
        self.assertEqual(prov["options"]["baseURL"], dispatch.AIHUBMIX_BASE_URL)
        self.assertNotIn("sk-should-not-appear", json.dumps(conf))
        self.assertIn("coding-glm-5.4-free", prov["models"])

    def test_build_adds_the_provider_for_aihubmix(self):
        os.environ.pop("OPENCODE_CONFIG_CONTENT", None)
        _, env, cmd = dispatch.build("free", "do x", "", "aihubmix/coding-glm-5.4-free")
        conf = json.loads(env["OPENCODE_CONFIG_CONTENT"])
        self.assertIn("coding-glm-5.4-free", conf["provider"]["aihubmix"]["models"])
        self.assertIn("aihubmix/coding-glm-5.4-free", cmd)

    def test_probe_lists_only_dash_free_ids(self):
        import importlib.util
        spec = importlib.util.spec_from_file_location("probe", os.path.join(os.path.dirname(os.path.abspath(__file__)), "probe-free-models.py"))
        probe = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(probe)
        listing = {"data": [{"id": "coding-glm-5.4-free"}, {"id": "coding-glm-5.4"}, {"id": "gpt-5.5-free"},
                            {"id": "meta-llama/llama-3.1-8b-instruct:free"}, {"model_id": "xiaomi-mimo-v2.6-pro-free"}]}
        self.assertEqual(probe.aihubmix_free_ids(listing),
                         ["aihubmix/coding-glm-5.4-free", "aihubmix/gpt-5.5-free", "aihubmix/xiaomi-mimo-v2.6-pro-free"])
        # 名前が -free でも、値段が付いた行と文章を書けない種類（decision）は入れない
        listing = {"data": [{"model_id": "a-free", "pricing": {"input": 0, "output": 0}, "types": "llm"},
                            {"model_id": "b-free", "pricing": {"input": 0.5, "output": 2}, "types": "llm"},
                            {"model_id": "c-free", "pricing": {"input": 0, "output": 0}, "types": "decision"}]}
        self.assertEqual(probe.aihubmix_free_ids(listing), ["aihubmix/a-free"])
        env = probe.opencode_env("aihubmix/coding-glm-5.4-free")
        self.assertIn("aihubmix", json.loads(env["OPENCODE_CONFIG_CONTENT"])["provider"])


class KiloFree(unittest.TestCase):
    """Kilo Gateway は鍵を渡さない＝有料モデルは断られる、が前提。鍵が設定に混ざったら課金の道が開くので止める。"""
    def test_kilofree_names_count_as_free(self):
        self.assertTrue(dispatch.is_free_model("kilofree/kilo-auto/free"))
        self.assertTrue(dispatch.is_free_model("kilofree/reflection/beam-contributor"))
        self.assertFalse(dispatch.is_free_model("kilo/reflection/beam-contributor"))

    def test_config_never_carries_a_key(self):
        conf = dispatch.kilo_free_opencode_config("kilo-auto/free")
        prov = conf["provider"]["kilofree"]
        self.assertNotIn("apiKey", prov["options"])
        self.assertNotIn("KEY", json.dumps(conf).upper().replace("KILO-AUTO", ""))
        self.assertEqual(prov["options"]["baseURL"], dispatch.KILO_FREE_BASE_URL)
        self.assertIn("kilo-auto/free", prov["models"])

    def test_build_adds_the_provider_only_for_kilofree(self):
        _, env, _ = dispatch.build("free", "do x", "", "kilofree/kilo-auto/free")
        conf = json.loads(env["OPENCODE_CONFIG_CONTENT"])
        self.assertIn("kilo-auto/free", conf["provider"]["kilofree"]["models"])
        os.environ.pop("OPENCODE_CONFIG_CONTENT", None)
        _, env2, _ = dispatch.build("free", "do x", "", "opencode/a-free")
        self.assertNotIn("kilofree", env2.get("OPENCODE_CONFIG_CONTENT", ""))

    def test_guard_keeps_the_provider(self):
        env = {"OPENCODE_CONFIG_CONTENT": json.dumps(dispatch.kilo_free_opencode_config("kilo-auto/free"))}
        dispatch.opencode_guard(env)
        conf = json.loads(env["OPENCODE_CONFIG_CONTENT"])
        self.assertIn("kilofree", conf["provider"])
        self.assertIn("bash", conf["permission"])

    def test_guard_allows_the_scratch_folders_the_rules_name(self):
        # 2026-12-16 PC: BRIEF_RULES says github/_scratch, and OpenCode refused the mkdir there (sakura stopped)
        import tempfile
        root = os.path.join(tempfile.mkdtemp(), "github")
        repo_dir = os.path.join(root, "app")
        os.makedirs(repo_dir)
        env = {}
        dispatch.opencode_guard(env, repo_dir)
        ext = json.loads(env["OPENCODE_CONFIG_CONTENT"])["permission"]["external_directory"]
        self.assertEqual(ext.get(os.path.join(root, "_scratch", "app-dispatch", "*")), "allow")
        self.assertTrue(os.path.isdir(os.path.join(root, "_scratch", "app-dispatch")))  # made first: OpenCode asks for parent\\*
        self.assertEqual(ext.get(os.path.join(root, "_worktrees", "app", "*")), "allow")
        self.assertEqual(len(ext), 3)  # RUNS + this repo's two places; not all of _scratch / _worktrees (cross review 12/25)
        wt = os.path.join(root, "_worktrees", "app", "pr1", "src")
        self.assertIn(os.path.join(root, "_scratch", "app-dispatch"), dispatch.github_shared_dirs(wt))
        self.assertEqual(dispatch.github_shared_dirs(os.path.join(root, "_scratch", "x")), [])
        self.assertEqual(dispatch.github_shared_dirs(None), [])  # no guess from os.getcwd()
        env2 = {}
        dispatch.opencode_guard(env2, tempfile.mkdtemp())  # no github ancestor: only RUNS
        self.assertEqual(len(json.loads(env2["OPENCODE_CONFIG_CONTENT"])["permission"]["external_directory"]), 1)


class ProbeMerge(unittest.TestCase):
    def test_only_run_keeps_untried_models(self):
        spec2 = importlib.util.spec_from_file_location("probe", os.path.join(os.path.dirname(__file__), "probe-free-models.py"))
        probe = importlib.util.module_from_spec(spec2)
        spec2.loader.exec_module(probe)
        old = [{"model": "opencode/a-free", "ok": True, "secs": 9}, {"model": "kilofree/x", "ok": True, "secs": 1}]
        new = [{"model": "kilofree/x", "ok": False, "secs": 5}, {"model": "kilofree/y", "ok": True, "secs": 3}]
        got = probe.merge(old, new)
        self.assertEqual([r["model"] for r in got], ["kilofree/y", "opencode/a-free", "kilofree/x"])


class FreeInAuto(unittest.TestCase):
    def test_free_first(self):
        # 2026-12-15 りんく「無料のLLM 無料のAPIをフル活用したい」: お金のかからない free が先頭、定額（codex・neon・agy）はその後。
        # 月のクレジット（claude-api）や弱い頭脳より前
        c = dispatch.AUTO_CHAIN
        # 2026-12-16: 期限で戻り使わないと消える Grok Build の枠だけは free より前（test_dispatch_billing.py）
        self.assertEqual(c[:2], ["grok", "free"])
        self.assertLess(c.index("free"), c.index("codex"))
        self.assertLess(c.index("free"), c.index("claude-api"))
        self.assertLess(c.index("free"), c.index("sakura"))

if __name__ == "__main__":
    unittest.main()
