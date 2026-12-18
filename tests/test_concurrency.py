"""Many callers at once.

The web server answers in a thread pool and shares the data directory with scheduled runs and
commands typed in a terminal. The draft store, the approval gate, the audit log, sign-in and the
files on disk must each behave as if there were only one caller.
"""
import json
import os
import subprocess
import sys
import threading
from dataclasses import replace
from pathlib import Path

import pytest

from app.audit import AuditLog
from app.auth import AuthError, AuthService, LockedOut
from app.cli import build
from app.drafts import InvalidTransition, StaleDraft
from app.fileio import atomic_write_text, file_lock
from app.schemas import Draft, DraftKind, DraftStatus

from .conftest import DEMO, LEAD, PW, SECOND, Clock, make_web

ROOT = Path(__file__).resolve().parents[1]


def together(*jobs):
    """Start every job at the same moment. Returns what each returned or raised, in order."""
    start, out = threading.Barrier(len(jobs)), [None] * len(jobs)

    def run(i, job):
        start.wait()
        try:
            out[i] = job()
        except Exception as e:  # noqa: BLE001 - the outcome is the thing under test
            out[i] = e

    threads = [threading.Thread(target=run, args=(i, j)) for i, j in enumerate(jobs)]
    for t in threads:
        t.start()
    for t in threads:
        t.join(60)
    assert not any(t.is_alive() for t in threads), "a caller never finished"
    return out


def while_running(background, foreground):
    """Run `background(stop)` in threads for as long as `foreground()` takes; collect what went wrong."""
    stop, wrong = threading.Event(), []

    def guarded(job):
        try:
            job(stop)
        except Exception as e:  # noqa: BLE001
            wrong.append(repr(e))

    threads = [threading.Thread(target=guarded, args=(job,)) for job in background]
    for t in threads:
        t.start()
    try:
        foreground()
    finally:
        stop.set()
        for t in threads:
            t.join(60)
    return wrong


def new_draft(key, kind=DraftKind.EMAIL_FOLLOWUP):
    return Draft(id="", kind=kind, account_id="acc_001", trigger_key=key, trigger_type="test",
                 to="someone@example.test", subject="Subject", body="The text the reviewer read.", citations=[])


# ---------------------------------------------------------------- the draft store
def test_reading_drafts_while_others_save_never_gives_a_wrong_answer(env):
    cfg, orch, store, audit, gate = env
    orch.run()
    ids = [d.id for d in store.list()]
    assert len(ids) == 3

    def read(stop):
        while not stop.is_set():
            assert [d.id for d in store.list()] == ids
            assert len(store.list(DraftStatus.PENDING_REVIEW)) == 3
            for i in ids:
                d = store.get(i)
                numbers = [v["version"] for v in store.versions(i)]
                assert d.id == i and numbers == list(range(1, len(numbers) + 1)) and numbers[-1] >= d.version

    def save():
        results = together(*[(lambda i=i: [store.edit(i, "reviewer", body=f"{i} text {k}") for k in range(40)])
                             for i in ids])
        assert not [r for r in results if isinstance(r, Exception)], results

    assert while_running([read] * 6, save) == []
    for i in ids:
        assert (store.get(i).version, store.get(i).body) == (41, f"{i} text 39")
        assert [v["body"] for v in store.versions(i)][1:] == [f"{i} text {k}" for k in range(40)]
    assert sum(e["event"] == "draft_edited" for e in audit.read()) == 120
    assert audit.verify_chain()


def test_the_same_trigger_from_several_runs_creates_one_draft(env):
    cfg, orch, store, audit, gate = env
    results = together(*[lambda: store.create("run-x", new_draft("overdue:same"))] * 10)
    assert sum(isinstance(r, Draft) for r in results) == 1 and results.count(None) == 9
    assert [d.trigger_key for d in store.list()] == ["overdue:same"]
    assert sum(e["event"] == "draft_created" for e in audit.read()) == 1
    assert sum(e["event"] == "draft_skipped_duplicate" for e in audit.read()) == 9


@pytest.mark.parametrize("pass_version", [True, False])
def test_an_approval_never_covers_text_the_reviewer_did_not_see(env, pass_version):
    """Approve and save at the same instant: one of them wins outright, whichever it is."""
    cfg, orch, store, audit, gate = env
    outcomes = set()
    for n in range(30):
        d = store.create("run-x", new_draft(f"race:{n}"))
        approved, saved = together(
            lambda: store.approve(d.id, "approver", expected_version=1 if pass_version else None,
                                  expected_subject=d.subject, expected_body=d.body),
            lambda: store.edit(d.id, "editor", body="Different text, saved by someone else."))
        final = store.get(d.id)
        if isinstance(approved, Draft):  # the approval won, so the save must have been refused
            assert isinstance(saved, InvalidTransition), saved
            assert (final.status, final.body, final.version) == (DraftStatus.APPROVED, d.body, 1)
            outcomes.add("approved")
        else:  # the save won, so the approval must have been refused as out of date
            assert isinstance(approved, StaleDraft) and isinstance(saved, Draft), (approved, saved)
            assert (final.status, final.version) == (DraftStatus.PENDING_REVIEW, 2)
            outcomes.add("saved")
    assert outcomes  # either order is fine; a mixed result is not, and is asserted above
    assert audit.verify_chain()


def test_a_draft_is_released_once_however_many_callers_race(env):
    cfg, orch, store, audit, gate = env
    orch.run()
    d = store.list()[0]
    store.approve(d.id, "reviewer")
    results = together(*[lambda: gate.release(d.id)] * 12)
    assert sum(isinstance(r, Path) for r in results) == 1
    assert sum(isinstance(r, InvalidTransition) for r in results) == 11
    assert [json.loads(line)["draft_id"] for line in cfg.outbox_path.read_text().splitlines()] == [d.id]
    events = [e for e in audit.read() if e["event"].startswith("release")]
    assert sum(e["event"] == "release_to_outbox" for e in events) == 1
    assert sum(e.get("reason") == "already_released" for e in events) == 11
    assert store.released_ids() == {d.id}


def test_nothing_reaches_the_outbox_without_an_audit_entry(env, monkeypatch):
    cfg, orch, store, audit, gate = env
    orch.run()
    d = store.list()[0]
    store.approve(d.id, "reviewer")

    def broken(event, *a, **kw):
        if event == "release_to_outbox":
            raise OSError("the audit log cannot be written")
        return real(event, *a, **kw)

    real = audit.record
    monkeypatch.setattr(audit, "record", broken)
    with pytest.raises(OSError):
        gate.release(d.id)
    assert not cfg.outbox_path.exists()
    monkeypatch.setattr(audit, "record", real)
    assert gate.release(d.id) == cfg.outbox_path  # and it can still be released once the log works


def test_a_change_that_cannot_be_recorded_is_not_made(env, monkeypatch):
    cfg, orch, store, audit, gate = env
    orch.run()
    d = store.list()[0]
    real = audit.record

    def broken(event, *a, **kw):
        if event in ("draft_edited", "draft_transition"):
            raise OSError("the audit log cannot be written")
        return real(event, *a, **kw)

    monkeypatch.setattr(audit, "record", broken)
    with pytest.raises(OSError):
        store.edit(d.id, "reviewer", body="A change nobody could trace.")
    with pytest.raises(OSError):
        store.approve(d.id, "reviewer")
    after = store.get(d.id)
    assert (after.body, after.version, after.status) == (d.body, 1, DraftStatus.PENDING_REVIEW)
    assert len(store.versions(d.id)) == 1
    monkeypatch.setattr(audit, "record", real)
    assert store.edit(d.id, "reviewer", body="A recorded change.").version == 2  # the store still works


RUN_ONCE = """
import sys
from dataclasses import replace
from pathlib import Path
from app.cli import build
from app.config import Config
orch, store, audit, gate = build(replace(Config(), DATA_DIR=Path(sys.argv[1])))
orch.run()
"""


def test_runs_started_at_the_same_time_share_one_set_of_drafts_and_one_log(cfg):
    """A scheduled run and a manual run, as separate programs on the same data directory."""
    procs = [subprocess.Popen([sys.executable, "-c", RUN_ONCE, str(cfg.DATA_DIR)], cwd=ROOT) for _ in range(3)]
    assert [p.wait(120) for p in procs] == [0, 0, 0]
    orch, store, audit, gate = build(cfg)
    drafts = store.list()
    assert len(drafts) == 3 and len({d.trigger_key for d in drafts}) == 3
    events = [e["event"] for e in audit.read()]
    assert events.count("draft_created") == 3 and events.count("draft_skipped_duplicate") == 6
    assert audit.verify_chain()
    for account in ("acc_001", "acc_002", "acc_003"):  # each brief is a complete file, whoever wrote it last
        assert json.loads((cfg.briefs_dir / f"{account}.json").read_text())["account_id"] == account
    assert not list(cfg.briefs_dir.glob(".*.tmp"))


# ---------------------------------------------------------------- the audit log
def test_two_writers_keep_one_unbroken_audit_chain(cfg):
    server = AuditLog(cfg.audit_path, "system:web", cfg.now)
    terminal = AuditLog(cfg.audit_path, "cli", cfg.now)  # a second program with the same log open
    server.record("one")
    terminal.record("two")
    server.record("three")
    assert [(e["actor"], e["event"]) for e in server.read()] == [
        ("system:web", "one"), ("cli", "two"), ("system:web", "three")]
    assert server.verify_chain() and terminal.verify_chain()

    burst = lambda log, name: [log.record(name, n=n) for n in range(60)]
    results = together(lambda: burst(server, "a"), lambda: burst(terminal, "b"), lambda: burst(server, "c"))
    assert not [r for r in results if isinstance(r, Exception)], results
    entries = list(terminal.read())
    assert len(entries) == 183 and server.verify_chain()
    for name in "abc":  # each writer's entries are all there, in the order it wrote them
        assert [e["n"] for e in entries if e["event"] == name] == list(range(60))


WRITE_LOG = """
import sys
from datetime import datetime, timezone
from pathlib import Path
from app.audit import AuditLog
log = AuditLog(Path(sys.argv[1]), sys.argv[2], lambda: datetime.now(timezone.utc))
for n in range(int(sys.argv[3])):
    log.record("written", n=n, padding="x" * 3000)
"""


def test_separate_programs_keep_one_unbroken_audit_chain(cfg):
    cfg.audit_path.parent.mkdir(parents=True)
    procs = [subprocess.Popen([sys.executable, "-c", WRITE_LOG, str(cfg.audit_path), f"writer-{i}", "60"], cwd=ROOT)
             for i in range(3)]
    reader = AuditLog(cfg.audit_path, "reader", cfg.now)
    while any(p.poll() is None for p in procs):
        assert reader.verify_chain()  # reading while others write never sees half an entry
    assert [p.wait(120) for p in procs] == [0, 0, 0]
    entries = list(reader.read())
    assert len(entries) == 180 and reader.verify_chain()
    for i in range(3):
        assert [e["n"] for e in entries if e["actor"] == f"writer-{i}"] == list(range(60))


def test_an_altered_entry_still_breaks_the_chain(cfg):
    log = AuditLog(cfg.audit_path, "system:web", cfg.now)
    for n in range(5):
        log.record("event", n=n)
    lines = cfg.audit_path.read_text().splitlines()
    lines[2] = lines[2].replace('"n": 2', '"n": 20')
    cfg.audit_path.write_text("\n".join(lines) + "\n")
    assert not log.verify_chain()
    log.record("later")  # writing goes on, and the alteration stays detectable
    assert not AuditLog(cfg.audit_path, "cli", cfg.now).verify_chain()


def test_the_log_chains_to_the_true_last_entry_whatever_its_size(cfg):
    log = AuditLog(cfg.audit_path, "system:web", cfg.now)
    log.record("small")
    log.record("large", text="y" * 200_000)  # larger than one read of the end of the file
    log.record("after-large")
    with open(cfg.audit_path, "a", encoding="utf-8") as f:
        f.write("\n   \n")  # stray blank lines at the end are skipped, as they are when reading
    log.record("after-blank-lines")
    assert [e["event"] for e in log.read()] == ["small", "large", "after-large", "after-blank-lines"]
    assert log.verify_chain()


# ---------------------------------------------------------------- sign-in
@pytest.fixture
def auth(cfg):
    cfg = replace(cfg, PASSWORD_HASH_ITERATIONS=20_000)  # slow enough that attempts overlap
    audit = AuditLog(cfg.audit_path, "system:web", cfg.now)
    service = AuthService(cfg, audit, Clock())
    for name in (DEMO, SECOND, LEAD):
        service.add_user(name, PW)
    return service


def test_guesses_sent_together_are_each_counted(auth):
    limit = auth.cfg.MAX_LOGIN_ATTEMPTS
    results = together(*[(lambda n=n: auth.login(DEMO, f"wrong password {n}")) for n in range(20)])
    assert sum(type(r) is AuthError for r in results) == limit  # only these few were even checked
    assert sum(type(r) is LockedOut for r in results) == 20 - limit
    with pytest.raises(LockedOut):
        auth.login(DEMO, PW)  # locked now, even with the right password
    events = [e for e in auth.audit.read() if e["event"].startswith("auth_login")]
    assert sum(e["event"] == "auth_login_failed" for e in events) == limit
    assert sum(e["event"] == "auth_login_failed" and e["locked"] for e in events) == 1
    assert auth.login(SECOND, PW).username == SECOND  # nobody else is affected


def test_guesses_at_the_current_password_sent_together_are_each_counted(auth):
    limit = auth.cfg.MAX_LOGIN_ATTEMPTS
    results = together(*[(lambda n=n: auth.change_password(DEMO, f"wrong {n}", "a brand new password"))
                         for n in range(12)])
    assert sum(type(r) is AuthError for r in results) == limit
    assert sum(type(r) is LockedOut for r in results) == 12 - limit
    assert auth.login(DEMO, PW).username == DEMO  # the password did not change


def test_the_right_password_still_works_on_the_last_allowed_attempt(auth):
    for n in range(auth.cfg.MAX_LOGIN_ATTEMPTS - 1):
        with pytest.raises(AuthError):
            auth.login(DEMO, f"wrong {n}")
    assert auth.login(DEMO, PW).username == DEMO
    for n in range(auth.cfg.MAX_LOGIN_ATTEMPTS - 1):  # and the count started again from nothing
        with pytest.raises(AuthError):
            auth.login(DEMO, f"wrong again {n}")
    assert auth.login(DEMO, PW).username == DEMO


def test_password_changes_at_the_same_moment_do_not_undo_each_other(auth):
    results = together(
        lambda: auth.change_password(DEMO, PW, "demo has a new password"),
        lambda: auth.change_password(SECOND, PW, "second has a new password"),
        lambda: auth.change_password(LEAD, PW, "lead has a new password"),
        lambda: auth.add_user("new.joiner@examplefirm.test", PW))
    assert not [r for r in results if isinstance(r, Exception)], results
    assert auth.login(DEMO, "demo has a new password").username == DEMO
    assert auth.login(SECOND, "second has a new password").username == SECOND
    assert auth.login(LEAD, "lead has a new password").username == LEAD
    assert auth.login("new.joiner@examplefirm.test", PW)
    assert len(auth.list_users()) == 4


def test_an_expired_session_used_by_several_calls_at_once_is_simply_signed_out(auth):
    s = auth.login(DEMO, PW)
    auth._clock.t += auth.cfg.SESSION_TTL_MINUTES * 60 + 1
    assert together(*[lambda: auth.session(s.token)] * 12) == [None] * 12
    assert sum(e["event"] == "auth_session_expired" for e in auth.audit.read()) == 1


def test_signing_in_and_out_while_a_password_changes_never_fails(auth):
    def churn(stop):
        while not stop.is_set():
            s = auth.login(SECOND, PW)
            assert auth.session(s.token) and auth.refresh(s.token)
            auth.logout(s.token)
            assert auth.session(s.token) is None

    def change():
        current = PW
        for n in range(6):
            keep, other = auth.login(DEMO, current), auth.login(DEMO, current)
            new = f"password number {n} for demo"
            assert auth.change_password(DEMO, current, new, keep_token=keep.token) >= 1
            assert auth.session(keep.token) and auth.session(other.token) is None
            current = new

    assert while_running([churn] * 4, change) == []


@pytest.mark.skipif(os.name == "nt", reason="POSIX file permissions")
def test_the_users_file_is_never_readable_by_other_accounts(auth):
    assert auth.cfg.users_path.stat().st_mode & 0o777 == 0o600
    auth.change_password(DEMO, PW, "another long password")
    assert auth.cfg.users_path.stat().st_mode & 0o777 == 0o600
    assert not list(auth.cfg.users_path.parent.glob(".*.tmp"))


# ---------------------------------------------------------------- files on disk
def test_a_file_being_replaced_is_always_read_whole(tmp_path):
    target, old, new = tmp_path / "brief.json", "a" * 300_000, "b" * 300_000
    atomic_write_text(target, old)

    def read(stop):
        while not stop.is_set():
            assert target.read_text() in (old, new)

    assert while_running([read] * 4, lambda: [atomic_write_text(target, t) for t in (new, old) * 60]) == []
    assert not list(tmp_path.glob(".*.tmp"))


def test_a_write_that_fails_leaves_the_old_file_and_nothing_else(tmp_path):
    target = tmp_path / "users.json"
    atomic_write_text(target, "the old contents")
    with pytest.raises(TypeError):
        atomic_write_text(target, object())  # fails part-way, after the temporary file exists
    assert target.read_text() == "the old contents"
    assert [p.name for p in tmp_path.iterdir()] == ["users.json"]


def test_a_lock_file_admits_one_holder_at_a_time(tmp_path):
    inside, most = [0], [0]

    def hold():
        for _ in range(40):
            with file_lock(tmp_path / "x.lock"):
                inside[0] += 1
                most[0] = max(most[0], inside[0])
                inside[0] -= 1

    results = together(*[hold] * 6)
    assert not [r for r in results if isinstance(r, Exception)] and most[0] == 1


def test_a_brief_is_readable_while_it_is_being_regenerated(web):
    ws = web.svc.workspace(web.auth.get_user(DEMO))

    def read(stop):
        while not stop.is_set():
            assert ws.brief("acc_001").account_id == "acc_001"

    assert while_running([read] * 4, lambda: [web.orch.run(["acc_001"]) for _ in range(15)]) == []


# ---------------------------------------------------------------- the whole application
def test_many_people_using_the_application_at_once_never_see_a_server_error(web):
    """What a browser does on every page: several calls at once, from several people."""
    reader_paths = ["/api/dashboard", "/api/drafts", "/api/settings", "/api/analytics", "/api/tasks", "/api/accounts",
                    "/api/briefs", "/api/recommendations", "/api/me", "/api/assistant/history", "/api/search?q=mer"]
    editor = web.login(DEMO)
    draft = next(d for d in editor.get("/api/drafts").json() if d["kind"] == "EMAIL_FOLLOWUP")
    statuses = []

    def browse(who):
        def job(stop):
            api = web.login(who)
            while not stop.is_set():
                for path in reader_paths:
                    r = api.get(path)
                    statuses.append(r.status_code)
                    assert r.status_code == 200, (who, path, r.status_code, r.text[:200])
                r = api.get(f"/api/drafts/{draft['id']}")
                assert r.status_code == (404 if who == SECOND else 200), (who, r.status_code)
        return job

    def edit():
        version = 1
        for n in range(25):
            r = editor.put(f"/api/drafts/{draft['id']}", {"subject": draft["subject"], "body": f"Edit {n}.",
                                                          "base_version": version})
            assert r.status_code == 200, r.text
            version = r.json()["version"]
            assert editor.ask("What should I focus on today?")["blocks"]
        assert version == 26

    assert while_running([browse(DEMO), browse(DEMO), browse(SECOND), browse(LEAD)], edit) == []
    assert len(statuses) > 40 and set(statuses) == {200}
    assert web.audit.verify_chain()
