"""Local username/password login for the web app (stdlib only).

- Passwords are stored as salted PBKDF2-HMAC-SHA256 hashes in `Config.users_path` (never plaintext).
- Sessions are random tokens held in server memory with a fixed lifetime; restarting the server
  signs everyone out.
- Repeated failures lock a username out for a while; every login, failure, lockout and logout is
  written to the audit log (never the password).
- The server checks many sign-ins at once. Each attempt is counted before its password is checked,
  so guesses sent at the same moment cannot share one slot in the lockout count.

This is deliberately basic local authentication. A shared deployment should sit behind TLS and
the firm's SSO; see README.
"""
from __future__ import annotations

import hashlib
import hmac
import json
import secrets
import threading
import time
from contextlib import contextmanager
from dataclasses import dataclass
from typing import Callable, Iterator

from .access import ROLES, User
from .audit import AuditLog
from .config import Config
from .fileio import atomic_write_text, file_lock


class AuthError(Exception):
    """Wrong username or password (deliberately not more specific)."""


class LockedOut(AuthError):
    """Too many failed attempts for this username."""


@dataclass(frozen=True)
class Session:
    token: str
    username: str
    csrf: str
    expires: float


def _hash(password: str, salt: bytes, iterations: int) -> str:
    return hashlib.pbkdf2_hmac("sha256", password.encode(), salt, iterations).hex()


class AuthService:
    def __init__(self, cfg: Config, audit: AuditLog, clock: Callable[[], float] = time.time) -> None:
        self.cfg, self.audit, self._clock = cfg, audit, clock
        self._sessions: dict[str, Session] = {}
        self._failures: dict[str, tuple[int, float]] = {}  # username -> (count, locked_until)
        self._password_failures: dict[str, tuple[int, float]] = {}  # same, for password changes
        self._lock = threading.RLock()  # sessions, failure counts and the users file, within this process

    # ---------------- users ----------------
    def _load(self) -> dict[str, dict]:
        with self._lock:
            try:
                return json.loads(self.cfg.users_path.read_text(encoding="utf-8"))
            except FileNotFoundError:
                return {}

    def _save(self, users: dict[str, dict]) -> None:
        # One step, owner-only from the moment the file exists: no reader sees half a file, and
        # the password hashes are never readable by other accounts on the machine.
        atomic_write_text(self.cfg.users_path, json.dumps(users, indent=2), mode=0o600)

    @contextmanager
    def _changing_users(self) -> Iterator[None]:
        """Read, change and save the users file as one step, in this process and across processes
        (a password change in the browser while a user is added from a terminal)."""
        lock_path = self.cfg.users_path.with_name(self.cfg.users_path.name + ".lock")
        lock_path.parent.mkdir(parents=True, exist_ok=True)
        with self._lock, file_lock(lock_path):
            yield

    def _attempt(self, table: dict[str, tuple[int, float]], name: str, now: float) -> tuple[bool, bool]:
        """Count one password attempt for `name`. Returns (blocked, this_attempt_locks).

        The attempt is counted before the password is checked, and a correct password clears the
        count afterwards. Checking first would let any number of guesses sent together each see
        "no failures yet" and be counted as one."""
        with self._lock:
            count, locked_until = table.get(name, (0, 0.0))
            if now < locked_until:
                return True, False
            count += 1
            locks = count >= self.cfg.MAX_LOGIN_ATTEMPTS
            table[name] = (0, now + self.cfg.LOGIN_LOCKOUT_SECONDS) if locks else (count, 0.0)
            return False, locks

    @staticmethod
    def normalise(username: str) -> str:
        return username.strip().lower()

    def list_users(self) -> list[str]:
        return sorted(self._load())

    def has_users(self) -> bool:
        return bool(self._load())

    def get_user(self, username: str) -> User | None:
        rec = self._load().get(self.normalise(username))
        if rec is None:
            return None
        name = self.normalise(username)
        return User(name, rec.get("role", "rm"), rec.get("name") or name.split("@")[0].replace(".", " ").title())

    def users(self) -> list[User]:
        return [u for u in (self.get_user(n) for n in self.list_users()) if u]

    def _check_password(self, password: str) -> None:
        if len(password) < self.cfg.MIN_PASSWORD_LENGTH:
            raise ValueError(f"password must be at least {self.cfg.MIN_PASSWORD_LENGTH} characters")

    def change_password(self, username: str, current: str, new: str, keep_token: str | None = None) -> int:
        """Change a password and return how many of the user's other sessions were ended.

        Wrong guesses of the current password are limited exactly like sign-in attempts, so a
        borrowed session cannot be used to discover the password. On success every other session
        of this user ends; only the one that made the change (``keep_token``) stays signed in."""
        name, now = self.normalise(username), self._clock()
        rec = self._load().get(name)
        logged = name if rec else "(unknown)"
        blocked, locks = self._attempt(self._password_failures, name, now)
        if blocked:
            self.audit.record("password_change_blocked", None, user=logged)
            raise LockedOut("too many failed attempts; try again later")
        if rec is None or not hmac.compare_digest(_hash(current, bytes.fromhex(rec["salt"]), rec["iterations"]), rec["hash"]):
            self.audit.record("password_change_failed", None, user=logged, locked=locks)
            raise AuthError("current password is incorrect")
        with self._lock:
            self._password_failures.pop(name, None)
        self._check_password(new)
        if hmac.compare_digest(new.encode(), current.encode()):
            raise ValueError("the new password must be different from the current one")
        salt, n = secrets.token_bytes(16), self.cfg.PASSWORD_HASH_ITERATIONS
        hashed = _hash(new, salt, n)
        with self._changing_users():
            users = self._load()  # as it is now, not as it was before the slow hashing above
            if name not in users:
                raise AuthError("current password is incorrect")  # removed in the meantime
            users[name].update(salt=salt.hex(), hash=hashed, iterations=n)
            self._save(users)
            others = [t for t, s in self._sessions.items() if s.username == name and t != keep_token]
            for tok in others:
                del self._sessions[tok]
        self.audit.record("password_changed", None, user=name, other_sessions_ended=len(others))
        return len(others)

    def add_user(self, username: str, password: str, role: str = "rm", display_name: str = "") -> str:
        name = self.normalise(username)
        if role not in ROLES:
            raise ValueError(f"role must be one of: {', '.join(ROLES)}")
        if not name or any(c.isspace() for c in name):
            raise ValueError("username must be non-empty and contain no spaces")
        self._check_password(password)
        salt, n = secrets.token_bytes(16), self.cfg.PASSWORD_HASH_ITERATIONS
        hashed = _hash(password, salt, n)
        with self._changing_users():
            users = self._load()
            if name in users:
                raise ValueError(f"user '{name}' already exists")
            users[name] = {"salt": salt.hex(), "hash": hashed, "iterations": n,
                           "role": role, "name": display_name.strip()}
            self._save(users)
        self.audit.record("user_added", None, user=name, role=role)
        return name

    def remove_user(self, username: str) -> bool:
        name = self.normalise(username)
        with self._changing_users():
            users = self._load()
            if name not in users:
                return False
            del users[name]
            self._save(users)
            for tok in [t for t, s in self._sessions.items() if s.username == name]:
                del self._sessions[tok]
        self.audit.record("user_removed", None, user=name)
        return True

    # ---------------- login / sessions ----------------
    def now(self) -> float:
        """The clock sessions are measured against (so clients can show time remaining)."""
        return self._clock()

    def login(self, username: str, password: str) -> Session:
        name, now = self.normalise(username), self._clock()
        users = self._load()
        logged = name if name in users else "(unknown)"  # never log free text typed into the username box
        blocked, locks = self._attempt(self._failures, name, now)
        if blocked:
            self.audit.record("auth_login_blocked", None, user=logged)
            raise LockedOut("too many failed attempts; try again later")
        rec = users.get(name)
        # Always do the hash work, so unknown usernames take as long as known ones.
        salt = bytes.fromhex(rec["salt"]) if rec else b"\0" * 16
        iterations = rec["iterations"] if rec else self.cfg.PASSWORD_HASH_ITERATIONS
        ok = hmac.compare_digest(_hash(password, salt, iterations), rec["hash"] if rec else "") and rec is not None
        if not ok:
            self.audit.record("auth_login_failed", None, user=logged, locked=locks)
            raise AuthError("wrong username or password")
        s = Session(secrets.token_urlsafe(32), name, secrets.token_urlsafe(32),
                    now + self.cfg.SESSION_TTL_MINUTES * 60)
        with self._lock:
            self._failures.pop(name, None)
            self._sessions[s.token] = s
        self.audit.record("auth_login_success", None, user=name)
        return s

    def session(self, token: str | None) -> Session | None:
        with self._lock:
            s = self._sessions.get(token or "")
            if s is None or self._clock() < s.expires:
                return s
            del self._sessions[s.token]  # several calls can arrive with the same expired token: one removes it
        self.audit.record("auth_session_expired", None, user=s.username)
        return None

    def refresh(self, token: str | None) -> Session | None:
        """Extend a still-valid session by a full lifetime (the user chose to stay signed in)."""
        with self._lock:
            s = self.session(token)
            if s is None:
                return None
            s = Session(s.token, s.username, s.csrf, self._clock() + self.cfg.SESSION_TTL_MINUTES * 60)
            self._sessions[s.token] = s
        self.audit.record("auth_session_refreshed", None, user=s.username)
        return s

    def logout(self, token: str | None) -> None:
        with self._lock:
            s = self._sessions.pop(token or "", None)
        if s:
            self.audit.record("auth_logout", None, user=s.username)

