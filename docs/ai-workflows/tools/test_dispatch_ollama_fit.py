"""Memory gate for Ollama models (#589): the caller refuses a model that would spill into RAM where it must not."""
import dispatch

R = dispatch.ollama_fit_reason
BIG, SMALL = 34.3, 9.0


def test_remote_refuses_model_bigger_than_remote_gpu():
    why = R("qwen4:35b-a3b", BIG, False, 0, None, 12)
    assert why and "spill" in why and "#589" in why


def test_remote_allows_model_that_fits_remote_gpu():
    assert R("qwen3:14b", SMALL, False, 0, None, 12) is None


def test_remote_counts_context_on_top_of_weights():
    # 11GB of weights + KV cache for num_ctx 16384 does not fit a 12GB GPU (codex 2026-12-29)
    assert R("qwen3:14b-q8", 11.0, False, 0, None, 12)


def test_local_vram_reads_free_not_total():
    class Run:
        def __call__(self, cmd, **kw):
            self.cmd = cmd
            return type("R", (), {"returncode": 0, "stdout": "8192\n"})()
    run = Run()
    assert dispatch.local_vram_gb(run) == 8.0 and "--query-gpu=memory.free" in run.cmd


def test_local_spill_refused_when_memory_short():
    # company PC before the freeze: 15.8GB free, commit 90/100GB
    assert R("qwen4:35b-a3b", BIG, True, 12, (15.8, 90, 100), 12)


def test_local_spill_allowed_when_memory_ample():
    assert R("qwen4:35b-a3b", BIG, True, 12, (60, 30, 100), 12) is None


def test_local_spill_refused_when_commit_would_pass_limit():
    assert R("qwen4:35b-a3b", BIG, True, 12, (60, 70, 100), 12)


def test_local_model_that_fits_gpu_never_refused():
    assert R("qwen3:8b", 5.2, True, 12, (1, 99, 100), 12) is None


def test_local_spill_refused_when_memory_unknown():
    assert R("qwen4:35b-a3b", BIG, True, 12, None, 12)


def test_pick_skips_to_model_that_fits(monkeypatch):
    monkeypatch.setenv("DISPATCH_OLLAMA_URL", "http://100.64.0.1:11434")
    monkeypatch.delenv("DISPATCH_OLLAMA_REMOTE_VRAM_GB", raising=False)
    sizes = {"qwen4:35b-a3b": BIG, "qwen3:8b": 5.2}
    assert dispatch.pick_fitting_model(["qwen4:35b-a3b", "qwen3:8b"], None, sizes) == ("qwen3:8b", None)


def test_pick_refuses_named_big_model_remotely(monkeypatch):
    monkeypatch.setenv("DISPATCH_OLLAMA_URL", "http://100.64.0.1:11434")
    model, why = dispatch.pick_fitting_model(dispatch.LOCAL_AGENT_CHAIN, "qwen4:35b-a3b", {"qwen4:35b-a3b": BIG})
    assert model is None and "remote GPU" in why


def test_pick_reports_down_ollama():
    assert dispatch.pick_fitting_model(["qwen3:8b"], None, {})[0] is None


def test_local_small_spill_still_checked_against_memory():
    # 2GB over the GPU with almost no free RAM must be refused too (codex 2026-12-29)
    assert R("m", 14.0, True, 12, (10, 84, 100), 12)


def test_named_model_not_installed_is_refused():
    model, why = dispatch.pick_fitting_model(["qwen3:8b"], "qwen9:999b", {"qwen3:8b": 5.2})
    assert model is None and "not installed" in why


def test_unknown_size_is_refused():
    assert R("m", 0, True, 12, (60, 10, 100), 12)


def test_gate_lets_only_one_local_job_through(monkeypatch, tmp_path):
    # two dispatches must not both pass the memory check before either loads (codex 2026-12-29)
    monkeypatch.setenv("DISPATCH_OLLAMA_URL", "http://127.0.0.1:11434")
    monkeypatch.setattr(dispatch.tempfile, "gettempdir", lambda: str(tmp_path))
    with dispatch.ollama_gate():
        try:
            with dispatch.ollama_gate(wait_timeout=0.3, poll=0.1):
                raise AssertionError("second job got the gate while the first held it")
        except RuntimeError as e:
            assert "held the gate" in str(e)
    with dispatch.ollama_gate(wait_timeout=0.3, poll=0.1):
        pass  # free again after the first job ends


def test_gate_not_used_for_remote(monkeypatch, tmp_path):
    monkeypatch.setenv("DISPATCH_OLLAMA_URL", "http://100.64.0.1:11434")
    monkeypatch.setattr(dispatch.tempfile, "gettempdir", lambda: str(tmp_path))
    with dispatch.ollama_gate():
        with dispatch.ollama_gate(wait_timeout=0.1, poll=0.05):
            pass


def test_loaded_model_with_small_context_is_checked_again(monkeypatch):
    monkeypatch.setenv("DISPATCH_OLLAMA_URL", "http://127.0.0.1:11434")
    monkeypatch.setattr(dispatch, "local_vram_gb", lambda: 12)
    monkeypatch.setattr(dispatch, "local_memory", lambda: (15.8, 90, 100))
    sizes = {"qwen4:35b-a3b": BIG}
    assert dispatch.ollama_fit_now("qwen4:35b-a3b", sizes, {"qwen4:35b-a3b": 16384}) is None
    assert dispatch.ollama_fit_now("qwen4:35b-a3b", sizes, {"qwen4:35b-a3b": 4096})


def test_bad_remote_vram_setting_refuses_instead_of_passing(monkeypatch):
    for bad in ("nan", "abc", "-1"):
        monkeypatch.setenv("DISPATCH_OLLAMA_REMOTE_VRAM_GB", bad)
        assert dispatch.remote_vram_gb() == 0.0
    monkeypatch.setenv("DISPATCH_OLLAMA_URL", "http://100.64.0.1:11434")
    monkeypatch.setenv("DISPATCH_OLLAMA_REMOTE_VRAM_GB", "nan")
    assert dispatch.ollama_fit_now("qwen3:8b", {"qwen3:8b": 5.2}, {})


def test_nan_size_is_refused():
    assert R("qwen3:8b", float("nan"), False, 0, None, 12)
    assert R("qwen3:8b", float("nan"), True, 12, (60, 10, 100), 12)
