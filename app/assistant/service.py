"""The assistant: reads a message, looks things up through the caller's `Workspace`, and replies
with text plus structured blocks for the UI.

It reads only through the workspace it is handed, so it can never see more than the signed-in user.
It never changes business data: a requested edit becomes a *proposal* the user applies, and an
approval, rejection or release becomes a *confirmation* the user completes through the normal draft
endpoints. Deterministic rules answer first; a model is used only where the provider allows it and
the rules cannot do the job.
"""
from __future__ import annotations

import time
from dataclasses import dataclass, field

from .. import recommendations, synthesis
from ..access import NotFound
from ..audit import AuditLog
from ..config import Config
from ..drafts import InvalidTransition, StaleDraft
from ..llm import ModelRefused, ModelUnavailable
from ..redaction import Masker
from ..schemas import Draft, DraftKind, DraftStatus
from ..triggers import Context
from ..userstate import UserState
from ..workspace import Workspace
from . import explain
from .intents import INTENTS, TONES, Intent, _EDIT_VERBS, best_described, route, unresolved_name
from .providers import AssistantProvider, Unsupported
from .rewrite import apply_tone, lint, word_diff

MAX_ITEMS = 8
MAX_ANSWER_ACCOUNTS = 5
TONE_LABEL = {"formal": "More formal", "friendly": "Friendlier", "concise": "More concise"}
PENDING = DraftStatus.PENDING_REVIEW


@dataclass
class Reply:
    text: str
    blocks: list[dict] = field(default_factory=list)
    suggestions: list[str] = field(default_factory=list)
    accounts: list[str] = field(default_factory=list)
    draft_id: str | None = None


@dataclass
class Turn:
    ws: Workspace
    message: str
    ui: dict
    memory: dict
    model_called: bool = False
    intent: str = "unknown"
    unresolved: str | None = None

    @property
    def user(self) -> str:
        return self.ws.user.username


def notice(text: str, level: str = "info") -> dict:
    return {"type": "notice", "level": level, "text": text}


def _plural(n: int, word: str) -> str:
    return f"{n} {word}{'' if n == 1 else 's'}"


class AssistantService:
    def __init__(self, cfg: Config, state: UserState, audit: AuditLog, provider: AssistantProvider,
                 clock=time.time) -> None:
        self.cfg, self.state, self.audit, self.provider, self._clock = cfg, state, audit, provider, clock
        self._model_calls: dict[str, list[float]] = {}

    # ================================================================== public API
    def handle(self, ws: Workspace, message: str, ui: dict | None = None) -> dict:
        message = message.strip()[: self.cfg.ASSISTANT_MAX_MESSAGE_CHARS]
        if not message:
            raise ValueError("message is empty")
        t = Turn(ws, message, dict(ui or {}), self.state.memory(ws.user.username))
        self.state.add_message(t.user, "user", {"text": message})
        try:
            intent = route(message)
            if intent.name == "unknown" and self.provider.calls_model:
                intent = self._interpret(t, intent)
            t.intent = intent.name
            reply = getattr(self, f"_h_{intent.name}", self._h_unknown)(t, intent)
        except ModelRefused as ex:
            reply = Reply(f"I can't help with that request: {ex}.", [notice(str(ex), "warning")])
        except ModelUnavailable as ex:
            reply = Reply("I couldn't reach the model for that, so I can only offer the built-in answers right now.",
                          [notice(f"Model unavailable: {ex}.", "warning")], self._starter(ws))
        memory = {**t.memory}
        if reply.accounts:
            memory["account_id"] = reply.accounts[0]
        if reply.draft_id:
            memory["draft_id"] = reply.draft_id
        self.state.set_memory(t.user, memory)
        content = {"text": reply.text, "blocks": reply.blocks, "suggestions": reply.suggestions[:4],
                   "meta": {"intent": t.intent, "provider": self.provider.name, "model_called": t.model_called,
                            "accounts": reply.accounts}}
        self.audit.record("assistant_query", None, user=t.user, intent=t.intent, accounts=reply.accounts,
                          provider=self.provider.name, model_called=t.model_called,
                          message=ws.m(message)[:500], blocks=[b["type"] for b in reply.blocks])
        return self.state.add_message(t.user, "assistant", content)

    def history(self, ws: Workspace) -> list[dict]:
        """The caller's own conversation, with proposal states refreshed and anything about an
        account they can no longer see withheld."""
        out = []
        for m in self.state.history(ws.user.username):
            if m["role"] == "assistant":
                if any(a not in ws.account_ids for a in m.get("meta", {}).get("accounts", [])):
                    m = {**m, "text": "This answer referred to an account you no longer have access to.",
                         "blocks": [], "suggestions": []}
                for b in m.get("blocks", []):
                    if b["type"] == "draft_proposal":
                        b["status"] = self._proposal_status(ws, b)
            out.append(m)
        return out

    def clear(self, ws: Workspace) -> None:
        self.state.clear_history(ws.user.username)
        self.audit.record("assistant_history_cleared", None, user=ws.user.username)

    def apply_proposal(self, ws: Workspace, proposal_id: str) -> dict:
        user, p = ws.user.username, self._pending_proposal(ws, proposal_id)
        pl = p["payload"]
        draft = ws.draft(pl["draft_id"])  # authorisation: NotFound if the draft is not (or no longer) visible
        try:
            saved = ws.store.edit(draft.id, user, pl["after"]["subject"], pl["after"]["body"],
                                  base_version=pl["base_version"], source=f"assistant:{pl['style']}")
        except StaleDraft:
            self.state.close_proposal(user, proposal_id, "stale")
            raise StaleDraft("The draft changed after this suggestion was made. Ask for a new rewrite.") from None
        self.state.close_proposal(user, proposal_id, "applied")
        self.audit.record("proposal_applied", None, user=user, proposal_id=proposal_id, draft_id=draft.id,
                          version=saved.version)
        return {"status": "applied", "draft": ws.draft_dict(saved, with_versions=True)}

    def discard_proposal(self, ws: Workspace, proposal_id: str) -> dict:
        self._pending_proposal(ws, proposal_id)
        self.state.close_proposal(ws.user.username, proposal_id, "discarded")
        self.audit.record("proposal_discarded", None, user=ws.user.username, proposal_id=proposal_id)
        return {"status": "discarded"}

    # ================================================================== helpers
    def _pending_proposal(self, ws: Workspace, proposal_id: str) -> dict:
        p = self.state.proposal(ws.user.username, proposal_id)  # scoped to the caller's own proposals
        if p is None:
            raise NotFound("proposal not found")
        if p["status"] != "pending":
            raise InvalidTransition(f"this suggestion was already {p['status']}")
        return p

    def _proposal_status(self, ws: Workspace, block: dict) -> str:
        p = self.state.proposal(ws.user.username, block["proposal_id"])
        if p is None:
            return "discarded"
        if p["status"] != "pending":
            return p["status"]
        try:
            d = ws.draft(block["draft_id"])
        except NotFound:
            return "stale"
        return "pending" if d.version == block["base_version"] and d.status is PENDING else "stale"

    def _count_model_call(self, t: Turn) -> None:
        now, window = self._clock(), self._model_calls.setdefault(t.user, [])
        window[:] = [x for x in window if now - x < 3600]
        if len(window) >= self.cfg.ASSISTANT_MODEL_CALLS_PER_HOUR:
            raise ModelUnavailable("you have reached this hour's limit for model-backed answers")
        window.append(now)
        t.model_called = True

    def _interpret(self, t: Turn, fallback: Intent) -> Intent:
        self._count_model_call(t)
        out = self.provider.interpret(t.message, [c.account.name for c in t.ws.contexts()], t.user) or {}
        name = out.get("intent") if out.get("intent") in INTENTS else "unknown"
        return Intent(name, tone=out.get("tone") if out.get("tone") in TONES else None,
                      instruction=out.get("instruction") or None, draft_id=fallback.draft_id,
                      account_hint=out.get("account") or None, source="model")

    def _account(self, t: Turn, intent: Intent, strict: bool = True) -> Context | None:
        """The account this turn is about: named in the message, else the view the user is on, else
        the last one discussed. Only ever one the user can see."""
        ws = t.ws
        found = ws.find_account(t.message) or (ws.find_account(intent.account_hint) if intent.account_hint else None)
        if found:
            return found
        if strict:
            t.unresolved = unresolved_name(t.message)
            if t.unresolved:
                return None
        candidates = [t.ui.get("account_id"), t.memory.get("account_id")]
        if t.ui.get("draft_id"):
            try:
                candidates.insert(0, ws.draft(str(t.ui["draft_id"])).account_id)
            except NotFound:
                pass
        for aid in candidates:
            if aid in ws.account_ids:
                return ws.ctx(aid)
        return None

    def _no_account(self, t: Turn, what: str, prompt: str) -> Reply:
        names = [c.account.name for c in t.ws.contexts()]
        if t.unresolved:
            text = f"I couldn't find an account matching \"{t.unresolved}\" among the accounts you cover."
        else:
            text = f"Which account would you like {what} for?"
        return Reply(text, [{"type": "account_list", "title": "Accounts you cover",
                             "accounts": [t.ws.account_card(c) for c in t.ws.contexts()]}] if names else [],
                     [prompt.format(n) for n in names[:3]])

    def _draft(self, t: Turn, intent: Intent, statuses: tuple[DraftStatus, ...] | None = None) -> Draft | None:
        ws = t.ws
        ok = (lambda d: statuses is None or d.status in statuses)
        if intent.draft_id:
            try:
                return ws.draft(intent.draft_id)
            except NotFound:
                return None
        want_reminder = "reminder" in t.message.lower()
        acct = ws.find_account(t.message) or (ws.find_account(intent.account_hint) if intent.account_hint else None)
        if acct:
            mine = [d for d in ws.drafts() if d.account_id == acct.account.id and ok(d)]
            preferred = [d for d in mine if (d.kind is DraftKind.TASK_REMINDER) == want_reminder]
            return (preferred or mine or [None])[0]
        for did in (t.ui.get("draft_id"), t.memory.get("draft_id")):
            if did:
                try:
                    d = ws.draft(str(did))
                except NotFound:
                    continue
                if ok(d):
                    return d
        pool = [d for d in ws.drafts() if ok(d)]
        preferred = [d for d in pool if (d.kind is DraftKind.TASK_REMINDER) == want_reminder]
        for group in (preferred, pool):
            if len(group) == 1:
                return group[0]
        return None

    def _draft_choice(self, t: Turn, lead: str) -> Reply:
        pend = t.ws.drafts(status=PENDING)
        if not pend:
            return Reply("There are no drafts waiting for review.", [], ["What should I focus on today?"])
        return Reply(lead, [{"type": "draft_list", "title": "Drafts awaiting review",
                             "drafts": [t.ws.draft_dict(d) for d in pend[:MAX_ITEMS]]}],
                     [f"Show the draft for {t.ws.ctx(d.account_id).account.name}" for d in pend[:2]])

    def _starter(self, ws: Workspace) -> list[str]:
        out = ["What should I focus on today?", "Show drafts waiting for review"]
        first = next(iter(ws.contexts()), None)
        if first:
            out.append(f"Summarise {first.account.name}")
        return out

    def _recs(self, ws: Workspace, account_id: str | None = None, hidden: bool = False) -> list[dict]:
        recs = recommendations.for_user(ws, self.state, include_hidden=hidden)
        return [r for r in recs if account_id is None or r["account_id"] == account_id]

    def _brief_claims(self, ws: Workspace, ctx: Context):
        """Cited statements about an account, from the same builder the brief pipeline uses."""
        b = synthesis.build_deterministic(ctx, self.cfg, Masker(self.cfg), "assistant")
        synthesis.enforce_citations(b, ctx.artifact_ids)
        return b

    @staticmethod
    def _claims(ws: Workspace, title: str, claims, gaps: list[str] | None = None) -> dict:
        return {"type": "claims", "title": title, "gaps": gaps or [],
                "claims": [{"text": c.text, "citations": ws.cites(c.citations)} for c in claims]}

    # ================================================================== handlers: overview
    def _h_help(self, t: Turn, intent: Intent) -> Reply:
        mode = ("Claude is connected, so I can also rewrite drafts from free-form instructions and answer open "
                "questions from your sources." if self.provider.calls_model else
                "I'm running in built-in mode: every answer is computed from your data, with no model calls.")
        return Reply("I can show what needs your attention, summarise an account with its sources, walk through an "
                     "account's timeline, explain why something was recommended, and suggest rewrites of a draft "
                     "for you to accept or discard. I never send anything and never approve on your behalf. " + mode,
                     [], self._starter(t.ws) + ["Why is the top item urgent?"])

    def _h_priorities(self, t: Turn, intent: Intent) -> Reply:
        recs = [r for r in self._recs(t.ws) if r["urgency"] != "low"][:MAX_ITEMS]
        if not recs:
            return Reply("Nothing needs your attention right now.", [], ["What meetings are coming up?", "List my accounts"])
        top = recs[0]
        text = (f"{_plural(len(recs), 'item')} need{'s' if len(recs) == 1 else ''} your attention. The most urgent is "
                f"\"{top['title']}\": {top['urgency_reason'][0].lower() + top['urgency_reason'][1:]}.")
        return Reply(text, [{"type": "priority_list", "title": "Today's priorities", "items": recs}],
                     ["Why is the top item urgent?", "Show drafts waiting for review", "What meetings are coming up?"],
                     accounts=[top["account_id"]])

    def _h_meetings(self, t: Turn, intent: Intent) -> Reply:
        meetings = t.ws.meetings()
        if not meetings:
            return Reply("You have no upcoming meetings recorded in the CRM.", [], ["What should I focus on today?"])
        m = meetings[0]
        text = (f"You have {_plural(len(meetings), 'upcoming meeting')}. Next is {m['account_name']} on "
                f"{t.ws.cfg.day(m['at'])}" + ("; a brief is ready." if m["has_brief"] else "; no brief has been generated yet."))
        return Reply(text, [{"type": "meeting_list", "meetings": meetings}],
                     [f"Open the brief for {m['account_name']}", f"Summarise {m['account_name']}"],
                     accounts=[m["account_id"]])

    def _h_overdue(self, t: Turn, intent: Intent) -> Reply:
        items = [i for i in t.ws.action_items() if i["overdue"]]
        if not items:
            return Reply("Nothing is overdue.", [], ["Show my open tasks", "What should I focus on today?"])
        worst = max(items, key=lambda i: i["days_overdue"])
        return Reply(f"{_plural(len(items), 'action')} {'is' if len(items) == 1 else 'are'} overdue. The oldest is for "
                     f"{worst['account_name']}, {_plural(worst['days_overdue'], 'day')} late.",
                     [{"type": "task_list", "title": "Overdue actions", "items": items[:MAX_ITEMS]}],
                     [f"Why is the {worst['account_name']} action urgent?", f"Summarise {worst['account_name']}"],
                     accounts=[worst["account_id"]])

    def _h_tasks(self, t: Turn, intent: Intent) -> Reply:
        items = [i for i in t.ws.action_items() if i["status"] == "open"]
        if not items:
            return Reply("You have no open action items.", [], ["What should I focus on today?"])
        overdue = sum(1 for i in items if i["overdue"])
        return Reply(f"You have {_plural(len(items), 'open action item')}" + (f", {overdue} of them overdue." if overdue else "."),
                     [{"type": "task_list", "title": "Open action items", "items": items[:MAX_ITEMS]}],
                     ["Show drafts waiting for review", "What should I focus on today?"])

    def _h_drafts(self, t: Turn, intent: Intent) -> Reply:
        acct = t.ws.find_account(t.message)
        pend = [d for d in t.ws.drafts(status=PENDING) if acct is None or d.account_id == acct.account.id]
        if not pend:
            return Reply("There are no drafts waiting for review" + (f" for {acct.account.name}." if acct else "."),
                         [], ["What should I focus on today?"])
        return Reply(f"{_plural(len(pend), 'draft')} {'is' if len(pend) == 1 else 'are'} waiting for your review. "
                     "Nothing is sent until you approve it.",
                     [{"type": "draft_list", "title": "Drafts awaiting review",
                       "drafts": [t.ws.draft_dict(d) for d in pend[:MAX_ITEMS]]}],
                     ["Show the follow-up draft", "Make it more formal"],
                     accounts=[acct.account.id] if acct else [], draft_id=pend[0].id if len(pend) == 1 else None)

    def _h_stale(self, t: Turn, intent: Intent) -> Reply:
        stale = t.ws.stale_relationships()
        if not stale:
            return Reply(f"You have heard from every account within the last {self.cfg.RELATIONSHIP_STALE_DAYS} days.",
                         [], ["What should I focus on today?"])
        s = stale[0]
        days = f"{s['days_since_inbound']} days ago" if s["days_since_inbound"] is not None else "never, as far as the sources show"
        return Reply(f"{_plural(len(stale), 'relationship')} {'has' if len(stale) == 1 else 'have'} gone quiet "
                     f"({self.cfg.RELATIONSHIP_STALE_DAYS}+ days without hearing from the client). "
                     f"You last heard from {s['account_name']} {days}.",
                     [{"type": "relationship_list", "items": stale[:MAX_ITEMS]}],
                     [f"Show the timeline for {s['account_name']}", f"Summarise {s['account_name']}"],
                     accounts=[s["account_id"]])

    def _h_accounts(self, t: Turn, intent: Intent) -> Reply:
        ctxs = t.ws.contexts()
        if not ctxs:
            return Reply("No accounts are assigned to you yet.")
        return Reply(f"You cover {_plural(len(ctxs), 'account')}.",
                     [{"type": "account_list", "title": "Your accounts", "accounts": [t.ws.account_card(c) for c in ctxs]}],
                     [f"Summarise {c.account.name}" for c in ctxs[:3]])

    # ================================================================== handlers: one account
    def _h_summarize_account(self, t: Turn, intent: Intent) -> Reply:
        ws, ctx = t.ws, self._account(t, intent)
        if ctx is None:
            if t.unresolved and self.provider.calls_model:
                return self._h_question(t, intent)
            return self._no_account(t, "a summary", "Summarise {}")
        a, card, b = ctx.account, ws.account_card(ctx), self._brief_claims(ws, ctx)
        parts = [f"{a.name} is a {a.type}."]
        if ctx.deals:
            d = ctx.deals[0]
            amount = f" (${d.amount_usd / 1e6:.0f}M)" if d.amount_usd else ""
            parts.append(f"{_plural(len(ctx.deals), 'deal')} in progress: {d.name} at {d.stage}{amount}.")
        parts.append(f"Your next meeting is on {ws.cfg.day(a.next_meeting)}." if a.next_meeting else "No meeting is scheduled.")
        if card["days_since_inbound"] is not None:
            parts.append(f"You last heard from them {_plural(card['days_since_inbound'], 'day')} ago.")
        issues = []
        if card["overdue_actions"]:
            issues.append(f"{_plural(card['overdue_actions'], 'action')} overdue")
        if card["pending_drafts"]:
            issues.append(f"{_plural(card['pending_drafts'], 'draft')} waiting for your review")
        if issues:
            parts.append("Open on your side: " + " and ".join(issues) + ".")
        blocks = [{"type": "account_card", "account": card},
                  self._claims(ws, "Key facts", b.summary + b.past_decisions[:2]),
                  self._claims(ws, "Open questions", b.open_questions[:4], b.open_gaps)]
        recs = [r for r in self._recs(ws, a.id) if r["urgency"] != "low"]
        if recs:
            blocks.append({"type": "priority_list", "title": f"Recommended for {a.name}", "items": recs[:3]})
        sugg = [f"Show the timeline for {a.name}", f"Why is {a.name} flagged?" if recs else f"What's missing for {a.name}?"]
        if card["pending_drafts"]:
            sugg.append(f"Show the draft for {a.name}")
        return Reply(" ".join(parts), blocks, sugg, accounts=[a.id])

    def _h_timeline(self, t: Turn, intent: Intent) -> Reply:
        ctx = self._account(t, intent)
        if ctx is None:
            return self._no_account(t, "the timeline", "Show the timeline for {}")
        events = t.ws.timeline(ctx.account.id)
        past = [e for e in events if not e["future"]]
        latest = f" Most recent: {past[0]['title']} on {t.ws.cfg.day(past[0]['at'])}." if past else ""
        return Reply(f"Here is the timeline for {ctx.account.name}: {_plural(len(events), 'dated event')} from the connected sources.{latest}",
                     [{"type": "timeline", "account_id": ctx.account.id, "account_name": ctx.account.name,
                       "events": events[:12], "total": len(events)}],
                     [f"Summarise {ctx.account.name}", f"What's missing for {ctx.account.name}?"], accounts=[ctx.account.id])

    def _h_gaps(self, t: Turn, intent: Intent) -> Reply:
        ctx = self._account(t, intent)
        if ctx is None:
            return self._no_account(t, "the open gaps", "What's missing for {}?")
        gaps = self._brief_claims(t.ws, ctx).open_gaps
        text = (f"{_plural(len(gaps), 'gap')} in what the sources tell us about {ctx.account.name}. These are listed "
                "rather than guessed." if gaps else f"I found no gaps in the sources for {ctx.account.name}.")
        return Reply(text, [{"type": "gaps", "account_name": ctx.account.name, "items": gaps}] if gaps else [],
                     [f"Summarise {ctx.account.name}", f"Show the timeline for {ctx.account.name}"], accounts=[ctx.account.id])

    def _h_brief(self, t: Turn, intent: Intent) -> Reply:
        ws, ctx = t.ws, self._account(t, intent)
        if ctx is None:
            return self._no_account(t, "the brief", "Open the brief for {}")
        a, saved = ctx.account, ws.brief(ctx.account.id)
        regenerate = any(w in t.message.lower() for w in ("generate", "create", "build", "refresh", "regenerate"))
        confirm = {"type": "confirmation", "action": "generate_brief", "account_id": a.id,
                   "title": f"{'Regenerate' if saved else 'Generate'} the brief for {a.name}?",
                   "detail": "This re-reads the connected sources and writes a cited brief. It may also queue "
                             "follow-up drafts for your review. Nothing is sent.",
                   "confirm_label": "Generate brief"}
        if saved is None or regenerate:
            lead = (f"No brief has been generated for {a.name} yet." if saved is None else
                    f"The current brief for {a.name} was generated on {ws.cfg.day(saved.generated_at)}.")
            return Reply(lead + " I can't start that for you, but you can confirm it here.", [confirm],
                         [f"Summarise {a.name}"], accounts=[a.id])
        blocks = [self._claims(ws, "Talking points", saved.talking_points[:5], saved.open_gaps),
                  {"type": "actions", "items": [{"kind": "open_brief", "label": "Open the full brief", "target": a.id}]}]
        return Reply(f"The brief for {a.name} was generated on {ws.cfg.day(saved.generated_at)} with "
                     f"{_plural(len(saved.all_claims()), 'sourced point')}. Here are the talking points.",
                     blocks, [f"Show the timeline for {a.name}", f"Regenerate the brief for {a.name}"], accounts=[a.id])

    def _h_investigate(self, t: Turn, intent: Intent) -> Reply:
        ws = t.ws
        recs = self._recs(ws, hidden=True)
        chosen = next((r for r in recs if r["key"] == t.ui.get("rec_key")), None)
        if chosen is None:
            ctx = self._account(t, intent)
            pool = [r for r in recs if ctx is None or r["account_id"] == ctx.account.id]
            pool = [r for r in pool if r["state"] == "active"] or pool
            # The question may describe a recommendation rather than name an account
            # ("why is the proposal follow-up recommended?"). Only the user's own are searched.
            described = best_described(t.message, {r["key"]: f"{r['title']} {r['urgency_reason']}" for r in pool},
                                       ignore=[c.account.name for c in ws.contexts()])
            chosen = next((r for r in pool if r["key"] == described), None)
        if chosen is None:
            if ctx is None and t.unresolved:
                return self._no_account(t, "an explanation", "Why is {} flagged?")
            if not pool:
                where = f" for {ctx.account.name}" if ctx else ""
                return Reply(f"Nothing is currently recommended{where}, so there is nothing to explain.",
                             [], ["What should I focus on today?"], accounts=[ctx.account.id] if ctx else [])
            chosen = pool[0]
        steps = explain.reasoning(ws, chosen)
        return Reply(f"Here is why \"{chosen['title']}\" is recommended. Each step links to the record it comes from.",
                     [{"type": "recommendation", "rec": chosen, "reasoning": steps}],
                     [f"Show the timeline for {chosen['account_name']}", f"Summarise {chosen['account_name']}"],
                     accounts=[chosen["account_id"]])

    # ================================================================== handlers: drafts
    def _h_show_draft(self, t: Turn, intent: Intent) -> Reply:
        d = self._draft(t, intent)
        if d is None:
            return self._draft_choice(t, "Which draft would you like to open?")
        name = t.ws.ctx(d.account_id).account.name
        state = {"PENDING_REVIEW": "waiting for your review", "APPROVED": "approved", "REJECTED": "rejected"}[d.status.value]
        sugg = ["Make it more formal", "Make it friendlier", "Make it more concise"] if d.status is PENDING else []
        return Reply(f"Here is the {'reminder' if d.kind is DraftKind.TASK_REMINDER else 'follow-up'} for {name} "
                     f"(version {d.version}, {state}). You can edit and save it here.",
                     [{"type": "draft_editor", "draft_id": d.id, "draft": t.ws.draft_dict(d)}], sugg,
                     accounts=[d.account_id], draft_id=d.id)

    def _h_rewrite_draft(self, t: Turn, intent: Intent) -> Reply:
        ws, d = t.ws, self._draft(t, intent, (PENDING,))
        if d is None:
            return self._draft_choice(t, "Which draft should I rewrite?")
        name = ws.ctx(d.account_id).account.name
        if d.status is not PENDING:
            return Reply(f"That draft is already {d.status.value.lower()}, so it can no longer be changed.",
                         [notice("Only drafts awaiting review can be edited.", "warning")], accounts=[d.account_id], draft_id=d.id)
        tone, instruction = intent.tone, intent.instruction
        if not self.provider.calls_model and tone is None and not _EDIT_VERBS.search(t.message):
            tone, instruction = self.state.prefs(t.user)["default_tone"], None  # "rewrite it" -> the user's default tone
        style, extra = tone or "custom", []
        try:
            if self.provider.calls_model:
                self._count_model_call(t)
            subject, body = self.provider.rewrite(
                d.subject, d.body, tone, instruction,
                {"account_name": name, "kind": d.kind.value, "recipient_is_client": d.kind is DraftKind.EMAIL_FOLLOWUP}, t.user)
            if tone and instruction and not self.provider.calls_model:
                extra.append(notice("I changed the tone only. Specific wording changes need the Claude provider; "
                                    "you can also edit the text yourself.", "info"))
        except Unsupported as ex:
            return Reply(str(ex), [], ["Make it more formal", "Make it friendlier", "Make it more concise"],
                         accounts=[d.account_id], draft_id=d.id)
        except ModelUnavailable as ex:
            if not tone:
                raise
            subject, body = apply_tone(d.subject, d.body, tone)
            extra.append(notice(f"The model was unavailable ({ex}), so this suggestion uses the built-in tone rules.", "warning"))
        if (subject, body) == (d.subject, d.body):
            return Reply(f"I have no changes to suggest: the draft for {name} already reads that way.", extra,
                         ["Make it more concise", "Show the draft"], accounts=[d.account_id], draft_id=d.id)
        warnings = lint(self.cfg, f"{d.subject}\n{d.body}", f"{subject}\n{body}")
        payload = {"draft_id": d.id, "base_version": d.version, "style": style,
                   "before": {"subject": d.subject, "body": d.body}, "after": {"subject": subject, "body": body}}
        pid = self.state.add_proposal(t.user, "draft_rewrite", payload)
        self.audit.record("proposal_created", None, user=t.user, proposal_id=pid, draft_id=d.id,
                          base_version=d.version, style=style, provider=self.provider.name, warnings=len(warnings))
        block = {"type": "draft_proposal", "proposal_id": pid, "draft_id": d.id, "account_name": name, "to": d.to,
                 "label": TONE_LABEL.get(style, "Suggested rewrite"), "base_version": d.version,
                 "before": payload["before"], "after": payload["after"], "diff": word_diff(d.body, body),
                 "subject_changed": subject != d.subject, "warnings": warnings, "status": "pending",
                 "provider": self.provider.name}
        return Reply(f"Here is a {TONE_LABEL.get(style, 'revised').lower()} version of the draft for {name}. Nothing has "
                     "changed yet: review the differences, then apply or discard it. Applying saves a new version; "
                     "approval stays a separate step.",
                     [block, *extra], ["Make it more concise", "Make it friendlier", "Show the draft"],
                     accounts=[d.account_id], draft_id=d.id)

    def _decision(self, t: Turn, intent: Intent, action: str) -> Reply:
        wanted = (DraftStatus.APPROVED,) if action == "release_draft" else (PENDING,)
        d = self._draft(t, intent, wanted)
        if d is None:
            if action == "release_draft":
                return Reply("No approved draft is waiting to be released. A draft has to be approved first.",
                             [], ["Show drafts waiting for review"])
            return self._draft_choice(t, "Which draft do you mean?")
        name = t.ws.ctx(d.account_id).account.name
        if d.status not in wanted:
            need = "approved first" if action == "release_draft" else "awaiting review"
            return Reply(f"That draft is {d.status.value.lower().replace('_', ' ')}; it has to be {need}.",
                         [notice("No change was made.", "info")], accounts=[d.account_id], draft_id=d.id)
        spec = {
            "approve_draft": ("Approve this draft?", "Approve",
                              "Approving records your decision against the exact text shown. It does not send anything; "
                              "an approved draft can then be released to the local outbox."),
            "reject_draft": ("Reject this draft?", "Reject", "Rejecting closes the draft. It cannot be reopened."),
            "release_draft": ("Release this draft to the outbox?", "Release to outbox",
                              "Releasing writes the approved text to the local outbox for a person-controlled sender. "
                              "This tool does not send email."),
        }[action]
        verb = {"approve_draft": "approve", "reject_draft": "reject", "release_draft": "release"}[action]
        return Reply(f"I can't {verb} a draft for you: that decision is always yours. Check the text for {name} below "
                     "and confirm if you're happy.",
                     [{"type": "confirmation", "action": action, "draft_id": d.id, "title": spec[0],
                       "confirm_label": spec[1], "detail": spec[2]}],
                     ["Show the draft", "Make it more formal"] if action == "approve_draft" else [],
                     accounts=[d.account_id], draft_id=d.id)

    def _h_approve_draft(self, t: Turn, intent: Intent) -> Reply:
        return self._decision(t, intent, "approve_draft")

    def _h_reject_draft(self, t: Turn, intent: Intent) -> Reply:
        return self._decision(t, intent, "reject_draft")

    def _h_release_draft(self, t: Turn, intent: Intent) -> Reply:
        return self._decision(t, intent, "release_draft")

    def _h_send(self, t: Turn, intent: Intent) -> Reply:
        return Reply("I can't send anything, and neither can this tool: it only prepares drafts. Once you approve a "
                     "draft you can release it to the local outbox, where a person-controlled sender picks it up.",
                     [notice("Draft-only: no email is ever sent from Relationship Copilot.", "info")],
                     ["Show drafts waiting for review"])

    # ================================================================== handlers: open questions
    def _h_question(self, t: Turn, intent: Intent) -> Reply:
        ws = t.ws
        if not self.provider.calls_model:
            return self._h_unknown(t, intent)
        ctx = self._account(t, intent, strict=False)
        contexts = [ctx] if ctx else ws.contexts()[:MAX_ANSWER_ACCOUNTS]
        if not contexts:
            return Reply("No accounts are assigned to you, so I have no sources to answer from.")
        self._count_model_call(t)
        try:
            out = self.provider.answer(t.message, contexts, t.user)
        except Unsupported:
            return self._h_unknown(t, intent)
        allowed = set().union(*(c.artifact_ids for c in contexts))
        points = [p for p in out.get("answer", []) if p.get("citations") and all(c in allowed for c in p["citations"])]
        dropped = len(out.get("answer", [])) - len(points)
        gaps = [ws.m(str(g)) for g in out.get("gaps", [])]
        blocks = [{"type": "claims", "title": "From your sources", "gaps": gaps,
                   "claims": [{"text": ws.m(p["text"]), "citations": ws.cites(p["citations"])} for p in points]}
                  ] if points or gaps else []
        if dropped:
            self.audit.record("claims_dropped", None, user=t.user, count=dropped, stage="assistant_answer")
            blocks.append(notice(f"{_plural(dropped, 'point')} left out because {'it' if dropped == 1 else 'they'} "
                                 "could not be tied to a source.", "warning"))
        text = ("Here is what your sources say." if points else
                "I couldn't find that in the connected sources, so I won't guess.")
        return Reply(text, blocks, self._starter(ws)[:2], accounts=[c.account.id for c in contexts] if ctx else [])

    def _h_unknown(self, t: Turn, intent: Intent) -> Reply:
        ctx = t.ws.find_account(t.message)
        if ctx is not None:  # just an account name: summarise it
            return self._h_summarize_account(t, intent)
        return Reply("I'm not sure how to help with that. I can show your priorities, summarise an account, walk "
                     "through its timeline, explain a recommendation or suggest a rewrite of a draft.",
                     [], self._starter(t.ws))
