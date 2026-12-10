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

    def test_build_uses_opencode(self):
        cmd, _, model = dispatch.build("free", "do x", "", "opencode/a-free")
        self.assertEqual(cmd[:4], ["opencode", "run", "-m", "opencode/a-free"])


class FreeInAuto(unittest.TestCase):
    def test_free_right_after_the_flat_fee_brains(self):
        # 定額（codex・neon）が先、その次に無料の free。月のクレジット（claude-api）や弱い頭脳より前
        c = dispatch.AUTO_CHAIN
        self.assertEqual(c.index("free"), c.index("neon") + 1)
        self.assertLess(c.index("free"), c.index("claude-api"))
        self.assertLess(c.index("free"), c.index("sakura"))

if __name__ == "__main__":
    unittest.main()
