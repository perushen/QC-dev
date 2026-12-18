# 0005 — Propose, then apply; approve what you see

Status: accepted (Phase 2.5)

## Context
A reviewer must never approve words they have not read, and the assistant must never change a draft
on its own. Before this phase an edit overwrote the draft, there was no history, and nothing
stopped someone approving while their latest edits were still only in the browser.

## Decision
1. **Every saved change is a new numbered version.** `draft_versions` keeps the text, who saved it,
   when, and how: `generated`, `manual`, `assistant:<style>` or `restore:v<N>`. History is never
   rewritten: restoring an old version adds a new one with the old text.
2. **Saving is optimistic.** A save names the version the editor started from. If the draft has
   moved on, the server answers 409 `stale` and overwrites nothing; the editor then shows both
   texts and asks which to keep.
3. **Approval quotes what is on screen.** The approve request carries the version and the exact
   subject and body the reviewer is looking at. The server compares them with what is stored and
   approves in one locked step ([0009](0009-concurrency-model.md)). Any difference is refused with
   409 `stale` and recorded as `approve_blocked_unsaved`. Rejection quotes the version.
4. **The interface explains the same rule before the server has to enforce it.** The editor is
   always in exactly one state, shown next to the buttons:

   | State | Shown as | Approve |
   |---|---|---|
   | saved | "Saved · version N" | offered |
   | unsaved | "Unsaved changes" | blocked: "Save your changes before approving, so that what you approve is what is stored." |
   | saving | "Saving…" | blocked until the save finishes |
   | error | "Not saved: …" with the reason | blocked: save again first |
   | conflict | "A newer version exists", with a choice between the two texts | blocked until one is chosen |

   The state machine is plain TypeScript with no React in it (`web/src/lib/draftState.ts`), so its
   rules are tested directly.
5. **A question that has gone stale is withdrawn.** If the server refuses an approval, rejection or
   release because the draft changed underneath it, the confirmation closes, the current draft is
   loaded, and the reviewer is told that nothing was changed and to read it before deciding. The
   dialog is not left open with "Approve" one click away from text they have not seen.
6. **Assistant edits are proposals.** A requested rewrite is stored on the server for that person
   together with the version it was written against. It is shown as a word-by-word before and
   after, with any warnings, and nothing changes until the person presses Apply. Applying saves a
   new version through the same optimistic check, so a proposal against an older version is
   refused, not merged. Applying never approves.
7. **Decisions asked for in chat still happen in the normal place.** "Approve the Meridian draft"
   returns a confirmation card; confirming opens the same dialog and makes the same request as the
   Drafts page.
8. **Unsaved text is protected.** Leaving the page asks first, both for navigation inside the app
   and for closing or reloading the tab. Text is kept if the session ends while editing
   ([0010](0010-authentication-and-sessions.md)).
9. **Decided drafts are locked.** Only drafts awaiting review can be edited. Approval, rejection
   and release each need an explicit confirmation that says what will and will not happen.

## Consequences
- Two people editing the same draft get a conflict prompt, not a merge. There is no live
  co-editing.
- The approve request repeats the whole text (at most 20,000 characters). That is the price of the
  server being able to prove what was approved.
- Version history grows by one row per save and is never pruned.

## Alternatives considered
- **Autosave.** Removes the "unsaved" state but makes every keystroke a stored version of a client
  message, and blurs what exactly was approved.
- **Checking only the version number on approval.** Catches a concurrent save, but not edits that
  exist only in the reviewer's browser, which is the case the brief names.
- **Letting the assistant save rewrites directly.** Faster, and exactly the kind of unreviewed
  change this product exists to prevent.

## Where to look
`app/drafts.py` · `app/assistant/service.py` (`apply_proposal`, `_h_rewrite_draft`, `_decision`) ·
`web/src/lib/draftState.ts` · `web/src/components/DraftEditor.tsx` · `web/src/store/unsaved.ts` ·
`tests/test_api.py`, `tests/test_concurrency.py` · `web/tests/draftState.test.ts`,
`web/tests/DraftEditor.test.tsx` · `web/e2e/drafts.spec.ts`
