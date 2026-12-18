"""Brief synthesis: deterministic builder + citation enforcement shared by every synthesizer.

Citation discipline: a claim without >=1 citation, or citing an ID that was never retrieved in this
run, is rejected. Missing information is listed under Open Gaps, never inferred.
"""
from __future__ import annotations

from datetime import timedelta

from .config import Config
from .redaction import Masker
from .schemas import Brief, Claim, parse_dt
from .triggers import EXTERNAL_DOC_KINDS, Context

SNIP = 160


class CitationError(ValueError):
    pass


def enforce_citations(brief: Brief, allowed: set[str]) -> list[Claim]:
    """Drop claims with missing/unknown citations in place; return what was dropped."""
    dropped: list[Claim] = []
    for sec in Brief.SECTIONS:
        keep = []
        for c in getattr(brief, sec):
            if c.citations and all(x in allowed for x in c.citations):
                keep.append(c)
            else:
                dropped.append(c)
        setattr(brief, sec, keep)
    return dropped


def _snip(t: str, n: int = SNIP) -> str:
    return t if len(t) <= n else t[: n - 1] + "…"


def build_deterministic(ctx: Context, cfg: Config, masker: Masker, run_id: str) -> Brief:
    a, now = ctx.account, cfg.now()
    m, day = masker.mask_text, cfg.day
    b = Brief(a.id, a.name, now.isoformat(), run_id)

    # --- summary ---
    b.summary.append(Claim(f"{a.name} ({a.type}): {m(a.summary)}", [a.id]))
    for d in ctx.deals:
        amt = f"${d.amount_usd / 1e6:.0f}M" if d.amount_usd else "amount not recorded"
        b.summary.append(Claim(f"Deal '{d.name}' is at stage {d.stage} ({amt}).", [d.id]))

    # --- past proposals / decisions ---
    for d in ctx.deals:
        if d.last_decision:
            b.past_decisions.append(Claim(f"{day(d.decision_date)}: {m(d.last_decision)}", [d.id]))
    for doc in ctx.documents:
        if doc.kind in EXTERNAL_DOC_KINDS | {"memo"}:
            when = f"shared {day(doc.shared_at)}" if doc.shared_at else f"modified {day(doc.modified)}"
            b.past_decisions.append(Claim(f"{doc.kind.replace('_', ' ').title()} '{doc.title}' ({when}): {m(doc.excerpt)}", [doc.id]))

    # --- recent threads ---
    cutoff = now.timestamp() - cfg.RECENT_THREAD_DAYS * 86400
    for t in sorted(ctx.threads, key=lambda x: x.last_sent, reverse=True):
        last = max(t.messages, key=lambda x: x.sent)
        if parse_dt(last.sent).timestamp() >= cutoff:
            b.recent_threads.append(Claim(
                f"{t.channel} '{t.subject}' — last {last.direction} message {day(last.sent)}: {m(_snip(last.body))}",
                [t.id, last.id]))

    # --- market & company notes (external sources; recent only) ---
    note_cutoff = (now - timedelta(days=cfg.MARKET_NOTE_DAYS)).date().isoformat()
    notes = sorted(ctx.market_notes, key=lambda n: n.published, reverse=True)
    recent_notes = [n for n in notes if n.published[:10] >= note_cutoff]
    for n in recent_notes:
        b.market_context.append(Claim(f"{day(n.published)} · {m(n.source)}: {m(n.title)} — {m(_snip(n.excerpt, 220))}", [n.id]))

    # --- open questions: unanswered inbound + open action items ---
    for t in ctx.threads:
        last = max(t.messages, key=lambda x: x.sent)
        later_out = any(x.direction == "outbound" and x.sent > last.sent for x in t.messages)
        if last.direction == "inbound" and not later_out:
            b.open_questions.append(Claim(f"Unanswered inbound on '{t.subject}': {m(_snip(last.body))}", [t.id, last.id]))
    for it in ctx.items:
        if it.status == "open":
            flag = " (OVERDUE)" if datetime_due_passed(it.due, now) else ""
            b.open_questions.append(Claim(f"Open action: {it.description}, due {day(it.due)}{flag}.", [it.id]))

    # --- talking points ---
    if a.meeting_agenda:
        b.talking_points.append(Claim(f"Agenda for {day(a.next_meeting) if a.next_meeting else 'next meeting'}: {m(a.meeting_agenda)}", [a.id]))
    for doc in ctx.documents:
        if doc.kind in EXTERNAL_DOC_KINDS and doc.shared_at:
            ev = [e for e in ctx.events if e.document_id == doc.id and e.external]
            replied = any(x.direction == "inbound" and x.sent > doc.shared_at for t in ctx.threads for x in t.messages)
            if ev and not replied:
                b.talking_points.append(Claim(
                    f"'{doc.title}' has {len(ev)} external view(s) since sharing and no reply logged — ask what is blocking a response.",
                    [doc.id] + [e.id for e in ev]))
            elif ev:
                b.talking_points.append(Claim(
                    f"'{doc.title}' has {len(ev)} external view(s) and the client has replied since sharing.",
                    [doc.id] + [e.id for e in ev]))
    for it in ctx.items:
        if it.status == "open" and datetime_due_passed(it.due, now):
            b.talking_points.append(Claim(f"Acknowledge and resolve overdue item: {it.description}.", [it.id]))

    if recent_notes:
        n = recent_notes[0]
        b.talking_points.append(Claim(f"Recent development worth raising: {m(n.title)} ({m(n.source)}, {day(n.published)}).", [n.id]))

    # --- open gaps (explicit, uncited) ---
    if not a.next_meeting:
        b.open_gaps.append("No upcoming meeting recorded in CRM.")
    elif not a.meeting_agenda:
        b.open_gaps.append("Meeting scheduled but no agenda recorded.")
    if not any(c.is_decision_maker for c in a.contacts):
        b.open_gaps.append("No decision-maker identified among CRM contacts.")
    for d in ctx.deals:
        if not d.last_decision:
            b.open_gaps.append(f"No past decision recorded for deal '{d.name}' ({d.id}).")
    if not notes:
        b.open_gaps.append("No external company/market notes found for this account.")
    elif not recent_notes:
        b.open_gaps.append(f"No company/market notes in the last {cfg.MARKET_NOTE_DAYS} days "
                           f"(most recent is dated {day(notes[0].published)}).")
    if not any(x.direction == "inbound" for t in ctx.threads for x in t.messages):
        b.open_gaps.append("No inbound client communication found in connected sources.")
    if not ctx.documents:
        b.open_gaps.append("No documents found in the document source.")

    b.sources = sorted(ctx.artifact_ids)
    return b


def datetime_due_passed(due: str, now) -> bool:
    from datetime import datetime
    return datetime.fromisoformat(due).date() < now.date()
