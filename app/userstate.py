"""Per-user private state: preferences, recommendation snooze/dismiss, assistant memory, proposals.

Every method takes the username and only ever reads or writes that user's rows, so one user's
conversation, preferences or pending proposals can never be returned to another.
"""
from __future__ import annotations

import json
import sqlite3
import threading
import uuid
from datetime import datetime, timedelta
from pathlib import Path

from .config import Config

DEFAULT_PREFS = {"theme": "system", "default_snooze_hours": 24, "default_tone": "formal", "density": "comfortable",
                 "shortcuts": True}  # single-key shortcuts can be switched off (WCAG 2.1.4)
PREF_CHOICES = {"theme": ("system", "light", "dark"), "default_tone": ("formal", "friendly", "concise"),
                "density": ("comfortable", "compact")}


class UserState:
    def __init__(self, cfg: Config) -> None:
        self.cfg = cfg
        Path(cfg.db_path).parent.mkdir(parents=True, exist_ok=True)
        self._db = sqlite3.connect(cfg.db_path, check_same_thread=False)
        self._lock = threading.RLock()
        with self._lock:
            self._db.executescript("""
                CREATE TABLE IF NOT EXISTS user_prefs (user TEXT PRIMARY KEY, data TEXT NOT NULL);
                CREATE TABLE IF NOT EXISTS rec_state (user TEXT, key TEXT, state TEXT, until TEXT, note TEXT,
                    updated_at TEXT, PRIMARY KEY (user, key));
                CREATE TABLE IF NOT EXISTS assistant_messages (id INTEGER PRIMARY KEY AUTOINCREMENT, user TEXT,
                    role TEXT, content TEXT, created_at TEXT);
                CREATE TABLE IF NOT EXISTS assistant_memory (user TEXT PRIMARY KEY, data TEXT NOT NULL);
                CREATE TABLE IF NOT EXISTS proposals (id TEXT PRIMARY KEY, user TEXT, kind TEXT, payload TEXT,
                    status TEXT, created_at TEXT);
            """)
            self._db.commit()

    def _one(self, sql: str, args: tuple):
        with self._lock:
            rows = self._db.execute(sql, args).fetchall()
        return rows[0] if rows else None

    def _write(self, sql: str, args: tuple) -> None:
        with self._lock:
            self._db.execute(sql, args)
            self._db.commit()

    # ---- preferences ----
    def prefs(self, user: str) -> dict:
        r = self._one("SELECT data FROM user_prefs WHERE user=?", (user,))
        return {**DEFAULT_PREFS, **(json.loads(r[0]) if r else {})}

    def set_prefs(self, user: str, changes: dict) -> dict:
        p = self.prefs(user)
        for k, v in changes.items():
            if k not in DEFAULT_PREFS:
                raise ValueError(f"unknown preference '{k}'")
            if k in PREF_CHOICES and v not in PREF_CHOICES[k]:
                raise ValueError(f"{k} must be one of: {', '.join(PREF_CHOICES[k])}")
            if k == "default_snooze_hours" and v not in self.cfg.SNOOZE_CHOICES_HOURS:
                raise ValueError(f"default_snooze_hours must be one of: {self.cfg.SNOOZE_CHOICES_HOURS}")
            if k == "shortcuts" and not isinstance(v, bool):
                raise ValueError("shortcuts must be true or false")
            p[k] = v
        self._write("INSERT OR REPLACE INTO user_prefs VALUES (?,?)", (user, json.dumps(p)))
        return p

    # ---- recommendation state ----
    def rec_states(self, user: str) -> dict[str, dict]:
        """key -> {state, until, note}. Expired snoozes are dropped (the recommendation is active again)."""
        now = self.cfg.now().isoformat()
        with self._lock:
            rows = self._db.execute("SELECT key, state, until, note, updated_at FROM rec_state WHERE user=?", (user,)).fetchall()
        out = {}
        for key, state, until, note, updated in rows:
            if state == "snoozed" and until and until <= now:
                continue
            out[key] = {"state": state, "until": until, "note": note, "updated_at": updated}
        return out

    def set_rec_state(self, user: str, key: str, state: str, hours: int | None = None, note: str = "") -> dict:
        now = self.cfg.now()
        if state == "active":
            self._write("DELETE FROM rec_state WHERE user=? AND key=?", (user, key))
            return {"state": "active", "until": None}
        if state not in ("dismissed", "snoozed"):
            raise ValueError("state must be active, dismissed or snoozed")
        until = None
        if state == "snoozed":
            if hours not in self.cfg.SNOOZE_CHOICES_HOURS:
                raise ValueError(f"snooze hours must be one of: {self.cfg.SNOOZE_CHOICES_HOURS}")
            until = (now + timedelta(hours=hours)).isoformat()
        self._write("INSERT OR REPLACE INTO rec_state VALUES (?,?,?,?,?,?)",
                    (user, key, state, until, note[:500], now.isoformat()))
        return {"state": state, "until": until}

    # ---- assistant conversation (private to the user) ----
    def add_message(self, user: str, role: str, content: dict) -> dict:
        now = datetime.now().astimezone().isoformat(timespec="seconds")
        with self._lock:
            cur = self._db.execute("INSERT INTO assistant_messages (user, role, content, created_at) VALUES (?,?,?,?)",
                                   (user, role, json.dumps(content), now))
            self._db.execute(
                "DELETE FROM assistant_messages WHERE user=? AND id NOT IN (SELECT id FROM assistant_messages "
                "WHERE user=? ORDER BY id DESC LIMIT ?)", (user, user, self.cfg.ASSISTANT_HISTORY_LIMIT))
            self._db.commit()
        return {"id": cur.lastrowid, "role": role, "created_at": now, **content}

    def history(self, user: str) -> list[dict]:
        with self._lock:
            rows = self._db.execute("SELECT id, role, content, created_at FROM assistant_messages WHERE user=? ORDER BY id",
                                    (user,)).fetchall()
        return [{"id": i, "role": r, "created_at": at, **json.loads(c)} for i, r, c, at in rows]

    def clear_history(self, user: str) -> None:
        self._write("DELETE FROM assistant_messages WHERE user=?", (user,))
        self._write("DELETE FROM assistant_memory WHERE user=?", (user,))

    def memory(self, user: str) -> dict:
        r = self._one("SELECT data FROM assistant_memory WHERE user=?", (user,))
        return json.loads(r[0]) if r else {}

    def set_memory(self, user: str, data: dict) -> None:
        self._write("INSERT OR REPLACE INTO assistant_memory VALUES (?,?)", (user, json.dumps(data)))

    # ---- proposals (assistant-suggested changes awaiting the user's decision) ----
    def add_proposal(self, user: str, kind: str, payload: dict) -> str:
        pid = f"prop_{uuid.uuid4().hex[:10]}"
        self._write("INSERT INTO proposals VALUES (?,?,?,?,?,?)",
                    (pid, user, kind, json.dumps(payload), "pending", self.cfg.now().isoformat()))
        return pid

    def proposal(self, user: str, pid: str) -> dict | None:
        r = self._one("SELECT kind, payload, status FROM proposals WHERE id=? AND user=?", (pid, user))
        return {"id": pid, "kind": r[0], "payload": json.loads(r[1]), "status": r[2]} if r else None

    def close_proposal(self, user: str, pid: str, status: str) -> None:
        self._write("UPDATE proposals SET status=? WHERE id=? AND user=?", (status, pid, user))
