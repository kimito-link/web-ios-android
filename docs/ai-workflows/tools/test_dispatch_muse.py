"""dispatch.py の --brain muse（Meta Muse Ember 1.1 の無料期間）の単体テスト。実行: python -m unittest docs/ai-workflows/tools/test_dispatch_muse.py
opencode は起動しない（コマンドの組み立て・順番・期限・失敗の合図だけを見る）。
なぜ要るか: muse は「無料期間だけ先頭で使い切り、期限で自動で外れる」が前提。既定のモデルが有料版に変わったり、
期限を過ぎても auto に残ったり、枠切れの返事を成功と読んだりすると、気づかないまま課金されるか、何もしていないのに DONE になる。"""
import datetime, importlib.util, os, unittest

spec = importlib.util.spec_from_file_location("dispatch", os.path.join(os.path.dirname(__file__), "dispatch.py"))
dispatch = importlib.util.module_from_spec(spec)
spec.loader.exec_module(dispatch)

UTC = datetime.timezone.utc
DURING = datetime.datetime(2026, 12, 10, 3, 0, tzinfo=UTC)
LAST_MINUTE = datetime.datetime(2026, 12, 16, 7, 58, tzinfo=UTC)   # 12/16 16:58 JST
ENDED = datetime.datetime(2026, 12, 16, 7, 59, tzinfo=UTC)         # 12/16 16:59 JST = 12/15 23:59 PST
BEFORE = datetime.datetime(2026, 12, 5, 0, 0, tzinfo=UTC)


class MuseBuild(unittest.TestCase):
    def test_default_is_the_free_ember_model(self):
        cmd, _, model = dispatch.build("muse", "do x", "", None)
        self.assertEqual(model, dispatch.MUSE_FREE_MODEL)
        self.assertIn("ember-1.1", model)
        self.assertIn("free", model)
        self.assertEqual(cmd[:4], ["opencode", "run", "-m", model])

    def test_model_override(self):
        _, _, model = dispatch.build("muse", "do x", "", "openrouter/meta/muse-ember")
        self.assertEqual(model, "openrouter/meta/muse-ember")

    def test_fallback_is_the_same_free_model(self):
        # Zen の無料枠が止まったときの逃げ道も無料版（":free"）。有料の meta/muse-ember に変わると黙って課金される。
        self.assertTrue(dispatch.MUSE_FALLBACK_MODEL.endswith("muse-ember-1.1:free"), dispatch.MUSE_FALLBACK_MODEL)

    def test_stale_model_list_is_recognised(self):
        # 12/9 PC 実測: opencode の一覧が古いと "Unexpected server error"。一覧を更新して同じモデルでやり直す
        msg = 'Error: {"name":"UnknownError","data":{"message":"Unexpected server error. Check server logs for details."}}'
        self.assertTrue(any(m in msg for m in dispatch.MUSE_STALE_LIST_MARKS))

    def test_zen_failures_fall_through(self):
        for msg in ("FreeUsageLimitError", "Upstream request failed: Model is unavailable."):
            self.assertTrue(any(m in msg for m in dispatch.FAIL_MARKS), msg)


class MuseCampaign(unittest.TestCase):
    def setUp(self):
        self._key = os.environ.pop("ANTHROPIC_CREDIT_API_KEY", None)  # claude-api の先頭入りを切り離して見る

    def tearDown(self):
        if self._key is not None:
            os.environ["ANTHROPIC_CREDIT_API_KEY"] = self._key

    def test_deadline_is_jst_1216_1659(self):
        jst = datetime.datetime.fromisoformat(dispatch.MUSE_FREE_UNTIL).astimezone(datetime.timezone(datetime.timedelta(hours=9)))
        self.assertEqual((jst.month, jst.day, jst.hour, jst.minute), (12, 16, 16, 59))

    def test_first_in_auto_only_during_the_free_campaign(self):
        self.assertEqual(dispatch.auto_chain(DURING)[0], "muse")
        self.assertEqual(dispatch.auto_chain(LAST_MINUTE)[0], "muse")
        self.assertNotIn("muse", dispatch.auto_chain(ENDED))
        self.assertNotIn("muse", dispatch.auto_chain(BEFORE))
        self.assertNotIn("muse", dispatch.AUTO_CHAIN)  # 本体の順番には入れない（期限で外れなくなるため）

    def test_other_brains_keep_their_order(self):
        self.assertEqual([b for b in dispatch.auto_chain(DURING) if b != "muse"], dispatch.auto_chain(ENDED))

    def test_skipped_after_the_end_unless_a_model_is_named(self):
        self.assertIsNone(dispatch.muse_unavailable(None, DURING))
        why = dispatch.muse_unavailable(None, ENDED)
        self.assertIn("ended", why)
        self.assertIn("$0.07", why)  # 終了後の料金を理由に出す
        self.assertIsNone(dispatch.muse_unavailable("meta/muse-ember-1.1", ENDED))  # 払うと決めて名指ししたときだけ通す


if __name__ == "__main__":
    unittest.main()
