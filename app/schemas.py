"""Typed schemas shared by connectors, orchestrator, drafts store and UI."""
from __future__ import annotations

from dataclasses import asdict, dataclass, field
from datetime import datetime
from enum import Enum
from typing import Any


def parse_dt(s: str) -> datetime:
    return datetime.fromisoformat(s.replace("Z", "+00:00"))


# ---------------- source artifacts (what connectors return) ----------------
@dataclass(frozen=True)
class Contact:
    id: str
    name: str
    role: str
    email: str
    phone: str = ""
    is_decision_maker: bool = False


@dataclass(frozen=True)
class Account:
    id: str
    name: str
    type: str  # client | prospect
    summary: str
    owner: str
    contacts: tuple[Contact, ...] = ()
    notes: tuple[str, ...] = ()
    next_meeting: str | None = None  # ISO
    meeting_agenda: str | None = None
    coverage: tuple[str, ...] = ()  # other users (besides the owner) allowed to see this account


@dataclass(frozen=True)
class Deal:
    id: str
    account_id: str
    name: str
    stage: str
    amount_usd: int | None
    last_decision: str | None = None  # past decision, if recorded
    decision_date: str | None = None


@dataclass(frozen=True)
class ActionItem:
    id: str
    account_id: str
    deal_id: str | None
    description: str
    owner: str
    due: str  # ISO date
    status: str  # open | done


@dataclass(frozen=True)
class Document:
    id: str
    account_id: str
    deal_id: str | None
    kind: str  # proposal | deck | memo | market_note | fee_schedule
    title: str
    modified: str
    excerpt: str
    shared_at: str | None = None  # when we sent it externally


@dataclass(frozen=True)
class MarketNote:
    """External company/market note (research, news, press). Untrusted third-party text."""
    id: str
    account_id: str
    source: str
    title: str
    published: str  # ISO date
    excerpt: str


@dataclass(frozen=True)
class Message:
    id: str
    thread_id: str
    sender: str
    direction: str  # inbound | outbound | internal
    sent: str
    body: str


@dataclass(frozen=True)
class Thread:
    id: str
    account_id: str
    channel: str  # email | chat
    subject: str
    messages: tuple[Message, ...] = ()

    @property
    def last_sent(self) -> str:
        return max(m.sent for m in self.messages)


@dataclass(frozen=True)
class ViewEvent:
    id: str
    document_id: str
    viewer: str  # external contact id/email
    viewed_at: str
    external: bool = True


# ---------------- brief ----------------
@dataclass
class Claim:
    text: str
    citations: list[str]  # artifact IDs; must be non-empty


@dataclass
class Brief:
    account_id: str
    account_name: str
    generated_at: str
    run_id: str
    summary: list[Claim] = field(default_factory=list)
    past_decisions: list[Claim] = field(default_factory=list)
    recent_threads: list[Claim] = field(default_factory=list)
    open_questions: list[Claim] = field(default_factory=list)
    talking_points: list[Claim] = field(default_factory=list)
    market_context: list[Claim] = field(default_factory=list)
    open_gaps: list[str] = field(default_factory=list)  # uncited by design: missing data
    sources: list[str] = field(default_factory=list)  # all retrieved artifact IDs

    SECTIONS = ("summary", "past_decisions", "recent_threads", "market_context", "open_questions", "talking_points")

    def all_claims(self) -> list[Claim]:
        return [c for s in self.SECTIONS for c in getattr(self, s)]

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)

    @classmethod
    def from_dict(cls, d: dict[str, Any]) -> "Brief":
        b = cls(**{k: v for k, v in d.items() if k not in cls.SECTIONS})
        for s in cls.SECTIONS:
            setattr(b, s, [Claim(**c) for c in d.get(s, [])])
        return b

    def to_markdown(self) -> str:
        def sec(title: str, claims: list[Claim]) -> str:
            if not claims:
                return f"## {title}\n_None found in sources._\n"
            return f"## {title}\n" + "\n".join(f"- {c.text} [{', '.join(c.citations)}]" for c in claims) + "\n"

        gaps = "\n".join(f"- {g}" for g in self.open_gaps) or "_None._"
        return (
            f"# Account Brief: {self.account_name}\n_generated {self.generated_at} · run {self.run_id}_\n\n"
            + sec("Summary", self.summary)
            + sec("Past proposals & decisions", self.past_decisions)
            + sec("Recent threads", self.recent_threads)
            + sec("Market & company notes", self.market_context)
            + sec("Open questions", self.open_questions)
            + sec("Talking points", self.talking_points)
            + f"## Open Gaps\n{gaps}\n"
        )


# ---------------- triggers & drafts ----------------
class TriggerType(str, Enum):
    REPEATED_VIEWS_NO_REPLY = "REPEATED_VIEWS_NO_REPLY"
    STALE_OUTBOUND = "STALE_OUTBOUND"
    OVERDUE_ACTION_ITEM = "OVERDUE_ACTION_ITEM"


@dataclass
class TriggerHit:
    type: TriggerType
    account_id: str
    key: str  # dedupe key, stable across runs
    detail: str
    evidence: list[str]  # artifact IDs
    deal_id: str | None = None


class DraftKind(str, Enum):
    EMAIL_FOLLOWUP = "EMAIL_FOLLOWUP"
    TASK_REMINDER = "TASK_REMINDER"


class DraftStatus(str, Enum):
    PENDING_REVIEW = "PENDING_REVIEW"
    APPROVED = "APPROVED"
    REJECTED = "REJECTED"


@dataclass
class Draft:
    id: str
    kind: DraftKind
    account_id: str
    trigger_key: str
    trigger_type: str
    to: str  # recipient (email for follow-ups, owner for reminders)
    subject: str
    body: str
    citations: list[str]
    rationale: str = ""  # why this was triggered (internal; never sent)
    status: DraftStatus = DraftStatus.PENDING_REVIEW
    created_at: str = ""
    updated_at: str = ""
    reviewer: str | None = None
    edited: bool = False
    version: int = 1  # incremented on every saved change; history lives in draft_versions

    def to_dict(self) -> dict[str, Any]:
        d = asdict(self)
        d["kind"] = self.kind.value
        d["status"] = self.status.value
        return d
