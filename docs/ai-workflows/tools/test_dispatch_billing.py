"""2026-12-15: a spent balance (402) keeps a brain out of auto for a while; NVIDIA's model comes from its live catalog."""
import json, os, sys, tempfile, unittest
from unittest import mock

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

    def test_grok_home_keeps_its_own_record(self):
        # 2026-12-29: Ultra (~/.grok) ran out; the premium account (GROK_HOME=...\.grok-premium) must not inherit that wait
        premium = os.path.join(self.d, ".grok-premium")
        with mock.patch.dict(os.environ, {"GROK_HOME": ""}):
            default_path = dispatch.billing_file("grok")
        with mock.patch.dict(os.environ, {"GROK_HOME": premium}):
            premium_path = dispatch.billing_file("grok")
        self.assertNotEqual(default_path, premium_path)
        self.assertTrue(premium_path.startswith(os.path.normcase(os.path.normpath(premium))))
        with mock.patch.dict(os.environ, {"GROK_HOME": os.path.expanduser("~/.grok")}):
            self.assertEqual(dispatch.billing_file("grok"), default_path)  # naming the default home is the default record
        with mock.patch.dict(os.environ, {"GROK_HOME": premium}):
            self.assertEqual(dispatch.billing_file("codex"), os.path.join(dispatch.RUNS, "brain-cooldown-codex.json"))

    def test_premium_is_not_blocked_by_ultras_402(self):
        now = 1_800_000_000
        premium = os.path.join(self.d, ".grok-premium")
        os.makedirs(premium)
        with mock.patch.object(dispatch, "RUNS", self.d), mock.patch.dict(os.environ, {"GROK_HOME": ""}):
            dispatch.billing_remember("grok", "402", now=now)
            self.assertGreater(dispatch.billing_wait("grok", now=now + 60), 0)
        with mock.patch.object(dispatch, "RUNS", self.d), mock.patch.dict(os.environ, {"GROK_HOME": premium}):
            self.assertEqual(dispatch.billing_wait("grok", now=now + 60), 0)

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


class BillingProbeShape(unittest.TestCase):
    def remember(self, runs, brain):
        path = os.path.join(runs, "brain-cooldown-%s.json" % brain)
        dispatch.billing_remember(brain, "402", now=1_800_000_000, path=path)
        return path

    def test_text_only_brains_ask_for_a_short_reply_and_clear_on_that_reply(self):
        for brain in dispatch.TEXT_BRAINS:
            with self.subTest(brain=brain), tempfile.TemporaryDirectory() as runs:
                path = self.remember(runs, brain)
                seen = {}
                answer = dispatch.BILLING_TEXT_PROBE_REPLY

                def run_one(got_brain, task, cwd, allowed, timeout, model=None):
                    seen.update(brain=got_brain, task=task, allowed=allowed, verify=dispatch.VERIFY_CMD)
                    out = "# brain=%s model=test cwd=%s\n# task: %s\n\n%s" % (got_brain, cwd, task, answer)
                    return True, "", out, model

                with mock.patch.object(dispatch, "run_one", run_one), \
                     mock.patch.object(dispatch.win_subprocess, "run") as git_init:
                    result = dispatch.billing_probe(
                        now=1_800_000_000 + dispatch.BILLING_PROBE_EVERY,
                        runs=runs,
                        workdir=runs,
                    )

                self.assertEqual(result, [(brain, "back")])
                self.assertEqual(seen["task"], dispatch.BILLING_TEXT_PROBE_TASK)
                self.assertNotIn("hello.py", seen["task"])
                self.assertNotIn("git commit", seen["task"])
                self.assertEqual(seen["allowed"], "")
                self.assertIsNone(seen["verify"])
                self.assertFalse(os.path.exists(path))
                git_init.assert_not_called()

    def test_text_only_brain_does_not_clear_when_the_answer_adds_text(self):
        # Exact reply only. A correct line plus any other sentence stays cooled
        # (the probe must not accept a partial match of the whole log).
        with tempfile.TemporaryDirectory() as runs:
            path = self.remember(runs, "gemini")

            def run_one(brain, task, cwd, allowed, timeout, model=None):
                out = "# brain=gemini model=test cwd=%s\n# task: %s\n\nbilling-probe-ok\nI created hello.py." % (cwd, task)
                return True, "", out, model

            with mock.patch.object(dispatch, "run_one", run_one):
                result = dispatch.billing_probe(
                    now=1_800_000_000 + dispatch.BILLING_PROBE_EVERY,
                    runs=runs,
                    workdir=runs,
                )

            self.assertEqual(result, [("gemini", "failed")])
            self.assertTrue(os.path.exists(path))

    def test_text_only_brain_does_not_clear_on_a_different_reply(self):
        with tempfile.TemporaryDirectory() as runs:
            path = self.remember(runs, "groq")

            def run_one(brain, task, cwd, allowed, timeout, model=None):
                # The expected text appears in the log header as part of the task. It must not count as the reply.
                out = "# brain=groq model=test cwd=%s\n# task: %s\n\na different reply" % (cwd, task)
                return True, "", out, model

            with mock.patch.object(dispatch, "run_one", run_one):
                result = dispatch.billing_probe(
                    now=1_800_000_000 + dispatch.BILLING_PROBE_EVERY,
                    runs=runs,
                    workdir=runs,
                )

            self.assertEqual(result, [("groq", "failed")])
            self.assertTrue(os.path.exists(path))

    def test_text_only_brain_ignores_heavy_slot_wait_message(self):
        with tempfile.TemporaryDirectory() as runs:
            path = self.remember(runs, "groq")

            def run_one(brain, task, cwd, allowed, timeout, model=None):
                out = (
                    "# brain=groq model=test cwd=%s\n# task: %s\n\n"
                    "[heavy-slot] all 2 slots busy; dispatch-groq waits its turn (%s)\n"
                    "billing-probe-ok"
                ) % (cwd, task, os.path.join(runs, "slots"))
                return True, "", out, model

            with mock.patch.object(dispatch, "run_one", run_one):
                result = dispatch.billing_probe(
                    now=1_800_000_000 + dispatch.BILLING_PROBE_EVERY,
                    runs=runs,
                    workdir=runs,
                )

            self.assertEqual(result, [("groq", "back")])
            self.assertFalse(os.path.exists(path))

    def test_agent_probe_keeps_the_hello_commit_and_verify(self):
        for brain in ("qwen", "grok"):
            with self.subTest(brain=brain), tempfile.TemporaryDirectory() as runs:
                path = self.remember(runs, brain)
                seen = {}

                def run_one(got_brain, task, cwd, allowed, timeout, model=None):
                    seen.update(brain=got_brain, task=task, allowed=allowed, verify=dispatch.VERIFY_CMD)
                    return True, "", "", model

                with mock.patch.object(dispatch, "run_one", run_one), \
                     mock.patch.object(dispatch.win_subprocess, "run") as git_init:
                    result = dispatch.billing_probe(
                        now=1_800_000_000 + dispatch.BILLING_PROBE_EVERY,
                        runs=runs,
                        workdir=runs,
                    )

                self.assertEqual(result, [(brain, "back")])
                self.assertEqual(seen["brain"], brain)
                self.assertEqual(seen["task"], dispatch.BILLING_PROBE_TASK)
                self.assertEqual(seen["allowed"], "Read,Write,Edit,Bash")
                self.assertEqual(seen["verify"], dispatch.BILLING_PROBE_VERIFY)
                self.assertFalse(os.path.exists(path))
                git_init.assert_called_once_with(["git", "init", "-q", runs], capture_output=True)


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
