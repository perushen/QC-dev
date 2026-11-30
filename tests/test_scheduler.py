from dataclasses import replace
from types import SimpleNamespace

from app.connectors.mock import MockCrm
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
    assert checked[0]["due"] == [{"account_id": "acc_001", "meeting_at": "2026-12-02T14:00:00Z"}]
    assert briefed[0]["run_id"] == res.run_id and briefed[0]["account_id"] == "acc_001"
    assert audit.verify_chain()


def test_watch_polls_and_sleeps_between(env):
    cfg, orch, _, audit, _ = env
    polls, sleeps = [], []
    watch(orch, cfg, ScheduleState(cfg), audit, on_poll=lambda due, res: polls.append(ids(due)),
          sleep=sleeps.append, max_polls=3)
    assert polls == [["acc_001"], [], []] and sleeps == [cfg.SCHEDULER_POLL_SECONDS] * 2
