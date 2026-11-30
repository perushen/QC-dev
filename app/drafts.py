"""Local drafts queue (SQLite) with an enforced review state machine, plus the approval gate.

Nothing in this module (or the package) can send an email or mutate a CRM. The most that
`ApprovalGate.release` does for an APPROVED draft is append it to a local outbox file that a
human-controlled sender picks up. Un-approved drafts can never be released.
"""
from __future__ import annotations

import json
import sqlite3
import uuid
from dataclasses import replace
from pathlib import Path

from .audit import AuditLog
from .config import Config
from .schemas import Draft, DraftKind, DraftStatus

ALLOWED = {DraftStatus.PENDING_REVIEW: {DraftStatus.APPROVED, DraftStatus.REJECTED}}


class InvalidTransition(RuntimeError):
    pass


class ApprovalRequired(PermissionError):
    pass


class DraftStore:
    def __init__(self, cfg: Config, audit: AuditLog) -> None:
        self.cfg, self.audit = cfg, audit
        Path(cfg.db_path).parent.mkdir(parents=True, exist_ok=True)
        self._db = sqlite3.connect(cfg.db_path, check_same_thread=False)
        self._db.execute(
            "CREATE TABLE IF NOT EXISTS drafts (id TEXT PRIMARY KEY, trigger_key TEXT UNIQUE, "
            "status TEXT NOT NULL, data TEXT NOT NULL)")
        self._db.commit()

    # --- reads ---
    def _row(self, r) -> Draft:
        d = json.loads(r[0])
        d["kind"], d["status"] = DraftKind(d["kind"]), DraftStatus(d["status"])
        return Draft(**d)

    def get(self, draft_id: str) -> Draft:
        r = self._db.execute("SELECT data FROM drafts WHERE id=?", (draft_id,)).fetchone()
        if not r:
            raise KeyError(draft_id)
        return self._row(r)

    def list(self, status: DraftStatus | None = None) -> list[Draft]:
        q, a = "SELECT data FROM drafts", ()
        if status:
            q, a = q + " WHERE status=?", (status.value,)
        return [self._row(r) for r in self._db.execute(q + " ORDER BY rowid", a)]

    def exists_key(self, trigger_key: str) -> bool:
        return self._db.execute("SELECT 1 FROM drafts WHERE trigger_key=?", (trigger_key,)).fetchone() is not None

    # --- writes (always PENDING_REVIEW on create) ---
    def _save(self, d: Draft) -> None:
        self._db.execute("UPDATE drafts SET status=?, data=? WHERE id=?",
                         (d.status.value, json.dumps(d.to_dict()), d.id))
        self._db.commit()

    def create(self, run_id: str, d: Draft) -> Draft | None:
        """Idempotent on trigger_key: returns None if a draft for that trigger already exists."""
        if self.exists_key(d.trigger_key):
            self.audit.record("draft_skipped_duplicate", run_id, trigger_key=d.trigger_key)
            return None
        now = self.cfg.now().isoformat()
        d = replace(d, id=d.id or f"drf_{uuid.uuid4().hex[:8]}", status=DraftStatus.PENDING_REVIEW,
                    created_at=now, updated_at=now)
        self._db.execute("INSERT INTO drafts (id, trigger_key, status, data) VALUES (?,?,?,?)",
                         (d.id, d.trigger_key, d.status.value, json.dumps(d.to_dict())))
        self._db.commit()
        self.audit.record("draft_created", run_id, draft_id=d.id, kind=d.kind.value, account_id=d.account_id,
                          trigger_key=d.trigger_key, citations=d.citations, subject=d.subject, to=d.to)
        return d

    def edit(self, draft_id: str, reviewer: str, subject: str | None = None, body: str | None = None) -> Draft:
        d = self.get(draft_id)
        if d.status is not DraftStatus.PENDING_REVIEW:
            raise InvalidTransition(f"{draft_id} is {d.status.value}; only PENDING_REVIEW drafts can be edited")
        d = replace(d, subject=subject if subject is not None else d.subject,
                    body=body if body is not None else d.body, edited=True,
                    updated_at=self.cfg.now().isoformat())
        self._save(d)
        self.audit.record("draft_edited", None, draft_id=draft_id, reviewer=reviewer)
        return d

    def _transition(self, draft_id: str, to: DraftStatus, reviewer: str, note: str = "") -> Draft:
        d = self.get(draft_id)
        if to not in ALLOWED.get(d.status, set()):
            raise InvalidTransition(f"{draft_id}: {d.status.value} -> {to.value} is not allowed")
        d = replace(d, status=to, reviewer=reviewer, updated_at=self.cfg.now().isoformat())
        self._save(d)
        self.audit.record("draft_transition", None, draft_id=draft_id, to=to.value, reviewer=reviewer, note=note)
        return d

    def approve(self, draft_id: str, reviewer: str) -> Draft:
        return self._transition(draft_id, DraftStatus.APPROVED, reviewer)

    def reject(self, draft_id: str, reviewer: str, note: str = "") -> Draft:
        return self._transition(draft_id, DraftStatus.REJECTED, reviewer, note)


class ApprovalGate:
    """The only path from a draft to anything external. Re-reads status from the store, so a caller
    cannot pass a forged in-memory Draft. Output is a local file, not a network call."""

    def __init__(self, cfg: Config, store: DraftStore, audit: AuditLog) -> None:
        self.cfg, self.store, self.audit = cfg, store, audit

    def release(self, draft_id: str) -> Path:
        d = self.store.get(draft_id)
        if d.status is not DraftStatus.APPROVED:
            self.audit.record("release_blocked", None, draft_id=draft_id, status=d.status.value)
            raise ApprovalRequired(f"{draft_id} is {d.status.value}; explicit APPROVED state required")
        self.cfg.outbox_path.parent.mkdir(parents=True, exist_ok=True)
        with open(self.cfg.outbox_path, "a", encoding="utf-8") as f:
            f.write(json.dumps({"draft_id": d.id, "kind": d.kind.value, "to": d.to, "subject": d.subject,
                                "body": d.body, "approved_by": d.reviewer}) + "\n")
        self.audit.record("release_to_outbox", None, draft_id=d.id, approved_by=d.reviewer)
        return self.cfg.outbox_path
