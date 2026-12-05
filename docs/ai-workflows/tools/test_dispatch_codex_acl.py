"""#340: dispatch.py が codex を走らせる前に、作業フォルダの ACL 継承を戻すことの単体テスト。
実行: python -m unittest docs/ai-workflows/tools/test_dispatch_codex_acl.py
なぜ要るか: 会社PCでは github\\ と _worktrees\\ の下に作ったフォルダの継承が切れていて、Codex の Windows サンドボックスが
作業フォルダの直下にだけ付ける書き込み許可が下の階層に届かず、docs/ や .claude/ に書けなかった（3方式とも）。
`icacls <cwd> /inheritance:e /T` で継承を戻すと3か所とも書けた（2026-12-05 実測）。この呼び出しが消える・引数が変わる・
失敗で dispatch ごと落ちる、のどれかを防ぐ。"""
import importlib.util, os, subprocess, tempfile, unittest
from unittest import mock

spec = importlib.util.spec_from_file_location("dispatch", os.path.join(os.path.dirname(__file__), "dispatch.py"))
dispatch = importlib.util.module_from_spec(spec)
spec.loader.exec_module(dispatch)


class OpenAclInheritance(unittest.TestCase):
    def test_windows_runs_icacls_inheritance_enable_recursively(self):
        with mock.patch.object(dispatch.os, "name", "nt"), \
                mock.patch.object(dispatch.subprocess, "run", return_value=mock.Mock(returncode=0)) as run:
            self.assertTrue(dispatch.codex_open_acl_inheritance("some/dir"))
        args = run.call_args[0][0]
        self.assertEqual(args[0], "icacls")
        self.assertEqual(args[1], os.path.abspath("some/dir"))
        self.assertEqual(args[2:], ["/inheritance:e", "/T", "/C", "/Q"])
        for bad in ("/reset", "/grant", "/remove", "/inheritance:r", "/inheritance:d"):
            self.assertNotIn(bad, args)  # only turn inheritance back on; never drop or add ACEs

    def test_not_windows_is_a_no_op(self):
        with mock.patch.object(dispatch.os, "name", "posix"), mock.patch.object(dispatch.subprocess, "run") as run:
            self.assertFalse(dispatch.codex_open_acl_inheritance("."))
        run.assert_not_called()

    def test_failures_never_raise(self):
        for err in (OSError("no icacls"), subprocess.TimeoutExpired("icacls", 1)):
            with mock.patch.object(dispatch.os, "name", "nt"), \
                    mock.patch.object(dispatch.subprocess, "run", side_effect=err):
                self.assertFalse(dispatch.codex_open_acl_inheritance("."))
        with mock.patch.object(dispatch.os, "name", "nt"), \
                mock.patch.object(dispatch.subprocess, "run", return_value=mock.Mock(returncode=5)):
            self.assertFalse(dispatch.codex_open_acl_inheritance("."))

    def test_called_before_codex_runs(self):
        src = open(dispatch.__file__, encoding="utf-8").read()
        call = src.index("codex_open_acl_inheritance(cwd)\n    heads_before")
        self.assertLess(call, src.index('log = os.path.join(RUNS, f"{stamp}-{brain}.log")'))
        self.assertIn('if brain == "codex":\n        codex_open_acl_inheritance(cwd)', src)


@unittest.skipUnless(os.name == "nt", "real ACLs: Windows only")
class RealAcl(unittest.TestCase):
    def protected(self, path):
        env = dict(os.environ, ACL_PROBE_PATH=path)  # -Command does not take $args; pass the path by env
        out = subprocess.run(["powershell", "-NoProfile", "-Command",
                              "(Get-Acl -LiteralPath $env:ACL_PROBE_PATH).AreAccessRulesProtected"],
                             capture_output=True, text=True, timeout=60, env=env).stdout.strip()
        return out == "True"

    def test_protected_subfolder_inherits_again(self):
        with tempfile.TemporaryDirectory() as d:
            sub = os.path.join(d, "docs", "tools")
            os.makedirs(sub)
            subprocess.run(["icacls", os.path.join(d, "docs"), "/inheritance:d", "/Q"], check=True, capture_output=True)
            self.assertTrue(self.protected(os.path.join(d, "docs")))
            self.assertTrue(dispatch.codex_open_acl_inheritance(d))
            self.assertFalse(self.protected(os.path.join(d, "docs")))


if __name__ == "__main__":
    unittest.main()
