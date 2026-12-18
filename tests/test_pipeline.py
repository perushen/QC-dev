import json
from dataclasses import replace
from types import SimpleNamespace

import pytest

from app.config import Config
from app.connectors import base, mock
from app.drafts import ApprovalRequired, InvalidTransition
from app.llm import ClaudeSynthesizer
from app.redaction import Masker
from app.schemas import DraftKind, DraftStatus, TriggerType
from app.synthesis import enforce_citations
from app.schemas import Brief, Claim
from app.tools import ToolNotPermitted, ToolRegistry


# (a) multi-source brief synthesis with citations ---------------------------------------------
def test_brief_is_multi_source_and_fully_cited(env):
    cfg, orch, *_ = env
    res = orch.run(["acc_001"])
    b = res.briefs[0]
    assert b.all_claims()
    assert all(c.citations for c in b.all_claims())
    assert set(i for c in b.all_claims() for i in c.citations) <= set(b.sources)
    cited = {i for c in b.all_claims() for i in c.citations}
    # crm account + deal, document, comms thread/message, activity event all represented
    assert {"acc_001", "deal_101", "doc_201", "thr_301", "ev_501", "mkt_601"} <= cited


def test_missing_data_goes_to_open_gaps_not_inferred(env):
    _, orch, *_ = env
    b = orch.run(["acc_002"]).briefs[0]
    gaps = " ".join(b.open_gaps)
    assert "No upcoming meeting" in gaps and "No decision-maker" in gaps
    assert not any("decision-maker" in c.text.lower() for c in b.all_claims())


def test_uncited_or_unknown_claims_are_dropped():
    b = Brief("a", "A", "t", "r", summary=[Claim("ok", ["x"]), Claim("no cite", []), Claim("bad id", ["zzz"])])
    dropped = enforce_citations(b, {"x"})
    assert [c.text for c in b.summary] == ["ok"] and len(dropped) == 2


def test_pii_masked_in_briefs(env):
    _, orch, *_ = env
    text = orch.run(["acc_001"]).briefs[0].to_markdown()
    assert "meridianpension.test" not in text and "555 0142" not in text


def test_market_notes_are_cited_recent_only_and_gaps_flagged(env):
    cfg, orch, *_ = env
    by_acct = {b.account_id: b for b in orch.run().briefs}
    meridian = by_acct["acc_001"]
    assert [c.citations for c in meridian.market_context] == [["mkt_601"], ["mkt_602"]]  # newest first
    assert any(c.citations == ["mkt_601"] and "worth raising" in c.text for c in meridian.talking_points)
    assert not any("market notes" in g for g in meridian.open_gaps)
    assert "## Market & company notes" in meridian.to_markdown()
    assert by_acct["acc_003"].market_context == []  # only note is older than MARKET_NOTE_DAYS
    assert any("most recent is dated 15 Jun 2026" in g for g in by_acct["acc_003"].open_gaps)
    assert "No external company/market notes found for this account." in by_acct["acc_002"].open_gaps


# (b) stalled-item trigger detection and draft creation ----------------------------------------
def test_triggers_fire_only_where_expected(env):
    _, orch, *_ = env
    res = orch.run()
    got = {(h.account_id, h.type) for h in res.hits}
    assert ("acc_001", TriggerType.REPEATED_VIEWS_NO_REPLY) in got
    assert ("acc_001", TriggerType.STALE_OUTBOUND) in got
    assert ("acc_001", TriggerType.OVERDUE_ACTION_ITEM) in got
    assert not any(a in ("acc_002", "acc_003") for a, _ in got)  # 3 views but replied / only 1 view


def test_thresholds_come_from_config(cfg):
    from app.cli import build
    strict = replace(cfg, PROPOSAL_VIEW_THRESHOLD=1)  # acc_002 deck has 1 external view
    orch, *_ = build(strict)
    types = {(h.account_id, h.type) for h in orch.run(["acc_002"]).hits}
    assert ("acc_002", TriggerType.REPEATED_VIEWS_NO_REPLY) in types


def test_drafts_created_pending_review_and_idempotent(env):
    _, orch, store, *_ = env
    res = orch.run()
    kinds = sorted(d.kind.value for d in res.drafts)
    assert kinds == ["EMAIL_FOLLOWUP", "TASK_REMINDER", "TASK_REMINDER"]
    assert all(d.status is DraftStatus.PENDING_REVIEW for d in store.list())
    email = next(d for d in res.drafts if d.kind is DraftKind.EMAIL_FOLLOWUP)
    assert email.to == "sarah.okafor@meridianpension.test" and email.citations
    assert "viewed" not in email.body.lower()  # don't reveal view tracking to the client
    assert "Send ESG screening" not in email.body  # internal task text stays out of client copy...
    assert "Send ESG screening" in email.rationale  # ...but the reviewer still sees it
    assert orch.run().drafts == []  # second run creates no duplicates
    assert len(store.list()) == 3


# (c) audit-log completeness ---------------------------------------------------------------------
def test_audit_log_complete(env):
    cfg, orch, store, audit, _ = env
    res = orch.run()
    ev = list(audit.read())
    by = lambda n: [e for e in ev if e["event"] == n]
    assert audit.verify_chain()
    assert all(e["actor"] == cfg.ACTOR for e in ev)
    # every tool call has a matching retrieval record; every cited ID was logged as retrieved
    assert len(by("tool_call")) == len(by("artifacts_retrieved")) == 7 * 3
    retrieved = {i for e in by("artifacts_retrieved") for i in e["artifact_ids"]}
    for b in res.briefs:
        assert set(b.sources) <= retrieved
        assert {i for c in b.all_claims() for i in c.citations} <= retrieved
    assert len(by("redaction")) >= 3
    assert len(by("brief_generated")) == 3
    assert {e["draft_id"] for e in by("draft_created")} == {d.id for d in res.drafts}
    store.approve(res.drafts[0].id, "r@x.test")
    assert by("draft_transition") == [] and list(audit.read())[-1]["event"] == "draft_transition"
    raw = cfg.audit_path.read_text()
    assert "GB29NWBK" not in raw and "123-45-6789" not in raw  # no raw identifiers in the log


def test_audit_tamper_detected(env):
    cfg, orch, _, audit, _ = env
    orch.run(["acc_002"])
    lines = cfg.audit_path.read_text().splitlines()
    e = json.loads(lines[1]); e["tool"] = "tampered"; lines[1] = json.dumps(e)
    cfg.audit_path.write_text("\n".join(lines) + "\n")
    assert not audit.verify_chain()


# (d) no external write/send without explicit approval -------------------------------------------
def test_release_blocked_unless_approved(env):
    cfg, orch, store, audit, gate = env
    d = orch.run().drafts[0]
    with pytest.raises(ApprovalRequired):
        gate.release(d.id)
    assert not cfg.outbox_path.exists()
    store.reject(d.id, "r"); 
    with pytest.raises(ApprovalRequired):
        gate.release(d.id)
    d2 = orch.run().drafts  # no new drafts; use another pending one
    other = next(x for x in store.list() if x.status is DraftStatus.PENDING_REVIEW)
    store.approve(other.id, "r")
    gate.release(other.id)
    assert json.loads(cfg.outbox_path.read_text().splitlines()[0])["draft_id"] == other.id
    assert [e["event"] for e in audit.read() if e["event"].startswith("release")] == ["release_blocked", "release_blocked", "release_to_outbox"]


def test_state_machine_is_terminal(env):
    _, orch, store, *_ = env
    d = orch.run().drafts[0]
    store.edit(d.id, "r", body="edited"); assert store.get(d.id).edited
    store.approve(d.id, "r")
    for fn in (lambda: store.reject(d.id, "r"), lambda: store.approve(d.id, "r"), lambda: store.edit(d.id, "r", body="x")):
        with pytest.raises(InvalidTransition):
            fn()


def test_gate_cannot_be_fooled_by_forged_object(env):
    _, orch, store, _, gate = env
    d = orch.run().drafts[0]
    d.status = DraftStatus.APPROVED  # forge in memory
    with pytest.raises(ApprovalRequired):
        gate.release(d.id)  # gate re-reads the store


def test_connectors_are_read_only_and_tools_allowlisted(env):
    cfg, orch, *_ = env
    for c in mock.mock_connectors():
        for verb in ("send_email", "update_deal", "create_task", "delete_thread", "post_message"):
            with pytest.raises(base.ReadOnlyViolation):
                getattr(c, verb)
    names = {n for n in ToolRegistry(cfg, orch.audit, "r", *mock.mock_connectors())._handlers}
    assert all(n.split("_")[0] in ("get", "search") for n in names)
    narrow = replace(cfg, ALLOWED_TOOLS=("get_account",))
    reg = ToolRegistry(narrow, orch.audit, "r", *mock.mock_connectors())
    with pytest.raises(ToolNotPermitted):
        reg.call("get_threads", account_id="acc_001")
    assert any(e["event"] == "tool_denied" for e in orch.audit.read())


def test_source_has_no_outbound_network_or_smtp():
    import pathlib, re
    src = "\n".join(p.read_text() for p in pathlib.Path("app").rglob("*.py") if p.name != "llm.py")
    assert not re.search(r"smtplib|requests\.|urllib\.request|httpx|sendmail", src)


# optional LLM path (stub client) ----------------------------------------------------------------
def _stub_client(seen, reply=None, stop_reason="end_turn"):
    def create(**kw):
        seen.append(kw)
        schema = kw["output_config"]["format"]["schema"]
        if reply is not None:
            out = reply
        elif "summary" in schema.get("properties", {}):
            out = {s: [] for s in Brief.SECTIONS}; out["open_gaps"] = ["x"]
            out["summary"] = [{"text": "grounded", "citations": ["acc_001"]}, {"text": "invented", "citations": ["nope"]}]
        else:
            out = {"subject": "Hello", "body": "Hi [EMAIL_1]"}
        return SimpleNamespace(stop_reason=stop_reason, model=kw["model"], stop_details=None,
                               content=[SimpleNamespace(type="thinking", thinking=""),
                                        SimpleNamespace(type="text", text=json.dumps(out))])
    return SimpleNamespace(beta=SimpleNamespace(messages=SimpleNamespace(create=create)),
                           messages=SimpleNamespace(create=create))


def test_llm_path_masks_input_and_enforces_citations(env):
    cfg, orch, store, audit, _ = env
    seen = []
    orch.llm = ClaudeSynthesizer(cfg, client=_stub_client(seen), audit=audit)
    res = orch.run(["acc_001"])
    sent = json.dumps([kw["messages"] for kw in seen])
    assert "meridianpension.test" not in sent and "GB29NWBK" not in sent and "555 0142" not in sent
    assert [c.text for c in res.briefs[0].summary] == ["grounded"]
    assert any("Dropped" in g for g in res.briefs[0].open_gaps)
    email = next(d for d in res.drafts if d.kind is DraftKind.EMAIL_FOLLOWUP)
    assert "[EMAIL_1]" not in email.body and email.body.endswith(".test")  # placeholders are restored only locally


def test_llm_requests_use_structured_output_and_refusal_fallbacks(env):
    cfg, orch, _, audit, _ = env
    seen = []
    orch.llm = ClaudeSynthesizer(cfg, client=_stub_client(seen), audit=audit)
    orch.run(["acc_001"])
    for kw in seen:
        assert kw["model"] == cfg.MODEL == "claude-opus-5-5" and kw["max_tokens"] == cfg.MAX_TOKENS
        assert kw["betas"] == ["server-side-fallback-2026-07-01"] and kw["fallbacks"] == "default"
        fmt = kw["output_config"]["format"]
        assert fmt["type"] == "json_schema" and fmt["schema"]["additionalProperties"] is False
        assert kw["output_config"]["effort"] == cfg.MODEL_EFFORT
        assert not {"tool_choice", "tools", "thinking", "temperature"} & set(kw)  # all rejected or unneeded on this model
    calls = [e for e in audit.read() if e["event"] == "model_call"]
    assert [c["purpose"] for c in calls] == ["brief", "draft_email"]
    assert all(c["input_sha256"] and "messages" not in c and c["masked"] for c in calls)  # digests, not content


def test_llm_refusal_or_truncation_is_an_error_not_a_brief(env):
    from app.llm import ModelRefused, ModelUnavailable
    cfg, orch, _, audit, _ = env
    for stop, error in (("refusal", ModelRefused), ("max_tokens", ModelUnavailable)):
        orch.llm = ClaudeSynthesizer(cfg, client=_stub_client([], stop_reason=stop), audit=audit)
        with pytest.raises(error):
            orch.run(["acc_001"])
    assert not (cfg.briefs_dir / "acc_001.json").exists()


def test_llm_fallbacks_can_be_switched_off(env):
    cfg, orch, _, audit, _ = env
    seen = []
    off = replace(cfg, MODEL_REFUSAL_FALLBACKS=False)
    ClaudeSynthesizer(off, client=_stub_client(seen)).claude.structured(
        purpose="t", system="s", payload={"note": "call +27 21 555 0142"}, schema={"type": "object"})
    assert "fallbacks" not in seen[0] and "betas" not in seen[0] and "555 0142" not in seen[0]["messages"][0]["content"]
