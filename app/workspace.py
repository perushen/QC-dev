"""User-scoped read model for the UI and the assistant.

`SnapshotCache` reads every account once through the audited tool registry (the same
`gather_context` the pipeline uses) and evaluates triggers. `Workspace` is that snapshot seen
through one user's eyes: it applies `AccessPolicy` to everything it returns, and it is the only
object API routes and the assistant are given for reading data. Free text is masked on the way out.
"""
from __future__ import annotations

import json
import re
import threading
import time
import uuid
from dataclasses import dataclass, field
from datetime import datetime

from . import triggers
from .access import AccessPolicy, NotFound, User
from .audit import AuditLog
from .config import Config
from .drafts import DraftStore
from .orchestrator import Orchestrator
from .redaction import Masker
from .schemas import Brief, Draft, DraftKind, DraftStatus, TriggerHit, parse_dt
from .tools import ToolRegistry
from .triggers import Context


@dataclass
class Snapshot:
    contexts: dict[str, Context] = field(default_factory=dict)
    hits: dict[str, list[TriggerHit]] = field(default_factory=dict)
    built_at: str = ""


class SnapshotCache:
    """Re-reads the sources at most every SNAPSHOT_TTL_SECONDS; every read is audited as tool calls."""

    def __init__(self, cfg: Config, orch: Orchestrator, audit: AuditLog, clock=time.monotonic) -> None:
        self.cfg, self.orch, self.audit, self._clock = cfg, orch, audit, clock
        self._snap: Snapshot | None = None
        self._at = 0.0
        self._lock = threading.Lock()

    def invalidate(self) -> None:
        """Forget the cached picture, so the next reader re-reads the sources. Waits for a read that
        is in progress: one that started before this call must not be kept as if it were newer."""
        with self._lock:
            self._snap = None

    def get(self) -> Snapshot:
        with self._lock:
            if self._snap is None or self._clock() - self._at > self.cfg.SNAPSHOT_TTL_SECONDS:
                self._snap, self._at = self._build(), self._clock()
            return self._snap

    def _build(self) -> Snapshot:
        run_id = f"snap-{uuid.uuid4().hex[:8]}"
        snap = Snapshot(built_at=self.cfg.now().isoformat())
        for acct in self.orch.crm.list_accounts():
            tools = ToolRegistry(self.cfg, self.audit, run_id, *self.orch.connectors_tuple())
            ctx = self.orch.gather_context(run_id, acct.id, tools)
            if ctx:
                snap.contexts[acct.id] = ctx
                snap.hits[acct.id] = triggers.evaluate(ctx, self.cfg)
        self.audit.record("snapshot_built", run_id, accounts=sorted(snap.contexts))
        return snap


def _days(now: datetime, iso: str) -> int:
    return (now.date() - parse_dt(iso).date()).days


def plural(n: int, word: str) -> str:
    return f"{n} {word}{'' if n == 1 else 's'}"


def in_hours(hours: float) -> str:
    """'in 5 hours', 'in 2 days': the same wording the interface uses for a meeting's distance."""
    if hours < 1:
        return "in under an hour"
    if hours < 36:
        return f"in {plural(round(hours), 'hour')}"
    return f"in {plural(round(hours / 24), 'day')}"


class Workspace:
    def __init__(self, user: User, snap: Snapshot, policy: AccessPolicy, store: DraftStore, cfg: Config) -> None:
        self.user, self.cfg, self.store = user, cfg, store
        self._ctx = {aid: c for aid, c in snap.contexts.items() if policy.can_view_account(user, c.account)}
        self._hits = {aid: snap.hits.get(aid, []) for aid in self._ctx}
        self._mask = Masker(cfg)
        self._index: dict[str, tuple[str, str, object]] | None = None
        self._released: set[str] | None = None
        self.now = cfg.now()

    # ------------------------------------------------------------------ scope
    @property
    def account_ids(self) -> set[str]:
        return set(self._ctx)

    def contexts(self) -> list[Context]:
        return sorted(self._ctx.values(), key=lambda c: c.account.name)

    def ctx(self, account_id: str) -> Context:
        if account_id not in self._ctx:
            raise NotFound("account not found")
        return self._ctx[account_id]

    def hits(self, account_id: str | None = None) -> list[TriggerHit]:
        ids = [account_id] if account_id else sorted(self._ctx)
        return [h for a in ids for h in self._hits.get(a, [])]

    def find_account(self, text: str) -> Context | None:
        """Resolve a name mentioned in free text, among visible accounts only."""
        low, generic = text.lower(), {"fund", "office", "family", "the", "and", "group", "capital", "pension", "endowment"}
        words = set(re.findall(r"[a-z0-9_]+", low))  # whole words only: "meridianpension.test" is not "Meridian"
        best, best_score = None, 0
        for c in self._ctx.values():
            name = c.account.name.lower()
            score = 100 if re.search(rf"\b{re.escape(name)}\b", low) else 0
            score += sum(10 for w in name.split() if len(w) > 3 and w not in generic and w in words)
            if c.account.id.lower() in words:
                score += 100
            if score > best_score:
                best, best_score = c, score
        return best

    # ------------------------------------------------------------------ helpers
    def m(self, text: str | None) -> str:
        return self._mask.mask_text(text or "")

    def cites(self, ids) -> list[dict]:
        """Citation references for the UI: the artifact id plus a readable label."""
        return [{"id": i, "label": self.label(i)} for i in ids]

    def person(self, ctx: Context, email: str) -> str:
        """Display name for a sender/viewer: a CRM contact's name, a colleague, or a masked address."""
        for c in ctx.account.contacts:
            if c.email == email:
                return c.name
        if email == self.user.username:
            return "You"
        if email.endswith("@" + self.user.username.split("@")[-1]):
            return email.split("@")[0].replace(".", " ").title() + " (colleague)"
        return self.m(email)

    def _last(self, ctx: Context, direction: str) -> str | None:
        sent = [x.sent for t in ctx.threads for x in t.messages if x.direction == direction]
        return max(sent) if sent else None

    # ------------------------------------------------------------------ accounts
    def account_card(self, ctx: Context) -> dict:
        a, hits = ctx.account, self._hits.get(ctx.account.id, [])
        last_in = self._last(ctx, "inbound")
        open_items = [i for i in ctx.items if i.status == "open"]
        overdue = [i for i in open_items if _days(self.now, i.due) > self.cfg.OVERDUE_DAYS_THRESHOLD]
        pending = [d for d in self.drafts(status=DraftStatus.PENDING_REVIEW) if d.account_id == a.id]
        flags = []
        if overdue:
            flags.append({"level": "high", "text": f"{len(overdue)} overdue action{'s' if len(overdue) > 1 else ''}"})
        if any(h.type.value != "OVERDUE_ACTION_ITEM" for h in hits):
            flags.append({"level": "medium", "text": "Awaiting client reply"})
        if pending:
            flags.append({"level": "info", "text": f"{len(pending)} draft{'s' if len(pending) > 1 else ''} to review"})
        return {
            "id": a.id, "name": a.name, "type": a.type, "summary": self.m(a.summary), "owner": a.owner,
            "owner_is_me": a.owner == self.user.username,
            "deals": [{"id": d.id, "name": d.name, "stage": d.stage, "amount_usd": d.amount_usd} for d in ctx.deals],
            "next_meeting": a.next_meeting, "meeting_agenda": self.m(a.meeting_agenda) if a.meeting_agenda else None,
            "last_inbound": last_in, "days_since_inbound": _days(self.now, last_in) if last_in else None,
            "open_actions": len(open_items), "overdue_actions": len(overdue), "pending_drafts": len(pending),
            "has_brief": self.brief(a.id) is not None, "flags": flags,
        }

    def account_detail(self, account_id: str) -> dict:
        ctx = self.ctx(account_id)
        a = ctx.account
        return {
            **self.account_card(ctx),
            "contacts": [{"id": c.id, "name": c.name, "role": c.role, "email": c.email,
                          "is_decision_maker": c.is_decision_maker} for c in a.contacts],
            "notes": [self.m(n) for n in a.notes],
            "deals": [{"id": d.id, "name": d.name, "stage": d.stage, "amount_usd": d.amount_usd,
                       "last_decision": self.m(d.last_decision) if d.last_decision else None,
                       "decision_date": d.decision_date} for d in ctx.deals],
            "action_items": [self._item(ctx, i) for i in sorted(ctx.items, key=lambda i: i.due)],
            "documents": [{"id": d.id, "kind": d.kind, "title": d.title, "modified": d.modified,
                           "shared_at": d.shared_at, "excerpt": self.m(d.excerpt),
                           "external_views": sum(1 for e in ctx.events if e.document_id == d.id and e.external)}
                          for d in ctx.documents],
            "market_notes": [{"id": n.id, "source": self.m(n.source), "title": self.m(n.title),
                              "published": n.published, "excerpt": self.m(n.excerpt)}
                             for n in sorted(ctx.market_notes, key=lambda n: n.published, reverse=True)],
            "timeline": self.timeline(account_id),
            "drafts": [self.draft_dict(d) for d in self.drafts() if d.account_id == account_id],
        }

    def _item(self, ctx: Context, i) -> dict:
        over = _days(self.now, i.due)
        return {"id": i.id, "account_id": ctx.account.id, "account_name": ctx.account.name,
                "description": self.m(i.description), "owner": i.owner, "owner_is_me": i.owner == self.user.username,
                "due": i.due, "status": i.status,
                "overdue": i.status == "open" and over > self.cfg.OVERDUE_DAYS_THRESHOLD, "days_overdue": max(over, 0)}

    def timeline(self, account_id: str, limit: int | None = None) -> list[dict]:
        """Everything dated we know about an account, newest first, each entry citing its source."""
        ctx = self.ctx(account_id)
        ev: list[dict] = []

        def add(at: str, kind: str, title: str, detail: str, cites: list[str]) -> None:
            ev.append({"at": at, "kind": kind, "title": title, "detail": detail, "citations": self.cites(cites),
                       "future": parse_dt(at) > self.now if "T" in at else at > self.now.date().isoformat()})

        for t in ctx.threads:
            for x in t.messages:
                who = self.person(ctx, x.sender)
                verb = {"inbound": "wrote to us", "outbound": "sent a message", "internal": "posted internally"}[x.direction]
                add(x.sent, x.direction, f"{who} {verb} — {t.subject}", self.m(x.body), [t.id, x.id])
        for d in ctx.documents:
            if d.shared_at:
                add(d.shared_at, "document", f"Shared {d.kind.replace('_', ' ')}: {d.title}", self.m(d.excerpt), [d.id])
        docs = {d.id: d for d in ctx.documents}
        for e in ctx.events:
            if e.external and e.document_id in docs:
                add(e.viewed_at, "view", f"{self.person(ctx, e.viewer)} viewed {docs[e.document_id].title}", "",
                    [e.id, e.document_id])
        for d in ctx.deals:
            if d.last_decision and d.decision_date:
                add(d.decision_date, "decision", f"Decision on {d.name}", self.m(d.last_decision), [d.id])
        for n in ctx.market_notes:
            add(n.published, "market", f"{self.m(n.source)}: {self.m(n.title)}", self.m(n.excerpt), [n.id])
        for i in ctx.items:
            add(i.due, "action", f"Action due: {self.m(i.description)}", f"Status: {i.status}", [i.id])
        if ctx.account.next_meeting:
            add(ctx.account.next_meeting, "meeting", "Meeting scheduled", self.m(ctx.account.meeting_agenda), [ctx.account.id])
        ev.sort(key=lambda x: x["at"], reverse=True)
        return ev[:limit] if limit else ev

    # ------------------------------------------------------------------ cross-account lists
    def meetings(self) -> list[dict]:
        out = []
        for ctx in self.contexts():
            a = ctx.account
            if not a.next_meeting or parse_dt(a.next_meeting) < self.now:
                continue
            brief = self.brief(a.id)
            out.append({"account_id": a.id, "account_name": a.name, "at": a.next_meeting,
                        "hours_until": round((parse_dt(a.next_meeting) - self.now).total_seconds() / 3600, 1),
                        "agenda": self.m(a.meeting_agenda) if a.meeting_agenda else None,
                        "attendees": [c.name for c in a.contacts],
                        "has_brief": brief is not None, "brief_generated_at": brief.generated_at if brief else None})
        return sorted(out, key=lambda x: x["at"])

    def action_items(self) -> list[dict]:
        return sorted((self._item(c, i) for c in self.contexts() for i in c.items), key=lambda x: x["due"])

    def stale_relationships(self) -> list[dict]:
        out = []
        for ctx in self.contexts():
            last_in, last_out = self._last(ctx, "inbound"), self._last(ctx, "outbound")
            days = _days(self.now, last_in) if last_in else None
            if days is None or days >= self.cfg.RELATIONSHIP_STALE_DAYS:
                out.append({"account_id": ctx.account.id, "account_name": ctx.account.name, "last_inbound": last_in,
                            "days_since_inbound": days, "last_outbound": last_out,
                            "days_since_outbound": _days(self.now, last_out) if last_out else None})
        return sorted(out, key=lambda x: -(x["days_since_inbound"] or 10_000))

    # ------------------------------------------------------------------ briefs
    def brief(self, account_id: str) -> Brief | None:
        if account_id not in self._ctx:
            return None
        p = self.cfg.briefs_dir / f"{account_id}.json"
        try:
            return Brief.from_dict(json.loads(p.read_text(encoding="utf-8")))
        except FileNotFoundError:
            return None

    def brief_dict(self, account_id: str) -> dict:
        self.ctx(account_id)  # authorize
        b = self.brief(account_id)
        if b is None:
            raise NotFound("no brief has been generated for this account yet")
        sections = [{"key": s, "title": t,
                     "claims": [{"text": c.text, "citations": self.cites(c.citations)} for c in getattr(b, s)]}
                    for s, t in BRIEF_TITLES]
        return {"account_id": b.account_id, "account_name": b.account_name, "generated_at": b.generated_at,
                "run_id": b.run_id, "sections": sections, "open_gaps": b.open_gaps, "sources": self.cites(b.sources),
                "next_meeting": self._ctx[account_id].account.next_meeting}

    def briefs(self) -> list[dict]:
        out = []
        for ctx in self.contexts():
            b = self.brief(ctx.account.id)
            out.append({"account_id": ctx.account.id, "account_name": ctx.account.name, "has_brief": b is not None,
                        "generated_at": b.generated_at if b else None, "claims": len(b.all_claims()) if b else 0,
                        "open_gaps": len(b.open_gaps) if b else 0, "next_meeting": ctx.account.next_meeting})
        return out

    # ------------------------------------------------------------------ drafts
    def drafts(self, kind: DraftKind | None = None, status: DraftStatus | None = None) -> list[Draft]:
        return [d for d in self.store.list(status) if d.account_id in self._ctx and (kind is None or d.kind is kind)]

    def draft(self, draft_id: str) -> Draft:
        try:
            d = self.store.get(draft_id)
        except KeyError:
            raise NotFound("draft not found") from None
        if d.account_id not in self._ctx:
            raise NotFound("draft not found")
        return d

    def draft_dict(self, d: Draft, with_versions: bool = False) -> dict:
        if self._released is None:
            self._released = self.store.released_ids()
        out = {**d.to_dict(), "account_name": self._ctx[d.account_id].account.name,
               "citations": self.cites(d.citations), "rationale": self.m(d.rationale),
               "released": d.id in self._released}
        if with_versions:
            out["versions"] = self.store.versions(d.id)
        return out

    # ------------------------------------------------------------------ search
    def search(self, query: str, limit: int = 12) -> list[dict]:
        """Substring search over visible accounts, contacts, deals, documents, action items and drafts."""
        q = query.strip().lower()
        if len(q) < 2:
            return []
        out: list[dict] = []

        def hit(kind: str, title: str, subtitle: str, target: str, *fields: str) -> None:
            if any(q in (f or "").lower() for f in (title, *fields)):
                out.append({"kind": kind, "title": title, "subtitle": subtitle, "target": target})

        for c in self.contexts():
            a = c.account
            hit("account", a.name, a.type.title(), a.id, a.summary)
            for p in a.contacts:
                hit("contact", p.name, f"{p.role} · {a.name}", a.id, p.role)
            for d in c.deals:
                hit("deal", d.name, f"{d.stage} · {a.name}", a.id)
            for doc in c.documents:
                hit("document", doc.title, f"{doc.kind.replace('_', ' ').title()} · {a.name}", a.id, doc.excerpt)
            for i in c.items:
                hit("task", self.m(i.description), f"Due {self.cfg.day(i.due)} · {a.name}", a.id)
        words = {DraftStatus.PENDING_REVIEW: "Awaiting review", DraftStatus.APPROVED: "Approved",
                 DraftStatus.REJECTED: "Rejected"}  # the same words the rest of the interface uses
        for d in self.drafts():
            hit("draft", d.subject, f"{words[d.status]} · {self._ctx[d.account_id].account.name}", d.id, d.body)
        return out[:limit]

    # ------------------------------------------------------------------ artifacts (citation targets)
    def _build_index(self) -> dict[str, tuple[str, str, object]]:
        idx: dict[str, tuple[str, str, object]] = {}
        for aid, c in self._ctx.items():
            idx[c.account.id] = ("account", aid, c.account)
            for kind, objs in (("deal", c.deals), ("action_item", c.items), ("document", c.documents),
                               ("thread", c.threads), ("view_event", c.events), ("market_note", c.market_notes)):
                for o in objs:
                    idx[o.id] = (kind, aid, o)
            for t in c.threads:
                for x in t.messages:
                    idx[x.id] = ("message", aid, x)
        return idx

    def artifact(self, artifact_id: str) -> dict:
        """The source behind a citation. Only artifacts of visible accounts can be resolved."""
        if self._index is None:
            self._index = self._build_index()
        if artifact_id not in self._index:
            raise NotFound("source not found")
        kind, aid, o = self._index[artifact_id]
        ctx = self._ctx[aid]
        base = {"id": artifact_id, "kind": kind, "account_id": aid, "account_name": ctx.account.name}
        if kind == "account":
            return {**base, "title": o.name, "detail": self.m(o.summary), "date": None, "meta": f"CRM account · {o.type}"}
        if kind == "deal":
            amt = f"${o.amount_usd / 1e6:.0f}M" if o.amount_usd else "amount not recorded"
            return {**base, "title": o.name, "detail": self.m(o.last_decision or "No decision recorded."),
                    "date": o.decision_date, "meta": f"CRM deal · {o.stage} · {amt}"}
        if kind == "action_item":
            return {**base, "title": self.m(o.description), "detail": f"Owner: {o.owner}", "date": o.due,
                    "meta": f"CRM action item · {o.status}"}
        if kind == "document":
            return {**base, "title": o.title, "detail": self.m(o.excerpt), "date": o.shared_at or o.modified,
                    "meta": f"Document · {o.kind.replace('_', ' ')}" + (" · shared with client" if o.shared_at else "")}
        if kind == "thread":
            return {**base, "title": o.subject, "detail": f"{len(o.messages)} message(s)", "date": o.last_sent,
                    "meta": f"{o.channel.title()} thread"}
        if kind == "message":
            thread = next(t for t in ctx.threads if t.id == o.thread_id)
            return {**base, "title": f"{self.person(ctx, o.sender)} — {thread.subject}", "detail": self.m(o.body),
                    "date": o.sent, "meta": f"{thread.channel.title()} · {o.direction}"}
        if kind == "view_event":
            doc = next((d for d in ctx.documents if d.id == o.document_id), None)
            return {**base, "title": f"Viewed: {doc.title if doc else o.document_id}",
                    "detail": f"Viewer: {self.person(ctx, o.viewer)}", "date": o.viewed_at, "meta": "Document view"}
        return {**base, "title": self.m(o.title), "detail": self.m(o.excerpt), "date": o.published,
                "meta": f"Market note · {self.m(o.source)}"}

    def label(self, artifact_id: str) -> str:
        try:
            a = self.artifact(artifact_id)
        except NotFound:
            return artifact_id
        when = f", {self.cfg.day(a['date'])}" if a.get("date") else ""
        return f"{a['title']}{when}"


BRIEF_TITLES = (("summary", "Summary"), ("past_decisions", "Past proposals & decisions"),
                ("recent_threads", "Recent threads"), ("market_context", "Market & company notes"),
                ("open_questions", "Open questions"), ("talking_points", "Talking points"))
