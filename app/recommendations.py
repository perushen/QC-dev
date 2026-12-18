"""Proactive recommendations: what to do next, why, on what evidence, and how urgent.

Built deterministically from trigger hits, meetings, pending drafts and known data gaps for the
accounts a user can see. Each has a stable key so a user's dismiss/snooze choice sticks.
"""
from __future__ import annotations

from .schemas import DraftKind, DraftStatus, TriggerType, parse_dt
from .userstate import UserState
from .workspace import Workspace, _days, in_hours, plural

URGENCY_ORDER = {"high": 0, "medium": 1, "low": 2}


def _rec(key, ctx, type_, title, explanation, urgency, score, urgency_reason, evidence, actions) -> dict:
    return {"key": key, "account_id": ctx.account.id, "account_name": ctx.account.name, "type": type_,
            "title": title, "explanation": explanation, "urgency": urgency, "score": score,
            "urgency_reason": urgency_reason, "evidence": evidence, "actions": actions,
            "state": "active", "snoozed_until": None}


def build(ws: Workspace) -> list[dict]:
    cfg, now, recs = ws.cfg, ws.now, []
    pending = ws.drafts(status=DraftStatus.PENDING_REVIEW)

    def ev(ids):
        return [{"id": i, "label": ws.label(i)} for i in ids]

    for ctx in ws.contexts():
        a = ctx.account
        email_draft = next((d for d in pending if d.account_id == a.id and d.kind is DraftKind.EMAIL_FOLLOWUP), None)
        open_account = {"kind": "open_account", "label": "Open account", "target": a.id}
        meeting_hours = (parse_dt(a.next_meeting) - now).total_seconds() / 3600 if a.next_meeting else None
        meeting_soon = meeting_hours is not None and 0 <= meeting_hours <= cfg.BRIEF_LEAD_HOURS
        linked: set[str] = set()

        for h in ws.hits(a.id):
            actions = [open_account]
            if h.type is TriggerType.OVERDUE_ACTION_ITEM:
                item = next(i for i in ctx.items if i.id == h.evidence[0])
                days = _days(now, item.due)
                high = days >= 3 or meeting_soon
                reason = f"{plural(days, 'day')} overdue" + (
                    f", and you meet {a.name} {in_hours(meeting_hours)}" if meeting_soon else "")
                reminder = next((d for d in pending if d.trigger_key == f"reminder:{h.key}"), None)
                if reminder:
                    actions.insert(0, {"kind": "open_draft", "label": "Review reminder", "target": reminder.id})
                    linked.add(reminder.id)
                recs.append(_rec(h.key, ctx, "overdue_action", f"Complete overdue action for {a.name}",
                                 f"You committed to: {ws.m(item.description).rstrip('.')}. "
                                 f"It was due {cfg.day(item.due)} and is still open.",
                                 "high" if high else "medium", 70 + min(days, 20) + (10 if meeting_soon else 0),
                                 reason, ev(h.evidence), actions))
                continue
            if email_draft:
                actions.insert(0, {"kind": "open_draft", "label": "Review follow-up draft", "target": email_draft.id})
                linked.add(email_draft.id)
            reminder = next((d for d in pending if d.trigger_key == f"reminder:{h.key}"), None)
            if reminder:
                actions.insert(1 if email_draft else 0,
                               {"kind": "open_draft", "label": "Review call reminder", "target": reminder.id})
                linked.add(reminder.id)
            if h.type is TriggerType.REPEATED_VIEWS_NO_REPLY:
                views = len(h.evidence) - 1
                recs.append(_rec(h.key, ctx, "repeated_views", f"Follow up with {a.name}: proposal is being read, but no reply",
                                 h.detail + " Repeated viewing usually signals active interest or an unresolved question.",
                                 "high", 80 + views, f"{views} views since sharing and no reply", ev(h.evidence), actions))
            elif h.type is TriggerType.STALE_OUTBOUND:
                age = (now - parse_dt(ctx_last_message(ctx, h.evidence[1]))).days  # full days, as the rule counts
                high = age >= 2 * cfg.STALE_DAYS_THRESHOLD
                recs.append(_rec(h.key, ctx, "stale_outbound", f"Chase {a.name}: your last email has had no reply",
                                 h.detail, "high" if high else "medium", 60 + min(age, 30),
                                 f"{plural(age, 'day')} without a reply; flagged after {cfg.STALE_DAYS_THRESHOLD}",
                                 ev(h.evidence), actions))

        if meeting_soon:
            brief = ws.brief(a.id)
            hours = meeting_hours
            title = f"Prepare for your {a.name} meeting" if brief else f"Generate a brief before your {a.name} meeting"
            expl = (f"You meet {a.name} on {cfg.day(a.next_meeting)}. " +
                    (f"A cited brief was generated on {cfg.day(brief.generated_at)}; review the talking points and open gaps."
                     if brief else "No brief has been generated yet."))
            acts = [{"kind": "open_brief", "label": "Open brief", "target": a.id}] if brief else \
                   [{"kind": "generate_brief", "label": "Generate brief", "target": a.id}]
            recs.append(_rec(f"meeting:{a.id}:{a.next_meeting}", ctx, "prepare_meeting", title, expl,
                             "high" if hours <= 24 or not brief else "medium", 90 - int(hours / 2) + (0 if brief else 10),
                             f"Meeting {in_hours(hours)}", ev([a.id]), acts + [open_account]))

        for d in pending:
            if d.account_id == a.id and d.id not in linked:
                recs.append(_rec(f"review:{d.id}", ctx, "review_draft", f"Review a pending draft for {a.name}",
                                 f"'{d.subject}' is waiting for your decision. Nothing is sent until you approve it.",
                                 "medium", 50, "Awaiting your review", ev(d.citations),
                                 [{"kind": "open_draft", "label": "Open draft", "target": d.id}, open_account]))

        if not a.next_meeting:
            recs.append(_rec(f"gap:{a.id}:no_meeting", ctx, "data_gap", f"No meeting scheduled with {a.name}",
                             "There is no upcoming meeting in the CRM for this account.", "low", 22,
                             "Relationship hygiene", ev([a.id]), [open_account]))
        if not any(c.is_decision_maker for c in a.contacts):
            recs.append(_rec(f"gap:{a.id}:decision_maker", ctx, "data_gap", f"Identify the decision-maker at {a.name}",
                             "None of the CRM contacts is marked as a decision-maker, so follow-ups may not reach the right person.",
                             "low", 20, "Relationship hygiene", ev([a.id]), [open_account]))

    recs.sort(key=lambda r: (-r["score"], r["key"]))
    return recs


def ctx_last_message(ctx, message_id: str) -> str:
    return next(m.sent for t in ctx.threads for m in t.messages if m.id == message_id)


def for_user(ws: Workspace, state: UserState, include_hidden: bool = False) -> list[dict]:
    """Recommendations with the user's own dismiss/snooze choices applied."""
    states, out = state.rec_states(ws.user.username), []
    for r in build(ws):
        s = states.get(r["key"])
        if s:
            r = {**r, "state": s["state"], "snoozed_until": s["until"], "state_note": s["note"]}
        if include_hidden or r["state"] == "active":
            out.append(r)
    return out
