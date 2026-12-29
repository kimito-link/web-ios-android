"""dispatch.codex_model: Codex のモデルはログインの一覧 (~/.codex/models_cache.json) から選ぶ (2026-12-29 ノートPC)。"""
import json, os, sys, tempfile, unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import dispatch


class CodexModel(unittest.TestCase):
    def pick(self, data):
        with tempfile.TemporaryDirectory() as d:
            p = os.path.join(d, "models_cache.json")
            with open(p, "w", encoding="utf-8") as f:
                f.write(data if isinstance(data, str) else json.dumps(data))
            return dispatch.codex_model(p)

    def test_only_luna_offered(self):
        self.assertEqual(self.pick({"models": [{"slug": "gpt-reserve"}, {"slug": "gpt-5.6-luna"}]}), "gpt-5.6-luna")

    def test_prefers_sol(self):
        self.assertEqual(self.pick({"models": [{"slug": "gpt-5.6-luna"}, {"slug": "gpt-5.6-sol"}]}), "gpt-5.6-sol")

    def test_unknown_gpt5_used(self):
        self.assertEqual(self.pick({"models": [{"slug": "codex-auto-review"}, {"slug": "gpt-5.7-sol"}]}), "gpt-5.7-sol")

    def test_missing_or_broken_falls_back(self):
        self.assertEqual(dispatch.codex_model(os.path.join(tempfile.gettempdir(), "no-such-dir-x", "m.json")),
                         dispatch.CODEX_DEFAULT_MODEL)
        self.assertEqual(self.pick("{broken"), dispatch.CODEX_DEFAULT_MODEL)
        self.assertEqual(self.pick({"models": [{"slug": 5}, "x", None]}), dispatch.CODEX_DEFAULT_MODEL)
        with tempfile.TemporaryDirectory() as d:
            p = os.path.join(d, "m.json")
            with open(p, "wb") as f:
                f.write(b"\xff\xfe{")
            self.assertEqual(dispatch.codex_model(p), dispatch.CODEX_DEFAULT_MODEL)


if __name__ == "__main__":
    unittest.main()
