import json
from dataclasses import replace
from types import SimpleNamespace

import pytest

from app.cli import DEMO_USERS, build
from app.config import Config

PW = "correct horse battery"
DEMO, SECOND, LEAD = (u[0] for u in DEMO_USERS)


@pytest.fixture
def cfg(tmp_path):
    return replace(Config(), DATA_DIR=tmp_path / "data")


@pytest.fixture
def env(cfg):
    orch, store, audit, gate = build(cfg)
    return cfg, orch, store, audit, gate


class Clock:
    t = 1_000_000.0

    def __call__(self):
        return self.t


class Api:
    """A browser stand-in: its own cookie jar, and the CSRF token on every non-GET request."""

    def __init__(self, app, username=None, password=PW, **client_kw):
        from fastapi.testclient import TestClient
        self.c, self.csrf, self.username = TestClient(app, **client_kw), None, username
        if username:
            r = self.c.post("/api/login", json={"username": username, "password": password})
            assert r.status_code == 200, r.text
            self.csrf = self.c.get("/api/me").json()["csrf"]

    def _headers(self):
        return {"X-CSRF-Token": self.csrf} if self.csrf else {}

    def get(self, path, **kw):
        return self.c.get(path, **kw)

    def post(self, path, json=None):
        return self.c.post(path, json={} if json is None else json, headers=self._headers())

    def put(self, path, json=None):
        return self.c.put(path, json={} if json is None else json, headers=self._headers())

    def delete(self, path):
        return self.c.delete(path, headers=self._headers())

    def ask(self, message, **context):
        r = self.post("/api/assistant/messages", {"message": message, "context": context})
        assert r.status_code == 200, r.text
        return r.json()


class StubClaude:
    """Stands in for the Anthropic client. `reply(kind, payload, kwargs)` returns the JSON the model
    would produce, or raises / returns the string "refusal"."""

    def __init__(self, reply):
        self.reply, self.calls = reply, []
        self.beta = SimpleNamespace(messages=SimpleNamespace(create=self._create))
        self.messages = SimpleNamespace(create=self._create)

    def _create(self, **kw):
        from app.assistant import providers
        kind = {providers.ROUTER_SYSTEM: "route", providers.REWRITE_SYSTEM: "rewrite",
                providers.ANSWER_SYSTEM: "answer"}.get(kw["system"], "other")
        content = kw["messages"][0]["content"]
        payload = json.loads(content[content.index("{"):])
        self.calls.append(SimpleNamespace(kind=kind, payload=payload, kw=kw, raw=content))
        out = self.reply(kind, payload, kw)
        if out == "refusal":
            return SimpleNamespace(stop_reason="refusal", model=kw["model"], content=[],
                                   stop_details=SimpleNamespace(category="cyber", explanation=""))
        return SimpleNamespace(stop_reason="end_turn", model=kw["model"], stop_details=None, content=[
            SimpleNamespace(type="thinking", thinking=""), SimpleNamespace(type="text", text=json.dumps(out))])


def make_web(cfg, provider_client=None, run=True):
    from app.auth import AuthService
    from app.web.api import build_services, create_app

    cfg = replace(cfg, PASSWORD_HASH_ITERATIONS=1000, ACTOR="system:web",
                  ASSISTANT_PROVIDER="claude" if provider_client else "mock")
    orch, store, audit, gate = build(cfg)
    if run:
        orch.run()
    clock = Clock()
    auth = AuthService(cfg, audit, clock)
    for username, role, name in DEMO_USERS:
        auth.add_user(username, PW, role, name)
    provider = None
    if provider_client:
        from app.assistant.providers import make_provider
        provider = make_provider(cfg, audit, provider_client)
    svc = build_services(cfg, orch, store, audit, gate, auth, provider)
    app = create_app(svc)
    return SimpleNamespace(
        cfg=cfg, svc=svc, app=app, store=store, audit=audit, auth=auth, clock=clock, orch=orch,
        login=lambda username=DEMO, **kw: Api(app, username, **kw), anon=lambda **kw: Api(app, **kw),
        events=lambda name: [e for e in audit.read() if e["event"] == name])


@pytest.fixture
def web(cfg):
    return make_web(cfg)
