from dataclasses import replace
from types import SimpleNamespace

from app.connectors.mock import MockCrm
from app.cli import build
from app.schemas import parse_dt
from app.scheduler import ScheduleState, due_meetings, run_due, watch


def ids(due):
    return [d.account_id for d in due]


def test_only_meetings_inside_lead_window_are_due(cfg):
    crm = MockCrm()  # as of 2026-11-30 09:00: acc_001 in 53h, acc_003 in 103h, acc_002 has no meeting
    assert ids(due_meetings(crm, cfg)) == ["acc_001"]
    assert ids(due_meetings(crm, replace(cfg, BRIEF_LEAD_HOURS=120))) == ["acc_001", "acc_003"]
    assert ids(due_meetings(crm, replace(cfg, BRIEF_LEAD_HOURS=24))) == []


def test_past_meetings_are_not_due(cfg):
    after = replace(cfg, AS_OF=cfg.AS_OF.replace(day=3, month=12))  # acc_001's meeting was 12-02
    assert ids(due_meetings(MockCrm(), replace(after, BRIEF_LEAD_HOURS=500))) == ["acc_003"]


def test_run_due_briefs_once_then_is_idempotent(env):
    cfg, orch, store, audit, _ = env
    state = ScheduleState(cfg)
    due, res = run_due(orch, cfg, state, audit)
    assert ids(due) == ["acc_001"] and [b.account_id for b in res.briefs] == ["acc_001"]
    assert (cfg.briefs_dir / "acc_001.md").exists() and not (cfg.briefs_dir / "acc_003.md").exists()
    assert all(d.status.value == "PENDING_REVIEW" for d in store.list())  # still draft-only
    assert run_due(orch, cfg, state, audit) == ([], None)  # next poll does nothing
    due, res = run_due(orch, cfg, state, audit, force=True)
    assert ids(due) == ["acc_001"] and res.drafts == []  # re-briefed, no duplicate drafts


def test_dry_run_does_not_run_or_mark(env):
    cfg, orch, _, audit, _ = env
    state = ScheduleState(cfg)
    due, res = run_due(orch, cfg, state, audit, dry_run=True)
    assert ids(due) == ["acc_001"] and res is None and not cfg.briefs_dir.exists()
    assert ids(due_meetings(orch.crm, cfg, state)) == ["acc_001"]


def test_rescheduled_meeting_is_briefed_again(env):
    cfg, orch, _, audit, _ = env
    state = ScheduleState(cfg)
    run_due(orch, cfg, state, audit)
    moved = [replace(a, next_meeting="2026-12-02T16:00:00Z") if a.id == "acc_001" else a
             for a in orch.crm.list_accounts()]
    assert ids(due_meetings(SimpleNamespace(list_accounts=lambda: moved), cfg, state)) == ["acc_001"]


def test_scheduled_runs_are_audited(env):
    cfg, orch, _, audit, _ = env
    _, res = run_due(orch, cfg, ScheduleState(cfg), audit)
    ev = list(audit.read())
    checked = [e for e in ev if e["event"] == "schedule_checked"]
    briefed = [e for e in ev if e["event"] == "scheduled_brief"]
    assert checked[0]["due"] == [{"account_id": "acc_001", "meeting_at": "2026-12-02T14:00:00Z", "stage": "advance"}]
    assert briefed[0]["stage"] == "advance"
    assert briefed[0]["run_id"] == res.run_id and briefed[0]["account_id"] == "acc_001"
    assert audit.verify_chain()


def test_watch_polls_and_sleeps_between(env):
    cfg, orch, _, audit, _ = env
    polls, sleeps = [], []
    watch(orch, cfg, ScheduleState(cfg), audit, on_poll=lambda due, res: polls.append(ids(due)),
          sleep=sleeps.append, max_polls=3)
    assert polls == [["acc_001"], [], []] and sleeps == [cfg.SCHEDULER_POLL_SECONDS] * 2


# --- day-of refresh ---------------------------------------------------------------------------
def at(cfg, iso, **kw):
    return replace(cfg, AS_OF=parse_dt(iso), **kw)


def stages(due):
    return [(d.account_id, d.stage) for d in due]


def test_second_run_on_the_day_of_the_meeting(cfg):
    orch, _, audit, _ = build(cfg)
    state = ScheduleState(cfg)
    assert stages(run_due(orch, cfg, state, audit)[0]) == [("acc_001", "advance")]

    eve = at(cfg, "2026-12-01T18:00:00Z")  # day before: no repeat for acc_001
    assert "acc_001" not in ids(due_meetings(orch.crm, eve, state))

    day = at(cfg, "2026-12-02T07:00:00Z")  # meeting day (14:00): refresh once
    orch_day, _, audit_day, _ = build(day)
    due, res = run_due(orch_day, day, state, audit_day)
    assert stages(due) == [("acc_001", "day_of"), ("acc_003", "advance")]
    assert {b.account_id for b in res.briefs} == {"acc_001", "acc_003"} and res.drafts == []
    assert [e["stage"] for e in audit_day.read() if e["event"] == "scheduled_brief"] == ["advance", "day_of", "advance"]
    assert due_meetings(orch.crm, at(cfg, "2026-12-02T09:00:00Z"), state) == []  # not a third time
    assert due_meetings(orch.crm, at(cfg, "2026-12-02T15:00:00Z"), state) == []  # meeting has started


def test_first_seen_on_the_day_runs_once(cfg):
    day = at(cfg, "2026-12-02T07:00:00Z")
    orch, _, audit, _ = build(day)
    state = ScheduleState(day)
    assert ("acc_001", "day_of") in stages(run_due(orch, day, state, audit)[0])
    assert "acc_001" not in ids(due_meetings(orch.crm, at(cfg, "2026-12-02T10:00:00Z"), state))


def test_day_of_refresh_can_be_switched_off(cfg):
    off = at(cfg, "2026-12-02T07:00:00Z", DAY_OF_REFRESH=False)
    state = ScheduleState(off)
    state.mark("acc_001", "2026-12-02T14:00:00Z", "advance", "run-x", "t")
    assert "acc_001" not in ids(due_meetings(MockCrm(), off, state))


def test_the_day_follows_the_configured_timezone(cfg):
    # 23:30 UTC on 2 Dec is 01:30 on 3 Dec in Johannesburg (UTC+2)
    late = [replace(a, next_meeting="2026-12-02T23:30:00Z") for a in MockCrm().list_accounts() if a.id == "acc_001"]
    crm = SimpleNamespace(list_accounts=lambda: late)
    assert cfg.TIMEZONE == "Africa/Johannesburg"  # the configured default
    assert stages(due_meetings(crm, at(cfg, "2026-12-02T12:00:00Z"))) == [("acc_001", "advance")]
    assert stages(due_meetings(crm, at(cfg, "2026-12-02T22:30:00Z"))) == [("acc_001", "day_of")]
    assert stages(due_meetings(crm, at(cfg, "2026-12-02T12:00:00Z", TIMEZONE="UTC"))) == [("acc_001", "day_of")]
