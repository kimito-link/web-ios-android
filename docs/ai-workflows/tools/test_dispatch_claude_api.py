"""dispatch.py の --brain claude-api と claude_credit.py（月 $200 の API クレジットで Agent SDK を動かす）の単体テスト。
実行: python -m unittest docs/ai-workflows/tools/test_dispatch_claude_api.py
なぜ要るか: このクレジットは Claude Code には効かない（公式）。鍵を PC 全体の ANTHROPIC_API_KEY に置くと、普段の Claude Code が
API キーへ切り替わり購入残高を使ってしまう。鍵は claude_credit.py の子プロセスにだけ渡す。使ってよい額は帳簿で守る。"""
import datetime, importlib.util, json, os, tempfile, unittest

HERE = os.path.dirname(__file__)


def load(name):
    spec = importlib.util.spec_from_file_location(name, os.path.join(HERE, name + ".py"))
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


dispatch = load("dispatch")
credit = load("claude_credit")
JST = credit.JST


def at(y, m, d, h=12):
    return datetime.datetime(y, m, d, h, tzinfo=JST)


class Cycle(unittest.TestCase):
    def test_bounds_after_and_before_grant_day(self):
        s, n = credit.cycle_bounds(at(2026, 12, 5))
        self.assertEqual((s.month, s.day, n.month, n.day), (11, 18, 12, 18))
        s, n = credit.cycle_bounds(at(2026, 12, 20))
        self.assertEqual((s.month, s.day, n.year, n.month), (12, 18, 2027, 1))
        s, _ = credit.cycle_bounds(at(2027, 1, 3))
        self.assertEqual((s.year, s.month), (2026, 12))

    def test_budget_rises_in_last_days(self):
        self.assertEqual(credit.budget_now(at(2026, 12, 5)), credit.BUDGET_USD)
        self.assertEqual(credit.budget_now(at(2026, 12, 15)), credit.LAST_DAYS_BUDGET_USD)


class Ledger(unittest.TestCase):
    def setUp(self):
        self.path = tempfile.mktemp(suffix=".jsonl")

    def tearDown(self):
        if os.path.exists(self.path):
            os.remove(self.path)

    def write(self, *recs):
        with open(self.path, "a", encoding="utf-8") as f:
            for when, cost in recs:
                f.write(json.dumps({"at": when.isoformat(), "cost_usd": cost}) + "\n")

    def test_only_this_cycle_counts(self):
        self.write((at(2026, 11, 10), 50), (at(2026, 11, 20), 30), (at(2026, 12, 1), 12.5))
        self.assertEqual(credit.spent_this_cycle(at(2026, 12, 5), self.path), 42.5)

    def test_over_budget_stops_and_under_passes(self):
        self.write((at(2026, 11, 20), 139))
        self.assertIsNone(credit.over_budget(at(2026, 12, 5), self.path))
        self.write((at(2026, 11, 21), 2))
        self.assertIn("上限", credit.over_budget(at(2026, 12, 5), self.path))
        # 付与日の4日前からは $195 まで使い切ってよい
        self.assertIsNone(credit.over_budget(at(2026, 12, 15), self.path))

    def test_missing_ledger_is_zero(self):
        self.assertEqual(credit.spent_this_cycle(at(2026, 12, 5), self.path), 0)


class Build(unittest.TestCase):
    def setUp(self):
        self.old = os.environ.get("ANTHROPIC_CREDIT_API_KEY")
        os.environ["ANTHROPIC_CREDIT_API_KEY"] = "sk-ant-test-secret-value-xxxxxxxxxxxx"

    def tearDown(self):
        os.environ.pop("ANTHROPIC_CREDIT_API_KEY", None)
        if self.old is not None:
            os.environ["ANTHROPIC_CREDIT_API_KEY"] = self.old

    def test_runs_sdk_script_with_deny_list_and_never_inlines_key(self):
        cmd, env, model = dispatch.build("claude-api", "do x", "Read,Edit,Bash", None, cwd=HERE)
        self.assertEqual(model, "claude-opus-5-5")
        self.assertTrue(cmd[1].endswith("claude_credit.py"))
        self.assertEqual(cmd[2], "run")
        self.assertIn("Bash(git push:*)", cmd[cmd.index("--disallowed") + 1])
        self.assertNotIn("sk-ant-test-secret", " ".join(cmd))

    def test_in_auto_chain_after_flat_fee_brains(self):
        chain = dispatch.AUTO_CHAIN
        self.assertLess(chain.index("neon"), chain.index("claude-api"))
        # 2026-12-25: sakura (free monthly pool, never bills) moved ahead of the flat fees; the credit stays after neon.
        self.assertLess(chain.index("sakura"), chain.index("claude-api"))

    def test_credit_first_only_in_last_days(self):
        path = tempfile.mktemp(suffix=".jsonl")
        self.assertEqual(dispatch.auto_chain(at(2026, 12, 5), path), dispatch.AUTO_CHAIN)
        self.assertEqual(dispatch.auto_chain(at(2026, 12, 15), path)[0], "claude-api")
        # 12/15 は Muse Ember の無料期間とも重なる: claude-api が先頭、muse がその次（test_dispatch_muse.py）
        self.assertEqual(dispatch.auto_chain(at(2026, 12, 15), path)[1], "muse")
        self.assertEqual(sorted(dispatch.auto_chain(at(2026, 12, 15), path)), sorted(dispatch.AUTO_CHAIN + ["muse"]))
        self.assertEqual(dispatch.auto_chain(at(2026, 12, 17), path)[0], "claude-api")
        self.assertEqual(sorted(dispatch.auto_chain(at(2026, 12, 17), path)), sorted(dispatch.AUTO_CHAIN))
        with open(path, "w", encoding="utf-8") as f:  # 上限($195)に達したら、ふだんの順番に戻す
            f.write(json.dumps({"at": at(2026, 12, 16).isoformat(), "cost_usd": 196}) + "\n")
        self.assertEqual(dispatch.auto_chain(at(2026, 12, 17), path), dispatch.AUTO_CHAIN)
        os.remove(path)
        os.environ.pop("ANTHROPIC_CREDIT_API_KEY")
        self.assertEqual(dispatch.auto_chain(at(2026, 12, 17)), dispatch.AUTO_CHAIN)

    def test_skipped_without_key(self):
        os.environ.pop("ANTHROPIC_CREDIT_API_KEY")
        ok, info, _, _ = dispatch.run_one("claude-api", "x", HERE, "", 10)
        self.assertIsNone(ok)
        self.assertIn("not set", info)

    def test_credit_out_falls_through(self):
        self.assertTrue(dispatch.fail_marked("claude-api", "Credit balance too low · Add funds: https://platform.claude.com/spending/billing"))


class Env(unittest.TestCase):
    def test_child_gets_key_and_no_higher_ranked_auth(self):
        os.environ["ANTHROPIC_AUTH_TOKEN"] = "x"
        os.environ["CLAUDE_CODE_OAUTH_TOKEN"] = "y"
        env = credit.sdk_env("sk-ant-k")
        self.assertEqual(env["ANTHROPIC_API_KEY"], "sk-ant-k")
        self.assertNotIn("ANTHROPIC_AUTH_TOKEN", os.environ)
        self.assertNotIn("CLAUDE_CODE_OAUTH_TOKEN", os.environ)

    def test_key_pattern(self):
        self.assertTrue(credit.KEY_RE.match("sk-ant-api03-" + "a" * 40))
        self.assertFalse(credit.KEY_RE.match("hello sk-ant-api03-" + "a" * 40))


if __name__ == "__main__":
    unittest.main()
