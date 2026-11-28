"""Companion link: Python ⇄ animated monkey over WebSocket + HTTP (fake engine, no network)."""

from __future__ import annotations

import pytest

pytest.importorskip("fastapi")

from fastapi import FastAPI  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

from openjarvis.nxxr.companion import CompanionHub, create_companion_router  # noqa: E402


class FakeEngine:
    def __init__(self, reply="Niamey, obviously. [[remember: likes geography]]"):
        self.reply, self.calls = reply, []

    def generate(self, messages, *, model, temperature=0.7, max_tokens=1024, **kw):
        self.calls.append(messages)
        return {"content": self.reply}


def make_app(engine=None, model="qwen3:4b"):
    app = FastAPI()
    app.state.engine, app.state.model, app.state.api_key = engine, model, ""
    hub = CompanionHub()
    app.include_router(create_companion_router(hub))
    return app, hub


def drain_until(ws, kind):
    seen = []
    while True:
        m = ws.receive_json()
        seen.append(m)
        if m["type"] == kind:
            return m, seen


def test_hello_and_state_push():
    app, hub = make_app(FakeEngine())
    c = TestClient(app)
    with c.websocket_connect("/v1/nxxr/companion/ws") as ws:
        hello = ws.receive_json()
        assert hello["type"] == "hello" and "dancing" in hello["states"]
        r = c.post("/v1/nxxr/companion/state", json={"state": "dancing"})
        assert r.status_code == 200 and r.json()["clients"] == 1
        assert ws.receive_json() == {"type": "state", "state": "dancing"}
        assert c.get("/v1/nxxr/companion/status").json()["state"] == "dancing"


def test_unknown_state_rejected():
    app, _ = make_app(FakeEngine())
    assert (
        TestClient(app)
        .post("/v1/nxxr/companion/state", json={"state": "flying"})
        .status_code
        == 400
    )


def test_say_is_broadcast():
    app, _ = make_app(FakeEngine())
    c = TestClient(app)
    with c.websocket_connect("/v1/nxxr/companion/ws") as ws:
        ws.receive_json()
        c.post("/v1/nxxr/companion/say", json={"text": "Salut !"})
        assert ws.receive_json() == {"type": "say", "text": "Salut !"}


def test_ask_over_websocket_thinks_then_speaks_clean_text():
    eng = FakeEngine()
    app, hub = make_app(eng)
    with TestClient(app).websocket_connect("/v1/nxxr/companion/ws") as ws:
        ws.receive_json()
        ws.send_json({"type": "ask", "text": "Capital of Niger?"})
        say, seen = drain_until(ws, "say")
        kinds = [m["type"] for m in seen]
        assert kinds[:2] == ["heard", "state"] and seen[1]["state"] == "thinking"
        assert say["text"] == "Niamey, obviously."  # action tags are never spoken
        assert eng.calls and eng.calls[0][-1].content == "Capital of Niger?"
        assert hub.history[-1] == {"role": "assistant", "content": "Niamey, obviously."}


def test_ask_over_http_returns_reply_and_keeps_history():
    eng = FakeEngine("Sure thing.")
    app, hub = make_app(eng)
    c = TestClient(app)
    assert (
        c.post("/v1/nxxr/companion/ask", json={"text": "hi"}).json()["reply"]
        == "Sure thing."
    )
    c.post("/v1/nxxr/companion/ask", json={"text": "again"})
    roles = [m.role.value for m in eng.calls[1]]
    assert roles == [
        "system",
        "user",
        "assistant",
        "user",
    ]  # previous turn is remembered


def test_ask_without_engine_explains_and_shows_error():
    app, hub = make_app(engine=None, model=None)
    c = TestClient(app)
    with c.websocket_connect("/v1/nxxr/companion/ws") as ws:
        ws.receive_json()
        ws.send_json({"type": "ask", "text": "hello"})
        say, seen = drain_until(ws, "say")
        assert {"type": "state", "state": "error"} in seen and "brain" in say["text"]


def test_websocket_requires_key_when_configured():
    app, _ = make_app(FakeEngine())
    app.state.api_key = "oj_sk_secret"
    with pytest.raises(Exception):
        with TestClient(app).websocket_connect("/v1/nxxr/companion/ws") as ws:
            ws.receive_json()


def test_python_client_against_live_server(monkeypatch):
    """The stdlib client speaks the same HTTP API."""
    from openjarvis.nxxr import companion_client

    app, _ = make_app(FakeEngine("Done."))
    c = TestClient(app)

    def fake_call(self, method, path, body=None):
        r = c.request(method, "/v1/nxxr/companion" + path, json=body)
        assert r.status_code == 200, r.text
        return r.json()

    monkeypatch.setattr(companion_client.Nour, "_call", fake_call)
    n = companion_client.Nour()
    assert n.state("waving")["state"] == "waving"
    assert n.ask("do it") == "Done."
