"""Scheduled pre-meeting runs.

Finds accounts whose next CRM meeting falls inside the lead window (`Config.BRIEF_LEAD_HOURS`)
and runs the normal orchestrator pipeline for them. Each (account, meeting time) pair is briefed
once; a rescheduled meeting counts as a new one. Run it one-shot from cron, or with `--watch`.
"""
from __future__ import annotations

import sqlite3
import time
from dataclasses import dataclass
from datetime import timedelta, timezone
from pathlib import Path
from typing import Callable

from .audit import AuditLog
from .config import Config
from .orchestrator import Orchestrator, RunResult
from .schemas import parse_dt


@dataclass(frozen=True)
class DueMeeting:
    account_id: str
    account_name: str
    meeting_at: str  # as recorded in the CRM
    hours_until: float


class ScheduleState:
    """Remembers which meetings already have a brief, so polling never repeats work."""

    def __init__(self, cfg: Config) -> None:
        Path(cfg.db_path).parent.mkdir(parents=True, exist_ok=True)
        self._db = sqlite3.connect(cfg.db_path, check_same_thread=False)
        self._db.execute(
            "CREATE TABLE IF NOT EXISTS scheduled_briefs (account_id TEXT, meeting_at TEXT, run_id TEXT, "
            "ran_at TEXT, PRIMARY KEY (account_id, meeting_at))")
        self._db.commit()

    def done(self, account_id: str, meeting_at: str) -> bool:
        return self._db.execute("SELECT 1 FROM scheduled_briefs WHERE account_id=? AND meeting_at=?",
                                (account_id, meeting_at)).fetchone() is not None

    def mark(self, account_id: str, meeting_at: str, run_id: str, ran_at: str) -> None:
        self._db.execute("INSERT OR REPLACE INTO scheduled_briefs VALUES (?,?,?,?)",
                         (account_id, meeting_at, run_id, ran_at))
        self._db.commit()


def due_meetings(crm, cfg: Config, state: ScheduleState | None = None, force: bool = False) -> list[DueMeeting]:
    """Upcoming meetings within the lead window that have not been briefed yet (soonest first)."""
    now = cfg.now()
    horizon = now + timedelta(hours=cfg.BRIEF_LEAD_HOURS)
    out = []
    for a in crm.list_accounts():
        if not a.next_meeting:
            continue
        at = parse_dt(a.next_meeting)
        if at.tzinfo is None:
            at = at.replace(tzinfo=timezone.utc)
        if not (now <= at <= horizon):
            continue  # already happened, or too far out
        if state and not force and state.done(a.id, a.next_meeting):
            continue
        out.append(DueMeeting(a.id, a.name, a.next_meeting, round((at - now).total_seconds() / 3600, 1)))
    return sorted(out, key=lambda d: d.hours_until)


def run_due(orch: Orchestrator, cfg: Config, state: ScheduleState, audit: AuditLog,
            force: bool = False, dry_run: bool = False) -> tuple[list[DueMeeting], RunResult | None]:
    due = due_meetings(orch.crm, cfg, state, force)
    audit.record("schedule_checked", None, lead_hours=cfg.BRIEF_LEAD_HOURS, dry_run=dry_run, force=force,
                 due=[{"account_id": d.account_id, "meeting_at": d.meeting_at} for d in due])
    if not due or dry_run:
        return due, None
    res = orch.run([d.account_id for d in due])
    briefed = {b.account_id for b in res.briefs}
    for d in due:
        if d.account_id in briefed:  # only mark what actually produced a brief, so failures retry
            state.mark(d.account_id, d.meeting_at, res.run_id, cfg.now().isoformat())
            audit.record("scheduled_brief", res.run_id, account_id=d.account_id, meeting_at=d.meeting_at,
                         hours_until=d.hours_until)
    return due, res


def watch(orch: Orchestrator, cfg: Config, state: ScheduleState, audit: AuditLog,
          on_poll: Callable[[list[DueMeeting], RunResult | None], None] = lambda due, res: None,
          sleep: Callable[[float], None] = time.sleep, max_polls: int | None = None) -> None:
    """Poll forever (or `max_polls` times), briefing meetings as they enter the lead window."""
    n = 0
    while max_polls is None or n < max_polls:
        on_poll(*run_due(orch, cfg, state, audit))
        n += 1
        if max_polls is None or n < max_polls:
            sleep(cfg.SCHEDULER_POLL_SECONDS)
