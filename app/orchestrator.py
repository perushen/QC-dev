"""Deterministic orchestrator: gather_context -> synthesize_brief -> evaluate_triggers -> generate_drafts.

The step order is fixed in code (not chosen by a model). A model, when enabled, only fills the
synthesis/drafting steps via schema-constrained output and is still bound by citation enforcement.
"""
from __future__ import annotations

import json
import uuid
from dataclasses import dataclass, field
from datetime import timedelta

from . import synthesis, triggers
from .audit import AuditLog
from .config import Config
from .drafts import DraftStore
from .fileio import atomic_write_text
from .redaction import Masker
from .schemas import (Brief, Draft, DraftKind, DraftStatus, TriggerHit, TriggerType)
from .tools import ToolRegistry
from .triggers import Context

PRIORITY = [TriggerType.REPEATED_VIEWS_NO_REPLY, TriggerType.STALE_OUTBOUND]


@dataclass
class RunResult:
    run_id: str
    briefs: list[Brief] = field(default_factory=list)
    hits: list[TriggerHit] = field(default_factory=list)
    drafts: list[Draft] = field(default_factory=list)


class Orchestrator:
    def __init__(self, cfg: Config, connectors, store: DraftStore, audit: AuditLog, llm=None) -> None:
        self.cfg, self.store, self.audit, self.llm = cfg, store, audit, llm
        self.crm, self.docs, self.comms, self.activity, self.market = connectors

    # ---- step 1 ----
    def gather_context(self, run_id: str, account_id: str, tools: ToolRegistry) -> Context | None:
        acct = tools.call("get_account", account_id=account_id)
        if acct is None:
            self.audit.record("account_not_found", run_id, account_id=account_id)
            return None
        ctx = Context(
            account=acct,
            deals=tools.call("get_deals", account_id=account_id),
            items=tools.call("get_action_items", account_id=account_id),
            documents=tools.call("search_documents", account_id=account_id),
            threads=tools.call("get_threads", account_id=account_id),
            events=tools.call("get_view_events", account_id=account_id),
            market_notes=tools.call("get_market_notes", account_id=account_id),
        )
        ctx.artifact_ids = set(tools.retrieved)
        return ctx

    # ---- step 2 ----
    def synthesize_brief(self, run_id: str, ctx: Context) -> Brief:
        masker = Masker(self.cfg)
        if self.llm:
            brief = self.llm.synthesize(ctx, masker, run_id)
        else:
            brief = synthesis.build_deterministic(ctx, self.cfg, masker, run_id)
        # Redaction step is audited (counts only -- never the original values).
        self.audit.record("redaction", run_id, account_id=ctx.account.id,
                          stage="pre_model_call" if self.llm else "brief_text", counts=masker.stats())
        dropped = synthesis.enforce_citations(brief, ctx.artifact_ids)
        if dropped:
            brief.open_gaps += [f"Dropped uncited/unknown-source claim: {c.text[:80]}" for c in dropped]
            self.audit.record("claims_dropped", run_id, account_id=ctx.account.id, count=len(dropped))
        self.cfg.briefs_dir.mkdir(parents=True, exist_ok=True)
        base = self.cfg.briefs_dir / f"{ctx.account.id}"
        # Replaced in one step: the web server may be reading this brief while a run rewrites it.
        atomic_write_text(base.with_suffix(".json"), json.dumps(brief.to_dict(), indent=2))
        atomic_write_text(base.with_suffix(".md"), brief.to_markdown())
        self.audit.record("brief_generated", run_id, account_id=ctx.account.id,
                          claims=len(brief.all_claims()), cited_ids=sorted({i for c in brief.all_claims() for i in c.citations}),
                          open_gaps=len(brief.open_gaps))
        return brief

    # ---- step 3 ----
    def evaluate_triggers(self, run_id: str, ctx: Context) -> list[TriggerHit]:
        hits = triggers.evaluate(ctx, self.cfg)
        for h in hits:
            self.audit.record("trigger_hit", run_id, account_id=h.account_id, type=h.type.value, key=h.key,
                              evidence=h.evidence)
        self.audit.record("triggers_evaluated", run_id, account_id=ctx.account.id, hits=len(hits))
        return hits

    # ---- step 4 ----
    def generate_drafts(self, run_id: str, ctx: Context, hits: list[TriggerHit]) -> list[Draft]:
        a, out = ctx.account, []
        owner = a.owner
        email_hits = sorted([h for h in hits if h.type in PRIORITY], key=lambda h: PRIORITY.index(h.type))
        if email_hits:
            primary = email_hits[0]
            contact = self._pick_contact(ctx)
            masker = Masker(self.cfg)
            reasons = [h.detail for h in email_hits]
            overdue = [i for i in ctx.items if i.status == "open"
                       and synthesis.datetime_due_passed(i.due, self.cfg.now())]
            owed = [f"Outstanding item on our side: '{i.description}' (due {self.cfg.day(i.due)})." for i in overdue]
            if self.llm:
                subject, body = self.llm.draft_email(ctx, masker, reasons)
                self.audit.record("redaction", run_id, account_id=a.id, stage="pre_model_call", counts=masker.stats())
            else:
                subject, body = self._template_email(ctx, contact, primary, overdue)
            cites = sorted({e for h in email_hits for e in h.evidence} | ({contact.id} if contact else set()) | {a.id})
            cites = [c for c in cites if c in ctx.artifact_ids]
            d = self.store.create(run_id, Draft(
                "", DraftKind.EMAIL_FOLLOWUP, a.id, f"email:{primary.key}", primary.type.value,
                contact.email if contact else "", subject, body, cites, rationale=" ".join(reasons + owed)))
            if d: out.append(d)
            due = self.cfg.day((self.cfg.now() + timedelta(days=2)).isoformat())
            r = self.store.create(run_id, Draft(
                "", DraftKind.TASK_REMINDER, a.id, f"reminder:{primary.key}", primary.type.value, owner,
                f"Follow up with {a.name} by {due}",
                f"If no reply to the follow-up email by {due}, call {contact.name if contact else 'the client'} "
                f"or escalate. Context: {primary.detail}", cites, rationale=primary.detail))
            if r: out.append(r)
        for h in (h for h in hits if h.type is TriggerType.OVERDUE_ACTION_ITEM):
            item = next(i for i in ctx.items if i.id == h.evidence[0])
            d = self.store.create(run_id, Draft(
                "", DraftKind.TASK_REMINDER, a.id, f"reminder:{h.key}", h.type.value, item.owner,
                f"Overdue: {item.description}", f"{h.detail} Suggested: complete it or reset the due date with {a.name}.",
                [item.id], rationale=h.detail))
            if d: out.append(d)
        return out

    @staticmethod
    def _pick_contact(ctx: Context):
        by_email = {c.email: c for c in ctx.account.contacts}
        inbound = sorted((m for t in ctx.threads for m in t.messages if m.direction == "inbound"),
                         key=lambda m: m.sent, reverse=True)
        for m in inbound:
            if m.sender in by_email:
                return by_email[m.sender]
        dm = [c for c in ctx.account.contacts if c.is_decision_maker]
        return (dm or list(ctx.account.contacts) or [None])[0]

    @staticmethod
    def _template_email(ctx: Context, contact, hit: TriggerHit, overdue) -> tuple[str, str]:
        first = contact.name.split()[0] if contact else "there"
        deal = next((d for d in ctx.deals if d.id == hit.deal_id), ctx.deals[0] if ctx.deals else None)
        topic = deal.name if deal else "our recent discussion"
        extra = ""
        if overdue:
            # Internal task text is never pasted into client-facing copy; the reviewer sees it in `rationale`.
            extra = " I'm also conscious that we still owe you a follow-up item from our side, and I'll get that to you shortly."
        body = (f"Hi {first},\n\nI wanted to follow up on {"the " + topic if deal else topic}. Have you had a chance to review the materials "
                f"we shared, and is there anything I can clarify or any questions I can take back to the team?{extra}\n\n"
                f"Happy to jump on a short call at your convenience.\n\nBest regards")
        return f"Following up: {topic}", body

    # ---- full run ----
    def run(self, account_ids: list[str] | None = None, requested_by: str | None = None) -> RunResult:
        """Run the pipeline for the given accounts (all of them when none are named).

        `requested_by` is the signed-in person who asked for the run, when a person did. It is
        written into the run's first audit entry, so every retrieval and draft in the run can be
        traced to them even if the run fails part-way."""
        run_id = f"run-{self.cfg.now():%Y%m%dT%H%M%S}-{uuid.uuid4().hex[:6]}"
        res = RunResult(run_id)
        ids = account_ids or [a.id for a in self.crm.list_accounts()]
        started: dict[str, object] = {"accounts": ids, "llm": bool(self.llm), "as_of": self.cfg.now().isoformat()}
        if requested_by:
            started["user"] = requested_by
        self.audit.record("run_started", run_id, **started)
        for aid in ids:
            tools = ToolRegistry(self.cfg, self.audit, run_id, *self.connectors_tuple())
            ctx = self.gather_context(run_id, aid, tools)
            if not ctx:
                continue
            res.briefs.append(self.synthesize_brief(run_id, ctx))
            hits = self.evaluate_triggers(run_id, ctx)
            res.hits += hits
            res.drafts += self.generate_drafts(run_id, ctx, hits)
        self.audit.record("run_finished", run_id, briefs=len(res.briefs), hits=len(res.hits), drafts=len(res.drafts))
        return res

    def connectors_tuple(self):
        return self.crm, self.docs, self.comms, self.activity, self.market
