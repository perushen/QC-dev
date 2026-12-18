# 0006 — Draft-only, with one audited exit used at most once

Status: accepted (Phase 1, tightened in Phase 2.5)

## Context
The product's first guardrail is that it never sends an email and never changes a CRM. Follow-ups
and reminders stay in a local queue until a person approves them. Phase 2.5 adds a web interface
and an assistant, which are two new places where a "send" could creep in, and a multi-threaded
server, where a double click could do something twice.

## Decision
1. **There is no code that sends.** The application contains no mail client and no HTTP client.
   The one module allowed to reach a network service is `app/llm.py`, and only for model calls
   that are switched off by default. Connectors are read-only and refuse any attribute that looks
   like a write.
2. **One exit.** `ApprovalGate.release` reads the draft again from the store, requires the status
   `APPROVED`, and appends one line to a local file, `data/outbox_ready.jsonl`. A sender that a
   person controls picks it up from there; that sender is not part of this product.
3. **At most once.** The status check, the "not already released" check and the write are a single
   step under the store's lock, across threads and processes. A second attempt, whether a double
   click or a click racing a terminal command, is refused with 409 `invalid_state` and recorded as
   `release_blocked`.
4. **The audit entry comes first.** `release_to_outbox` is written before the outbox line. If the
   entry cannot be written the release does not happen; if the outbox write then fails,
   `release_failed` is recorded.
5. **The wording never says "send".** The button reads "Release to outbox", its confirmation says
   the text goes to a local outbox for a person-controlled sender and that a draft can be released
   once, and approval says "Nothing has been sent". The only control in the interface whose label
   begins with a sending verb is "Send message" in the assistant, which sends the question to this
   server.
6. **The assistant cannot be talked into it.** Asking it to send, email or forward gets a plain
   explanation; asking it to approve or release gets a confirmation the person must complete
   ([0004](0004-assistant-deterministic-first.md), [0005](0005-propose-then-apply-and-approve-what-you-see.md)).
7. **The browser is held to the same rule.** The content security policy allows the page to load
   from and connect to its own server only, so even injected script could not post data elsewhere.

## How it stays true
| Check | Where |
|---|---|
| No module under `app/` except `llm.py` refers to a network client or mail library | `tests/test_pipeline.py` |
| The routes that change anything are exactly a listed 17, none has a path that suggests sending, and guessable send addresses answer 404 | `tests/test_api.py` |
| Release needs `APPROVED`, happens once, and is audited first, also under concurrent attempts | `tests/test_pipeline.py`, `tests/test_concurrency.py` |
| Interface source and shipped bundle contain no `mailto:`, call the server from one module, and name no other host | `web/tests/guardrails.test.ts` |
| In a real browser: every request is same-origin, outside connections and injected scripts are blocked, no control offers to send, opening a confirmation changes nothing, and the assistant cannot be argued into acting | `web/e2e/guardrails.spec.ts` |

## Consequences
- Delivering an approved message needs a separate sender that reads the outbox. Until one exists,
  "released" means "written to a local file".
- The outbox is a plain local file. Protect the `data/` directory like the mailbox it stands in for.
- A release cannot be undone from the application.

## Where to look
`app/drafts.py` (`ApprovalGate`) · `app/connectors/base.py` · `app/web/api.py` (`release_draft`) ·
`web/src/components/DraftEditor.tsx`
