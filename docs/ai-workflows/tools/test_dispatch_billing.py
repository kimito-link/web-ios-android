"""2026-12-15: a spent balance (402) keeps a brain out of auto for a while; NVIDIA's model comes from its live catalog."""
import json, os, sys, tempfile, unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import dispatch  # noqa: E402

GROK_402 = "working...\nAPI error (status 402 Payment Required): Grok Build usage balance exhausted\n"


class BillingCooldown(unittest.TestCase):
    def setUp(self):
        self.d = tempfile.mkdtemp()
        self.path = os.path.join(self.d, "brain-cooldown-grok.json")

    def test_402_at_the_end_is_a_hit(self):
        self.assertIn("402", dispatch.billing_hit("grok", GROK_402))

    def test_402_far_above_the_end_is_not(self):
        # the brain read a file or the task mentioned 402; the run then went on and failed for another reason
        out = GROK_402 + "\n".join("line %d" % i for i in range(dispatch.BILLING_TAIL_LINES + 5))
        self.assertEqual(dispatch.billing_hit("grok", out), "")

    def test_codex_and_agy_keep_their_own_records(self):
        self.assertEqual(dispatch.billing_hit("codex", GROK_402), "")
        self.assertEqual(dispatch.billing_hit("agy", GROK_402), "")

    def test_wait_grows_and_clears(self):
        now = 1_800_000_000
        u1 = dispatch.billing_remember("grok", "402", now=now, path=self.path)
        self.assertEqual(u1 - now, dispatch.BILLING_BACKOFF[0])
        self.assertGreater(dispatch.billing_wait("grok", now=now + 60, path=self.path), 0)
        u2 = dispatch.billing_remember("grok", "402", now=u1 + 1, path=self.path)
        self.assertEqual(u2 - (u1 + 1), dispatch.BILLING_BACKOFF[1])
        self.assertEqual(dispatch.billing_wait("grok", now=u2 + 1, path=self.path), 0)  # tried again after the wait
        dispatch.billing_clear("grok", path=self.path)
        self.assertFalse(os.path.exists(self.path))

    def test_wait_caps(self):
        now = 1_800_000_000
        for _ in range(10):
            until = dispatch.billing_remember("grok", "402", now=now, path=self.path)
        self.assertEqual(until - now, dispatch.BILLING_BACKOFF[-1])


class SpentBalanceComesBack(unittest.TestCase):
    """2026-12-16: Grok Build's quota came back by itself after 402s; nothing tried it, so it stayed unused."""
    def setUp(self):
        self.d = tempfile.mkdtemp()
        self.path = os.path.join(self.d, "brain-cooldown-grok.json")
        self.now = 1_800_000_000
        dispatch.billing_remember("grok", "402", now=self.now, path=self.path)

    def probe(self, ok, out="", at=None):
        calls = []
        def runner(brain, d):
            calls.append(brain)
            return ok, "", out
        res = dispatch.billing_probe(now=at or self.now + dispatch.BILLING_PROBE_EVERY, runs=self.d, runner=runner, workdir=self.d)
        return calls, res

    def test_not_due_right_after_the_402(self):
        calls, res = self.probe(True, at=self.now + 60)
        self.assertEqual(calls, [])
        self.assertTrue(os.path.exists(self.path))

    def test_pass_clears_so_auto_uses_it_again(self):
        calls, res = self.probe(True)
        self.assertEqual(res, [("grok", "back")])
        self.assertFalse(os.path.exists(self.path))
        self.assertEqual(dispatch.billing_wait("grok", path=self.path), 0)

    def test_402_again_keeps_the_record_without_a_new_strike(self):
        before = dispatch.quota_record_read(self.path)
        calls, res = self.probe(False, out=GROK_402)
        self.assertEqual(res, [("grok", "spent")])
        after = dispatch.quota_record_read(self.path)
        self.assertEqual(after["strikes"], before["strikes"])
        self.assertEqual(after["until"], before["until"])
        # the next probe waits another BILLING_PROBE_EVERY from this one
        self.assertFalse(dispatch.billing_probe_due(after, self.now + dispatch.BILLING_PROBE_EVERY + 60))

    def test_grok_goes_first_in_auto(self):
        # an expiring plan quota goes before the free models, which never expire
        self.assertEqual(dispatch.AUTO_CHAIN[0], "grok")
        self.assertLess(dispatch.AUTO_CHAIN.index("grok"), dispatch.AUTO_CHAIN.index("free"))


class NvidiaPick(unittest.TestCase):
    def cat(self, ids):
        return lambda url: json.dumps({"data": [{"id": i} for i in ids]})

    def test_retired_model_is_not_used(self):
        # 2026-12-15: deepseek-ai/deepseek-v4.1-flash answered 410 Gone (retired 11/16)
        self.assertNotIn("deepseek-ai/deepseek-v4.1-flash", dispatch.NVIDIA_PREFERRED)

    def test_first_preferred_that_is_listed(self):
        pick = dispatch.nvidia_pick(self.cat(["nvidia/nemotron-3-ultra-550b-a55b", "z-ai/glm-5.3-flash"]))
        self.assertEqual(pick, "z-ai/glm-5.3-flash")

    def test_none_listed_takes_a_chat_model_not_an_embedder(self):
        pick = dispatch.nvidia_pick(self.cat(["nvidia/nemotron-3.5-embed-1b", "acme/new-coder-1"]))
        self.assertEqual(pick, "acme/new-coder-1")

    def test_catalog_unreachable(self):
        def boom(url):
            raise OSError("offline")
        self.assertEqual(dispatch.nvidia_pick(boom), dispatch.NVIDIA_PREFERRED[0])

    def test_opencode_learns_the_model(self):
        conf = dispatch.nvidia_opencode_config("z-ai/glm-5.3-flash")
        self.assertIn("z-ai/glm-5.3-flash", conf["provider"]["nvidia"]["models"])


if __name__ == "__main__":
    unittest.main()
