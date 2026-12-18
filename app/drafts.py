"""Local drafts queue (SQLite) with an enforced review state machine, plus the approval gate.

Nothing in this module (or the package) can send an email or mutate a CRM. The most that
`ApprovalGate.release` does for an APPROVED draft is append it to a local outbox file that a
human-controlled sender picks up. Un-approved drafts can never be released.

The store is used from several threads (the web server answers requests in a thread pool) and from
several processes (the server, a scheduled run, a terminal command). One connection is shared by
the threads, so every statement runs under a lock and its rows are collected before the lock is
let go. Anything that reads, decides and then writes does so inside `exclusive()`, which also holds
the database's write lock, so two reviewers, or a reviewer and a scheduled run, cannot interleave.
"""
from __future__ import annotations

import json
import sqlite3
import threading
import uuid
from contextlib import contextmanager
from dataclasses import replace
from pathlib import Path
from typing import Iterator

from .audit import AuditLog
from .config import Config
from .schemas import Draft, DraftKind, DraftStatus

ALLOWED = {DraftStatus.PENDING_REVIEW: {DraftStatus.APPROVED, DraftStatus.REJECTED}}


class InvalidTransition(RuntimeError):
    pass


class StaleDraft(InvalidTransition):
    """The draft changed (or differs from what the reviewer is looking at) since it was loaded."""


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
        self._db.execute(
            "CREATE TABLE IF NOT EXISTS draft_versions (draft_id TEXT, version INTEGER, subject TEXT, body TEXT, "
            "author TEXT, source TEXT, created_at TEXT, PRIMARY KEY (draft_id, version))")
        self._db.commit()
        self._lock = threading.RLock()

    # --- one statement at a time, one decision at a time ---
    def _rows(self, sql: str, args: tuple = ()) -> list[tuple]:
        """Run one statement and collect its rows before any other thread may use the connection."""
        with self._lock:
            return self._db.execute(sql, args).fetchall()

    @contextmanager
    def exclusive(self) -> Iterator[None]:
        """Read, decide and write as one step. Other threads wait on the lock; other processes wait
        on the database's write lock, taken up front. Changes are kept only if the block finishes,
        which includes its audit entry: an action that cannot be recorded does not happen."""
        with self._lock:
            if self._db.in_transaction:  # already inside an outer exclusive() on this thread
                yield
                return
            self._db.execute("BEGIN IMMEDIATE")
            try:
                yield
            except BaseException:
                self._db.rollback()
                raise
            self._db.commit()

    # --- reads ---
    def _row(self, r) -> Draft:
        d = json.loads(r[0])
        d["kind"], d["status"] = DraftKind(d["kind"]), DraftStatus(d["status"])
        return Draft(**d)

    def get(self, draft_id: str) -> Draft:
        rows = self._rows("SELECT data FROM drafts WHERE id=?", (draft_id,))
        if not rows:
            raise KeyError(draft_id)
        return self._row(rows[0])

    def list(self, status: DraftStatus | None = None) -> list[Draft]:
        q, a = "SELECT data FROM drafts", ()
        if status:
            q, a = q + " WHERE status=?", (status.value,)
        return [self._row(r) for r in self._rows(q + " ORDER BY rowid", a)]

    def exists_key(self, trigger_key: str) -> bool:
        return bool(self._rows("SELECT 1 FROM drafts WHERE trigger_key=?", (trigger_key,)))

    def versions(self, draft_id: str) -> list[dict]:
        """Saved versions, oldest first. source: generated | manual | assistant:<tone> | restore:v<N>."""
        rows = self._rows("SELECT version, subject, body, author, source, created_at FROM draft_versions "
                          "WHERE draft_id=? ORDER BY version", (draft_id,))
        keys = ("version", "subject", "body", "author", "source", "created_at")
        return [dict(zip(keys, r)) for r in rows]

    def released_ids(self) -> set[str]:
        """Ids already written to the outbox. A release in this process cannot be half-written while
        this reads, because releasing holds the same lock."""
        with self._lock:
            return released_ids(self.cfg)

    # --- writes: only ever called inside exclusive(), which commits ---
    def _add_version(self, d: Draft, author: str, source: str) -> None:
        self._db.execute("INSERT OR REPLACE INTO draft_versions VALUES (?,?,?,?,?,?,?)",
                         (d.id, d.version, d.subject, d.body, author, source, d.updated_at))

    def _save(self, d: Draft) -> None:
        self._db.execute("UPDATE drafts SET status=?, data=? WHERE id=?",
                         (d.status.value, json.dumps(d.to_dict()), d.id))

    def create(self, run_id: str, d: Draft) -> Draft | None:
        """Always PENDING_REVIEW. Idempotent on trigger_key: returns None if a draft for that trigger
        already exists, including one created a moment ago by another process."""
        with self.exclusive():
            if self.exists_key(d.trigger_key):
                self.audit.record("draft_skipped_duplicate", run_id, trigger_key=d.trigger_key)
                return None
            now = self.cfg.now().isoformat()
            d = replace(d, id=d.id or f"drf_{uuid.uuid4().hex[:8]}", status=DraftStatus.PENDING_REVIEW,
                        created_at=now, updated_at=now, version=1)
            self._db.execute("INSERT INTO drafts (id, trigger_key, status, data) VALUES (?,?,?,?)",
                             (d.id, d.trigger_key, d.status.value, json.dumps(d.to_dict())))
            self._add_version(d, "system", "generated")
            self.audit.record("draft_created", run_id, draft_id=d.id, kind=d.kind.value, account_id=d.account_id,
                              trigger_key=d.trigger_key, citations=d.citations, subject=d.subject, to=d.to)
        return d

    def edit(self, draft_id: str, reviewer: str, subject: str | None = None, body: str | None = None,
             base_version: int | None = None, source: str = "manual") -> Draft:
        """Save a change as a new version. `base_version` (if given) must be the current version."""
        with self.exclusive():
            d = self.get(draft_id)
            if d.status is not DraftStatus.PENDING_REVIEW:
                raise InvalidTransition(f"{draft_id} is {d.status.value}; only PENDING_REVIEW drafts can be edited")
            if base_version is not None and base_version != d.version:
                raise StaleDraft(f"{draft_id} is now at version {d.version}; reload before saving (you had v{base_version})")
            new_subject = subject if subject is not None else d.subject
            new_body = body if body is not None else d.body
            if (new_subject, new_body) == (d.subject, d.body):
                return d  # nothing changed: no new version
            d = replace(d, subject=new_subject, body=new_body, edited=True, version=d.version + 1,
                        updated_at=self.cfg.now().isoformat())
            self._add_version(d, reviewer, source)
            self._save(d)
            self.audit.record("draft_edited", None, draft_id=draft_id, reviewer=reviewer, version=d.version,
                              source=source)
        return d

    def restore(self, draft_id: str, reviewer: str, version: int) -> Draft:
        """Bring back an earlier version's text as a new version (history is never rewritten)."""
        with self.exclusive():
            old = next((v for v in self.versions(draft_id) if v["version"] == version), None)
            if old is None:
                raise KeyError(f"{draft_id} v{version}")
            return self.edit(draft_id, reviewer, old["subject"], old["body"], source=f"restore:v{version}")

    def _transition(self, draft_id: str, to: DraftStatus, reviewer: str, note: str = "",
                    expected_version: int | None = None) -> Draft:
        with self.exclusive():
            d = self.get(draft_id)
            if to not in ALLOWED.get(d.status, set()):
                raise InvalidTransition(f"{draft_id}: {d.status.value} -> {to.value} is not allowed")
            if expected_version is not None and expected_version != d.version:
                raise StaleDraft(f"{draft_id} changed since you opened it (now v{d.version}); reload and review again")
            d = replace(d, status=to, reviewer=reviewer, updated_at=self.cfg.now().isoformat())
            self._save(d)
            self.audit.record("draft_transition", None, draft_id=draft_id, to=to.value, reviewer=reviewer, note=note,
                              version=d.version)
        return d

    def approve(self, draft_id: str, reviewer: str, expected_version: int | None = None,
                expected_subject: str | None = None, expected_body: str | None = None) -> Draft:
        """Approve. Callers showing the draft to a person pass what that person saw: the version and the
        exact text. If either differs from what is saved (e.g. unsaved edits), approval is refused. The
        comparison and the approval are one step, so a save cannot slip in between them."""
        with self.exclusive():
            d = self.get(draft_id)
            if (expected_subject is not None and expected_subject != d.subject) or \
                    (expected_body is not None and expected_body != d.body):
                self.audit.record("approve_blocked_unsaved", None, draft_id=draft_id, reviewer=reviewer)
                raise StaleDraft(f"{draft_id}: the text on screen differs from the saved draft; save your changes first")
            return self._transition(draft_id, DraftStatus.APPROVED, reviewer, expected_version=expected_version)

    def reject(self, draft_id: str, reviewer: str, note: str = "", expected_version: int | None = None) -> Draft:
        return self._transition(draft_id, DraftStatus.REJECTED, reviewer, note, expected_version)


def released_ids(cfg: Config) -> set[str]:
    """Ids of the drafts already written to the local outbox."""
    if not cfg.outbox_path.exists():
        return set()
    with open(cfg.outbox_path, encoding="utf-8") as f:
        return {json.loads(line)["draft_id"] for line in f if line.strip()}


class ApprovalGate:
    """The only path from a draft to anything external. Re-reads status from the store, so a caller
    cannot pass a forged in-memory Draft. Output is a local file, not a network call. A draft is
    released at most once, so a repeated click or command cannot queue the same message twice."""

    def __init__(self, cfg: Config, store: DraftStore, audit: AuditLog) -> None:
        self.cfg, self.store, self.audit = cfg, store, audit

    def release(self, draft_id: str) -> Path:
        # One release at a time, across threads and processes: the status check, the "not already
        # released" check and the write are a single step, so a double click, or a click racing a
        # terminal command, cannot queue the same message twice.
        with self.store.exclusive():
            d = self.store.get(draft_id)
            if d.status is not DraftStatus.APPROVED:
                self.audit.record("release_blocked", None, draft_id=draft_id, status=d.status.value)
                raise ApprovalRequired(f"{draft_id} is {d.status.value}; explicit APPROVED state required")
            if draft_id in released_ids(self.cfg):
                self.audit.record("release_blocked", None, draft_id=draft_id, status=d.status.value,
                                  reason="already_released")
                raise InvalidTransition(f"{draft_id} has already been released to the outbox")
            # Recorded first: nothing reaches the outbox without an audit entry.
            self.audit.record("release_to_outbox", None, draft_id=d.id, approved_by=d.reviewer, version=d.version)
            try:
                self.cfg.outbox_path.parent.mkdir(parents=True, exist_ok=True)
                with open(self.cfg.outbox_path, "a", encoding="utf-8") as f:
                    f.write(json.dumps({"draft_id": d.id, "kind": d.kind.value, "to": d.to, "subject": d.subject,
                                        "body": d.body, "approved_by": d.reviewer}) + "\n")
            except OSError as e:
                self.audit.record("release_failed", None, draft_id=d.id, error=type(e).__name__)
                raise
        return self.cfg.outbox_path
