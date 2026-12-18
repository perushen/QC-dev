"""Single typed config module: thresholds, masking rules, paths, guardrail switches."""
from __future__ import annotations

import re
from dataclasses import dataclass, field
from datetime import datetime, timezone, tzinfo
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

    # --- Phase 2.5: dashboard, recommendations, assistant ---
    RELATIONSHIP_STALE_DAYS: int = 14  # no inbound client contact for this long => stale relationship
    SNOOZE_CHOICES_HOURS: tuple[int, ...] = (24, 72, 168)  # offered when snoozing a recommendation
    SNAPSHOT_TTL_SECONDS: int = 300  # how long the UI read model is reused before sources are re-read
    ASSISTANT_PROVIDER: str = "mock"  # "mock" (deterministic, no model calls) | "claude"
    ASSISTANT_HISTORY_LIMIT: int = 200  # messages kept per user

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

    # --- Model calls (off by default: only `--llm` briefs and the "claude" assistant provider use them) ---
    MODEL: str = "claude-opus-5-5"  # brief synthesis and email drafting with --llm
    ASSISTANT_MODEL: str = "claude-opus-5-5"  # draft rewrites and grounded answers
    ASSISTANT_ROUTER_MODEL: str = "claude-opus-5-5"  # intent routing when the rules cannot place a message
    MODEL_EFFORT: str = "medium"  # low | medium | high | xhigh | max
    ASSISTANT_ROUTER_EFFORT: str = "low"  # routing is a classification step
    MAX_TOKENS: int = 16000  # output cap per call; includes the model's own reasoning
    MODEL_TIMEOUT_SECONDS: float = 120.0
    MODEL_REFUSAL_FALLBACKS: bool = True  # let the API re-run a declined request on its default fallback model

    # --- Web tier ---
    COOKIE_SECURE: bool = False  # set True when served over HTTPS (always, outside local use)
    SESSION_WARN_SECONDS: int = 120  # the UI warns this long before the session ends
    ASSISTANT_MAX_MESSAGE_CHARS: int = 2000
    ASSISTANT_MODEL_CALLS_PER_HOUR: int = 60  # per user; deterministic answers are never limited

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

    def tz(self) -> tzinfo:
        if self.TIMEZONE.upper() == "UTC":
            return timezone.utc  # no tz database needed (matters on Windows)
        from zoneinfo import ZoneInfo
        return ZoneInfo(self.TIMEZONE)

    def day(self, iso: str | None) -> str:
        """A date for prose a person reads: '25 Nov 2026'. A timestamp is shown as its day in TIMEZONE."""
        if not iso:
            return "an unknown date"
        d = datetime.fromisoformat(iso.replace("Z", "+00:00"))
        if d.tzinfo is not None:
            d = d.astimezone(self.tz())
        return f"{d.day} {d:%b %Y}"

    def compiled_mask_rules(self) -> list[tuple[MaskRule, re.Pattern[str]]]:
        return [(r, re.compile(r.pattern)) for r in self.MASK_RULES]
