"""Single typed config module: thresholds, masking rules, paths, guardrail switches."""
from __future__ import annotations

import re
from dataclasses import dataclass, field
from datetime import datetime, timezone
from pathlib import Path


@dataclass(frozen=True)
class MaskRule:
    name: str
    pattern: str  # regex
    placeholder: str  # e.g. "EMAIL" -> [EMAIL_1]


DEFAULT_MASK_RULES: tuple[MaskRule, ...] = (
    MaskRule("email", r"[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}", "EMAIL"),
    MaskRule("iban", r"\b[A-Z]{2}\d{2}[A-Z0-9]{10,30}\b", "ACCOUNT_NO"),
    MaskRule("phone", r"\+\d[\d ()-]{8,}\d", "PHONE"),
    MaskRule("tax_id", r"\b\d{3}-\d{2}-\d{4}\b", "TAX_ID"),
)


@dataclass(frozen=True)
class Config:
    # --- Trigger thresholds (Phase 2) ---
    PROPOSAL_VIEW_THRESHOLD: int = 3  # external views w/o reply => stalled
    STALE_DAYS_THRESHOLD: int = 5  # days since our last outbound w/o reply => stalled
    OVERDUE_DAYS_THRESHOLD: int = 0  # action item overdue if due < as_of - N days
    RECENT_THREAD_DAYS: int = 45  # window for "recent threads" in briefs
    MARKET_NOTE_DAYS: int = 90  # older company/market notes are left out and flagged as a gap

    # --- Scheduled pre-meeting runs ---
    BRIEF_LEAD_HOURS: int = 72  # brief an account once its meeting is this close
    DAY_OF_REFRESH: bool = True  # run again on the meeting's calendar day
    TIMEZONE: str = "Africa/Johannesburg"  # IANA zone that defines "the day" for DAY_OF_REFRESH
    SCHEDULER_POLL_SECONDS: int = 900  # `schedule --watch` polling interval

    # --- Time. Pinned so demo/tests are deterministic; None => real clock. ---
    AS_OF: datetime | None = datetime(2026, 11, 30, 9, 0, tzinfo=timezone.utc)

    # --- Identity / attribution (CLI and pipeline runs; the review UI uses the signed-in user) ---
    ACTOR: str = "demo.user@examplefirm.test"

    # --- Review UI login ---
    SESSION_TTL_MINUTES: int = 480  # sign-in lasts one working day
    MAX_LOGIN_ATTEMPTS: int = 5  # consecutive failures before a username is locked
    LOGIN_LOCKOUT_SECONDS: int = 300
    MIN_PASSWORD_LENGTH: int = 12
    PASSWORD_HASH_ITERATIONS: int = 600_000  # PBKDF2-HMAC-SHA256

    # --- PII / identifier masking before any external model call ---
    MASK_RULES: tuple[MaskRule, ...] = DEFAULT_MASK_RULES
    MASK_BEFORE_MODEL_CALL: bool = True

    # --- Model (only used with --llm) ---
    MODEL: str = "claude-sonnet-5-5"
    MAX_TOKENS: int = 2000

    # --- Paths ---
    DATA_DIR: Path = Path("data")

    # --- Least-privilege: only these read tools may be registered ---
    ALLOWED_TOOLS: tuple[str, ...] = (
        "get_account",
        "get_deals",
        "get_action_items",
        "search_documents",
        "get_threads",
        "get_view_events",
        "get_market_notes",
    )

    @property
    def audit_path(self) -> Path:
        return self.DATA_DIR / "audit_log.jsonl"

    @property
    def db_path(self) -> Path:
        return self.DATA_DIR / "drafts.db"

    @property
    def briefs_dir(self) -> Path:
        return self.DATA_DIR / "briefs"

    @property
    def users_path(self) -> Path:
        return self.DATA_DIR / "users.json"

    @property
    def outbox_path(self) -> Path:
        return self.DATA_DIR / "outbox_ready.jsonl"

    def now(self) -> datetime:
        return self.AS_OF or datetime.now(timezone.utc)

    def compiled_mask_rules(self) -> list[tuple[MaskRule, re.Pattern[str]]]:
        return [(r, re.compile(r.pattern)) for r in self.MASK_RULES]
