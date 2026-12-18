"""Dashboard and analytics aggregations over a user's workspace (deterministic, no model calls)."""
from __future__ import annotations

from collections import Counter

from . import recommendations
from .audit import AuditLog
from .schemas import DraftKind, DraftStatus
from .userstate import UserState
from .workspace import Workspace


def dashboard(ws: Workspace, state: UserState) -> dict:
    recs = recommendations.for_user(ws, state)
    items = ws.action_items()
    overdue = [i for i in items if i["overdue"]]
    pending = [ws.draft_dict(d) for d in ws.drafts(status=DraftStatus.PENDING_REVIEW)]
    meetings, stale = ws.meetings(), ws.stale_relationships()
    return {
        "as_of": ws.now.isoformat(), "user": {"username": ws.user.username, "name": ws.user.name, "role": ws.user.role},
        "counts": {"accounts": len(ws.account_ids), "meetings": len(meetings), "overdue_actions": len(overdue),
                   "pending_drafts": len(pending), "stale_relationships": len(stale), "recommendations": len(recs)},
        "priorities": [r for r in recs if r["urgency"] != "low"][:5],
        "meetings": meetings, "overdue_actions": overdue, "pending_drafts": pending,
        "stale_relationships": stale, "recommendations": recs,
    }


def analytics(ws: Workspace, state: UserState, audit: AuditLog) -> dict:
    drafts = ws.drafts()
    by_status = Counter(d.status.value for d in drafts)
    decided = [d for d in drafts if d.status is not DraftStatus.PENDING_REVIEW]
    approved = [d for d in drafts if d.status is DraftStatus.APPROVED]
    edited_approved = [d for d in approved if d.edited]
    all_recs = recommendations.for_user(ws, state, include_hidden=True)
    briefs = ws.briefs()
    ids = {d.id for d in drafts}
    mine = Counter()
    for e in audit.read():
        if e.get("draft_id") in ids and e.get("reviewer") == ws.user.username:
            if e["event"] == "draft_transition":
                mine[e["to"].lower()] += 1
            elif e["event"] == "draft_edited":
                mine["edited"] += 1
    return {
        "as_of": ws.now.isoformat(), "scope": "all accounts" if ws.user.is_admin else "your accounts",
        "accounts": len(ws.account_ids),
        "drafts": {
            "total": len(drafts), "by_status": {s.value: by_status.get(s.value, 0) for s in DraftStatus},
            "by_kind": {k.value: sum(1 for d in drafts if d.kind is k) for k in DraftKind},
            "decided": len(decided), "approved": len(approved), "edited_before_approval": len(edited_approved),
            "edit_rate": round(len(edited_approved) / len(approved), 2) if approved else None,
        },
        "triggers": dict(Counter(h.type.value for h in ws.hits())),
        "recommendations": {
            "by_urgency": {u: sum(1 for r in all_recs if r["urgency"] == u and r["state"] == "active") for u in ("high", "medium", "low")},
            "by_state": dict(Counter(r["state"] for r in all_recs)),
        },
        "briefs": {"with_brief": sum(1 for b in briefs if b["has_brief"]), "accounts": len(briefs),
                   "open_gaps": sum(b["open_gaps"] for b in briefs), "per_account": briefs},
        "relationships": [{"account_id": c.account.id, "account_name": c.account.name,
                           "days_since_inbound": ws.account_card(c)["days_since_inbound"]} for c in ws.contexts()],
        "stale_after_days": ws.cfg.RELATIONSHIP_STALE_DAYS,
        "my_review_activity": {k: mine.get(k, 0) for k in ("approved", "rejected", "edited")},
    }
