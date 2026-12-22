"""Test-only helper: run git in tests without the machine's global/system git config.

Why (2026-12-22, #485): on BESTTRUST-NOTE the global config has commit.gpgsign=true with an SSH key file that
does not exist, so every `git commit` inside the dispatch tests failed there (commit_on_behalf 15, delegation 7,
outward_guard 1) while passing on other machines. Tests must not depend on the developer's git settings.

Call isolate() at import time of a test module. It points GIT_CONFIG_GLOBAL at a fresh file that only sets an
author and turns signing off, and sets GIT_CONFIG_NOSYSTEM=1. Child processes (git run by dispatch.py) inherit it.
"""
import atexit
import os
import shutil
import tempfile

_DIR = None


def isolate():
    global _DIR
    if _DIR is not None:
        return os.environ["GIT_CONFIG_GLOBAL"]
    _DIR = tempfile.mkdtemp(prefix="git-test-config-")
    atexit.register(shutil.rmtree, _DIR, True)
    path = os.path.join(_DIR, "gitconfig")
    with open(path, "w", encoding="utf-8") as f:
        f.write("[user]\n\tname = test\n\temail = test@example.invalid\n"
                "[commit]\n\tgpgsign = false\n[tag]\n\tgpgsign = false\n"
                "[init]\n\tdefaultBranch = main\n")
    os.environ["GIT_CONFIG_GLOBAL"] = path
    os.environ["GIT_CONFIG_NOSYSTEM"] = "1"
    return path
