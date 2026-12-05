"""dispatch の最終返事だけを人への確認・手作業依頼として検査する回帰テスト。

使い方: unittest discover から実行する。なぜ要るか: 道具のログや依頼文を返事と誤認せず、
判別できない頭脳は検査しないという誤検知優先の契約を固定するため。
"""

import importlib.util
import io
import json
import os
import sys
import tempfile
import unittest
from contextlib import redirect_stdout
from unittest import mock


HERE = os.path.dirname(__file__)
SPEC = importlib.util.spec_from_file_location("dispatch_handoff_test", os.path.join(HERE, "dispatch.py"))
dispatch = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(dispatch)


class HandoffResultCheck(unittest.TestCase):
    def test_extracts_only_known_final_responses(self):
        codex = "\n".join([
            json.dumps({"type": "item.completed", "item": {"type": "command_execution", "aggregated_output": "画面を確認してください"}}),
            json.dumps({"type": "item.completed", "item": {"type": "agent_message", "text": "自動テストまで完了しました"}}),
        ])
        self.assertEqual(dispatch.brain_result_text("codex", codex), "自動テストまで完了しました")
        self.assertEqual(dispatch.brain_result_text(
            "agy", 'tool: 画面を確認してください\n' + json.dumps({"status": "SUCCESS", "response": "完了しました"})),
            "完了しました")
        self.assertEqual(dispatch.brain_result_text(
            "qwen", 'warning: 画面を確認してください\n' + json.dumps({"result": "テストは緑です"})),
            "テストは緑です")

    def test_plain_single_response_brains_are_known_but_mixed_or_unknown_formats_are_skipped(self):
        self.assertEqual(dispatch.brain_result_text("grok", "最終返事です\n"), "最終返事です")
        self.assertEqual(dispatch.brain_result_text("gemini", "一つの返事\n"), "一つの返事")
        self.assertIsNone(dispatch.brain_result_text("oc", "tool log\n画面を確認してください"))
        self.assertIsNone(dispatch.brain_result_text("claude-api", "途中報告\n最終らしい文\n# usage"))
        self.assertIsNone(dispatch.brain_result_text("qwen", "plain output without the requested JSON"))

    def test_claude_code_brains_request_a_single_json_result(self):
        for brain in ("qwen", "local"):
            command, _, _ = dispatch.build(brain, "task", "", "test-model")
            self.assertIn("--output-format", command)
            self.assertEqual(command[command.index("--output-format") + 1], "json")

    def test_calls_the_canonical_node_hook(self):
        calls = []

        class Result:
            returncode = 0
            stdout = json.dumps({"violation": {"kind": "confirmation_ask", "reason": "人に確認を求める文"}})

        def fake_run(command, **kwargs):
            calls.append((command, kwargs))
            return Result()

        self.assertEqual(dispatch.check_handoff_violation("進めてよいですか", run=fake_run), "人に確認を求める文")
        self.assertEqual(calls[0][0], ["node", dispatch.HANDOFF_HOOK, "--check-text"])
        self.assertEqual(calls[0][1]["input"], "進めてよいですか")

    def test_missing_or_broken_node_is_fail_open(self):
        def missing(*args, **kwargs):
            raise FileNotFoundError("node")

        self.assertIsNone(dispatch.check_handoff_violation("確認してください", run=missing))

        class Broken:
            returncode = 1
            stdout = "not json"

        self.assertIsNone(dispatch.check_handoff_violation("確認してください", run=lambda *a, **k: Broken()))

    def test_real_hook_detects_requests_and_allows_a_report(self):
        self.assertIn("確認", dispatch.check_handoff_violation("このまま進めてよいですか？"))
        self.assertIn("手作業", dispatch.check_handoff_violation("本番に反映したので画面を開いて確認してください"))
        self.assertIsNone(dispatch.check_handoff_violation("実装と自動テストが完了しました。"))

    def test_run_one_logs_violation_without_changing_verify_result(self):
        saved = (dispatch.RUNS, dispatch.VERIFY_CMD, dispatch.ALLOW_CHECK_EDITS, dispatch.build,
                 dispatch.check_handoff_violation, dispatch.run_verify)
        with tempfile.TemporaryDirectory() as tmp:
            dispatch.RUNS = tmp
            dispatch.VERIFY_CMD = "test verify"
            dispatch.ALLOW_CHECK_EDITS = False
            dispatch.build = lambda *a, **k: (
                [sys.executable, "-c", "print('done')"], dict(os.environ), "test-model")
            dispatch.check_handoff_violation = lambda text: "人に確認を求める文: OKをください"
            dispatch.run_verify = lambda *a, **k: (0, "verify passed")
            try:
                ok, _, output, _ = dispatch.run_one("grok", "task", tmp, "", 30)
                self.assertTrue(ok)
                self.assertIn(dispatch.HANDOFF_LOG_PREFIX + "人に確認を求める文", output)
                logs = os.listdir(tmp)
                self.assertEqual(len(logs), 1)
                with open(os.path.join(tmp, logs[0]), encoding="utf-8") as f:
                    self.assertIn("handoff_violation", f.read())
            finally:
                (dispatch.RUNS, dispatch.VERIFY_CMD, dispatch.ALLOW_CHECK_EDITS, dispatch.build,
                 dispatch.check_handoff_violation, dispatch.run_verify) = saved

    def test_main_prints_one_summary_line_for_the_violation(self):
        output = dispatch.HANDOFF_LOG_PREFIX + "人に手作業を頼む文: 画面を確認してください\n"
        argv = ["dispatch.py", "--brain", "grok", "--cwd", HERE, "--verify", "true", "add a unit test"]
        stdout = io.StringIO()
        with mock.patch.object(sys, "argv", argv), \
                mock.patch.object(dispatch, "run_one", return_value=(True, "ok", output, "test-model")), \
                redirect_stdout(stdout):
            self.assertEqual(dispatch.main(), 0)
        lines = [line for line in stdout.getvalue().splitlines() if "handoff_violation:" in line]
        self.assertEqual(lines, ["[dispatch] handoff_violation: 人に手作業を頼む文: 画面を確認してください"])


if __name__ == "__main__":
    unittest.main()
