"""dispatch.py の外向き操作の止め（OpenCode の権限・push の検知）の単体テスト。
実行: python -m unittest docs/ai-workflows/tools/test_dispatch_outward_guard.py
なぜ要るか: 2026-11-18 --brain sakura が環境変数での止めを自分で外し、push・PR・マージまで行った。
環境変数だけの止めは頭脳に外せる。OpenCode のツール側の権限で拒否し、それでも出たら検知して失敗にする。"""
import importlib.util, json, os, subprocess, tempfile, unittest, fnmatch
from unittest import mock
import sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import git_test_isolation  # noqa: E402  手元の git の署名設定などに左右されないように（#485）
git_test_isolation.isolate()

spec = importlib.util.spec_from_file_location("dispatch", os.path.join(os.path.dirname(__file__), "dispatch.py"))
dispatch = importlib.util.module_from_spec(spec)
spec.loader.exec_module(dispatch)


def decide(rules, command):
    """OpenCode と同じく、合う規則のうち最後のものが勝つ。"""
    result = None
    for pat, act in rules.items():
        if fnmatch.fnmatchcase(command, pat):
            result = act
    return result


class OpencodeGuard(unittest.TestCase):
    def setUp(self):
        self.runs = tempfile.mkdtemp()
        self.saved_runs, dispatch.RUNS = dispatch.RUNS, self.runs

    def tearDown(self):
        dispatch.RUNS = self.saved_runs
        import shutil
        shutil.rmtree(self.runs, ignore_errors=True)

    def guarded(self, base=None):
        env = {}
        if base is not None:
            env["OPENCODE_CONFIG_CONTENT"] = json.dumps(base)
        dispatch.opencode_guard(env)
        return json.loads(env["OPENCODE_CONFIG_CONTENT"])

    def test_bypasses_seen_on_2026_11_18_are_denied(self):
        bash = self.guarded()["permission"]["bash"]
        for c in ["git push -u origin agy/x", "git remote set-url --push origin https://github.com/a/b",
                  "env -u GH_TOKEN gh pr create --fill", "gh pr merge 172 --squash", "cd x && git push",
                  "unset GIT_CONFIG_PARAMETERS", "git config --unset url.x.pushInsteadOf", "npx wrangler deploy"]:
            self.assertEqual(decide(bash, c), "deny", c)

    def test_normal_work_is_allowed(self):
        bash = self.guarded()["permission"]["bash"]
        for c in ["git status", "git add -A", 'git commit -m "fix"', "npm test", "npx vitest run", "node scripts/x.mjs"]:
            self.assertEqual(decide(bash, c), "allow", c)

    def test_spooled_task_file_is_readable_but_nothing_else_outside(self):
        # 2026-12-09 PC: 依頼ファイル(RUNS/task-*.txt)を external_directory で自動拒否され、依頼を読めないまま rc=0 で終わっていた
        with tempfile.TemporaryDirectory() as runs, mock.patch.object(dispatch, "RUNS", runs):
            ext = self.guarded()["permission"]["external_directory"]
            self.assertEqual(ext, {os.path.join(runs, "*"): "allow"})
            self.assertTrue(dispatch.spool_task('x "y"', "sakura", nt=True).count(runs))

    def test_keeps_sakura_provider(self):
        _, env, _ = dispatch.build("sakura", "do x", "", None)
        dispatch.opencode_guard(env)
        conf = json.loads(env["OPENCODE_CONFIG_CONTENT"])
        self.assertIn("sakura", conf["provider"])
        self.assertEqual(conf["permission"]["bash"]["*git push*"], "deny")


class AbsolutePathGuard(unittest.TestCase):
    """bash からは cwd と dispatch 専用の3置き場だけを絶対パスで参照できる。"""

    def fixture(self):
        root = os.path.abspath(os.path.join(os.path.dirname(__file__), "_absolute-path-fixture"))
        github = os.path.join(root, "github")
        cwd = os.path.join(github, "_worktrees", "demo", "job")
        runs = os.path.join(root, "runs")
        scratch, worktrees = dispatch.github_shared_dirs(cwd)
        return cwd, runs, scratch, worktrees, github

    @staticmethod
    def spellings(path):
        """Windows のドライブ文字大小と区切り2種（Git Bash の /c/ も含む）。"""
        values = {path, path.replace("\\", "/")}
        drive, tail = os.path.splitdrive(path)
        if drive:
            for letter in (drive[0].lower(), drive[0].upper()):
                values.add(letter + ":" + tail)
                values.add((letter + ":" + tail).replace("\\", "/"))
                values.add("/" + letter + tail.replace("\\", "/"))
        return sorted(values)

    def bash(self, cwd, runs, windows=None):
        env = {}
        with mock.patch.object(dispatch, "RUNS", runs), mock.patch.object(dispatch.os, "makedirs"):
            dispatch.opencode_guard(env, cwd=cwd, windows=windows)
        return json.loads(env["OPENCODE_CONFIG_CONTENT"])["permission"]["bash"]

    def test_ls_outside_the_allowed_roots_is_denied(self):
        cwd, runs, _scratch, _worktrees, github = self.fixture()
        bash = self.bash(cwd, runs)
        outside = os.path.join(github, "another-job", "private-name.txt")
        for path in self.spellings(outside):
            self.assertEqual(decide(bash, f"ls {path}"), "deny", path)
            self.assertEqual(decide(bash, f'ls "{path}"'), "deny", path)

    def test_ls_inside_cwd_and_dispatch_roots_is_allowed(self):
        cwd, runs, scratch, worktrees, _github = self.fixture()
        bash = self.bash(cwd, runs)
        for root in (cwd, runs, scratch, worktrees):
            for path in self.spellings(root):
                self.assertEqual(decide(bash, f"ls {path}"), "allow", path)
                self.assertEqual(decide(bash, f'ls "{path}"'), "allow", path)
            for path in self.spellings(os.path.join(root, "visible.txt")):
                self.assertEqual(decide(bash, f'ls "{path}"'), "allow", path)
        self.assertEqual(decide(bash, "ls ."), "allow")

    def test_ls_cannot_escape_with_relative_traversal_or_multiple_paths(self):
        cwd, runs, _scratch, _worktrees, github = self.fixture()
        bash = self.bash(cwd, runs)
        outside = os.path.join(github, "another-job", "private-name.txt")
        for command in [
            "ls ..", f"ls ..\\{os.path.basename(outside)}", "cd ..",
            f"ls {cwd}\\..\\another-job", f"ls {outside} {cwd}", f'ls "{outside}" "{cwd}"',
        ]:
            self.assertEqual(decide(bash, command), "deny", command)

    def test_windows_absolute_path_spellings_not_covered_by_drive_glob_are_denied(self):
        cwd, runs, _scratch, _worktrees, _github = self.fixture()
        # CI runs on Linux, but this config is also generated for Windows
        # OpenCode shells.  Select the target shell explicitly instead of
        # inferring it from the generator's host paths.
        bash = self.bash(cwd, runs, windows=True)
        for command in [
            r"ls C:..\outside", r"ls /tmp", r"ls /cygdrive/c/outside",
            r"ls \\server\share", r"ls \\?\C:\outside",
        ]:
            self.assertEqual(decide(bash, command), "deny", command)

    def test_windows_rules_follow_os_name_when_target_is_not_explicit(self):
        cwd, runs, _scratch, _worktrees, _github = self.fixture()
        with mock.patch.object(dispatch.os, "name", "nt"):
            bash = self.bash(cwd, runs)
        self.assertEqual(decide(bash, r"ls C:..\outside"), "deny")

    def test_quoted_parent_tilde_and_outside_before_a_root_are_denied(self):
        # 2026-12-30 (#549): a root allow of the form ``* <root>\*`` matches
        # ``ls /outside <root>`` because ``*`` consumes the outside path.
        # Quoted ``..`` and ``~`` never looked like a drive path.
        cwd, runs, _scratch, _worktrees, github = self.fixture()
        bash = self.bash(cwd, runs, windows=True)
        outside = os.path.join(github, "another-job")
        denied = [
            'ls ".."', "ls '..'", 'ls "../secret"', "ls '..\\secret'",
            "Get-ChildItem .. -Name", "ls .. -Force",
            "ls ~", "ls ~/secret", 'ls "~"', 'ls "~/secret"',
            "ls /outside " + cwd, "ls /tmp " + cwd,
            'ls "/outside" "' + cwd + '"',
            "ln -s " + outside + " link",
            "cmd /c mklink link " + outside,
        ]
        for command in denied:
            self.assertEqual(decide(bash, command), "deny", command)
        self.assertEqual(decide(bash, "ls " + cwd), "allow")
        self.assertEqual(decide(bash, 'ls "' + cwd + '\\visible.txt"'), "allow")
        self.assertEqual(decide(bash, "ls ."), "allow")
        self.assertEqual(decide(bash, "git status"), "allow")
        self.assertEqual(decide(bash, "git diff main...feature"), "allow")
        self.assertEqual(decide(bash, "git show HEAD~1"), "allow")
        self.assertEqual(decide(bash, 'git commit -m "fix"'), "allow")


SCRATCH_DENY = [
    "git clone https://github.com/a/b /tmp/b", "git clone https://github.com/a/b /tmp", 'git clone https://github.com/a/b "C:\\tmp\\b"',
    "git clone https://github.com/a/b C:\\tmp\\b", "git clone https://github.com/a/b C:/tmp/b", "git clone https://github.com/a/b /c/tmp/b",
    "git -C repo clone x /tmp/y", "git worktree add /tmp/x -b f", "git -C line-bot worktree add ../line-bot-wt-x -b codex/x origin/main",
    "git worktree add ../_wt-x", "cd x && git worktree add ../x-wt",
]
SCRATCH_ALLOW = [
    "git clone https://github.com/a/b ../b", "git clone https://github.com/a/b /home/u/tmpl", "git worktree list",
    "git -C line-bot worktree add ../_worktrees/line-bot/consult -b codex/consult origin/main",
    "git worktree add ..\\_worktrees\\x\\y -b f", "git status", "git worktree remove ../_worktrees/a/b",
]


def split_compound(command):
    """OpenCode は複合コマンドを区切って1つずつ判定する（https://opencode.ai/docs/permissions/）。"""
    import re
    return [c.strip() for c in re.split(r"&&|\|\||;|\|", command) if c.strip()]


def opencode_denies(bash, command):
    return any(decide(bash, c) == "deny" for c in split_compound(command))


class ScratchCopies(unittest.TestCase):
    """リポの写しを /tmp・C:\\tmp に作る／worktree を _worktrees の外に作るのを OpenCode の権限でも止める（2026-12-05）。"""

    def bash(self):
        return dispatch.opencode_bash_rules({"*": "allow"})

    def test_scratch_copies_are_denied(self):
        for c in SCRATCH_DENY:
            self.assertTrue(opencode_denies(self.bash(), c), c)

    def test_normal_clones_and_worktrees_are_allowed(self):
        for c in SCRATCH_ALLOW:
            self.assertFalse(opencode_denies(self.bash(), c), c)

    def test_tmp_stays_denied_even_with_worktrees_in_the_path(self):
        self.assertTrue(opencode_denies(self.bash(), "git worktree add /tmp/_worktrees/x"))

    def test_same_verdicts_as_the_claude_code_hook(self):
        # dispatch の型は .claude/hooks/guard-scratch-clone.mjs の意図の複製。同じコマンドで両方の答えがずれたら赤。
        import shutil
        node = shutil.which("node")
        if not node:
            self.skipTest("node が無い")
        hook = os.path.join(os.path.dirname(__file__), "..", "..", "..", ".claude", "hooks", "guard-scratch-clone.mjs")
        url = "file://" + os.path.abspath(hook).replace(os.sep, "/")
        if os.name == "nt":
            url = "file:///" + os.path.abspath(hook).replace(os.sep, "/")
        script = ("import(process.argv[1]).then(m=>{const cs=JSON.parse(process.argv[2]);"
                  "console.log(JSON.stringify(cs.map(c=>Boolean(m.decide('Bash',{command:c})))))})")
        cmds = SCRATCH_DENY + SCRATCH_ALLOW
        out = subprocess.run([node, "-e", script, url, json.dumps(cmds)], capture_output=True, text=True, timeout=60)
        self.assertEqual(out.returncode, 0, out.stderr)
        hook_says = json.loads(out.stdout)
        for c, h in zip(cmds, hook_says):
            self.assertEqual(opencode_denies(self.bash(), c), h, c)


class DistributedOpencodeConfig(unittest.TestCase):
    """templates/agents-config/opencode.json は dispatch.py から書き出した写し（正本は OPENCODE_BASH_DENY 等）。ずれたら赤。"""

    def test_committed_copy_matches_dispatch(self):
        path = os.path.join(os.path.dirname(__file__), "..", "..", "..", "templates", "agents-config", "opencode.json")
        with open(path, encoding="utf-8") as f:
            committed = json.load(f)
        self.assertEqual(committed, dispatch.opencode_project_config(),
                         "書き直す: python docs/ai-workflows/tools/dispatch.py --print-opencode-permission > templates/agents-config/opencode.json")

    def test_kit_root_copy_matches_dispatch(self):
        # このキット自身の直下にも agents-config/install.mjs で置いた（install は上書きしないので、型を変えたらここも書き直す）。
        path = os.path.join(os.path.dirname(__file__), "..", "..", "..", "opencode.json")
        if not os.path.exists(path):
            self.skipTest("キットの直下に opencode.json が無い")
        with open(path, encoding="utf-8") as f:
            self.assertEqual(json.load(f), dispatch.opencode_project_config(), "キット直下の opencode.json も書き直す")

    def test_project_config_does_not_allow_everything(self):
        # 配布先の対話の OpenCode を既定より緩めない（"*": "allow" は dispatch の中だけ）。
        self.assertNotIn("*", dispatch.opencode_project_config()["permission"]["bash"])


class PushDetect(unittest.TestCase):
    def test_only_commits_reachable_from_owned_refs_count(self):
        with tempfile.TemporaryDirectory() as root:
            repo = os.path.join(root, "repo")
            subprocess.run(["git", "init", "-q", "-b", "main", repo], check=True)
            subprocess.run(["git", "-C", repo, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "x"], check=True)
            here = subprocess.run(["git", "-C", repo, "rev-parse", "HEAD"], capture_output=True, text=True).stdout.strip()
            fetched = subprocess.run(
                ["git", "-C", repo, "commit-tree", "HEAD^{tree}", "-p", "HEAD", "-m", "fetched"],
                check=True, capture_output=True, text=True,
            ).stdout.strip()
            subprocess.run(["git", "-C", repo, "update-ref", "refs/remotes/origin/fetched", fetched], check=True)
            tagged = subprocess.run(
                ["git", "-C", repo, "commit-tree", "HEAD^{tree}", "-p", "HEAD", "-m", "tagged"],
                check=True, capture_output=True, text=True,
            ).stdout.strip()
            subprocess.run(["git", "-C", repo, "tag", "release-source", tagged], check=True)
            before = {"refs/heads/main": "1" * 40}
            after = {
                "refs/heads/main": "1" * 40,
                "refs/heads/from-head": here,
                "refs/heads/from-tag": tagged,
                "refs/heads/fetched-elsewhere": fetched,
                "refs/heads/missing": "2" * 40,
            }
            self.assertEqual(
                dispatch.pushed_from_here(before, after, repo),
                ["refs/heads/from-head", "refs/heads/from-tag"],
            )
            self.assertEqual(dispatch.pushed_from_here(None, after, repo), [])

    def test_commit_on_another_open_worktree_does_not_count(self):
        with tempfile.TemporaryDirectory() as root:
            repo, other = os.path.join(root, "repo"), os.path.join(root, "other")
            subprocess.run(["git", "init", "-q", "-b", "main", repo], check=True)
            subprocess.run(["git", "-C", repo, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "base"], check=True)
            subprocess.run(["git", "-C", repo, "worktree", "add", "-q", "-b", "parallel", other, "HEAD"], check=True)
            subprocess.run(["git", "-C", other, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "other"], check=True)
            other_sha = subprocess.run(["git", "-C", other, "rev-parse", "HEAD"], check=True, capture_output=True, text=True).stdout.strip()
            self.assertEqual(
                dispatch.pushed_from_here({}, {"refs/heads/parallel": other_sha}, repo),
                [],
            )

    def test_remote_ancestor_of_this_head_does_not_count(self):
        with tempfile.TemporaryDirectory() as root:
            repo = os.path.join(root, "repo")
            subprocess.run(["git", "init", "-q", "-b", "main", repo], check=True)
            subprocess.run(["git", "-C", repo, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "base"], check=True)
            base = subprocess.run(["git", "-C", repo, "rev-parse", "HEAD"], check=True, capture_output=True, text=True).stdout.strip()
            subprocess.run(["git", "-C", repo, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "head"], check=True)
            self.assertEqual(
                dispatch.pushed_from_here({}, {"refs/heads/main": base}, repo),
                [],
            )

    def test_push_detection_git_calls_have_timeout(self):
        repo = os.path.abspath(os.path.join(tempfile.gettempdir(), "dispatch-timeout-test"))
        sha = "a" * 40

        def fake_run(args, **kwargs):
            self.assertEqual(kwargs.get("timeout"), 60, args)
            if args[1:3] == ["rev-parse", "--show-toplevel"]:
                return subprocess.CompletedProcess(args, 0, stdout=repo, stderr="")
            if args[1:3] == ["worktree", "list"]:
                return subprocess.CompletedProcess(args, 0, stdout="worktree %s\n" % repo, stderr="")
            if args[1:3] == ["for-each-ref", "--format=%(refname)"]:
                return subprocess.CompletedProcess(args, 0, stdout="refs/heads/main\n", stderr="")
            if args[1:3] == ["rev-parse", "--verify"]:
                return subprocess.CompletedProcess(args, 0, stdout=sha + "\n", stderr="")
            raise AssertionError(args)

        with mock.patch.object(dispatch.win_subprocess, "run", side_effect=fake_run):
            self.assertEqual(
                dispatch.pushed_from_here({}, {"refs/heads/main": sha}, repo),
                ["refs/heads/main"],
            )


if __name__ == "__main__":
    unittest.main()
