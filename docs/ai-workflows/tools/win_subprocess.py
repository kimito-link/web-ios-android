"""win_subprocess.py - start child processes without flashing a black console window on Windows.

Why: job-runner runs from Task Scheduler without a console. Every child started with plain subprocess.* then gets
its own console window, which flashes on the user's screen (2026-12-17, Issue #482). Everything in this folder
starts children through here; check-no-window.py fails if a direct subprocess call comes back.

Behaviour is the same as subprocess.* except that on Windows CREATE_NO_WINDOW is OR-ed into creationflags
(flags already given, such as BELOW_NORMAL_PRIORITY_CLASS, are kept). Nothing is added on other systems.
subprocess.* is looked up at call time, so tests that mock subprocess.run still see the call.
Import: files here put their own folder on sys.path first (they may be loaded via spec_from_file_location).
"""
import os
import subprocess

CREATE_NO_WINDOW = getattr(subprocess, "CREATE_NO_WINDOW", 0x08000000)


def no_window_kwargs(**kw):
    """Return kw with CREATE_NO_WINDOW OR-ed into creationflags on Windows (unchanged elsewhere)."""
    if os.name == "nt":
        kw["creationflags"] = kw.get("creationflags", 0) | CREATE_NO_WINDOW
    return kw


def _is_git(args, kw):
    cmd = kw.get("args", args[0] if args else None)
    head = cmd[0] if isinstance(cmd, (list, tuple)) and cmd else cmd
    return isinstance(head, str) and os.path.splitext(head.replace("\\", "/").rsplit("/", 1)[-1])[0].lower() == "git"


def text_kwargs(args, kw):
    """text=True with no encoding decodes with the locale (cp932 on Japanese Windows).
    git prints paths in UTF-8, so a path such as "デスクトップ" raised UnicodeDecodeError, stdout became None and the
    caller crashed (2026-12-29, dispatch._push_source_refs: every job-runner run failed at the push check).
    git output is read as UTF-8; other programs keep the locale but never raise on a byte they cannot decode."""
    if (kw.get("text") or kw.get("universal_newlines")) and not kw.get("encoding"):
        if _is_git(args, kw):
            kw["encoding"] = "utf-8"
        kw.setdefault("errors", "replace")
    return kw


def run(*args, **kw):
    return subprocess.run(*args, **no_window_kwargs(**text_kwargs(args, kw)))


def Popen(*args, **kw):
    return subprocess.Popen(*args, **no_window_kwargs(**text_kwargs(args, kw)))


def call(*args, **kw):
    return subprocess.call(*args, **no_window_kwargs(**kw))


def check_call(*args, **kw):
    return subprocess.check_call(*args, **no_window_kwargs(**kw))


def check_output(*args, **kw):
    return subprocess.check_output(*args, **no_window_kwargs(**text_kwargs(args, kw)))
