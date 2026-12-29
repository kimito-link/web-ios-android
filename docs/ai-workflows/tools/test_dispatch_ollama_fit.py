"""Memory gate for Ollama models (#589): the caller refuses a model that would spill into RAM where it must not."""
import dispatch

R = dispatch.ollama_fit_reason
BIG, SMALL = 34.3, 9.0


def test_remote_refuses_model_bigger_than_remote_gpu():
    why = R("qwen4:35b-a3b", BIG, False, 0, None, 12)
    assert why and "spill" in why and "#589" in why


def test_remote_allows_model_that_fits_remote_gpu():
    assert R("qwen3:14b", SMALL, False, 0, None, 12) is None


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
