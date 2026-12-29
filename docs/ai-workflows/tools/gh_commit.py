"""署名鍵が無い PC で、手元の index の中身を GitHub 側で commit する。
この commit 自体は署名なし（Git Data API は利用者のトークンでは署名しない）。main は署名を必須にしておらず、
main に入るのは GitHub が作って署名する squash merge の commit なので、手元の署名を外すより筋が良い。

なぜ要るか（2026-12-24 ノートPC BESTTRUST-NOTE）: global の git 設定が commit.gpgsign=true で、鍵ファイル
(user.signingkey) はこの PC に無い。#454 の決定は「鍵は持ってこない・署名も外さない・このPCのコミットは gh api で入れる」。
ところが dispatch の commit 代行は手元の `git commit` だけだったので、ノートの無料頭脳が verify を通した仕事は
毎回 commit で落ちて捨てられていた。ここで index をそのまま GitHub の Git Data API に載せ、手元の枝をその commit に合わせる。

使い方: signing_key_missing(cwd) が真のとき commit_via_api(cwd, branch, base_sha, message)。
- 対象は index にある差分（base_sha との比較）。作業ツリーは書き換えない（最後は git reset --mixed）。
- 成功すると手元の <branch> は GitHub 上の同じ commit を指す。あとの push は「最新」になるだけ。
"""
import base64
import hashlib
import json
import os
import re
import subprocess

import win_subprocess


def _git(cwd, *args):
    try:
        r = win_subprocess.run(["git", *args], cwd=cwd, capture_output=True, text=True, encoding="utf-8",
                               errors="replace", timeout=120)
        return r.returncode, r.stdout, r.stderr
    except (OSError, subprocess.TimeoutExpired) as e:
        return -1, "", str(e)


def gh_api_json(method, path, body=None):
    """gh api を呼んで (rc, dict or None, err)。テストではこの関数を差し替える。"""
    try:
        r = win_subprocess.run(["gh", "api", "-X", method, path, "--input", "-"], capture_output=True, text=True,
                               encoding="utf-8", errors="replace", timeout=180,
                               input=json.dumps(body if body is not None else {}))
    except (OSError, subprocess.TimeoutExpired) as e:
        return 1, None, str(e)
    try:
        data = json.loads(r.stdout) if r.stdout.strip() else None
    except ValueError:
        data = None
    return r.returncode, data, (r.stderr or "") + ("" if r.returncode == 0 else r.stdout or "")


def signing_key_missing(cwd):
    """commit に署名する設定なのに、鍵ファイルがこの PC に無い（手元の `git commit` が必ず落ちる）なら True。"""
    rc, sign, _ = _git(cwd, "config", "--get", "commit.gpgsign")
    if rc != 0 or sign.strip().lower() != "true":
        return False
    _, fmt, _ = _git(cwd, "config", "--get", "gpg.format")
    if fmt.strip().lower() != "ssh":
        return False  # openpgp / x509 は鍵束の中なのでファイルの有無で判断できない。試して落ちたらそのまま失敗を返す
    _, key, _ = _git(cwd, "config", "--get", "user.signingkey")
    key = key.strip()
    if not key or key.startswith("key::") or key.startswith("ssh-"):
        return False  # 鍵そのものを書く形（ssh-agent 側の鍵）
    path = os.path.expanduser(key)
    return not os.path.exists(path)


def origin_repo(cwd):
    """origin の URL から owner/name を取り出す。取れなければ None。"""
    rc, url, _ = _git(cwd, "remote", "get-url", "origin")
    if rc != 0:
        return None
    m = re.search(r"github\.com[:/]+([^/\s]+)/([^/\s]+?)(?:\.git)?/?$", url.strip())
    return "%s/%s" % (m.group(1), m.group(2)) if m else None


def staged_entries(cwd, base_sha):
    """index と base_sha の差分を [(path, mode or None, blob_sha or None)] で返す。None は削除。"""
    rc, out, err = _git(cwd, "diff", "--cached", "--name-status", "--no-renames", "-z", base_sha)
    if rc != 0:
        raise RuntimeError("git diff --cached failed: %s" % err.strip()[-300:])
    parts = [p for p in out.split("\0") if p]
    entries = []
    for status, path in zip(parts[0::2], parts[1::2]):
        if status.startswith("D"):
            entries.append((path, None, None))
            continue
        rc, ls, err = _git(cwd, "ls-files", "-s", "--", path)
        if rc != 0 or not ls.strip():
            raise RuntimeError("git ls-files failed for %s: %s" % (path, err.strip()[-200:]))
        mode, sha = ls.split()[0], ls.split()[1]
        entries.append((path, mode, sha))
    return entries


def _blob_bytes(cwd, sha):
    r = win_subprocess.run(["git", "cat-file", "blob", sha], cwd=cwd, capture_output=True, timeout=120)
    if r.returncode != 0:
        raise RuntimeError("git cat-file failed for %s" % sha)
    return r.stdout


def _base_blob_bytes(cwd, base_sha, path):
    """base commit の同じパスの blob を返す。存在しないパスは None。"""
    r = win_subprocess.run(["git", "cat-file", "blob", "%s:%s" % (base_sha, path)],
                           cwd=cwd, capture_output=True, timeout=120)
    return r.stdout if r.returncode == 0 else None


def commit_via_api(cwd, branch, base_sha, message, api=None):
    """index の差分を GitHub 上で base_sha の子 commit にし、refs/heads/<branch> をそこへ向ける。
    手元の <branch> もその commit に合わせる（作業ツリーはそのまま）。返り値 (new_sha, error)。"""
    api = api or gh_api_json
    repo = origin_repo(cwd)
    if not repo:
        return None, "origin is not a GitHub repository"
    try:
        entries = staged_entries(cwd, base_sha)
    except RuntimeError as e:
        return None, str(e)
    if not entries:
        return None, "nothing staged"
    tree = []
    for path, mode, sha in entries:
        if mode is None:
            tree.append({"path": path, "mode": "100644", "type": "blob", "sha": None})
            continue
        if mode == "160000":
            return None, "submodule change in %s cannot go through the API" % path
        try:
            data = _blob_bytes(cwd, sha)
        except (RuntimeError, OSError, subprocess.TimeoutExpired) as e:
            return None, str(e)
        base_data = _base_blob_bytes(cwd, base_sha, path)
        if base_data is not None and b"\r\n" not in base_data and b"\r\n" in data:
            data = data.replace(b"\r\n", b"\n")
        rc, blob, err = api("POST", "repos/%s/git/blobs" % repo,
                            {"content": base64.b64encode(data).decode("ascii"), "encoding": "base64"})
        expected = hashlib.sha1(b"blob %d\0" % len(data) + data).hexdigest()
        if rc != 0 or not blob or blob.get("sha") != expected:
            return None, "blob upload failed for %s: %s" % (path, (err or str(blob))[-300:])
        tree.append({"path": path, "mode": mode, "type": "blob", "sha": blob["sha"]})
    rc, base_commit, err = api("GET", "repos/%s/git/commits/%s" % (repo, base_sha))
    if rc != 0 or not base_commit:
        return None, "base commit %s is not on GitHub: %s" % (base_sha[:12], err[-300:])
    rc, new_tree, err = api("POST", "repos/%s/git/trees" % repo, {"base_tree": base_commit["tree"]["sha"], "tree": tree})
    if rc != 0 or not new_tree:
        return None, "tree create failed: %s" % err[-300:]
    rc, commit, err = api("POST", "repos/%s/git/commits" % repo,
                          {"message": message, "tree": new_tree["sha"], "parents": [base_sha]})
    if rc != 0 or not commit:
        return None, "commit create failed: %s" % err[-300:]
    new_sha = commit["sha"]
    rc, _, err = api("POST", "repos/%s/git/refs" % repo, {"ref": "refs/heads/%s" % branch, "sha": new_sha})
    if rc != 0:
        # 既にある枝は早送りだけ許す（force しない。他人の commit を消さない）
        rc, _, err2 = api("PATCH", "repos/%s/git/refs/heads/%s" % (repo, branch), {"sha": new_sha, "force": False})
        if rc != 0:
            return None, "ref update failed: %s / %s" % (err[-200:], err2[-200:])
    rc, _, err = _git(cwd, "fetch", "-q", "origin", new_sha)
    if rc != 0:
        rc, _, err = _git(cwd, "fetch", "-q", "origin", "refs/heads/%s" % branch)
    if rc != 0:
        return new_sha, "committed on GitHub as %s but fetch failed: %s" % (new_sha[:12], err.strip()[-200:])
    rc, _, err = _git(cwd, "reset", "-q", "--mixed", new_sha)
    if rc != 0:
        return new_sha, "committed on GitHub as %s but local reset failed: %s" % (new_sha[:12], err.strip()[-200:])
    return new_sha, None
