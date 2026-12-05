import dispatch


def test_picks_first_installed():
    assert dispatch.pick_local_agent_model(["qwen3.6:35b-a3b", "qwen4:35b-a3b"]) == "qwen4:35b-a3b"


def test_falls_back_to_older_when_new_missing():
    assert dispatch.pick_local_agent_model(["qwen3.6:35b-a3b", "llama3:latest"]) == "qwen3.6:35b-a3b"


def test_none_installed_returns_first():
    assert dispatch.pick_local_agent_model([]) == dispatch.LOCAL_AGENT_CHAIN[0]
