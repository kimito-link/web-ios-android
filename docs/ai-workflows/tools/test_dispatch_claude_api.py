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


_TMP = tempfile.mkdtemp()
os.environ["LOCALAPPDATA"] = _TMP   # 本物の帳簿・状態ファイル（PC の確かめ済みプロフィール等）に左右されない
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
        self.assertLess(chain.index("claude-api"), chain.index("grok"))

    def test_skipped_without_key(self):
        os.environ.pop("ANTHROPIC_CREDIT_API_KEY")
        ok, info, _, _ = dispatch.run_one("claude-api", "x", HERE, "", 10)
        self.assertIsNone(ok)
        self.assertIn("not set", info)

    def test_credit_out_falls_through(self):
        self.assertTrue(dispatch.fail_marked("claude-api", "Credit balance too low · Add funds: https://platform.claude.com/spending/billing"))


class KeyLifetime(unittest.TestCase):
    """Issue #310: 鍵は期限なし（か1年）で受け取り、期限の30日前から作り直しを知らせる。プロフィールは確かめてから使う。"""
    KEY = "sk-ant-api03-" + "k" * 40

    def st(self, expires="none", **extra):
        return {"key": dict({"expires": expires, "fingerprint": credit.fingerprint(self.KEY)}, **extra)}

    def test_no_expiry_key_is_used_and_not_due(self):
        self.assertEqual(credit.choose_auth(at(2026, 12, 5), self.st(), self.KEY), ("key", self.KEY))
        self.assertFalse(credit.status_dict(at(2026, 12, 5), self.st(), self.KEY)["renewDue"])

    def test_renew_due_30_days_before_expiry(self):
        st = self.st("2027-12-05")
        self.assertFalse(credit.status_dict(at(2027, 11, 1), st, self.KEY)["renewDue"])
        d = credit.status_dict(at(2027, 11, 10), st, self.KEY)
        self.assertTrue(d["renewDue"])
        self.assertEqual(d["auth"], "key")   # 期限前はまだ使う

    def test_expired_key_is_not_used(self):
        mode, reason = credit.choose_auth(at(2027, 12, 6), self.st("2027-12-05"), self.KEY)
        self.assertIsNone(mode)
        self.assertIn("expired", reason)

    def test_new_key_is_not_blocked_by_old_record(self):
        other = "sk-ant-api03-" + "n" * 40
        self.assertEqual(credit.choose_auth(at(2027, 12, 6), self.st("2027-12-05", invalid=True), other)[0], "key")

    def test_rejected_key_is_skipped(self):
        mode, reason = credit.choose_auth(at(2026, 12, 5), self.st(invalid=True), self.KEY)
        self.assertIsNone(mode)
        self.assertIn("401", reason)

    def test_profile_only_after_billing_confirmed(self):
        probed = {"profile": {"ok": True, "verified": False}}
        self.assertIsNone(credit.choose_auth(at(2026, 12, 5), probed, "")[0])
        verified = {"profile": {"ok": True, "verified": True}}
        self.assertEqual(credit.choose_auth(at(2026, 12, 5), verified, ""), ("profile", None))
        # 確かめ済みのプロフィールがあれば、鍵が無くても作り直しを頼まない
        self.assertFalse(credit.status_dict(at(2026, 12, 5), verified, "")["renewDue"])
        self.assertTrue(credit.status_dict(at(2026, 12, 5), {}, "")["renewDue"])

    def test_profile_env_has_no_key(self):
        os.environ["ANTHROPIC_PROFILE"] = "besttrust"
        os.environ["ANTHROPIC_API_KEY"] = "sk-ant-should-not-leak"
        try:
            env = credit.sdk_env(None)
            self.assertNotIn("ANTHROPIC_API_KEY", env)
            self.assertNotIn("ANTHROPIC_API_KEY", os.environ)
            self.assertEqual(env.get("ANTHROPIC_PROFILE"), "besttrust")
        finally:
            os.environ.pop("ANTHROPIC_PROFILE", None)
            os.environ.pop("ANTHROPIC_API_KEY", None)

    def test_state_file_never_holds_the_key(self):
        path = tempfile.mktemp(suffix=".json")
        try:
            credit.save_auth_state(self.st(), path)
            with open(path, encoding="utf-8") as f:
                self.assertNotIn(self.KEY, f.read())
        finally:
            os.remove(path)

    def test_expires_arg(self):
        self.assertEqual(credit.expires_arg("none"), "none")
        self.assertEqual(credit.expires_arg("2027-12-05"), "2027-12-05")
        with self.assertRaises(ValueError):
            credit.expires_arg("next year")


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
