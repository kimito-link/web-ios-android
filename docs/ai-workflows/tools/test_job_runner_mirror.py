"""2026-12-24: an idle job-runner brings the hooks mirror onto origin/main once an hour (#452)."""
import importlib.util, json, os, shutil, subprocess, tempfile, time, unittest

HERE = os.path.dirname(os.path.abspath(__file__))
spec = importlib.util.spec_from_file_location("job_runner", os.path.join(HERE, "job-runner.py"))
jr = importlib.util.module_from_spec(spec)
spec.loader.exec_module(jr)


def git(cwd, *args):
    r = subprocess.run(
        ["git", "-C", cwd, "-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "init.defaultBranch=main", *args],
        capture_output=True, text=True, encoding="utf-8", errors="replace")
    if r.returncode != 0:
        raise AssertionError("git %s\n%s" % (" ".join(args), r.stderr or r.stdout))
    return (r.stdout or "").strip()


class HooksMirrorRefresh(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix="job-runner-mirror-")
        self.addCleanup(lambda: shutil.rmtree(self.tmp, ignore_errors=True))
        self.relay = os.path.join(self.tmp, "hooks", "web-ios-android-relay.json")
        os.makedirs(os.path.dirname(self.relay))
        seed = os.path.join(self.tmp, "seed")
        origin = os.path.join(self.tmp, "origin.git")
        self.mirror = os.path.join(self.tmp, "mirror")
        os.makedirs(seed)
        git(seed, "init", "-q")
        with open(os.path.join(seed, "hook.txt"), "w", encoding="utf-8") as fh:
            fh.write("v1\n")
        git(seed, "add", "-A")
        git(seed, "commit", "-qm", "v1")
        git(self.tmp, "clone", "-q", "--bare", seed, origin)
        git(self.tmp, "clone", "-q", origin, self.mirror)
        git(seed, "remote", "add", "origin", origin)
        self.origin = origin
        self.seed = seed

    def write_relay(self, root, mirror=True):
        body = {"root": root}
        if mirror:
            body["mirror"] = True
        with open(self.relay, "w", encoding="utf-8") as fh:
            json.dump(body, fh)

    def push_next(self, text):
        with open(os.path.join(self.seed, "hook.txt"), "w", encoding="utf-8") as fh:
            fh.write(text)
        git(self.seed, "add", "-A")
        git(self.seed, "commit", "-qm", text)
        git(self.seed, "push", "-q", self.origin, "HEAD:main")

    def head(self, cwd):
        return git(cwd, "rev-parse", "HEAD")

    def test_hourly_fetch_detaches_onto_origin_main(self):
        self.write_relay(self.mirror)
        self.push_next("v2\n")
        calls = []

        def run(cwd, *args):
            calls.append(args)
            return jr.git(cwd, *args, timeout=180)[0] == 0

        now = time.time()
        self.assertTrue(jr.refresh_hooks_mirror(self.relay, now=now, git_run=run))
        self.assertEqual(calls[0], ("fetch", "origin", "main"))
        self.assertEqual(calls[1], ("checkout", "--detach", "origin/main"))
        self.assertEqual(self.head(self.mirror), self.head(self.seed))
        self.assertEqual(git(self.mirror, "rev-parse", "--abbrev-ref", "HEAD"), "HEAD")
        self.assertTrue(os.path.exists(jr.hooks_mirror_stamp(self.relay)))

        self.push_next("v3\n")
        self.assertFalse(jr.refresh_hooks_mirror(self.relay, now=now + 60, git_run=run))
        self.assertNotEqual(self.head(self.mirror), self.head(self.seed))
        self.assertEqual(len(calls), 2)

        self.assertTrue(jr.refresh_hooks_mirror(self.relay, now=now + jr.HOOKS_MIRROR_REFRESH_SEC, git_run=run))
        self.assertEqual(self.head(self.mirror), self.head(self.seed))
        self.assertEqual(jr.HOOKS_MIRROR_REFRESH_SEC, 3600)

    def test_not_a_mirror_or_broken_root_does_nothing(self):
        calls = []

        def run(*args):
            calls.append(args)
            return True

        self.write_relay(self.mirror, mirror=False)
        self.assertFalse(jr.refresh_hooks_mirror(self.relay, git_run=run))
        self.write_relay(os.path.join(self.tmp, "gone"))
        self.assertFalse(jr.refresh_hooks_mirror(self.relay, git_run=run))
        with open(self.relay, "w", encoding="utf-8") as fh:
            fh.write("{")
        self.assertFalse(jr.refresh_hooks_mirror(self.relay, git_run=run))
        os.remove(self.relay)
        self.assertFalse(jr.refresh_hooks_mirror(self.relay, git_run=run))
        self.assertEqual(calls, [])


if __name__ == "__main__":
    unittest.main()
