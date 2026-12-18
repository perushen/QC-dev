# Remaining limitations

What Relationship Copilot does not do yet, as of Phase 2.5 (18 Dec 2026). Each item says what it
means in practice and what would lift it. The first group must be dealt with before the tool is
used with real client data; the rest are narrower.

## Before real use

| Limitation | What it means | What lifts it |
|---|---|---|
| **Mock connectors only** | The CRM (accounts, deals, meetings, action items), documents, messages, document-view signals and market notes are fixtures in this repository. No real system has been read. | Implement the five source interfaces in `app/connectors/base.py` against the real systems, with read-only credentials issued by those systems. |
| **Local sign-in stands in for single sign-on** | Accounts live in `data/users.json`. No second factor, no password reset, no self-service; people are added from the command line. | Replace `AuthService.login` with the firm's SSO ([ADR 0010](adr/0010-authentication-and-sessions.md)). |
| **Nothing delivers a released draft** | "Release to outbox" appends a line to `data/outbox_ready.jsonl`. No program reads it. That file is plain text and holds client-facing messages. | A separate, person-controlled sender that reads the outbox; protect `data/` like a mailbox meanwhile. |
| **One server process, plain HTTP** | Sessions and lockout counters are in memory: a restart signs everyone out, and the server cannot run as several workers. By default it listens on this machine only, without TLS. | Move sessions to the database; put the server behind TLS and set `Config.COOKIE_SECURE`. |
| **The live model path has not met the real service** | The Claude provider is tested against a stand-in that returns the documented response shapes. No request has been sent to the real API from this code. | One supervised run with a real key (`serve --assistant claude`), checking a rewrite, a grounded answer and a refusal. It costs a few cents. |
| **No data-handling sign-off for model calls** | With the Claude provider, account material leaves the firm after masking. Masking covers email addresses, account numbers and IBANs, phone numbers and tax IDs. It does **not** cover names. | The firm's approval for what may be sent; extend `DEFAULT_MASK_RULES` in `app/config.py` if names must be masked. |
| **One person can edit, approve and release** | There is no second-person approval and no separate approver role. | An approver role and a rule that the last editor cannot approve. |
| **The audit log is one growing file** | No rotation or archive; the administrator page and chain verification read all of it. The hash chain detects an edited entry, but is not anchored anywhere outside the file, so someone able to rewrite the whole file could rebuild it. | Rotation with the chain carried across files; periodic copy of the latest hash to a system the application cannot write to. |
| **No backup or restore** | Everything is in `data/`: drafts, versions, audit log, users, outbox. | A backup routine for that directory. |

## Assistant

- **The built-in assistant understands fixed phrasings.** It recognises 21 kinds of request by
  rules. Anything else gets a list of what it can do. Open questions ("why did they go quiet?")
  are declined without a model.
- **With the Claude provider, every rewrite is a model call**, including a change of tone. The
  built-in tone rules are used only when the model is unavailable.
- **The default model is `claude-opus-5-5`** (list price USD 4 per million input tokens and 20
  per million output at the time of writing). The model that classifies unrecognised messages can
  be set separately (`ASSISTANT_ROUTER_MODEL`). Models are not chosen automatically by cost.
- **Refusal fallbacks are on by default** and rely on a beta of the API
  (`server-side-fallback-2026-07-01`). `Config.MODEL_REFUSAL_FALLBACKS = False` turns them off.
- **The hourly limit on model calls (60 per person) is kept in memory** and starts again when the
  server restarts.
- **Questions are kept.** What a person types to the assistant is stored, masked, in the audit log
  and in their conversation history (the last 200 messages). There is no export and no retention
  period.
- **An API key alone does not switch anything on.** Model calls need `serve --assistant claude`
  (assistant) or `--llm` (briefs) as well. This is deliberate; it is listed because it surprises.

## Data and freshness

- **Pages can be up to five minutes behind the sources.** The application reads the sources into
  one picture and reuses it for five minutes. Regenerating any brief refreshes it for everyone;
  `POST /api/snapshot/refresh` does the same, but the interface has no button for it.
- **"Sources used" on a brief lists every record read**, not only the ones a sentence cites.
- **Analytics show the present only.** No history is kept, so there are no trends.
- **Tasks are read-only.** They come from the CRM and are changed there.
- **Open questions in a brief are found by simple rules** unless briefs are generated with `--llm`.
- **Ownership is one field.** An account belongs to the person named as its owner in the CRM.
  There are no teams, no delegation and no cover for absence; an administrator sees everything.

## Sign-in

- **The lock is per username, not per network address**, and an entry is kept for every username
  tried. Put rate limiting in front (a reverse proxy) in any shared deployment.
- **A session is not extended by activity.** It lasts 480 minutes; a warning two minutes before
  the end offers to extend it.
- **Session expiry in the browser tests is reached by driving the page's timers.** That the
  server itself refuses an expired session is covered by the Python tests.

## Interface

- **Dates can disagree across time zones.** Sentences the server writes use the business time
  zone (`Africa/Johannesburg`); tables the browser draws use the reader's. In the business time
  zone they always agree ([ADR 0012](adr/0012-dates-and-time.md)).
- **English only**, left-to-right only.
- **Tested in Chromium only.** Firefox and Safari have not been checked. A browser from 2023 or
  later is needed (`<dialog>`, `inert`).
- **No review by an accessibility specialist** and no testing with a screen reader by a person.
  Roles, names, focus and contrast are checked automatically.
- **One script file** of about 448 kB (136 kB compressed), loaded in full on the first visit.
- **The compiled interface is committed** (`app/web/dist`) so the application runs without Node.
  The build is reproducible, but nothing checks automatically that the committed bundle matches
  the source. There is no continuous-integration job in this repository.
- **Using the browser's Back button while typing** in the search box or the assistant leaves
  focus in that field and does not move it to the new page's heading.

## Engineering

- **Not exercised on Windows.** The file-lock branch for it exists and is untested.
- **No load or soak testing.** Writes queue behind one lock per store, which suits a team, not a
  company ([ADR 0009](adr/0009-concurrency-model.md)).
- **A damaged last line in the audit log stops every recorded action** until a person repairs
  the file. This is intended, and it is an operational risk to know about.
- **Dependencies are pinned exactly and updated by hand.** Playwright is pinned to the version
  whose Chromium is installed on the build machine, which is not the newest.
- **Scheduled briefs need something to run the scheduler**: cron, a scheduled task, or
  `schedule --watch` left running. The day-of refresh happens only if it runs that day before
  the meeting.
- **The demo clock is pinned** to 30 Nov 2026 so the sample data stays meaningful. Set
  `Config.AS_OF = None`, or pass `--as-of now`, for real dates.

## Not built

Phase 3 of the original plan (measured time saved, draft-edit rates over time, feedback loops) is
not started. Each draft already records whether it was edited and by whom, and every action is in
the audit log, so the raw material exists.
