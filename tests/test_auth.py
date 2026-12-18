import io

import pytest

from app.auth import AuthError
from app.cli import main

from .conftest import DEMO, LEAD, PW, SECOND

PRIVATE_GETS = ("/api/me", "/api/dashboard", "/api/accounts", "/api/accounts/acc_001", "/api/briefs",
                "/api/briefs/acc_001", "/api/drafts", "/api/tasks", "/api/recommendations", "/api/analytics",
                "/api/assistant/history", "/api/settings", "/api/artifacts/doc_201", "/api/search?q=meridian",
                "/api/admin/users", "/api/admin/audit")


def test_nothing_is_readable_without_signing_in(web):
    anon = web.anon()
    for path in PRIVATE_GETS:
        assert anon.get(path).status_code == 401, path
    did = web.store.list()[0].id
    d = web.store.get(did)
    assert anon.post(f"/api/drafts/{did}/approve", {"version": 1, "subject": d.subject, "body": d.body}).status_code == 401
    assert web.store.get(did).status.value == "PENDING_REVIEW"
    shell = anon.get("/")  # the app shell is static: it carries no data, with or without a session
    assert shell.status_code in (200, 503) and "Meridian" not in shell.text and "Sarah" not in shell.text
    forged = web.anon()
    forged.c.cookies.set("rc_session", "forged")
    assert forged.get("/api/drafts").status_code == 401
    assert {e["path"] for e in web.events("api_denied")} >= {"/api/drafts", "/api/dashboard"}


def test_login_sets_a_locked_down_cookie_and_grants_access(web):
    anon = web.anon()
    r = anon.c.post("/api/login", json={"username": f" {DEMO.upper()} ", "password": PW})
    assert r.status_code == 200 and r.json() == {"username": DEMO, "name": "Demo User", "role": "rm"}
    cookie = r.headers["set-cookie"].lower()
    assert "httponly" in cookie and "samesite=strict" in cookie and "path=/" in cookie
    assert len(anon.get("/api/drafts").json()) == 3
    assert web.events("auth_login_success")[0]["user"] == DEMO


def test_wrong_credentials_are_rejected_and_audited_without_secrets(web):
    anon = web.anon()
    assert anon.c.post("/api/login", json={"username": DEMO, "password": "nope-nope-nope"}).status_code == 401
    assert anon.c.post("/api/login", json={"username": "typed-my-password-here", "password": "x"}).status_code == 401
    assert [e["user"] for e in web.events("auth_login_failed")] == [DEMO, "(unknown)"]
    raw = web.cfg.audit_path.read_text() + web.cfg.users_path.read_text()
    assert PW not in raw and "nope-nope-nope" not in raw and "typed-my-password-here" not in raw


def test_lockout_after_repeated_failures(web):
    anon = web.anon()
    for _ in range(web.cfg.MAX_LOGIN_ATTEMPTS):
        assert anon.c.post("/api/login", json={"username": DEMO, "password": "bad"}).status_code == 401
    assert anon.c.post("/api/login", json={"username": DEMO, "password": PW}).status_code == 429  # even if right
    web.clock.t += web.cfg.LOGIN_LOCKOUT_SECONDS + 1
    web.login()


def test_actions_need_csrf_token_and_are_attributed_to_the_user(web):
    api = web.login()
    d = api.get("/api/drafts").json()[0]
    seen = {"version": d["version"], "subject": d["subject"], "body": d["body"]}
    path = f"/api/drafts/{d['id']}/approve"
    assert api.c.post(path, json=seen).status_code == 403
    assert api.c.post(path, json=seen, headers={"X-CSRF-Token": "wrong"}).status_code == 403
    assert web.store.get(d["id"]).status.value == "PENDING_REVIEW"
    r = api.post(path, seen)
    assert r.status_code == 200 and r.json()["status"] == "APPROVED" and r.json()["reviewer"] == DEMO
    assert web.events("draft_transition")[-1]["reviewer"] == DEMO
    assert api.post(f"/api/drafts/{d['id']}/release").status_code == 200
    assert web.events("release_to_outbox")[-1]["approved_by"] == DEMO


def test_logout_and_expiry_end_the_session(web):
    api = web.login()
    assert api.post("/api/logout").status_code == 200
    assert api.get("/api/drafts").status_code == 401
    api = web.login()
    web.clock.t += web.cfg.SESSION_TTL_MINUTES * 60 + 1
    assert api.get("/api/drafts").status_code == 401
    assert web.events("auth_logout") and web.events("auth_session_expired")


def test_session_can_be_extended_before_it_ends(web):
    api = web.login()
    first = api.get("/api/me").json()["session"]
    assert first["expires_at"] - first["server_time"] == web.cfg.SESSION_TTL_MINUTES * 60
    web.clock.t += web.cfg.SESSION_TTL_MINUTES * 60 - 30  # thirty seconds left
    again = api.post("/api/session/refresh").json()
    assert again["expires_at"] - again["server_time"] == web.cfg.SESSION_TTL_MINUTES * 60
    web.clock.t += 600
    assert api.get("/api/drafts").status_code == 200 and web.events("auth_session_refreshed")


def test_user_management(web):
    with pytest.raises(ValueError):
        web.auth.add_user("short@firm.test", "too-short")
    with pytest.raises(ValueError):
        web.auth.add_user(DEMO, PW)  # duplicate
    with pytest.raises(ValueError):
        web.auth.add_user("x@firm.test", PW, role="superuser")
    api = web.login()
    assert web.auth.remove_user(DEMO) and DEMO not in web.auth.list_users()
    assert api.get("/api/drafts").status_code == 401  # removal ends their sessions
    with pytest.raises(AuthError):
        web.auth.login(DEMO, PW)


def test_password_change_needs_the_current_password(web):
    api = web.login()
    assert api.post("/api/password", {"current": "wrong wrong wrong", "new": "a new long password"}).status_code == 400
    assert api.post("/api/password", {"current": PW, "new": "short"}).status_code == 400
    assert api.post("/api/password", {"current": PW, "new": PW}).status_code == 400  # must actually change
    assert api.post("/api/password", {"current": PW, "new": "a new long password"}).status_code == 200
    with pytest.raises(AuthError):
        web.auth.login(DEMO, PW)
    web.login(DEMO, password="a new long password")
    assert "a new long password" not in web.cfg.audit_path.read_text() + web.cfg.users_path.read_text()


def test_password_change_ends_the_users_other_sessions_only(web):
    here, elsewhere, colleague = web.login(), web.login(), web.login(SECOND)
    r = here.post("/api/password", {"current": PW, "new": "a new long password"})
    assert r.status_code == 200 and r.json()["other_sessions_ended"] == 1
    assert here.get("/api/me").status_code == 200  # the session that made the change stays signed in
    assert elsewhere.get("/api/me").status_code == 401  # whoever else held the old password is out
    assert colleague.get("/api/me").status_code == 200  # other people are untouched
    assert web.events("password_changed")[-1]["other_sessions_ended"] == 1


def test_guessing_the_current_password_from_a_session_is_locked_out(web):
    api = web.login()
    for _ in range(web.cfg.MAX_LOGIN_ATTEMPTS):
        assert api.post("/api/password", {"current": "a wrong guess", "new": "a new long password"}).status_code == 400
    # Locked now, even with the right current password; nothing was changed.
    assert api.post("/api/password", {"current": PW, "new": "a new long password"}).status_code == 429
    assert web.events("password_change_failed")[-1]["locked"] is True
    assert web.events("password_change_blocked")
    web.clock.t += web.cfg.LOGIN_LOCKOUT_SECONDS + 1
    assert api.post("/api/password", {"current": PW, "new": "a new long password"}).status_code == 200
    assert "a wrong guess" not in web.cfg.audit_path.read_text()


def test_cli_refuses_to_serve_without_users_and_demo_keeps_logins(cfg, capsys, monkeypatch):
    d = ["--data-dir", str(cfg.DATA_DIR)]
    assert main(d + ["serve"]) == 2 and "user add" in capsys.readouterr().err
    monkeypatch.setattr("sys.stdin", io.StringIO(PW + "\n"))
    assert main(d + ["user", "add", "a@firm.test", "--role", "admin", "--name", "Ada", "--password-stdin"]) == 0
    assert main(d + ["demo"]) == 0  # resets data but not logins
    capsys.readouterr()
    assert main(d + ["user", "list"]) == 0 and capsys.readouterr().out.strip() == "a@firm.test\tadmin\tAda"


def test_cli_creates_demo_logins_matching_the_mock_owners(cfg, capsys, monkeypatch):
    d = ["--data-dir", str(cfg.DATA_DIR)]
    monkeypatch.setattr("sys.stdin", io.StringIO(PW + "\n"))
    assert main(d + ["user", "demo", "--password-stdin"]) == 0
    capsys.readouterr()
    assert main(d + ["user", "list"]) == 0
    rows = [r.split("\t") for r in capsys.readouterr().out.strip().splitlines()]
    assert [(r[0], r[1]) for r in rows] == [(DEMO, "rm"), (SECOND, "rm"), (LEAD, "admin")]
