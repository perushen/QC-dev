"""Local username/password login for the web app (stdlib only).

- Passwords are stored as salted PBKDF2-HMAC-SHA256 hashes in `Config.users_path` (never plaintext).
- Sessions are random tokens held in server memory with a fixed lifetime; restarting the server
  signs everyone out.
- Repeated failures lock a username out for a while; every login, failure, lockout and logout is
  written to the audit log (never the password).

This is deliberately basic local authentication. A shared deployment should sit behind TLS and
the firm's SSO; see README.
"""
from __future__ import annotations

import hashlib
import hmac
import json
import os
import secrets
import time
from dataclasses import dataclass
from typing import Callable

from .access import ROLES, User
from .audit import AuditLog
from .config import Config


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

    # ---------------- users ----------------
    def _load(self) -> dict[str, dict]:
        p = self.cfg.users_path
        return json.loads(p.read_text()) if p.exists() else {}

    def _save(self, users: dict[str, dict]) -> None:
        p = self.cfg.users_path
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text(json.dumps(users, indent=2))
        try:
            os.chmod(p, 0o600)
        except OSError:  # best effort (e.g. Windows)
            pass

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
        name, users, now = self.normalise(username), self._load(), self._clock()
        rec = users.get(name)
        logged = name if rec else "(unknown)"
        count, locked_until = self._password_failures.get(name, (0, 0.0))
        if now < locked_until:
            self.audit.record("password_change_blocked", None, user=logged)
            raise LockedOut("too many failed attempts; try again later")
        if rec is None or not hmac.compare_digest(_hash(current, bytes.fromhex(rec["salt"]), rec["iterations"]), rec["hash"]):
            count += 1
            lock = now + self.cfg.LOGIN_LOCKOUT_SECONDS if count >= self.cfg.MAX_LOGIN_ATTEMPTS else 0.0
            self._password_failures[name] = (0 if lock else count, lock)
            self.audit.record("password_change_failed", None, user=logged, locked=bool(lock))
            raise AuthError("current password is incorrect")
        self._password_failures.pop(name, None)
        self._check_password(new)
        if hmac.compare_digest(new.encode(), current.encode()):
            raise ValueError("the new password must be different from the current one")
        salt, n = secrets.token_bytes(16), self.cfg.PASSWORD_HASH_ITERATIONS
        rec.update(salt=salt.hex(), hash=_hash(new, salt, n), iterations=n)
        self._save(users)
        others = [t for t, s in self._sessions.items() if s.username == name and t != keep_token]
        for tok in others:
            del self._sessions[tok]
        self.audit.record("password_changed", None, user=name, other_sessions_ended=len(others))
        return len(others)

    def add_user(self, username: str, password: str, role: str = "rm", display_name: str = "") -> str:
        name, users = self.normalise(username), self._load()
        if role not in ROLES:
            raise ValueError(f"role must be one of: {', '.join(ROLES)}")
        if not name or any(c.isspace() for c in name):
            raise ValueError("username must be non-empty and contain no spaces")
        if name in users:
            raise ValueError(f"user '{name}' already exists")
        self._check_password(password)
        salt, n = secrets.token_bytes(16), self.cfg.PASSWORD_HASH_ITERATIONS
        users[name] = {"salt": salt.hex(), "hash": _hash(password, salt, n), "iterations": n,
                       "role": role, "name": display_name.strip()}
        self._save(users)
        self.audit.record("user_added", None, user=name, role=role)
        return name

    def remove_user(self, username: str) -> bool:
        name, users = self.normalise(username), self._load()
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
        count, locked_until = self._failures.get(name, (0, 0.0))
        if now < locked_until:
            self.audit.record("auth_login_blocked", None, user=logged)
            raise LockedOut("too many failed attempts; try again later")
        rec = users.get(name)
        # Always do the hash work, so unknown usernames take as long as known ones.
        salt = bytes.fromhex(rec["salt"]) if rec else b"\0" * 16
        iterations = rec["iterations"] if rec else self.cfg.PASSWORD_HASH_ITERATIONS
        ok = hmac.compare_digest(_hash(password, salt, iterations), rec["hash"] if rec else "") and rec is not None
        if not ok:
            count += 1
            lock = now + self.cfg.LOGIN_LOCKOUT_SECONDS if count >= self.cfg.MAX_LOGIN_ATTEMPTS else 0.0
            self._failures[name] = (0 if lock else count, lock)
            self.audit.record("auth_login_failed", None, user=logged, locked=bool(lock))
            raise AuthError("wrong username or password")
        self._failures.pop(name, None)
        s = Session(secrets.token_urlsafe(32), name, secrets.token_urlsafe(32),
                    now + self.cfg.SESSION_TTL_MINUTES * 60)
        self._sessions[s.token] = s
        self.audit.record("auth_login_success", None, user=name)
        return s

    def session(self, token: str | None) -> Session | None:
        s = self._sessions.get(token or "")
        if s and self._clock() >= s.expires:
            del self._sessions[s.token]
            self.audit.record("auth_session_expired", None, user=s.username)
            return None
        return s

    def refresh(self, token: str | None) -> Session | None:
        """Extend a still-valid session by a full lifetime (the user chose to stay signed in)."""
        s = self.session(token)
        if s is None:
            return None
        s = Session(s.token, s.username, s.csrf, self._clock() + self.cfg.SESSION_TTL_MINUTES * 60)
        self._sessions[s.token] = s
        self.audit.record("auth_session_refreshed", None, user=s.username)
        return s

    def logout(self, token: str | None) -> None:
        s = self._sessions.pop(token or "", None)
        if s:
            self.audit.record("auth_logout", None, user=s.username)
