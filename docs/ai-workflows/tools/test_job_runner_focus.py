"""job-runner.py が「枠を集めるリポ」の Issue を先に取るかの単体テスト。
実行: python -m unittest docs/ai-workflows/tools/test_job_runner_focus.py
なぜ要るか（2026-12-29 りんく「リソースを全部健康診断にまわしたい」「ノートPCのリソースも」）: 両PCの job-runner は
検索の順に Issue を取っていたので、WEB健康診断の仕事があってもほかのリポの仕事が先に走っていた。
順番だけを変え、ほかのリポの Issue は消さない・急ぎのラベルはどのリポでも先、を守る。"""
import importlib.util, json, os, sys, tempfile, unittest
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

spec = importlib.util.spec_from_file_location("job_runner", os.path.join(os.path.dirname(__file__), "job-runner.py"))
jr = importlib.util.module_from_spec(spec)
spec.loader.exec_module(jr)


def issue(repo, num, labels=()):
    return {"number": num, "repository_url": "https://api.github.com/repos/kimito-link/%s" % repo,
            "labels": [{"name": l} for l in labels]}


FOCUS = {"focus_repos": ["kimito-link/web-health-check-app"], "urgent_labels": ["urgent"]}


class OrderIssues(unittest.TestCase):
    def test_focus_repo_comes_before_others(self):
        items = [issue("line-bot", 1), issue("web-health-check-app", 2), issue("web-ios-android", 3)]
        got = [i["number"] for i in jr.order_issues(items, FOCUS)]
        self.assertEqual(got, [2, 1, 3])

    def test_urgent_label_in_any_repo_comes_first(self):
        items = [issue("web-health-check-app", 2), issue("line-bot", 1, ["agy", "URGENT"])]
        got = [i["number"] for i in jr.order_issues(items, FOCUS)]
        self.assertEqual(got, [1, 2])

    def test_nothing_is_dropped_and_ties_keep_search_order(self):
        items = [issue("a", 1), issue("b", 2), issue("web-health-check-app", 3), issue("web-health-check-app", 4)]
        got = [i["number"] for i in jr.order_issues(items, FOCUS)]
        self.assertEqual(got, [3, 4, 1, 2])

    def test_empty_focus_keeps_the_old_order(self):
        items = [issue("a", 1), issue("web-health-check-app", 2)]
        got = [i["number"] for i in jr.order_issues(items, {"focus_repos": [], "urgent_labels": []})]
        self.assertEqual(got, [1, 2])


class LoadFocus(unittest.TestCase):
    def test_missing_or_broken_file_means_no_focus(self):
        self.assertEqual(jr.load_focus("/nonexistent/job-focus.json"), {"focus_repos": [], "urgent_labels": []})
        with tempfile.NamedTemporaryFile("w", suffix=".json", delete=False) as f:
            f.write("{broken")
        try:
            self.assertEqual(jr.load_focus(f.name)["focus_repos"], [])
        finally:
            os.remove(f.name)

    def test_checked_in_file_points_at_web_health_check(self):
        focus = jr.load_focus()
        self.assertIn("kimito-link/web-health-check-app", focus["focus_repos"])
        self.assertIn("kimito-link/web-health-check-lp", focus["focus_repos"])

    def test_intake_uses_the_order(self):
        # intake_issues 自体が並べ替えを通すこと（関数を足しただけで呼んでいない、を止める）
        import inspect
        self.assertIn("order_issues(items, load_focus())", inspect.getsource(jr.intake_issues))


if __name__ == "__main__":
    unittest.main()
