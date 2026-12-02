"""dispatch.py の fail_marked が、頭脳自身の作文や依頼文の中の決まり文句で「枠切れ」と誤判定しないかの単体テスト。
実行: python -m unittest docs/ai-workflows/tools/test_dispatch_failmarks.py
なぜ要るか: 2026-12-02、Antigravity が #273 をテスト通過で直し status=SUCCESS を返したのに「全頭脳失敗」にされ、キューが止まった。"""
import importlib.util, json, os, unittest

spec = importlib.util.spec_from_file_location("dispatch", os.path.join(os.path.dirname(__file__), "dispatch.py"))
dispatch = importlib.util.module_from_spec(spec)
spec.loader.exec_module(dispatch)


class FailMarks(unittest.TestCase):
    def test_agy_success_response_text_is_not_scanned(self):
        out = json.dumps({"status": "SUCCESS", "response": "gh の一覧が rate limit や API Error で失敗したら止めるようにした"}, ensure_ascii=False)
        self.assertFalse(dispatch.fail_marked("agy", out))

    def test_agy_error_is_still_caught(self):
        self.assertTrue(dispatch.fail_marked("agy", 'RESOURCE_EXHAUSTED\n{"status": "ERROR", "response": ""}'))

    def test_agy_success_with_quota_text_outside_the_response_is_caught(self):
        self.assertTrue(dispatch.fail_marked("agy", 'quota exceeded\n{"status": "SUCCESS", "response": "ok"}'))

    def test_other_brains_unchanged(self):
        self.assertTrue(dispatch.fail_marked("grok", "API Error 500"))
        self.assertFalse(dispatch.fail_marked("grok", "done"))


if __name__ == "__main__":
    unittest.main()
