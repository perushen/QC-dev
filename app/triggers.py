"""Phase 2 trigger detection. Pure functions over gathered context + config (no I/O)."""
from __future__ import annotations

from dataclasses import dataclass, field
from datetime import datetime

from .config import Config
from .schemas import (Account, ActionItem, Deal, Document, MarketNote, Thread, TriggerHit, TriggerType,
                      ViewEvent, parse_dt)

EXTERNAL_DOC_KINDS = {"proposal", "deck", "fee_schedule"}


@dataclass
class Context:
    account: Account
    deals: list[Deal] = field(default_factory=list)
    items: list[ActionItem] = field(default_factory=list)
    documents: list[Document] = field(default_factory=list)
    threads: list[Thread] = field(default_factory=list)
    events: list[ViewEvent] = field(default_factory=list)
    market_notes: list[MarketNote] = field(default_factory=list)
    artifact_ids: set[str] = field(default_factory=set)


def evaluate(ctx: Context, cfg: Config) -> list[TriggerHit]:
    now = cfg.now()
    hits: list[TriggerHit] = []
    inbound = [m for t in ctx.threads for m in t.messages if m.direction == "inbound"]

    # 1) shared doc viewed >= threshold by externals, no inbound reply since it was shared
    for doc in ctx.documents:
        if doc.kind not in EXTERNAL_DOC_KINDS or not doc.shared_at:
            continue
        shared = parse_dt(doc.shared_at)
        views = [e for e in ctx.events if e.document_id == doc.id and e.external and parse_dt(e.viewed_at) > shared]
        replied = any(parse_dt(m.sent) > shared for m in inbound)
        if len(views) >= cfg.PROPOSAL_VIEW_THRESHOLD and not replied:
            hits.append(TriggerHit(
                TriggerType.REPEATED_VIEWS_NO_REPLY, ctx.account.id, f"views:{doc.id}",
                f"'{doc.title}' viewed {len(views)}x by external contacts since it was shared "
                f"{cfg.day(doc.shared_at)}; no inbound reply logged.",
                [doc.id] + [e.id for e in views], doc.deal_id))

    # 2) our last outbound on an external thread is unanswered for >= STALE_DAYS
    for t in ctx.threads:
        if t.channel != "email":
            continue
        last = max(t.messages, key=lambda m: m.sent)
        age = (now - parse_dt(last.sent)).days
        if last.direction == "outbound" and age >= cfg.STALE_DAYS_THRESHOLD:
            hits.append(TriggerHit(
                TriggerType.STALE_OUTBOUND, ctx.account.id, f"stale:{t.id}",
                f"Last message on '{t.subject}' was ours, {age} days ago, with no reply.",
                [t.id, last.id]))

    # 3) overdue action items
    for it in ctx.items:
        days_over = (now.date() - datetime.fromisoformat(it.due).date()).days
        if it.status == "open" and days_over > cfg.OVERDUE_DAYS_THRESHOLD:
            hits.append(TriggerHit(
                TriggerType.OVERDUE_ACTION_ITEM, ctx.account.id, f"overdue:{it.id}",
                f"Action item '{it.description}' was due {cfg.day(it.due)} "
                f"({days_over} day{'s' if days_over != 1 else ''} overdue).",
                [it.id], it.deal_id))
    return hits
