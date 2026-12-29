"""gh_commit（署名鍵が無い PC で GitHub 側に commit する）の単体テスト。
GitHub の代わりに手元の bare リポを「origin」にし、Git Data API と同じ動きを git の部品コマンドで真似る。
実行: python -m unittest docs/ai-workflows/tools/test_gh_commit.py"""
import os, subprocess, sys, tempfile, unittest
from unittest import mock
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import git_test_isolation  # noqa: E402
git_test_isolation.isolate()
import gh_commit  # noqa: E402


def git(cwd, *args, env=None, input=None):
    return subprocess.run(["git", *args], cwd=cwd, capture_output=True, text=True, encoding="utf-8", check=True,
                          env=env, input=input).stdout


def git_bytes(cwd, *args):
    return subprocess.run(["git", *args], cwd=cwd, capture_output=True, check=True).stdout


def write_file(path, text):
    with open(path, "w", encoding="utf-8") as f:
        f.write(text)


def write_bytes(path, data):
    with open(path, "wb") as f:
        f.write(data)


class FakeGitHub:
    """POST blobs / GET commit / POST trees / POST commits / POST・PATCH refs を bare リポで実行する。"""

    def __init__(self, bare):
        self.bare, self.calls = bare, []
        self.blob_contents, self.blob_shas, self.tree_entries = [], [], []

    def __call__(self, method, path, body=None):
        self.calls.append((method, path))
        tail = path.split("/git/", 1)[1]
        if method == "POST" and tail == "blobs":
            import base64
            content = base64.b64decode(body["content"])
            self.blob_contents.append(content)
            p = subprocess.run(["git", "hash-object", "-w", "--stdin"], cwd=self.bare, input=content,
                               capture_output=True, check=True)
            sha = p.stdout.decode().strip()
            self.blob_shas.append(sha)
            return 0, {"sha": sha}, ""
        if method == "GET" and tail.startswith("commits/"):
            sha = tail.split("/", 1)[1]
            return 0, {"sha": sha, "tree": {"sha": git(self.bare, "rev-parse", sha + "^{tree}").strip()}}, ""
        if method == "POST" and tail == "trees":
            self.tree_entries = body["tree"]
            idx = os.path.join(self.bare, "fake-index")
            env = dict(os.environ, GIT_INDEX_FILE=idx)
            git(self.bare, "read-tree", body["base_tree"], env=env)
            for e in body["tree"]:
                if e["sha"] is None:
                    git(self.bare, "rm", "-q", "--cached", e["path"], env=dict(env, GIT_WORK_TREE=self.bare))
                else:
                    git(self.bare, "update-index", "--add", "--cacheinfo", "%s,%s,%s" % (e["mode"], e["sha"], e["path"]), env=env)
            sha = git(self.bare, "write-tree", env=env).strip()
            os.remove(idx)
            return 0, {"sha": sha}, ""
        if method == "POST" and tail == "commits":
            sha = git(self.bare, "commit-tree", body["tree"], "-p", body["parents"][0], input=body["message"]).strip()
            return 0, {"sha": sha}, ""
        if method == "POST" and tail == "refs":
            if subprocess.run(["git", "rev-parse", "-q", "--verify", body["ref"]], cwd=self.bare, capture_output=True).returncode == 0:
                return 1, None, "Reference already exists"
            git(self.bare, "update-ref", body["ref"], body["sha"])
            return 0, {}, ""
        if method == "PATCH" and tail.startswith("refs/heads/"):
            ref = "refs/" + tail.split("refs/", 1)[1]
            old = git(self.bare, "rev-parse", ref).strip()
            if git(self.bare, "merge-base", old, body["sha"]).strip() != old:
                return 1, None, "Update is not a fast forward"
            git(self.bare, "update-ref", ref, body["sha"])
            return 0, {}, ""
        return 1, None, "unexpected %s %s" % (method, path)


class SigningKeyMissing(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        git(self.tmp.name, "init", "-q")

    def tearDown(self):
        self.tmp.cleanup()

    def test_no_signing_is_not_missing(self):
        self.assertFalse(gh_commit.signing_key_missing(self.tmp.name))

    def test_ssh_signing_with_an_absent_key_file_is_missing(self):
        d = self.tmp.name
        git(d, "config", "commit.gpgsign", "true"); git(d, "config", "gpg.format", "ssh")
        git(d, "config", "user.signingkey", os.path.join(d, "no-such-key.pub"))
        self.assertTrue(gh_commit.signing_key_missing(d))

    def test_ssh_signing_with_a_present_key_file_is_not_missing(self):
        d = self.tmp.name
        key = os.path.join(d, "k.pub"); write_file(key, "ssh-ed25519 AAAA test\n")
        git(d, "config", "commit.gpgsign", "true"); git(d, "config", "gpg.format", "ssh")
        git(d, "config", "user.signingkey", key)
        self.assertFalse(gh_commit.signing_key_missing(d))


class CommitViaApi(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        root = self.tmp.name
        self.bare = os.path.join(root, "origin.git")
        seed, self.d = os.path.join(root, "seed"), os.path.join(root, "work")
        git(root, "init", "-q", "--bare", self.bare)
        git(root, "init", "-q", "-b", "main", seed)
        write_bytes(os.path.join(seed, "a.txt"), b"a\n")
        write_bytes(os.path.join(seed, "gone.txt"), b"x\n")
        write_bytes(os.path.join(seed, "crlf.txt"), b"base\r\n")
        git(seed, "add", "-A"); git(seed, "commit", "-q", "-m", "init")
        git(seed, "push", "-q", self.bare, "main")
        git(root, "clone", "-q", self.bare, self.d)
        self.base = git(self.d, "rev-parse", "HEAD").strip()
        git(self.d, "checkout", "-q", "-b", "agy/issue-7")
        self.api = FakeGitHub(self.bare)
        self.repo = mock.patch.object(gh_commit, "origin_repo", return_value="o/r")
        self.repo.start()

    def tearDown(self):
        self.repo.stop()
        self.tmp.cleanup()

    def test_staged_add_modify_delete_becomes_one_commit_and_the_local_branch_follows(self):
        write_bytes(os.path.join(self.d, "a.txt"), b"a2\n")
        write_bytes(os.path.join(self.d, "new.txt"), b"n\n")
        os.remove(os.path.join(self.d, "gone.txt"))
        write_file(os.path.join(self.d, "left.txt"), "not staged\n")
        os.remove(os.path.join(self.d, "crlf.txt"))
        git(self.d, "add", "a.txt", "new.txt", "gone.txt", "crlf.txt")
        sha, err = gh_commit.commit_via_api(self.d, "agy/issue-7", self.base, "work\n", api=self.api)
        self.assertIsNone(err)
        self.assertEqual(git(self.bare, "rev-parse", "refs/heads/agy/issue-7").strip(), sha)
        self.assertEqual(git(self.d, "rev-parse", "HEAD").strip(), sha)
        self.assertEqual(git(self.d, "rev-parse", "HEAD^").strip(), self.base)
        self.assertEqual(sorted(git(self.d, "ls-tree", "--name-only", "HEAD").split()), ["a.txt", "new.txt"])
        self.assertEqual(git(self.d, "show", "HEAD:a.txt"), "a2\n")
        # 作業ツリーはそのまま（index に入れていなかったファイルも残る）
        self.assertTrue(os.path.exists(os.path.join(self.d, "left.txt")))
        self.assertEqual(git(self.d, "status", "--porcelain").strip(), "?? left.txt")

    def test_an_existing_branch_is_only_fast_forwarded(self):
        git(self.bare, "update-ref", "refs/heads/agy/issue-7", self.base)
        write_file(os.path.join(self.d, "a.txt"), "a3\n")
        git(self.d, "add", "a.txt")
        sha, err = gh_commit.commit_via_api(self.d, "agy/issue-7", self.base, "work\n", api=self.api)
        self.assertIsNone(err)
        self.assertIn(("PATCH", "repos/o/r/git/refs/heads/agy/issue-7"), self.api.calls)
        self.assertEqual(git(self.bare, "rev-parse", "refs/heads/agy/issue-7").strip(), sha)

    def test_nothing_staged_is_an_error_and_calls_nothing(self):
        sha, err = gh_commit.commit_via_api(self.d, "agy/issue-7", self.base, "work\n", api=self.api)
        self.assertIsNone(sha)
        self.assertEqual(err, "nothing staged")
        self.assertEqual(self.api.calls, [])

    def test_lf_base_normalizes_crlf_staged_content_before_upload(self):
        write_bytes(os.path.join(self.d, "a.txt"), b"a2\r\n")
        git(self.d, "add", "a.txt")

        sha, err = gh_commit.commit_via_api(self.d, "agy/issue-7", self.base, "work\n", api=self.api)

        self.assertIsNone(err)
        self.assertEqual(self.api.blob_contents, [b"a2\n"])
        self.assertEqual(git_bytes(self.bare, "show", "%s:a.txt" % sha), b"a2\n")
        self.assertEqual(self.api.tree_entries[0]["sha"], self.api.blob_shas[0])
        self.assertEqual(self.api.tree_entries[0]["sha"], git(self.bare, "rev-parse", "%s^{tree}:a.txt" % sha).strip())

    def test_crlf_base_keeps_crlf_staged_content(self):
        write_bytes(os.path.join(self.d, "crlf.txt"), b"updated\r\n")
        git(self.d, "add", "crlf.txt")

        sha, err = gh_commit.commit_via_api(self.d, "agy/issue-7", self.base, "work\n", api=self.api)

        self.assertIsNone(err)
        self.assertEqual(self.api.blob_contents, [b"updated\r\n"])
        self.assertEqual(git_bytes(self.bare, "show", "%s:crlf.txt" % sha), b"updated\r\n")

    def test_new_file_keeps_crlf_staged_content(self):
        write_bytes(os.path.join(self.d, "new-crlf.txt"), b"new\r\n")
        git(self.d, "add", "new-crlf.txt")

        sha, err = gh_commit.commit_via_api(self.d, "agy/issue-7", self.base, "work\n", api=self.api)

        self.assertIsNone(err)
        self.assertEqual(self.api.blob_contents, [b"new\r\n"])
        self.assertEqual(git_bytes(self.bare, "show", "%s:new-crlf.txt" % sha), b"new\r\n")


class OriginRepo(unittest.TestCase):
    def test_https_and_ssh_urls(self):
        for url in ("https://github.com/kimito-link/web-ios-android.git", "git@github.com:kimito-link/web-ios-android.git",
                    "https://github.com/kimito-link/web-ios-android"):
            with mock.patch.object(gh_commit, "_git", return_value=(0, url + "\n", "")):
                self.assertEqual(gh_commit.origin_repo("."), "kimito-link/web-ios-android")


if __name__ == "__main__":
    unittest.main()
