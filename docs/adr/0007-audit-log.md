# 0007 — Audit on real time, with everything attributed

Status: accepted (Phase 1, extended in Phase 2.5)

## Context
The original brief asks for every tool call, retrieved record, redaction step and generated draft
to be written to an append-only log, with user attribution. Two things changed in Phase 2.5. People
now act through a web server rather than one terminal, and the demonstration clock is pinned to
30 November 2026, which until now also stamped real actions with the demonstration date.

## Decision
1. **Two clocks.** Audit entries carry real UTC time. The pinned clock (`Config.AS_OF`) only drives
   business logic: what is overdue, which meetings are close.
2. **What is recorded.** Entries are flat JSON objects with `ts`, `actor`, `run_id`, `event` and
   the event's own fields:

   | Area | Events |
   |---|---|
   | Retrieval | `tool_call`, `tool_denied`, `artifacts_retrieved`, `account_not_found`, `snapshot_built` |
   | Pipeline | `run_started` (with the person, when requested from the interface), `run_requested`, `run_finished`, `triggers_evaluated`, `trigger_hit`, `brief_generated`, `claims_dropped`, `redaction` (counts by rule, never the values) |
   | Schedule | `schedule_checked`, `scheduled_brief` |
   | Drafts | `draft_created`, `draft_skipped_duplicate`, `draft_edited` (version and how), `draft_transition`, `approve_blocked_unsaved`, `release_requested`, `release_to_outbox`, `release_blocked`, `release_failed` |
   | Sign-in | `auth_login_success`, `auth_login_failed`, `auth_login_blocked`, `auth_logout`, `auth_session_expired`, `auth_session_refreshed`, `password_changed`, `password_change_failed`, `password_change_blocked`, `user_added`, `user_removed` |
   | Every request | `api_access` (person, method, path, status; no query string), `api_denied` (no session), `api_error` (exception type only) |
   | Assistant | `assistant_query` (person, intent, accounts, provider, whether a model was called, the masked question, the kinds of block returned), `proposal_created`, `proposal_applied`, `proposal_discarded`, `assistant_history_cleared` |
   | Recommendations | `recommendation_state` (dismissed, snoozed until, restored) |
   | Model calls | `model_call`: purpose, model asked, model that served it, stop reason, person, input and output sizes and SHA-256 digests, masking counts. Never the prompt or the answer. |

3. **Tamper-evident.** Each entry includes the hash of the one before it; `verify_chain()` walks the
   whole file. The class has no update or delete method.
4. **Safe to share.** The web server, a scheduled run and a terminal command can write at the same
   time. Every append takes a lock file shared by all of them and chains to whatever entry is last
   in the file at that moment ([0009](0009-concurrency-model.md)).
5. **No record, no action.** A draft change writes its entry inside the same locked step as the
   change. A release writes its entry before the outbox line. If the end of the log cannot be read,
   recording fails and so does the action: the application stops rather than act unrecorded.
6. **Attribution.** Actions in the web app name the signed-in person. Text typed into the username
   box by someone who is not a known user is logged as `(unknown)`, because people type passwords
   there by mistake.
7. **Reading it.** Administrators see the most recent entries (up to 500) and whether the chain
   verifies. Hashes are not sent to the browser. `python -m app.cli audit` prints the whole log.

## Consequences
- The log is as sensitive as the CRM extract it describes. Identifiers are masked, but names of
  people and companies are not, and masked assistant questions are stored. Protect and retain it
  under the same policy as the source data.
- There is no rotation or archiving. Verification, the administrator's view and the "your review
  activity" figures read the whole file, which is fine for a pilot and will need an index or a
  database at scale ([limitations](../limitations.md)).
- Because every request is recorded, a busy day writes thousands of `api_access` lines.

## Alternatives considered
- **Stamp entries with the business clock.** Deterministic demonstrations, but a log that says an
  approval happened on a date it did not is not an audit log.
- **A database table.** Easier to query, harder to show untampered, and it would put the log in the
  same file as the data it audits.
- **Logging prompts and answers in full.** Useful for debugging and a second copy of client data;
  digests prove what was sent without storing it.

## Where to look
`app/audit.py` · `app/fileio.py` · `app/llm.py` (`_log`) · `app/web/api.py` (`_guard`) ·
`tests/test_pipeline.py`, `tests/test_concurrency.py`, `tests/test_api.py`
