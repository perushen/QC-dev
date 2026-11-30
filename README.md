# Relationship Copilot — Phase 1 (Account Briefs) + Phase 2 (Stalled-Item Follow-Ups)

Mock-first MVP: read-only retrieval → cited account briefs → trigger detection → **draft-only** follow-ups
in a local review queue. Python 3.11+, stdlib only (pytest for tests; `anthropic` optional).

## Setup & run
```bash
pip install -r requirements.txt   # just pytest
make demo                         # reset ./data and run the whole pipeline on mock fixtures
make test                         # 35 tests
python -m app.cli user add you@firm.example   # create a review UI login (prompts for a password)
make serve                        # review UI on http://127.0.0.1:8765 (sign-in required)
```
CLI (`python -m app.cli ...`): `run [acct...]`, `schedule`, `brief <acct>`, `drafts`, `edit <id> --subject/--body`,
`approve <id>`, `reject <id>`, `release <id>` (APPROVED only → local outbox file), `user add|list|remove`, `audit`, `serve`.
`--llm` switches synthesis/drafting to Claude (needs `pip install anthropic` + `ANTHROPIC_API_KEY`).

## Sample output (`make demo`, abridged)
```
# Account Brief: Meridian Pension Fund
## Talking points
- 'Meridian EM Debt Mandate Proposal v2' has 4 external view(s) since sharing and no reply logged… [doc_201, ev_501, …]
## Market & company notes
- 2026-11-24 · Internal research - EM fixed income: EM hard-currency sovereign spreads tighten to an 18-month low — … [mkt_601]
## Open Gaps
_None._
TRIGGERS
- [REPEATED_VIEWS_NO_REPLY] acc_001: 'Meridian EM Debt Mandate Proposal v2' viewed 4x … no inbound reply logged.
- [STALE_OUTBOUND] acc_001: Last message on 'EM Debt Mandate - proposal' was ours, 11 days ago, with no reply.
- [OVERDUE_ACTION_ITEM] acc_001: Action item 'Send ESG screening methodology note…' was due 2026-11-25 (5 days overdue).
DRAFTS QUEUED (status PENDING_REVIEW -- nothing is sent)
- drf_… EMAIL_FOLLOWUP -> sarah.okafor@meridianpension.test | Following up: EM Debt Mandate
- drf_… TASK_REMINDER -> demo.user@examplefirm.test | Follow up with Meridian Pension Fund by 2026-12-02
- drf_… TASK_REMINDER -> demo.user@examplefirm.test | Overdue: Send ESG screening methodology note to Meridian
```
Northwind (3 views but client replied) and Baobab (1 view, 4 days old) correctly do **not** trigger.

## Scheduled runs before meetings
`python -m app.cli schedule` (or `make schedule`) briefs every account whose next CRM meeting is within
`Config.BRIEF_LEAD_HOURS` (default 72) and runs the same pipeline for it, so stalled-item drafts are queued too.
Each meeting gets up to two runs: an **advance** run when it enters the window, and a **day-of** refresh on the
meeting's calendar day so the brief picks up anything that arrived since (the brief file is overwritten; drafts are
never duplicated). Further polls do nothing. A rescheduled meeting starts again; past meetings are ignored.
"The day" is judged in `Config.TIMEZONE` (`Africa/Johannesburg`; on Windows the `tzdata` package in
`requirements.txt` supplies the zone data). Set `Config.DAY_OF_REFRESH = False` for a single run per meeting.

```bash
python -m app.cli schedule --dry-run        # list what is due, run nothing
python -m app.cli schedule                  # one-shot: suits cron / a scheduled task
python -m app.cli --as-of now schedule --watch   # keep polling every SCHEDULER_POLL_SECONDS (15 min)
```
Options: `--lead-hours N`, `--force` (re-brief), and the global `--as-of <ISO datetime|now>`. The clock is pinned to
2026-11-30 for the demo, so pass `--as-of now` for a live schedule. Example cron entry (hourly):
`7 * * * * cd /path/to/repo && python3 -m app.cli --as-of now schedule`. Every check and scheduled brief is audited
(`schedule_checked`, `scheduled_brief`).

## Layout
| File | Role |
|---|---|
| `app/config.py` | Single typed config: thresholds (`PROPOSAL_VIEW_THRESHOLD=3`, `STALE_DAYS_THRESHOLD=5`), mask rules, allow-listed tools, paths, pinned `AS_OF` date for deterministic demos |
| `app/schemas.py` | Typed artifacts, `Brief`/`Claim`, `Draft`, `DraftStatus` |
| `app/connectors/base.py` | `CrmSource`, `DocumentSource`, `CommsSource`, `ActivitySignalSource`, `MarketNotesSource` Protocols (read methods only) |
| `app/connectors/mock.py` + `fixtures/firm.json` | Mock connectors/fixtures (3 accounts, deals, proposals, email/chat, view events, market notes) |
| `app/tools.py` | Explicit tool schemas + audited, allow-listed `ToolRegistry` |
| `app/orchestrator.py` | Fixed workflow `gather_context → synthesize_brief → evaluate_triggers → generate_drafts` |
| `app/synthesis.py`, `app/llm.py` | Deterministic brief builder; optional Claude path (forced tool-use). Both go through citation enforcement |
| `app/triggers.py` | Pure trigger rules |
| `app/scheduler.py` | Pre-meeting scheduling: due-meeting detection, advance + day-of stages, `--watch` loop |
| `app/drafts.py` | SQLite queue, `PENDING_REVIEW → APPROVED/REJECTED` state machine, `ApprovalGate` |
| `app/audit.py`, `app/redaction.py` | Append-only hash-chained JSONL log; PII/identifier masking |
| `app/review_ui.py`, `app/auth.py` | Stdlib review page + JSON API (localhost only) behind a login; users, sessions, lockout |

## Review UI login
The review UI and its whole API require signing in; `serve` refuses to start until a login exists.
- `python -m app.cli user add <username>` (or `--password-stdin`), `user list`, `user remove <username>`. Passwords need
  12+ characters and are stored as salted PBKDF2-HMAC-SHA256 hashes in `data/users.json`; `make demo` keeps them.
- Sessions are an `HttpOnly`, `SameSite=Strict` cookie lasting `SESSION_TTL_MINUTES` (8 h); restarting the server signs
  everyone out. POSTs also need the session's CSRF token.
- Five consecutive failures lock a username for five minutes. Logins, failures, lockouts and sign-outs are audited.
- Approve / edit / reject / release are attributed to the signed-in user. The terminal CLI still uses `Config.ACTOR`.

This is basic local authentication for a tool bound to `127.0.0.1`: there are no roles (every login can approve) and
no TLS. Before sharing it on a network, put it behind HTTPS and the firm's SSO.

## Market & company notes
`MarketNotesSource.get_market_notes(account_id)` supplies external research/news/press notes. Notes from the last
`Config.MARKET_NOTE_DAYS` (90) appear in the brief's **Market & company notes** section, newest first and cited like
everything else; the newest also becomes a talking point. No notes, or only stale ones, is reported under Open Gaps.
A live adapter is responsible for mapping an account to its company/issuer names. Note text is third-party content:
it is masked and cited, and the model prompt treats it as data, never as instructions.

## Guardrails (and where they're enforced)
- **Read-only / draft-only:** connectors expose no write methods and raise `ReadOnlyViolation` for any `send_/update_/create_/…` attribute; no SMTP/HTTP client code exists. The only exit is `ApprovalGate.release`, which re-reads status from the DB, requires `APPROVED`, and appends to a local `outbox_ready.jsonl` for a human-controlled sender.
- **Citations & gaps:** every `Claim` needs ≥1 citation to an artifact retrieved in that run; others are dropped (and logged). Missing data is emitted as **Open Gaps**.
- **Audit:** every tool call, retrieved artifact IDs, redaction counts (never raw values), trigger hits, brief, draft create/edit/transition/release, with actor + hash chain (`audit.verify_chain()`).
- **Masking:** emails, phones, IBAN-like and tax IDs are masked in briefs and before any model call; drafts' recipients are resolved from CRM, not from model output.
- Drafts are idempotent per trigger key (re-running never duplicates, including rejected ones).

## Swapping mock connectors for live MCP servers
1. Implement each Protocol in `app/connectors/base.py` as a class wrapping an MCP client session (call the server's **read-only** tools and map results to the dataclasses in `schemas.py`); keep `ReadOnlySource` as a base.
2. In `app/cli.py::build`, replace `mock_connectors()` with your 5-tuple `(crm, docs, comms, activity, market)`.
3. Grant the MCP credentials read scopes only; keep `Config.ALLOWED_TOOLS` as the allow-list.
4. Run the suite against the real connectors' output (tests (a)–(d) are connector-agnostic apart from fixture-specific IDs).

## Known limits / next steps
Review UI login is local username/password with no roles, TLS or SSO; timestamps (including audit entries for logins and approvals) follow the pinned demo clock unless you pass `--as-of now`; open-question extraction is heuristic in the deterministic path (richer with `--llm`); the day-of refresh needs the scheduler to run at least once that day before the meeting starts; Phase 3 metrics (hours saved, draft-edit rate) are not implemented — `edited` is already stored on each draft to compute edit rate.
