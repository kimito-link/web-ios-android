"""cross_review.py (直しを別の AI に読むだけでレビューさせる呼び出し口) の試験。
実行: python -m unittest docs/ai-workflows/tools/test_cross_review.py
なぜ要るか: 決まり3「レビュー役は読むだけ・鍵や .env の中身は渡さない」を、実際の git の写しで確かめる。
本物の CLI (agy・codex・grok) の代わりに sh を走らせ、ファイルを変えた役が violated になり、鍵らしいファイルが写しに無いことを見る。"""
import importlib.util, json, os, shutil, subprocess, sys, tempfile, unittest

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
spec = importlib.util.spec_from_file_location("cross_review", os.path.join(HERE, "cross_review.py"))
cr = importlib.util.module_from_spec(spec)
spec.loader.exec_module(cr)


def g(cwd, *a):
    subprocess.run(["git", "-C", cwd, "-c", "user.email=t@t", "-c", "user.name=t", *a], check=True, capture_output=True)


class SelfTest(unittest.TestCase):
    def test_selftest(self):
        self.assertEqual(cr.selftest(), 0)


@unittest.skipIf(os.name == "nt" or not shutil.which("sh") or not shutil.which("node"), "sh と node が要る")
class ReadOnly(unittest.TestCase):
    def setUp(self):
        self.root = tempfile.mkdtemp()  # 試験用の使い捨ての置き場（github/_worktrees の形を中に作る）
        self.repo = os.path.join(self.root, "app")
        os.makedirs(os.path.join(self.repo, "src"))
        g(self.repo, "init", "-q", "-b", "main")
        g(self.repo, "commit", "-q", "--allow-empty", "-m", "init")
        g(self.repo, "update-ref", "refs/remotes/origin/main", "HEAD")
        with open(os.path.join(self.repo, "src", "login.ts"), "w") as f:
            f.write("export const a = 1\n")
        with open(os.path.join(self.repo, ".env.local"), "w") as f:
            f.write("K=1\n")
        g(self.repo, "add", "-f", "src", ".env.local")
        g(self.repo, "commit", "-q", "-m", "fix")
        self.saved = (cr.unavailable_reason, cr.command)

    def tearDown(self):
        cr.unavailable_reason, cr.command = self.saved
        shutil.rmtree(self.root, ignore_errors=True)

    def test_writer_is_violated_reader_is_counted_and_secrets_are_not_copied(self):
        cr.unavailable_reason = lambda n: None

        def command(name, prompt, wt):
            if name == "grok":
                return ["sh", "-c", "test -e .env.local && echo LEAK; echo '[高] src/login.ts:1 — 戻り先を見ていない'"], "fake"
            return ["sh", "-c", "echo x > src/login.ts; echo 指摘なし"], "fake"
        cr.command = command
        self.assertEqual(cr.main(["--cwd", self.repo, "--what", "w", "--why", "y", "--reviewers", "grok,codex,opus"]), 0)
        rec_dir = os.path.join(self.repo, ".cross-review")
        rec = json.load(open(os.path.join(rec_dir, os.listdir(rec_dir)[0]), encoding="utf-8"))
        by = {r["name"]: r for r in rec["reviewers"]}
        self.assertEqual(by["grok"]["status"], "ran")
        self.assertEqual(by["grok"]["findings"][0]["file"], "src/login.ts")
        self.assertEqual(by["codex"]["status"], "violated")
        self.assertIn("同じ系統", by["opus"]["reason"])  # 直したのは Claude なので Claude 系は頼まない
        self.assertNotIn("LEAK", open(by["grok"]["log"], encoding="utf-8").read())
        self.assertEqual(open(os.path.join(self.repo, "src", "login.ts")).read(), "export const a = 1\n")  # 元のリポは無傷
        self.assertEqual(os.listdir(os.path.join(self.root, "_worktrees", "app")), [])  # 使い捨ての写しは片づく


if __name__ == "__main__":
    unittest.main()
