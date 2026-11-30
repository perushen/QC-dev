import http.client
import json
import threading
from dataclasses import replace

import pytest

from app.auth import AuthError, AuthService, LockedOut
from app.cli import build, main
from app.review_ui import make_server

PW = "correct horse battery"


class Clock:
    t = 1_000_000.0
    def __call__(self): return self.t


@pytest.fixture
def ui(cfg):
    cfg = replace(cfg, PASSWORD_HASH_ITERATIONS=1000)  # keep tests fast
    orch, store, audit, gate = build(cfg)
    orch.run()
    clock = Clock()
    auth = AuthService(cfg, audit, clock)
    auth.add_user("Reviewer@Firm.test", PW)
    srv = make_server(cfg, store, gate, auth, port=0)
    threading.Thread(target=srv.serve_forever, daemon=True).start()

    def call(method, path, body=None, cookie=None, csrf=None):
        c = http.client.HTTPConnection("127.0.0.1", srv.server_address[1], timeout=5)
        h = {}
        if cookie: h["Cookie"] = cookie
        if csrf: h["X-CSRF-Token"] = csrf
        c.request(method, path, json.dumps(body) if body is not None else None, h)
        r = c.getresponse()
        raw = r.read().decode()
        return r.status, (json.loads(raw) if r.getheader("Content-Type") == "application/json" else raw), r.getheader("Set-Cookie")

    def login(username="reviewer@firm.test", password=PW):
        status, _, set_cookie = call("POST", "/api/login", {"username": username, "password": password})
        assert status == 200
        cookie = set_cookie.split(";")[0]
        return cookie, call("GET", "/api/me", cookie=cookie)[1]["csrf"]

    yield type("UI", (), dict(cfg=cfg, store=store, audit=audit, auth=auth, clock=clock, call=staticmethod(call), login=staticmethod(login)))
    srv.shutdown(); srv.server_close()


def events(ui, name):
    return [e for e in ui.audit.read() if e["event"] == name]


def test_nothing_is_readable_without_signing_in(ui):
    for path in ("/api/drafts", "/api/briefs", "/api/briefs/acc_001", "/api/me"):
        assert ui.call("GET", path)[0] == 401
    did = ui.store.list()[0].id
    assert ui.call("POST", f"/api/drafts/{did}/approve", {})[0] == 401
    assert ui.store.get(did).status.value == "PENDING_REVIEW"
    status, page, _ = ui.call("GET", "/")
    assert status == 200 and "Sign in" in page and "Drafts" not in page
    assert ui.call("GET", "/api/drafts", cookie="rc_session=forged")[0] == 401


def test_login_sets_a_locked_down_cookie_and_grants_access(ui):
    status, body, set_cookie = ui.call("POST", "/api/login", {"username": " REVIEWER@firm.test ", "password": PW})
    assert status == 200 and body == {"username": "reviewer@firm.test"}
    assert "HttpOnly" in set_cookie and "SameSite=Strict" in set_cookie
    cookie = set_cookie.split(";")[0]
    assert len(ui.call("GET", "/api/drafts", cookie=cookie)[1]) == 3
    assert "Signed in as" in ui.call("GET", "/", cookie=cookie)[1]
    assert events(ui, "auth_login_success")[0]["user"] == "reviewer@firm.test"


def test_wrong_credentials_are_rejected_and_audited_without_secrets(ui):
    assert ui.call("POST", "/api/login", {"username": "reviewer@firm.test", "password": "nope-nope-nope"})[0] == 401
    assert ui.call("POST", "/api/login", {"username": "typed-my-password-here", "password": "x"})[0] == 401
    assert [e["user"] for e in events(ui, "auth_login_failed")] == ["reviewer@firm.test", "(unknown)"]
    raw = ui.cfg.audit_path.read_text() + ui.cfg.users_path.read_text()
    assert PW not in raw and "nope-nope-nope" not in raw and "typed-my-password-here" not in raw


def test_lockout_after_repeated_failures(ui):
    for _ in range(ui.cfg.MAX_LOGIN_ATTEMPTS):
        assert ui.call("POST", "/api/login", {"username": "reviewer@firm.test", "password": "bad"})[0] == 401
    assert ui.call("POST", "/api/login", {"username": "reviewer@firm.test", "password": PW})[0] == 429  # even if right
    ui.clock.t += ui.cfg.LOGIN_LOCKOUT_SECONDS + 1
    ui.login()


def test_actions_need_csrf_token_and_are_attributed_to_the_user(ui):
    cookie, csrf = ui.login()
    did = ui.store.list()[0].id
    assert ui.call("POST", f"/api/drafts/{did}/approve", {}, cookie=cookie)[0] == 403
    assert ui.call("POST", f"/api/drafts/{did}/approve", {}, cookie=cookie, csrf="wrong")[0] == 403
    assert ui.store.get(did).status.value == "PENDING_REVIEW"
    status, body, _ = ui.call("POST", f"/api/drafts/{did}/approve", {}, cookie=cookie, csrf=csrf)
    assert status == 200 and body["status"] == "APPROVED" and body["reviewer"] == "reviewer@firm.test"
    assert events(ui, "draft_transition")[-1]["reviewer"] == "reviewer@firm.test"
    assert ui.call("POST", f"/api/drafts/{did}/release", {}, cookie=cookie, csrf=csrf)[0] == 200
    assert events(ui, "release_to_outbox")[-1]["approved_by"] == "reviewer@firm.test"


def test_logout_and_expiry_end_the_session(ui):
    cookie, csrf = ui.login()
    assert ui.call("POST", "/api/logout", {}, cookie=cookie, csrf=csrf)[0] == 200
    assert ui.call("GET", "/api/drafts", cookie=cookie)[0] == 401
    cookie, _ = ui.login()
    ui.clock.t += ui.cfg.SESSION_TTL_MINUTES * 60 + 1
    assert ui.call("GET", "/api/drafts", cookie=cookie)[0] == 401
    assert events(ui, "auth_logout") and events(ui, "auth_session_expired")


def test_user_management(ui):
    with pytest.raises(ValueError):
        ui.auth.add_user("short@firm.test", "too-short")
    with pytest.raises(ValueError):
        ui.auth.add_user("reviewer@firm.test", PW)  # duplicate
    cookie, _ = ui.login()
    assert ui.auth.remove_user("reviewer@firm.test") and ui.auth.list_users() == []
    assert ui.call("GET", "/api/drafts", cookie=cookie)[0] == 401  # removal ends their sessions
    with pytest.raises(AuthError):
        ui.auth.login("reviewer@firm.test", PW)


def test_cli_refuses_to_serve_without_users_and_demo_keeps_logins(cfg, capsys, monkeypatch):
    d = ["--data-dir", str(cfg.DATA_DIR)]
    assert main(d + ["serve"]) == 2 and "user add" in capsys.readouterr().err
    monkeypatch.setattr("sys.stdin", __import__("io").StringIO(PW + "\n"))
    assert main(d + ["user", "add", "a@firm.test", "--password-stdin"]) == 0
    assert main(d + ["demo"]) == 0  # resets data but not logins
    capsys.readouterr()
    assert main(d + ["user", "list"]) == 0 and capsys.readouterr().out.strip() == "a@firm.test"
