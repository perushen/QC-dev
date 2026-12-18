"""API and integration tests for the web tier: authorization, drafts, dashboard, hardening."""
import json
import re
from dataclasses import replace

import pytest
from fastapi.routing import APIRoute

from app.schemas import Message
from app.userstate import UserState

from .conftest import DEMO, LEAD, PW, SECOND, Api, make_web

MERIDIAN_ONLY = ("Meridian", "acc_001", "Sarah", "Okafor", "EM Debt", "ESG screening", "doc_201", "ai_401")
NORTHWIND_ONLY = ("Northwind", "acc_003", "Priya", "Raman", "Multi-Asset", "doc_204", "ai_402")


def api_routes(app):
    """Every route, whether the framework keeps included routers flattened or nested."""
    def walk(routes):
        for r in routes:
            inner = getattr(r, "original_router", None)
            if inner is not None:
                yield from walk(inner.routes)
            elif isinstance(r, APIRoute):
                yield r
    return list(walk(app.routes))


def seen(d):
    return {"version": d["version"], "subject": d["subject"], "body": d["body"]}


# ---------------------------------------------------------------- (8) user-specific access, enforced on the server
def test_each_user_sees_only_their_own_accounts(web):
    ids = lambda who: sorted(a["id"] for a in web.login(who).get("/api/accounts").json())
    assert ids(DEMO) == ["acc_001", "acc_002"]
    assert ids(SECOND) == ["acc_003"]
    assert ids(LEAD) == ["acc_001", "acc_002", "acc_003"]  # team lead (admin role) has oversight


def test_another_users_records_look_exactly_like_missing_ones(web):
    demo, second = web.login(DEMO), web.login(SECOND)
    draft = demo.get("/api/drafts").json()[0]
    reads = ["/api/accounts/acc_001", "/api/briefs/acc_001", f"/api/drafts/{draft['id']}"] + \
            [f"/api/artifacts/{i}" for i in ("acc_001", "deal_101", "doc_201", "thr_301", "msg_3011", "ev_501", "ai_401", "mkt_601")]
    for path in reads:
        assert demo.get(path).status_code == 200, path
        theirs, missing = second.get(path), second.get(path.rsplit("/", 1)[0] + "/does_not_exist")
        assert theirs.status_code == 404 and theirs.json() == missing.json(), path
    writes = [("put", f"/api/drafts/{draft['id']}", {"subject": "x", "body": "hijacked", "base_version": 1}),
              ("post", f"/api/drafts/{draft['id']}/approve", seen(draft)),
              ("post", f"/api/drafts/{draft['id']}/reject", {"version": 1}),
              ("post", f"/api/drafts/{draft['id']}/restore", {"version": 1}),
              ("post", f"/api/drafts/{draft['id']}/release", {}),
              ("post", "/api/accounts/acc_001/run", {}),
              ("post", "/api/recommendations/state", {"key": "overdue:ai_401", "state": "dismissed"})]
    for method, path, body in writes:
        assert getattr(second, method)(path, body).status_code == 404, path
    after = web.store.get(draft["id"])
    assert (after.status.value, after.version, after.body) == ("PENDING_REVIEW", 1, draft["body"])
    assert not web.cfg.outbox_path.exists()


def test_lists_and_aggregates_never_include_another_users_data(web):
    paths = ("/api/dashboard", "/api/accounts", "/api/briefs", "/api/drafts", "/api/tasks", "/api/recommendations",
             "/api/recommendations?include_hidden=true", "/api/analytics", "/api/settings", "/api/search?q=e",
             "/api/search?q=meridian", "/api/search?q=northwind", "/api/assistant/history")
    demo, second = web.login(DEMO), web.login(SECOND)
    for path in paths:
        mine, theirs = demo.get(path), second.get(path)
        assert mine.status_code == theirs.status_code == 200, path
        assert not [w for w in NORTHWIND_ONLY if w in mine.text], path
        assert not [w for w in MERIDIAN_ONLY + ("Baobab",) if w in theirs.text], path
    assert "Meridian" in demo.get("/api/dashboard").text and "Northwind" in second.get("/api/dashboard").text


def test_every_private_route_needs_a_session_and_every_change_needs_the_csrf_token(web):
    """Structural check over the route table: a new endpoint cannot be added unprotected by accident."""
    anon, signed_in = web.anon(), web.login(DEMO)
    public = {"/api/login", "/api/health", "/api/session", "/api/{rest:path}"}
    routes = [r for r in api_routes(web.app) if r.path.startswith("/api/") and r.path not in public]
    assert len(routes) >= 30
    for r in routes:
        path = r.path.replace("{account_id}", "acc_001").replace("{draft_id}", "x").replace("{artifact_id}", "x").replace("{proposal_id}", "x")
        for method in r.methods - {"HEAD", "OPTIONS"}:
            assert anon.c.request(method, path, json={}).status_code == 401, (method, path)
            if method != "GET":  # signed in but without the token: refused before any handler runs
                assert signed_in.c.request(method, path, json={}).status_code == 403, (method, path)
    assert web.anon().get("/api/health").json() == {"ok": True}


def test_the_only_ways_to_change_anything_are_the_listed_ones_and_none_of_them_sends(web):
    """An allowlist of every route that can change state. A new write endpoint has to be added here
    on purpose, and nothing in the table sends a message or writes to an outside system: the single
    outward step is the approval-gated release to the local outbox."""
    unknown = "/api/{rest:path}"  # the catch-all that answers 404 for any address not listed below
    changing = sorted((m, r.path) for r in api_routes(web.app) if r.path != unknown
                      for m in r.methods - {"GET", "HEAD", "OPTIONS"})
    assert changing == [
        ("DELETE", "/api/assistant/history"),
        ("POST", "/api/accounts/{account_id}/run"),
        ("POST", "/api/assistant/messages"),
        ("POST", "/api/assistant/proposals/{proposal_id}/apply"),
        ("POST", "/api/assistant/proposals/{proposal_id}/discard"),
        ("POST", "/api/drafts/{draft_id}/approve"),
        ("POST", "/api/drafts/{draft_id}/reject"),
        ("POST", "/api/drafts/{draft_id}/release"),
        ("POST", "/api/drafts/{draft_id}/restore"),
        ("POST", "/api/login"),
        ("POST", "/api/logout"),
        ("POST", "/api/password"),
        ("POST", "/api/recommendations/state"),
        ("POST", "/api/session/refresh"),
        ("POST", "/api/snapshot/refresh"),
        ("PUT", "/api/drafts/{draft_id}"),
        ("PUT", "/api/settings"),
    ]
    every = [r.path for r in api_routes(web.app)]
    assert not [p for p in every if re.search(r"send|mail|smtp|deliver|forward|webhook", p)]
    # Guessable send routes answer like any other unknown address, even signed in with the token.
    api = web.login()
    d = api.get("/api/drafts").json()[0]
    for path in ("/api/send", "/api/email", "/api/outbox/send", f"/api/drafts/{d['id']}/send", f"/api/drafts/{d['id']}/email"):
        assert api.post(path, {"to": "client@example.test"}).status_code == 404, path
    assert not web.cfg.outbox_path.exists()


def test_the_session_probe_answers_only_about_the_caller(web):
    anon, demo = web.anon(), web.login(DEMO)
    assert anon.get("/api/session").json() == {"authenticated": False}
    assert demo.get("/api/session").json() == {"authenticated": True}
    assert demo.post("/api/logout").status_code == 200
    assert demo.get("/api/session").json() == {"authenticated": False}
    assert web.events("api_denied") == []  # asking is not a refused request, so it adds no noise to the log


def test_admin_endpoints_require_the_admin_role_and_never_expose_password_material(web):
    for path in ("/api/admin/users", "/api/admin/audit"):
        assert web.login(DEMO).get(path).status_code == 403
    lead = web.login(LEAD)
    users = lead.get("/api/admin/users")
    assert [u["username"] for u in users.json()] == sorted([DEMO, SECOND, LEAD])
    assert "hash" not in users.text and "salt" not in users.text
    log = lead.get("/api/admin/audit?limit=5").json()
    assert log["chain_valid"] and len(log["events"]) == 5 and log["total"] > 5


def test_data_access_is_audited_with_user_attribution(web):
    web.login(SECOND).get("/api/accounts/acc_001")
    web.login(DEMO).get("/api/briefs/acc_001?secret=1")
    log = {(e["user"], e["path"], e["status"]) for e in web.events("api_access")}
    assert (SECOND, "/api/accounts/acc_001", 404) in log and (DEMO, "/api/briefs/acc_001", 200) in log
    assert all(e["actor"] == "system:web" for e in web.events("api_access"))
    assert "secret=1" not in web.cfg.audit_path.read_text() and web.audit.verify_chain()


# ---------------------------------------------------------------- (10) draft versions and approve-what-you-see
def test_saving_creates_versions_with_author_and_detects_concurrent_edits(web):
    api = web.login()
    d = api.get("/api/drafts").json()[0]
    path = f"/api/drafts/{d['id']}"
    v2 = api.put(path, {"subject": d["subject"], "body": d["body"] + "\n\nPS", "base_version": 1}).json()
    assert v2["version"] == 2 and v2["edited"] and v2["status"] == "PENDING_REVIEW"
    assert [(v["version"], v["author"], v["source"]) for v in v2["versions"]] == [(1, "system", "generated"), (2, DEMO, "manual")]
    same = api.put(path, {"subject": v2["subject"], "body": v2["body"], "base_version": 2}).json()
    assert same["version"] == 2 and len(same["versions"]) == 2  # nothing changed: no empty version
    stale = api.put(path, {"subject": "x", "body": "from an old tab", "base_version": 1})
    assert stale.status_code == 409 and stale.json()["code"] == "stale" and web.store.get(d["id"]).version == 2
    assert api.put(path, {"subject": "  ", "body": "x", "base_version": 2}).status_code == 400
    assert api.put(path, {"subject": "x", "base_version": 2}).status_code == 422


def test_approval_is_refused_unless_it_matches_what_is_saved(web):
    api = web.login()
    d = api.get("/api/drafts").json()[0]
    path = f"/api/drafts/{d['id']}/approve"
    unsaved = api.post(path, {**seen(d), "body": d["body"] + " (typed but not saved)"})
    assert unsaved.status_code == 409 and unsaved.json()["code"] == "stale" and "save" in unsaved.json()["error"]
    assert web.events("approve_blocked_unsaved")[-1]["reviewer"] == DEMO
    assert api.post(path, {}).status_code == 422  # the reviewer must quote what they saw
    web.store.edit(d["id"], "someone.else", body="changed in another tab")
    assert api.post(path, seen(d)).status_code == 409  # version and text both moved on
    assert web.store.get(d["id"]).status.value == "PENDING_REVIEW"
    current = api.get(f"/api/drafts/{d['id']}").json()
    done = api.post(path, seen(current))
    assert done.status_code == 200 and done.json()["status"] == "APPROVED" and done.json()["version"] == 2


def test_restore_keeps_history_and_decided_drafts_are_frozen(web):
    api = web.login()
    d = api.get("/api/drafts").json()[0]
    path = f"/api/drafts/{d['id']}"
    api.put(path, {"subject": d["subject"], "body": "second thoughts", "base_version": 1})
    back = api.post(path + "/restore", {"version": 1}).json()
    assert back["version"] == 3 and back["body"] == d["body"]
    assert [v["source"] for v in back["versions"]] == ["generated", "manual", "restore:v1"]
    assert api.post(path + "/restore", {"version": 99}).status_code == 404
    assert api.post(path + "/reject", {"version": 2}).status_code == 409  # stale version
    assert api.post(path + "/reject", {"version": 3, "note": "not needed"}).json()["status"] == "REJECTED"
    for method, sub, body in (("put", "", {"subject": "x", "body": "y", "base_version": 3}),
                              ("post", "/approve", seen(back)), ("post", "/restore", {"version": 1})):
        r = getattr(api, method)(path + sub, body)
        assert r.status_code == 409 and r.json()["code"] == "invalid_state", sub


def test_release_needs_approval_and_only_writes_the_local_outbox(web):
    api = web.login()
    d = next(x for x in api.get("/api/drafts").json() if x["kind"] == "EMAIL_FOLLOWUP")
    blocked = api.post(f"/api/drafts/{d['id']}/release")
    assert blocked.status_code == 409 and blocked.json()["code"] == "approval_required"
    assert not web.cfg.outbox_path.exists() and web.events("release_blocked")
    api.post(f"/api/drafts/{d['id']}/approve", seen(d))
    assert api.get(f"/api/drafts/{d['id']}").json()["released"] is False
    assert api.post(f"/api/drafts/{d['id']}/release").json()["released"] is True
    again = api.post(f"/api/drafts/{d['id']}/release")  # a second click must not queue the message twice
    assert again.status_code == 409 and again.json()["code"] == "invalid_state"
    assert len(web.cfg.outbox_path.read_text().splitlines()) == 1
    assert web.events("release_blocked")[-1]["reason"] == "already_released"
    out = json.loads(web.cfg.outbox_path.read_text().splitlines()[0])
    assert out["draft_id"] == d["id"] and out["approved_by"] == DEMO and out["to"] == "sarah.okafor@meridianpension.test"


def test_draft_filters_and_sources(web):
    api = web.login()
    assert len(api.get("/api/drafts?status=PENDING_REVIEW").json()) == 3
    assert len(api.get("/api/drafts?kind=EMAIL_FOLLOWUP").json()) == 1
    assert api.get("/api/drafts?status=APPROVED").json() == []
    assert api.get("/api/drafts?status=NOPE").status_code == 400
    d = api.get("/api/drafts?kind=EMAIL_FOLLOWUP").json()[0]
    assert d["account_name"] == "Meridian Pension Fund" and all(c["id"] and c["label"] for c in d["citations"])
    for c in d["citations"]:  # every citation resolves to a source the user may open
        assert api.get(f"/api/artifacts/{c['id']}").status_code == 200


# ---------------------------------------------------------------- (3) dashboard, (7) recommendations
def test_dashboard_is_personal(web):
    demo = web.login(DEMO).get("/api/dashboard").json()
    assert demo["user"] == {"username": DEMO, "name": "Demo User", "role": "rm"}
    assert demo["counts"] == {"accounts": 2, "meetings": 1, "overdue_actions": 1, "pending_drafts": 3,
                              "stale_relationships": 1, "recommendations": 6}
    assert [p["urgency"] for p in demo["priorities"]] == ["high", "high", "high", "medium"]
    assert demo["meetings"][0]["account_id"] == "acc_001" and demo["meetings"][0]["has_brief"]
    assert demo["overdue_actions"][0]["days_overdue"] == 5 and demo["stale_relationships"][0]["days_since_inbound"] == 18
    second = web.login(SECOND).get("/api/dashboard").json()
    assert second["counts"]["accounts"] == 1 and second["counts"]["pending_drafts"] == 0
    assert [m["account_id"] for m in second["meetings"]] == ["acc_003"]
    lead = web.login(LEAD).get("/api/dashboard").json()
    assert lead["counts"]["accounts"] == 3 and lead["counts"]["meetings"] == 2


def test_recommendations_carry_explanation_evidence_urgency_and_actions(web):
    api = web.login()
    recs = api.get("/api/recommendations").json()
    assert [r["key"] for r in recs][:4] == ["overdue:ai_401", "views:doc_201", "stale:thr_301", "meeting:acc_001:2026-12-02T14:00:00Z"]
    assert not [r for r in recs if r["type"] == "review_draft"]  # every pending draft hangs off the item that caused it
    for r in recs:
        assert r["explanation"] and r["urgency"] in ("high", "medium", "low") and r["urgency_reason"] and r["actions"]
        assert r["evidence"] and all(e["label"] for e in r["evidence"])
        for e in r["evidence"]:
            assert api.get(f"/api/artifacts/{e['id']}").status_code == 200
    views = recs[1]
    assert [a["kind"] for a in views["actions"]] == ["open_draft", "open_draft", "open_account"]
    assert "4 views" in views["urgency_reason"] and len(views["evidence"]) == 5


def test_dismiss_snooze_and_restore_are_per_user(web):
    demo, lead = web.login(DEMO), web.login(LEAD)
    keys = lambda api, hidden=False: [r["key"] for r in api.get(f"/api/recommendations?include_hidden={str(hidden).lower()}").json()]
    post = lambda body: demo.post("/api/recommendations/state", body)
    assert post({"key": "overdue:ai_401", "state": "dismissed", "note": "handled by phone"}).status_code == 200
    assert post({"key": "views:doc_201", "state": "snoozed", "hours": 24}).json()["until"].startswith("2026-12-01T09:00")
    assert "overdue:ai_401" not in keys(demo) and "views:doc_201" not in keys(demo)
    hidden = {r["key"]: r for r in demo.get("/api/recommendations?include_hidden=true").json()}
    assert hidden["overdue:ai_401"]["state"] == "dismissed" and hidden["overdue:ai_401"]["state_note"] == "handled by phone"
    assert hidden["views:doc_201"]["state"] == "snoozed" and hidden["views:doc_201"]["snoozed_until"]
    assert demo.get("/api/dashboard").json()["counts"]["recommendations"] == 4
    assert {"overdue:ai_401", "views:doc_201"} <= set(keys(lead))  # someone else's view is untouched
    assert [r["key"] for r in demo.get("/api/settings").json()["hidden_recommendations"]] == ["overdue:ai_401", "views:doc_201"]
    assert post({"key": "views:doc_201", "state": "snoozed", "hours": 5}).status_code == 400  # not an offered duration
    assert post({"key": "views:doc_201", "state": "snoozed"}).status_code == 400
    assert post({"key": "no:such", "state": "dismissed"}).status_code == 404
    assert post({"key": "overdue:ai_401", "state": "deleted"}).status_code == 422
    assert post({"key": "overdue:ai_401", "state": "active"}).json()["state"] == "active"
    assert "overdue:ai_401" in keys(demo)
    assert [e["state"] for e in web.events("recommendation_state")] == ["dismissed", "snoozed", "active"]


def test_a_snooze_expires_on_its_own(cfg):
    state = UserState(cfg)
    state.set_rec_state("u", "k", "snoozed", 24)
    assert state.rec_states("u")["k"]["state"] == "snoozed"
    from datetime import timedelta
    later = UserState(replace(cfg, AS_OF=cfg.AS_OF + timedelta(hours=25)))
    assert later.rec_states("u") == {} and UserState(cfg).rec_states("someone.else") == {}


# ---------------------------------------------------------------- accounts, briefs, tasks, analytics, settings
def test_account_detail_brief_and_sources(web):
    api = web.login()
    a = api.get("/api/accounts/acc_001").json()
    assert a["name"] == "Meridian Pension Fund" and a["owner_is_me"] and len(a["contacts"]) == 2
    assert [f["level"] for f in a["flags"]] == ["high", "medium", "info"] and len(a["recommendations"]) == 4
    assert a["timeline"][0]["kind"] == "meeting" and a["timeline"][0]["future"] and len(a["drafts"]) == 3
    assert "GB29NWBK" not in json.dumps(a) and "[ACCOUNT_NO_1]" in json.dumps(a["notes"])  # identifiers stay masked
    b = api.get("/api/briefs/acc_001").json()
    assert [s["key"] for s in b["sections"]] == ["summary", "past_decisions", "recent_threads", "market_context", "open_questions", "talking_points"]
    claims = [c for s in b["sections"] for c in s["claims"]]
    assert claims and all(c["citations"] and all(x["label"] for x in c["citations"]) for c in claims)
    src = api.get("/api/artifacts/msg_3011").json()
    assert src["kind"] == "message" and src["account_id"] == "acc_001" and "[PHONE_1]" in src["detail"]
    listing = {x["account_id"]: x for x in api.get("/api/briefs").json()}
    assert listing["acc_001"]["has_brief"] and listing["acc_001"]["claims"] == len(claims)


def test_a_brief_can_be_generated_on_request(cfg):
    web = make_web(cfg, run=False)
    api = web.login()
    assert api.get("/api/briefs/acc_002").status_code == 404 and api.get("/api/drafts").json() == []
    r = api.post("/api/accounts/acc_001/run")
    assert r.status_code == 200 and r.json()["brief"]["account_id"] == "acc_001" and len(r.json()["new_drafts"]) == 3
    assert all(d["status"] == "PENDING_REVIEW" for d in r.json()["new_drafts"])
    assert api.post("/api/accounts/acc_001/run").json()["new_drafts"] == []  # idempotent
    assert web.events("run_requested")[0]["user"] == DEMO and not web.cfg.outbox_path.exists()
    # The run itself names the person who asked from its first entry, so a run that failed
    # part-way would still be attributable.
    started = web.events("run_started")
    assert started and all(e["user"] == DEMO and e["accounts"] == ["acc_001"] for e in started)


def test_regenerating_a_brief_refreshes_every_view_of_the_account(web):
    """The run reads the sources afresh, so no page may go on showing the picture from before it."""
    def cited(view):
        return {c["id"] for e in view["timeline"] for c in e["citations"]}

    api = web.login()
    before = api.get("/api/accounts/acc_001").json()
    assert "msg_3013" not in cited(before) and before["days_since_inbound"] == 18
    # The client replies. Pages are built from a cached read of the sources, so nothing moves yet.
    comms = web.orch.comms
    n = next(i for i, t in enumerate(comms._threads) if t.id == "thr_301")
    reply = Message("msg_3013", "thr_301", "sarah.okafor@meridianpension.test", "inbound",
                    "2026-11-29T07:30:00Z", "Thank you. Our IC meets on Thursday.")
    comms._threads[n] = replace(comms._threads[n], messages=comms._threads[n].messages + (reply,))
    assert api.get("/api/accounts/acc_001").json() == before

    out = api.post("/api/accounts/acc_001/run").json()
    assert "msg_3013" in {s["id"] for s in out["brief"]["sources"]}  # the new brief was built from it
    after = api.get("/api/accounts/acc_001").json()
    assert "msg_3013" in cited(after) and after["days_since_inbound"] == 1
    # Everything else that is built from the same read moves with it: the assistant included.
    assert "msg_3013" in json.dumps(api.ask("Show me the timeline for Meridian"))
    assert api.get("/api/artifacts/msg_3013").status_code == 200
    # Someone who does not cover the account still cannot see any of it.
    assert web.login(SECOND).get("/api/artifacts/msg_3013").status_code == 404


def test_tasks_analytics_search_and_settings(web):
    api = web.login()
    t = api.get("/api/tasks").json()
    assert [(i["id"], i["overdue"]) for i in t["action_items"]] == [("ai_403", False), ("ai_401", True)]
    assert len(t["reminders"]) == 2 and all(r["kind"] == "TASK_REMINDER" for r in t["reminders"])
    an = api.get("/api/analytics").json()
    assert an["scope"] == "your accounts" and an["drafts"]["by_status"] == {"PENDING_REVIEW": 3, "APPROVED": 0, "REJECTED": 0}
    assert an["triggers"] == {"REPEATED_VIEWS_NO_REPLY": 1, "STALE_OUTBOUND": 1, "OVERDUE_ACTION_ITEM": 1}
    assert web.login(LEAD).get("/api/analytics").json()["scope"] == "all accounts"
    found = api.get("/api/search?q=sarah").json()
    assert (found[0]["kind"], found[0]["target"]) == ("contact", "acc_001") and {r["kind"] for r in found} == {"contact", "draft"}
    assert api.get("/api/search?q=s").json() == []
    s = api.get("/api/settings").json()
    assert s["prefs"]["theme"] == "system" and s["assistant"] == {"provider": "mock", "model_calls": False, "model": None}
    assert api.put("/api/settings", {"prefs": {"theme": "dark", "default_tone": "friendly", "default_snooze_hours": 72}}).json()["prefs"]["theme"] == "dark"
    assert api.get("/api/me").json()["prefs"]["default_tone"] == "friendly"
    assert api.put("/api/settings", {"prefs": {"theme": "neon"}}).status_code == 400
    assert api.put("/api/settings", {"prefs": {"is_admin": True}}).status_code == 400
    assert web.login(SECOND).get("/api/settings").json()["prefs"]["theme"] == "system"  # preferences are per user


# ---------------------------------------------------------------- hardening
def test_responses_carry_security_headers_and_errors_are_uniform(web):
    api = web.login()
    r = api.get("/api/dashboard")
    assert r.headers["cache-control"] == "no-store" and r.headers["x-frame-options"] == "DENY"
    assert r.headers["x-content-type-options"] == "nosniff" and "frame-ancestors 'none'" in r.headers["content-security-policy"]
    assert "script-src 'self'" in r.headers["content-security-policy"]
    assert api.get("/api/nope").json() == {"error": "not found"} and api.get("/api/nope").status_code == 404
    bad = api.put("/api/drafts/x", {"subject": 5})
    assert bad.status_code == 422 and set(bad.json()) == {"error", "fields"} and "body" in bad.json()["fields"]
    assert api.get("/docs").status_code in (200, 503) and "swagger" not in api.get("/docs").text.lower()
    assert api.get("/openapi.json").headers["content-type"].startswith("text/html")  # just the app shell


def test_the_app_shell_is_served_for_client_side_routes(web):
    from app.web.api import DIST
    anon = web.anon()
    if not (DIST / "index.html").is_file():
        assert anon.get("/drafts/abc").status_code == 503 and "npm run build" in anon.get("/").text
        return
    for path in ("/", "/drafts/abc", "/accounts/acc_001", "/login"):
        r = anon.get(path)
        assert r.status_code == 200 and '<div id="root">' in r.text and "Meridian" not in r.text, path
    assert anon.get("/../../etc/passwd").status_code in (200, 404) and "root:" not in anon.get("/%2e%2e/%2e%2e/etc/passwd").text


def test_no_secret_material_reaches_the_browser(cfg, monkeypatch):
    from app.web.api import DIST
    from .conftest import StubClaude
    monkeypatch.setenv("ANTHROPIC_API_KEY", "sk-ant-test-THIS-MUST-NOT-LEAK")
    web = make_web(cfg, provider_client=StubClaude(lambda *a: {}))
    api = web.login()
    bodies = [api.get(p).text for p in ("/api/me", "/api/settings", "/api/dashboard", "/api/analytics", "/")]
    bodies += [p.read_text(errors="ignore") for p in DIST.rglob("*") if p.is_file()] if DIST.is_dir() else []
    assert not any("sk-ant-" in b or "ANTHROPIC_API_KEY" in b for b in bodies)
    assert api.get("/api/me").json()["assistant"] == {"provider": "claude", "model_calls": True}
    assert set(api.get("/api/settings").json()["assistant"]) == {"provider", "model_calls", "model"}


def test_unexpected_errors_are_logged_and_reported_without_details(cfg):
    web = make_web(cfg)
    api = Api(web.app, DEMO, raise_server_exceptions=False)
    web.svc.snapshots.get = lambda: (_ for _ in ()).throw(RuntimeError("database password is hunter2"))
    r = api.get("/api/dashboard")
    assert r.status_code == 500 and "hunter2" not in r.text and "logged" in r.json()["error"]
    assert web.events("api_error")[-1]["error"] == "RuntimeError" and "hunter2" not in web.cfg.audit_path.read_text()
