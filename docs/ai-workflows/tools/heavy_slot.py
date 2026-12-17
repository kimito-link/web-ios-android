"""
heavy_slot.py - run heavy background work (other brains, builds, video renders, browser runs) so that many
sessions and orchestration at once do not make the PC feel stuck.

Why (2026-12-05, りんく「複数起動してもオーケストレーションしてもおもくならないようにして」):
  Measured on the office PC (24 cores, 7 Claude Code sessions + dispatch + a video render): CPU 65-96%.
  Long-lived processes added up to only ~35%; the rest was bursts of short work. Nothing limited how many heavy
  jobs ran at once, and every job ran at normal priority, so a render or a test run competed equally with the
  Claude sessions the person is typing into.

Two things, both machine-wide and with no server:
  1. Slots: at most N heavy jobs at a time on this PC. A slot is a file <dir>/slot-<i>.json created with O_EXCL
     (atomic on Windows and POSIX). A slot whose holder process is gone (or older than STALE_SECONDS) is reclaimed,
     so a crashed job never blocks the queue. Waiting longer than wait_timeout runs anyway (fail-open: a stuck
     queue must not stop work), and says so on stderr.
  2. Low priority: the job runs at BELOW_NORMAL (Windows) / nice +10 (POSIX), so interactive sessions win the CPU.

Settings (environment):
  HEAVY_SLOTS      number of slots (default: cpu_count // 6, at least 2). 0 = no slots (priority only).
  HEAVY_SLOT_DIR   where slot files live (default: <temp>/heavy-slots, shared by every session on the PC).
  HEAVY_PRIORITY   "normal" to keep normal priority.

CLI (for scripts outside dispatch.py, e.g. a video render or a Playwright run):
  python heavy_slot.py [--name render] [--slots 2] [--wait 7200] -- ffmpeg -i in.mp4 out.mp4
  python heavy_slot.py --status          # who holds which slot
Exit code is the command's own.
"""
import argparse, contextlib, json, os, subprocess, sys, tempfile, time
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import win_subprocess  # child processes without a black console window (Issue #482)  # noqa: E402

STALE_SECONDS = 6 * 3600
BELOW_NORMAL_PRIORITY_CLASS = 0x00004000


def default_slots():
    v = os.environ.get("HEAVY_SLOTS")
    if v is not None and v.strip() != "":
        try:
            return max(0, int(v))
        except ValueError:
            pass
    return max(2, (os.cpu_count() or 4) // 6)


def slot_dir():
    return os.environ.get("HEAVY_SLOT_DIR") or os.path.join(tempfile.gettempdir(), "heavy-slots")


def pid_alive(pid):
    """True when a process with this id is running (Windows and POSIX)."""
    try:
        pid = int(pid)
    except (TypeError, ValueError):
        return False
    if pid <= 0:
        return False
    if os.name == "nt":
        import ctypes
        k = ctypes.windll.kernel32
        h = k.OpenProcess(0x1000, False, pid)  # PROCESS_QUERY_LIMITED_INFORMATION
        if not h:
            return False
        try:
            code = ctypes.c_ulong()
            ok = k.GetExitCodeProcess(h, ctypes.byref(code))
            return bool(ok) and code.value == 259  # STILL_ACTIVE
        finally:
            k.CloseHandle(h)
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    except OSError:
        return False
    return True


def _read(path):
    try:
        with open(path, encoding="utf-8") as f:
            return json.load(f)
    except (OSError, ValueError):
        return None


def is_stale(info, now=None):
    """A slot is free to take over when its holder AND the job it started are gone, or it is older than
    STALE_SECONDS, or unreadable. The job's pid counts too: on Windows, killing the holder (heavy_slot / dispatch)
    leaves its child running (2026-12-05 PC test), and that orphan must keep the slot until it ends."""
    if not isinstance(info, dict):
        return True
    now = time.time() if now is None else now
    if now - float(info.get("t", 0) or 0) > STALE_SECONDS:
        return True
    return not pid_alive(info.get("pid")) and not pid_alive(info.get("child"))


def try_acquire(n, name="job", d=None, pid=None):
    """Take a free slot now. Returns the slot file path, or None when all n are busy."""
    d = d or slot_dir()
    os.makedirs(d, exist_ok=True)
    pid = os.getpid() if pid is None else pid
    for i in range(n):
        p = os.path.join(d, f"slot-{i}.json")
        for _ in range(2):  # second try after removing a stale holder
            try:
                fd = os.open(p, os.O_CREAT | os.O_EXCL | os.O_WRONLY)
            except FileExistsError:
                if is_stale(_read(p)):
                    with contextlib.suppress(OSError):
                        os.remove(p)
                    continue
                break
            except OSError:
                break
            with os.fdopen(fd, "w", encoding="utf-8") as f:
                json.dump({"pid": pid, "name": name, "t": time.time()}, f)
            return p
    return None


def note_child(path, child_pid):
    """Record the started job's pid in the slot file (see is_stale)."""
    if not path:
        return
    info = _read(path) or {}
    info["child"] = child_pid
    try:
        with open(path, "w", encoding="utf-8") as f:
            json.dump(info, f)
    except OSError:
        pass


def run(cmd, name="job", n=None, wait_timeout=7200, log=None, timeout=None, **kw):
    """subprocess.run with a slot, below-normal priority and the child's pid recorded in the slot.
    Raises subprocess.TimeoutExpired like subprocess.run (after killing the child)."""
    with slot(name, n, wait_timeout, log=log) as path:
        if log is not None:
            with contextlib.suppress(Exception):
                log.flush()
        merged = {**low_priority_kwargs(), **kw}
        if "creationflags" in kw and "creationflags" in low_priority_kwargs():  # keep the priority as well as the caller's flags
            merged["creationflags"] = kw["creationflags"] | low_priority_kwargs()["creationflags"]
        p = win_subprocess.Popen(cmd, **merged)  # CREATE_NO_WINDOW is OR-ed in on top (priority kept)
        note_child(path, p.pid)
        try:
            p.wait(timeout=timeout)
        except subprocess.TimeoutExpired:
            p.kill()
            p.wait()
            raise
        return subprocess.CompletedProcess(cmd, p.returncode)


def release(path):
    if path:
        with contextlib.suppress(OSError):
            os.remove(path)


@contextlib.contextmanager
def slot(name="job", n=None, wait_timeout=7200, poll=2.0, log=None):
    """Hold one machine-wide slot for the duration of the block. n=0 means no slots (yield at once)."""
    n = default_slots() if n is None else n
    if n <= 0:
        yield None
        return
    t0 = time.time()
    told = False
    path = try_acquire(n, name)
    while path is None and time.time() - t0 < wait_timeout:
        if not told:
            msg = f"[heavy-slot] all {n} slots busy; {name} waits its turn ({slot_dir()})\n"
            (log or sys.stderr).write(msg)
            told = True
        time.sleep(poll)
        path = try_acquire(n, name)
    if path is None:
        (log or sys.stderr).write(f"[heavy-slot] waited {int(time.time() - t0)}s; running {name} without a slot\n")
    try:
        yield path
    finally:
        release(path)


def low_priority_kwargs():
    """subprocess keyword arguments that start the child at below-normal priority."""
    if os.environ.get("HEAVY_PRIORITY", "").lower() == "normal":
        return {}
    if os.name == "nt":
        return {"creationflags": BELOW_NORMAL_PRIORITY_CLASS}
    return {"preexec_fn": lambda: os.nice(10)}


def status(d=None):
    d = d or slot_dir()
    out = []
    try:
        names = sorted(x for x in os.listdir(d) if x.startswith("slot-"))
    except OSError:
        return out
    for x in names:
        info = _read(os.path.join(d, x)) or {}
        out.append({"slot": x, **info, "stale": is_stale(info)})
    return out


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[1])
    ap.add_argument("--name", default="job")
    ap.add_argument("--slots", type=int, default=None)
    ap.add_argument("--wait", type=int, default=7200)
    ap.add_argument("--status", action="store_true")
    ap.add_argument("cmd", nargs=argparse.REMAINDER)
    a = ap.parse_args(argv)
    if a.status:
        print(json.dumps(status(), ensure_ascii=False, indent=1))
        return 0
    cmd = a.cmd[1:] if a.cmd[:1] == ["--"] else a.cmd
    if not cmd:
        ap.error("command required after --")
    return run(cmd, a.name, a.slots, a.wait).returncode


if __name__ == "__main__":
    sys.exit(main())
