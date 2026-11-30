"""CLI:  python -m app.cli {demo|run|schedule|brief|drafts|approve|reject|edit|release|user|serve|audit}"""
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
from .schemas import Brief, DraftStatus, parse_dt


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
    p.add_argument("--as-of", help="clock override: ISO datetime, or 'now' for the real clock (default: pinned demo date)")
    sub = p.add_subparsers(dest="cmd", required=True)
    sub.add_parser("demo", help="reset data dir and run the full pipeline on mock data")
    r = sub.add_parser("run"); r.add_argument("accounts", nargs="*")
    sc = sub.add_parser("schedule", help="brief accounts whose next meeting is within the lead window")
    sc.add_argument("--lead-hours", type=int, help="override Config.BRIEF_LEAD_HOURS")
    sc.add_argument("--dry-run", action="store_true", help="list what is due without running")
    sc.add_argument("--force", action="store_true", help="re-brief meetings that were already briefed")
    sc.add_argument("--watch", action="store_true", help="keep polling every Config.SCHEDULER_POLL_SECONDS")
    sub.add_parser("drafts")
    for n in ("approve", "reject", "release"):
        sub.add_parser(n).add_argument("draft_id")
    e = sub.add_parser("edit"); e.add_argument("draft_id"); e.add_argument("--subject"); e.add_argument("--body")
    b = sub.add_parser("brief"); b.add_argument("account_id")
    sv = sub.add_parser("serve"); sv.add_argument("--port", type=int, default=8765)
    us = sub.add_parser("user", help="manage review UI logins").add_subparsers(dest="user_cmd", required=True)
    ua = us.add_parser("add"); ua.add_argument("username")
    ua.add_argument("--password-stdin", action="store_true", help="read the password from stdin instead of prompting")
    us.add_parser("list")
    us.add_parser("remove").add_argument("username")
    sub.add_parser("audit")
    a = p.parse_args(argv)

    from pathlib import Path
    cfg = replace(Config(), DATA_DIR=Path(a.data_dir))
    if a.as_of:
        cfg = replace(cfg, AS_OF=None if a.as_of == "now" else parse_dt(a.as_of))
    if getattr(a, "lead_hours", None) is not None:
        cfg = replace(cfg, BRIEF_LEAD_HOURS=a.lead_hours)
    if a.cmd == "demo":  # reset everything except review UI logins
        users = cfg.users_path.read_bytes() if cfg.users_path.exists() else None
        shutil.rmtree(cfg.DATA_DIR, ignore_errors=True)
        if users is not None:
            cfg.DATA_DIR.mkdir(parents=True)
            cfg.users_path.write_bytes(users)
            cfg.users_path.chmod(0o600)
    orch, store, audit, gate = build(cfg, a.llm)
    who = cfg.ACTOR
    try:
        if a.cmd in ("demo", "run"):
            print_run(orch.run(getattr(a, "accounts", None) or None), store)
            if a.cmd == "demo":
                print(f"\nNext: `python -m app.cli drafts`, `approve <id>`, or `python -m app.cli serve`\n"
                      f"Audit log: {cfg.audit_path} (chain valid: {audit.verify_chain()})")
        elif a.cmd == "schedule":
            from .scheduler import ScheduleState, run_due, watch
            state = ScheduleState(cfg)

            def report(due, res) -> None:
                print(f"[{cfg.now():%Y-%m-%d %H:%M}] {len(due)} meeting(s) within {cfg.BRIEF_LEAD_HOURS}h needing a brief")
                for d in due:
                    print(f"- {d.account_id} {d.account_name}: meeting {d.meeting_at} (in {d.hours_until}h, {d.stage} run)"
                          + (f" -> {cfg.briefs_dir / (d.account_id + '.md')}" if res else " [dry run]" if a.dry_run else ""))
                if res:
                    print(f"  run_id={res.run_id}  briefs={len(res.briefs)}  new_drafts={len(res.drafts)} (PENDING_REVIEW)")

            if a.watch:
                if cfg.AS_OF:
                    print("note: the clock is pinned to the demo date; pass `--as-of now` for a live schedule", file=sys.stderr)
                try:
                    watch(orch, cfg, state, audit, on_poll=report)
                except KeyboardInterrupt:
                    pass
            else:
                report(*run_due(orch, cfg, state, audit, force=a.force, dry_run=a.dry_run))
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
        elif a.cmd == "user":
            from .auth import AuthService
            auth = AuthService(cfg, audit)
            if a.user_cmd == "add":
                if a.password_stdin:
                    pw = sys.stdin.readline().rstrip("\n")
                else:
                    import getpass
                    pw = getpass.getpass(f"Password for {a.username} (min {cfg.MIN_PASSWORD_LENGTH} chars): ")
                    if getpass.getpass("Repeat password: ") != pw:
                        raise ValueError("passwords do not match")
                print(f"added {auth.add_user(a.username, pw)}")
            elif a.user_cmd == "list":
                print("\n".join(auth.list_users()) or "(no users)")
            elif a.user_cmd == "remove":
                print("removed" if auth.remove_user(a.username) else "no such user")
        elif a.cmd == "serve":
            from .auth import AuthService
            from .review_ui import serve
            auth = AuthService(cfg, audit)
            if not auth.has_users():
                raise ValueError("no review UI logins exist yet; create one with: python -m app.cli user add <username>")
            serve(cfg, store, gate, auth, a.port)
    except (InvalidTransition, ApprovalRequired, KeyError, ValueError) as ex:
        print(f"error: {ex}", file=sys.stderr)
        return 2
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
