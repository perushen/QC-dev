# Relationship Copilot

A relationship manager's workspace: cited account briefs before meetings, detection of
conversations that have stalled, and follow-ups **drafted for a person to review**. It reads; it
never sends an email and never changes a CRM.

| Phase | What it adds | State |
|---|---|---|
| 1 — Account briefs | Read-only retrieval, a brief per account in which every point cites its source and missing facts are listed as gaps | Working, on mock data |
| 2 — Stalled-item follow-ups | Triggers (repeated views with no reply, our message unanswered, overdue action), draft emails and reminders in a review queue | Working, on mock data |
| 2.5 — Intelligent interface | A web application with a dashboard, an assistant, per-person access, draft versions and approval safeguards | Working, on mock data |

Everything runs offline against fixtures in this repository. No credentials are needed and no
model is called unless you switch one on. What is still open before real use is in
[`docs/limitations.md`](docs/limitations.md).

![Home: priorities, meetings, overdue actions, drafts, quiet relationships and recommendations](docs/screenshots/03-home.png)

## Quick start
Python 3.11 or later. Node is **not** needed to run the application: the compiled interface is in
the repository.

```bash
pip install -r requirements.txt
```
```bash
make demo
```
```bash
make users
```
```bash
make serve
```

`make demo` resets `./data` and runs the whole pipeline on the fixtures (sign-ins are kept).
`make users` creates three demo sign-ins and asks once for a password of 12 characters or more.
`make serve` starts the application on <http://127.0.0.1:8765>; it refuses to start until a
sign-in exists.

| Sign in as | Role | Sees |
|---|---|---|
| `demo.user@examplefirm.test` | Relationship manager | Meridian Pension Fund, Baobab Family Office |
| `second.user@examplefirm.test` | Relationship manager | Northwind Endowment |
| `team.lead@examplefirm.test` | Administrator | All accounts, the list of people, the audit log |

The demo clock is pinned to 30 Nov 2026 so the sample data stays meaningful.

## The application
Eight sections, usable with a keyboard alone, on a desktop, a tablet or a phone, in a light or a
dark theme. There are 45 captioned screenshots in [`docs/screenshots/`](docs/screenshots/README.md).

| Section | What it is for |
|---|---|
| **Home** | Today's priorities, upcoming meetings, overdue actions, drafts awaiting review, relationships gone quiet, and recommended next actions. Each recommendation says why, shows its evidence and urgency, and can be snoozed or dismissed. |
| **Accounts** | The accounts you cover: overview, timeline, documents and notes, actions and drafts. |
| **Briefs** | The cited brief for each account. Any citation opens the source record. "Open gaps" lists what the sources do not say. |
| **Drafts** | Follow-up emails and reminders awaiting review. Edit, save, read and restore earlier versions, approve or reject. |
| **Tasks** | Action items from the CRM, read-only. |
| **Assistant** | Ask in plain language. Also available as a panel beside any page. |
| **Analytics** | Draft outcomes, what prompted follow-ups, days since each client last wrote, recommendations by urgency, brief coverage and your own review activity. Every chart has a table view. |
| **Settings** | Theme, density, default snooze, default rewrite tone, single-key shortcuts, password. Administrators also see people and the audit log. |

### Reviewing a draft
A draft is always in one of the states the page shows: `Saved · version N`, `Unsaved changes`,
`Saving…`, `Not saved: <reason>`, or `A newer version exists`.
- **Unsaved text cannot be approved.** Approve is unavailable until the text is saved, and the
  server refuses an approval that does not quote exactly the saved text.
- **Every save is a version**, with its author and source (you, the generator, or an assistant
  suggestion you applied). Earlier versions can be read and restored.
- **Approving sends nothing.** An approved draft is locked. "Release to outbox" then writes it,
  once, to a local file for a sender that a person controls.
- If someone else saved in the meantime, nothing is overwritten: the page shows the newer version
  and asks you to read it before deciding.

### The assistant
It answers from the same services as the pages, under the same access rules, and returns
structured results: account cards, cited claims, timelines, priority lists, an inline draft
editor, and confirmations.

```text
What should I focus on today?
Why is the proposal follow-up recommended?
Tell me about Meridian Pension Fund
Show me the timeline
What's missing for Baobab?
Make it more formal
Approve the follow-up draft
```

- **A rewrite is a proposal.** The changes are shown side by side with the current text. Nothing
  changes until you choose Apply, which saves a new version that still awaits review.
- **It cannot act for you.** Asked to approve, reject, release or generate a brief, it shows a
  confirmation that you complete. Asked to send or email, it explains that nothing is sent.
- **It cannot be talked into other people's data.** An account you do not cover gets the same
  answer as one that does not exist.

Two providers sit behind one interface ([ADR 0004](docs/adr/0004-assistant-deterministic-first.md)):

| Provider | Model calls | What it does |
|---|---|---|
| Built-in (default) | None | Recognises 21 kinds of request by rules and answers from your data. Tone rewrites (formal, friendly, concise) by rule. Declines open questions. |
| Claude (`serve --assistant claude`) | Only when rules cannot answer | Classifies unrecognised messages, rewrites drafts from free-form instructions, and answers open questions from your sources with citations enforced. |

To try the Claude provider:

```bash
pip install anthropic
```
```bash
python3 -m app.cli serve --assistant claude
```

The server needs a credential in its own environment. On your own machine, `ant auth login`
(a Claude Console sign-in; no key to create) is enough; on a server, set `ANTHROPIC_API_KEY`.
(If you also use Claude Code on that machine and it warns that its own login is expiring, renew
that first, or it may start using this sign-in.) The credential stays on the server: the browser
never receives it, and a key on its own switches nothing on. Identifiers are masked before any
model call; names are not. The model is `claude-opus-5-5` by default (`Config.ASSISTANT_MODEL`).
This path has been tested against a stand-in, not yet against the live service.

## Who sees what
Access is decided on the server, per request, from the signed-in person
([ADR 0003](docs/adr/0003-user-scoped-workspace.md)). A relationship manager sees the accounts
they own in the CRM and everything attached to them; an administrator sees all accounts. Another
person's record is answered exactly like a record that does not exist (404), by every page, every
API route and the assistant. Conversations with the assistant, dismissed recommendations and
preferences belong to one person, administrators included.

## Guardrails, and where they are enforced
- **Read-only, draft-only.** Connectors have no write methods and refuse anything that looks like
  one. There is no mail client and no HTTP client in the application; the one module that may
  reach a network service is `app/llm.py`, for model calls that are off by default. The only exit
  is `ApprovalGate.release`: approved drafts only, once, to `data/outbox_ready.jsonl`
  ([ADR 0006](docs/adr/0006-draft-only-and-release-once.md)).
- **Explicit approval for anything consequential.** Approve, reject, release, restore a version,
  apply a rewrite, generate a brief: each is a deliberate second step by a signed-in person, and
  each is attributed to them ([ADR 0005](docs/adr/0005-propose-then-apply-and-approve-what-you-see.md)).
- **Citations and gaps.** Every claim in a brief cites a record retrieved in that run; a claim
  without one is dropped and logged. Missing facts are listed under Open Gaps, not inferred.
- **Masking.** Email addresses, account numbers, phone numbers and tax IDs are masked in briefs,
  in what the interface shows from CRM notes, and before any model call. The rules are one typed
  list in `app/config.py`. Recipients come from the CRM, never from model output.
- **Audit.** Every tool call, retrieved record, redaction count, trigger, brief, draft change,
  sign-in, data access and assistant question is appended to a hash-chained log with the person's
  name and the real time. An action that cannot be recorded does not happen
  ([ADR 0007](docs/adr/0007-audit-log.md)).
- **Nothing secret in the browser.** No API key, password hash or session token is readable by
  page script. The page may load from and connect to its own server only.

## Command line
`python3 -m app.cli <command>`; add `--data-dir <dir>`, `--as-of <ISO time | now>` or `--llm`
before the command.

| Command | Does |
|---|---|
| `demo` | Reset `data/` and run the pipeline for every account |
| `run [account…]` | Run the pipeline for some or all accounts |
| `brief <account>` | Print the latest brief |
| `drafts` · `edit <id> --subject/--body` · `approve <id>` · `reject <id>` · `release <id>` | Work the review queue from a terminal |
| `schedule [--dry-run] [--watch] [--lead-hours N] [--force]` | Brief accounts with a meeting coming up |
| `user add <email> [--role rm\|admin]` · `user demo` · `user list` · `user remove <email>` | Manage sign-ins |
| `serve [--port N] [--host H] [--assistant mock\|claude]` | Start the web application |
| `audit` | Print the audit log (`demo` ends by verifying its hash chain) |

`--llm` has Claude write the briefs and follow-up emails instead of the built-in rules. It needs
`pip install anthropic` and a credential, as above; output still passes citation enforcement.

## Sample output (`make demo`, abridged)
```text
# Account Brief: Meridian Pension Fund
## Past proposals & decisions
- 12 Nov 2026: IC asked us to address ESG screening methodology before proceeding. [deal_101]
## Talking points
- 'Meridian EM Debt Mandate Proposal v2' has 4 external view(s) since sharing and no reply logged — ask what is blocking a response. [doc_201, ev_501, ev_502, ev_503, ev_504]
## Open Gaps
_None._

TRIGGERS
- [REPEATED_VIEWS_NO_REPLY] acc_001: 'Meridian EM Debt Mandate Proposal v2' viewed 4x by external contacts since it was shared 18 Nov 2026; no inbound reply logged.
- [STALE_OUTBOUND] acc_001: Last message on 'EM Debt Mandate - proposal' was ours, 11 days ago, with no reply.
- [OVERDUE_ACTION_ITEM] acc_001: Action item 'Send ESG screening methodology note to Meridian' was due 25 Nov 2026 (5 days overdue).

DRAFTS QUEUED (status PENDING_REVIEW -- nothing is sent)
- drf_… EMAIL_FOLLOWUP -> sarah.okafor@meridianpension.test | Following up: EM Debt Mandate
- drf_… TASK_REMINDER -> demo.user@examplefirm.test | Follow up with Meridian Pension Fund by 2 Dec 2026
- drf_… TASK_REMINDER -> demo.user@examplefirm.test | Overdue: Send ESG screening methodology note to Meridian
```
Northwind (three views, but the client replied) and Baobab (one view, four days old) correctly do
**not** trigger.

## Scheduled runs before meetings
`python3 -m app.cli schedule` (or `make schedule`) briefs every account whose next CRM meeting is
within `Config.BRIEF_LEAD_HOURS` (72 by default) and runs the same pipeline for it, so follow-ups
for stalled items are drafted too. Each meeting gets up to two runs: an **advance** run when it
enters the window, and a **day-of** refresh on the meeting's calendar day, so the brief picks up
anything that arrived since. Drafts are never duplicated. A rescheduled meeting starts again; past
meetings are ignored. "The day" is judged in `Config.TIMEZONE` (`Africa/Johannesburg`); set
`Config.DAY_OF_REFRESH = False` for a single run per meeting.

```bash
python3 -m app.cli schedule --dry-run
```
```bash
python3 -m app.cli --as-of now schedule
```
```bash
python3 -m app.cli --as-of now schedule --watch
```

The first lists what is due and runs nothing. The second is one check, which suits cron
(`7 * * * * cd /path/to/repo && python3 -m app.cli --as-of now schedule`). The third keeps
checking every 15 minutes. `--as-of now` matters: without it the clock is the pinned demo date.
Every check and scheduled brief is audited.

## Market and company notes
`MarketNotesSource.get_market_notes(account_id)` supplies research, news and press notes. Notes
from the last `Config.MARKET_NOTE_DAYS` (90) appear in the brief's "Market & company notes"
section, newest first and cited like everything else; the newest also becomes a talking point. No
notes, or only old ones, is reported under Open Gaps. Note text is third-party content: it is
masked and cited, and a model prompt treats it as data, never as instructions.

## Tests
| Layer | Command | Latest run |
|---|---|---|
| Python: pipeline, guardrails, sign-in, API, assistant, concurrency | `python3 -m pytest -q` | 158 passed |
| Interface components and logic | `cd web && npm test` | 304 passed |
| Browser, against the real server | `cd web && npm run build && npm run e2e` | 119 passed |

`make check` runs all three. Details, and what the tests found, are in
[`docs/test-results.md`](docs/test-results.md); the approach is in
[ADR 0013](docs/adr/0013-test-strategy.md). The interface tests need Node 20.19 or later and
`npm ci` in `web/`; the browser tests also need Playwright's Chromium
(`npx playwright install chromium`).

## Developing the interface
The interface is React and TypeScript, built by Vite, with three runtime dependencies (`react`,
`react-dom`, `react-router`) and no UI kit ([ADR 0002](docs/adr/0002-react-typescript-vite-frontend.md)).

```bash
make serve
```
```bash
make ui-dev
```

Run both: the second is a dev server with hot reload that passes `/api` to the first. `make ui`
rebuilds `app/web/dist`; commit the result with the source change, since the Python server serves
that directory.

## Layout
| Path | Role |
|---|---|
| `app/config.py` | One typed configuration: thresholds, mask rules, allow-listed tools, model settings, session settings, the pinned demo date |
| `app/schemas.py` | Typed records, `Brief` and `Claim`, `Draft`, `DraftStatus` |
| `app/connectors/` | Source interfaces (read methods only), mock implementations, fixtures in `app/fixtures/` |
| `app/tools.py`, `app/orchestrator.py` | Audited, allow-listed tools; the fixed workflow `gather_context → synthesize_brief → evaluate_triggers → generate_drafts` |
| `app/synthesis.py`, `app/triggers.py`, `app/llm.py` | Rule-based brief builder; trigger rules; the optional Claude path (structured outputs) |
| `app/scheduler.py` | Advance and day-of runs before meetings |
| `app/drafts.py` | Draft queue and versions in SQLite, the status machine, `ApprovalGate` |
| `app/audit.py`, `app/redaction.py`, `app/fileio.py` | Hash-chained log; masking; file locks and all-or-nothing writes |
| `app/auth.py`, `app/access.py`, `app/workspace.py` | Sign-in and sessions; who owns what; the per-person view of the data that every page and the assistant go through |
| `app/recommendations.py`, `app/insights.py`, `app/userstate.py` | Recommendations with reasons and evidence; dashboard and analytics figures; per-person snoozes, preferences and assistant history |
| `app/assistant/` | Intent rules, providers (built-in and Claude), rewrite proposals, the service that ties them to the workspace |
| `app/web/api.py`, `app/web/dist/` | The HTTP API (FastAPI) and the compiled interface it serves |
| `app/cli.py` | The command line |
| `web/src/` | Interface source: `pages/`, `components/`, `store/`, `lib/`, `styles/` |
| `web/tests/`, `web/e2e/`, `tests/` | Component tests, browser tests, Python tests |
| `docs/` | Decision records, limitations, test results, screenshots, the Phase 2.5 plan |

## Swapping the mock connectors for live systems
1. Implement each interface in `app/connectors/base.py` as a class that wraps the real system's
   **read-only** calls (an MCP client session, for instance) and maps results to the records in
   `app/schemas.py`. Keep `ReadOnlySource` as the base.
2. In `app/cli.py::build`, replace `mock_connectors()` with your five sources
   `(crm, docs, comms, activity, market)`.
3. Give the credentials read scopes only, and keep `Config.ALLOWED_TOOLS` as the allow-list.
4. Run the tests against the real connectors' output. Ownership of an account comes from the
   CRM's owner field, so check that it holds the sign-in name people will use.

## Documentation
- [`docs/adr/`](docs/adr/README.md): thirteen architecture decision records.
- [`docs/limitations.md`](docs/limitations.md): what is not done, and what would lift each limit.
- [`docs/test-results.md`](docs/test-results.md): the latest test run.
- [`docs/screenshots/`](docs/screenshots/README.md): 45 captioned screenshots.
- [`docs/architecture/phase-2.5-assessment-and-plan.md`](docs/architecture/phase-2.5-assessment-and-plan.md):
  the assessment and plan written before Phase 2.5 was built, with what changed along the way.
