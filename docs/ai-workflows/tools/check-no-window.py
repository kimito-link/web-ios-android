#!/usr/bin/env python3
"""check-no-window.py - fail if a tool in docs/ai-workflows/tools/ can flash a black console window on Windows.

Why (Issue #482, 2026-12-17): job-runner runs from Task Scheduler without a console, so every child process started
without CREATE_NO_WINDOW opened a black window on the user's screen. The fix routes all child processes through
win_subprocess.py; this check keeps it that way.

Usage: python docs/ai-workflows/tools/check-no-window.py [repo-or-tools-dir]   (exit 0 = all good)
Checks:
  1. .py (except test_*.py and win_subprocess.py): no direct subprocess.run/Popen/call/check_call/check_output,
     os.system or os.popen, unless the call passes creationflags containing CREATE_NO_WINDOW (or 0x08000000).
  2. .mjs: child_process exec/execSync/execFile/execFileSync/spawn/spawnSync calls carry `windowsHide: true`.
  3. py_compile of every checked .py.
  4. unit tests of win_subprocess (os.name patched to "nt" / "posix").
  5. every existing test_*.py (unittest) in the folder.
"""
import ast, io, os, py_compile, re, subprocess, sys, unittest
from unittest import mock

RAW_SUBPROCESS = {"run", "Popen", "call", "check_call", "check_output"}
RAW_OS = {"system", "popen"}
NO_WINDOW_MARK = re.compile(r"CREATE_NO_WINDOW|0x0*8000000\b", re.I)
JS_CALLS = re.compile(r"\b(execFileSync|execFile|execSync|exec|spawnSync|spawn)\s*\(")


def tools_dir(arg):
    here = os.path.dirname(os.path.abspath(__file__))
    if not arg:
        return here
    cand = os.path.join(arg, "docs", "ai-workflows", "tools")
    return os.path.abspath(cand if os.path.isdir(cand) else arg)


def _raw_attr(node):
    """'subprocess.run' etc. when node is a direct reference to a window-opening function, else None."""
    if isinstance(node, ast.Attribute) and isinstance(node.value, ast.Name):
        if node.value.id == "subprocess" and node.attr in RAW_SUBPROCESS:
            return f"subprocess.{node.attr}"
        if node.value.id == "os" and node.attr in RAW_OS:
            return f"os.{node.attr}"
    return None


def _flags_hide_window(call, src, assigns):
    for kw in call.keywords:
        if kw.arg != "creationflags":
            continue
        seg = ast.get_source_segment(src, kw.value) or ""
        if NO_WINDOW_MARK.search(seg):
            return True
        if isinstance(kw.value, ast.Name):
            return any(NO_WINDOW_MARK.search(s) for s in assigns.get(kw.value.id, []))
    return False


def check_py(path):
    src = open(path, encoding="utf-8").read()
    tree = ast.parse(src, filename=path)
    assigns = {}
    for n in ast.walk(tree):
        if isinstance(n, ast.Assign):
            for t in n.targets:
                if isinstance(t, ast.Name):
                    assigns.setdefault(t.id, []).append(ast.get_source_segment(src, n.value) or "")
    bad, seen = [], set()
    for n in ast.walk(tree):
        if isinstance(n, ast.ImportFrom) and n.module in ("subprocess", "os"):
            names = RAW_SUBPROCESS if n.module == "subprocess" else RAW_OS
            for a in n.names:
                if a.name in names or a.name == "*":
                    bad.append((n.lineno, f"from {n.module} import {a.name}"))
        if isinstance(n, ast.Call):
            refs = [n.func] if not isinstance(n.func, ast.BoolOp) else list(n.func.values)
            for r in refs:
                name = _raw_attr(r)
                if name:
                    seen.add(id(r))
                    if name.startswith("os.") or not _flags_hide_window(n, src, assigns):
                        bad.append((n.lineno, name))
    for n in ast.walk(tree):  # stray references, e.g. `runner = subprocess.run`
        name = _raw_attr(n)
        if name and id(n) not in seen:
            bad.append((n.lineno, f"{name} (reference)"))
    return sorted(set(bad))


def check_mjs(path):
    src = open(path, encoding="utf-8").read()
    if "child_process" not in src:
        return []
    bad = []
    for m in JS_CALLS.finditer(src):
        if src[max(0, m.start() - 1)] in ".":  # obj.exec(...) such as regex.exec — not child_process
            continue
        depth, i = 0, m.end() - 1
        while i < len(src):
            depth += {"(": 1, ")": -1}.get(src[i], 0)
            if depth == 0:
                break
            i += 1
        if not re.search(r"windowsHide\s*:\s*true", src[m.start():i + 1]):
            bad.append((src.count("\n", 0, m.start()) + 1, m.group(1)))
    return bad


class WinSubprocessTest(unittest.TestCase):
    def setUp(self):
        sys.path.insert(0, TOOLS)
        import win_subprocess
        self.ws = win_subprocess
        self.flag = getattr(subprocess, "CREATE_NO_WINDOW", 0x08000000)

    def test_nt_adds_flag(self):
        with mock.patch.object(self.ws.os, "name", "nt"):
            self.assertEqual(self.ws.no_window_kwargs(cwd="x")["creationflags"], self.flag)

    def test_nt_keeps_existing_flags(self):
        with mock.patch.object(self.ws.os, "name", "nt"):
            kw = self.ws.no_window_kwargs(creationflags=0x00004000, timeout=5)
            self.assertEqual(kw["creationflags"], 0x00004000 | self.flag)
            self.assertEqual(kw["timeout"], 5)

    def test_posix_adds_nothing(self):
        with mock.patch.object(self.ws.os, "name", "posix"):
            self.assertNotIn("creationflags", self.ws.no_window_kwargs(cwd="x"))
            self.assertEqual(self.ws.no_window_kwargs(creationflags=3)["creationflags"], 3)

    def test_wrappers_pass_through(self):
        for fn in ("run", "Popen", "call", "check_call", "check_output"):
            with mock.patch.object(self.ws.os, "name", "nt"), mock.patch.object(subprocess, fn) as m:
                getattr(self.ws, fn)(["x"], shell=True)
                m.assert_called_once_with(["x"], shell=True, creationflags=self.flag)


def main():
    global TOOLS
    TOOLS = tools_dir(sys.argv[1] if len(sys.argv) > 1 else None)
    fails = []
    for name in sorted(os.listdir(TOOLS)):
        p = os.path.join(TOOLS, name)
        if name.endswith(".py") and not name.startswith("test_") and name != "win_subprocess.py":
            try:
                py_compile.compile(p, doraise=True)
            except py_compile.PyCompileError as e:
                fails.append(f"{name}: does not compile: {e.msg}")
                continue
            for line, what in check_py(p):
                fails.append(f"{name}:{line}: {what} without CREATE_NO_WINDOW — use win_subprocess.{what.split('.')[-1].split(' ')[0]}")
        elif name.endswith(".mjs"):
            for line, what in check_mjs(p):
                fails.append(f"{name}:{line}: {what}() without windowsHide: true")
    py_compile.compile(os.path.join(TOOLS, "win_subprocess.py"), doraise=True)

    out = io.StringIO()
    runner = unittest.TextTestRunner(stream=out, verbosity=1)
    r = runner.run(unittest.defaultTestLoader.loadTestsFromTestCase(WinSubprocessTest))
    if not r.wasSuccessful():
        fails.append("win_subprocess unit tests failed:\n" + out.getvalue())

    # existing unit tests, each in its own process so module-level state does not leak between files
    tests = sorted(n for n in os.listdir(TOOLS) if n.startswith("test_") and n.endswith(".py"))
    for t in tests:
        sys.path.insert(0, TOOLS)
        import win_subprocess
        p = win_subprocess.run([sys.executable, "-m", "unittest", "-q", t[:-3]], cwd=TOOLS, capture_output=True,
                               text=True, encoding="utf-8", errors="replace", timeout=600)
        if p.returncode == 5:  # Python 3.12+: no unittest.TestCase in a pytest-style file — call its test_* functions
            p = win_subprocess.run([sys.executable, "-c", PLAIN_TESTS, t[:-3]], cwd=TOOLS, capture_output=True,
                                   text=True, encoding="utf-8", errors="replace", timeout=600)
        if p.returncode != 0:
            fails.append(f"{t} failed:\n{(p.stdout + p.stderr)[-3000:]}")

    if fails:
        print("check-no-window: FAIL")
        for f in fails:
            print("  - " + f)
        return 1
    print(f"check-no-window: OK ({len(tests)} test files, win_subprocess {r.testsRun} tests)")
    return 0


PLAIN_TESTS = ("import importlib, sys; m = importlib.import_module(sys.argv[1]); "
               "fs = [f for n, f in vars(m).items() if n.startswith('test_') and callable(f)]; "
               "[f() for f in fs]; sys.exit(0 if fs else 5)")
TOOLS = None
if __name__ == "__main__":
    sys.exit(main())
