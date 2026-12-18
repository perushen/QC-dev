"""Why a recommendation exists: the rule, the facts that satisfied it, and the evidence behind each
fact. Built from the same data and thresholds as the recommendation itself, so the explanation
cannot drift from the logic. No model is involved."""
from __future__ import annotations

from ..schemas import parse_dt
from ..workspace import Workspace, _days, in_hours, plural


def _step(ws: Workspace, text: str, ids: list[str] | None = None) -> dict:
    return {"text": text, "citations": [{"id": i, "label": ws.label(i)} for i in (ids or [])]}


def reasoning(ws: Workspace, rec: dict) -> list[dict]:
    cfg, now, fmt_date = ws.cfg, ws.now, ws.cfg.day
    ctx = ws.ctx(rec["account_id"])
    a, kind, ids = ctx.account, rec["type"], [e["id"] for e in rec["evidence"]]
    steps: list[dict] = []
    meeting = None
    if a.next_meeting:
        hours = (parse_dt(a.next_meeting) - now).total_seconds() / 3600
        if 0 <= hours <= cfg.BRIEF_LEAD_HOURS:
            meeting = _step(ws, f"You meet {a.name} on {fmt_date(a.next_meeting)}, {in_hours(hours)}, "
                                f"which makes open issues more pressing.", [a.id])

    if kind == "overdue_action":
        item = next(i for i in ctx.items if i.id == ids[0])
        days = _days(now, item.due)
        steps.append(_step(ws, "Rule: an open action item is flagged as soon as its due date has passed."))
        steps.append(_step(ws, f"'{ws.m(item.description)}' was due {fmt_date(item.due)} and is still open: "
                               f"{plural(days, 'day')} overdue as of {fmt_date(now.isoformat())}.", [item.id]))
        deal = next((d for d in ctx.deals if d.id == item.deal_id), None)
        if deal:
            steps.append(_step(ws, f"It belongs to the deal '{deal.name}', currently at stage {deal.stage}."
                               + (f" Last recorded decision: {ws.m(deal.last_decision)}" if deal.last_decision else ""), [deal.id]))
        if meeting:
            steps.append(meeting)
    elif kind == "repeated_views":
        doc = next(d for d in ctx.documents if d.id == ids[0])
        views = [e for e in ctx.events if e.id in ids[1:]]
        steps.append(_step(ws, f"Rule: a document shared with a client is flagged when external contacts have viewed it "
                               f"{cfg.PROPOSAL_VIEW_THRESHOLD} or more times and no reply has arrived since it was shared."))
        steps.append(_step(ws, f"'{doc.title}' was shared on {fmt_date(doc.shared_at)}.", [doc.id]))
        who = ", ".join(f"{fmt_date(e.viewed_at)} ({ws.person(ctx, e.viewer)})" for e in sorted(views, key=lambda e: e.viewed_at))
        steps.append(_step(ws, f"It has been viewed {len(views)} times since: {who}.", [e.id for e in views]))
        inbound = sorted((m for t in ctx.threads for m in t.messages if m.direction == "inbound"), key=lambda m: m.sent)
        if inbound:
            last = inbound[-1]
            steps.append(_step(ws, f"The client's most recent message is from {fmt_date(last.sent)}, before the document "
                                   f"was shared, so there has been no reply to it.", [last.id]))
        else:
            steps.append(_step(ws, "No inbound message from the client was found in the connected sources."))
        if meeting:
            steps.append(meeting)
    elif kind == "stale_outbound":
        thread = next(t for t in ctx.threads if t.id == ids[0])
        last = next(m for m in thread.messages if m.id == ids[1])
        age = (now - parse_dt(last.sent)).days  # full days, as the rule counts them
        steps.append(_step(ws, f"Rule: an email thread is flagged when the last message is ours and "
                               f"{cfg.STALE_DAYS_THRESHOLD} or more days have passed without a reply."))
        steps.append(_step(ws, f"Your last message on '{thread.subject}' was sent on {fmt_date(last.sent)} and has had "
                               f"no reply in the {plural(age, 'full day')} since: "
                               f"\"{ws.m(last.body)[:160]}\"", [thread.id, last.id]))
        if meeting:
            steps.append(meeting)
    elif kind == "prepare_meeting":
        brief = ws.brief(a.id)
        steps.append(_step(ws, f"Rule: a meeting inside the next {cfg.BRIEF_LEAD_HOURS} hours is surfaced so its brief can be reviewed in time."))
        steps.append(_step(ws, f"The CRM shows a meeting with {a.name} on {fmt_date(a.next_meeting)}"
                               + (f", agenda: {ws.m(a.meeting_agenda)}" if a.meeting_agenda else ", with no agenda recorded") + ".", [a.id]))
        steps.append(_step(ws, f"A cited brief was generated on {fmt_date(brief.generated_at)} with "
                               f"{len(brief.all_claims())} sourced points and {len(brief.open_gaps)} open gaps."
                           if brief else "No brief has been generated for this account yet."))
    elif kind == "review_draft":
        draft = next((d for d in ws.drafts() if f"review:{d.id}" == rec["key"]), None)
        steps.append(_step(ws, "Rule: a draft stays in PENDING_REVIEW until a person approves or rejects it. Nothing is sent before that."))
        if draft:
            steps.append(_step(ws, f"'{draft.subject}' was drafted because: {ws.m(draft.rationale)}", draft.citations))
    else:  # data_gap
        steps.append(_step(ws, "Rule: missing information is never inferred. It is listed so someone can fill it in at the source."))
        steps.append(_step(ws, rec["explanation"], [a.id]))
    steps.append(_step(ws, f"Urgency is {rec['urgency']}: {rec['urgency_reason']}."))
    return steps
