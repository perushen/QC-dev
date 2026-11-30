"""CLI:  python -m app.cli {demo|run|briefs|drafts|approve|reject|edit|release|serve|audit}"""
from __future__ import annotations

import argparse
import json
import shutil
import sys
from dataclasses import replace

from .audit import AuditLog
from .config import Config
from .connectors.mock import mock_connectors
from .drafts import ApprovalGate, ApprovalRequired, DraftStore, InvalidTransition
from .orchestrator import Orchestrator
from .schemas import Brief, DraftStatus


def build(cfg: Config, llm: bool = False):
    audit = AuditLog(cfg.audit_path, cfg.ACTOR, cfg.now)
    store = DraftStore(cfg, audit)
    synth = None
    if llm:
        from .llm import ClaudeSynthesizer
        synth = ClaudeSynthesizer(cfg)
    orch = Orchestrator(cfg, mock_connectors(), store, audit, synth)  # <- swap mock_connectors for MCP ones
    return orch, store, audit, ApprovalGate(cfg, store, audit)


def print_run(res, store) -> None:
    for b in res.briefs:
        print(b.to_markdown())
    print("=" * 70, "\nTRIGGERS")
    for h in res.hits:
        print(f"- [{h.type.value}] {h.account_id}: {h.detail}")
    print("\nDRAFTS QUEUED (status PENDING_REVIEW -- nothing is sent)")
    for d in res.drafts:
        print(f"- {d.id} {d.kind.value} -> {d.to or '(no recipient)'} | {d.subject}")
    print(f"\nrun_id={res.run_id}  briefs={len(res.briefs)}  hits={len(res.hits)}  new_drafts={len(res.drafts)}")


def main(argv: list[str] | None = None) -> int:
    p = argparse.ArgumentParser(prog="app.cli")
    p.add_argument("--data-dir", default="data")
    p.add_argument("--llm", action="store_true", help="use Claude for synthesis (needs ANTHROPIC_API_KEY)")
    sub = p.add_subparsers(dest="cmd", required=True)
    sub.add_parser("demo", help="reset data dir and run the full pipeline on mock data")
    r = sub.add_parser("run"); r.add_argument("accounts", nargs="*")
    sub.add_parser("drafts")
    for n in ("approve", "reject", "release"):
        sub.add_parser(n).add_argument("draft_id")
    e = sub.add_parser("edit"); e.add_argument("draft_id"); e.add_argument("--subject"); e.add_argument("--body")
    b = sub.add_parser("brief"); b.add_argument("account_id")
    sv = sub.add_parser("serve"); sv.add_argument("--port", type=int, default=8765)
    sub.add_parser("audit")
    a = p.parse_args(argv)

    from pathlib import Path
    cfg = replace(Config(), DATA_DIR=Path(a.data_dir))
    if a.cmd == "demo":
        shutil.rmtree(cfg.DATA_DIR, ignore_errors=True)
    orch, store, audit, gate = build(cfg, a.llm)
    who = cfg.ACTOR
    try:
        if a.cmd in ("demo", "run"):
            print_run(orch.run(getattr(a, "accounts", None) or None), store)
            if a.cmd == "demo":
                print(f"\nNext: `python -m app.cli drafts`, `approve <id>`, or `python -m app.cli serve`\n"
                      f"Audit log: {cfg.audit_path} (chain valid: {audit.verify_chain()})")
        elif a.cmd == "drafts":
            for d in store.list():
                print(f"{d.id}  {d.status.value:<15} {d.kind.value:<15} {d.to:<35} {d.subject}")
        elif a.cmd == "brief":
            print(Brief.from_dict(json.loads((cfg.briefs_dir / f"{a.account_id}.json").read_text())).to_markdown())
        elif a.cmd == "approve":
            print(store.approve(a.draft_id, who).status.value)
        elif a.cmd == "reject":
            print(store.reject(a.draft_id, who).status.value)
        elif a.cmd == "edit":
            store.edit(a.draft_id, who, a.subject, a.body); print("edited (still PENDING_REVIEW)")
        elif a.cmd == "release":
            print(f"written to {gate.release(a.draft_id)} (local outbox; a human-controlled sender delivers it)")
        elif a.cmd == "audit":
            for ev in audit.read():
                print(ev["ts"], ev["event"], {k: v for k, v in ev.items() if k not in ("ts", "event", "hash", "prev_hash", "actor")})
        elif a.cmd == "serve":
            from .review_ui import serve
            serve(cfg, store, gate, a.port)
    except (InvalidTransition, ApprovalRequired, KeyError) as ex:
        print(f"error: {ex}", file=sys.stderr)
        return 2
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
