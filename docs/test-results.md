# Test results

Latest run: 18 Dec 2026, branch `phase-2.5-intelligent-ui`. Linux, Python 3.13, Node 22,
Chromium driven by Playwright 1.63.0. No model was called: the assistant ran in built-in mode and
the Claude provider was exercised against a stand-in client.

| Layer | Command | Result | Time |
|---|---|---|---|
| Python | `python3 -m pytest -q` | **158 passed** | 17 s |
| Type check and build | `cd web && npm run build` | Clean. Script 448 kB (136 kB compressed), styles 48 kB (10 kB compressed) | under 10 s |
| Components | `cd web && npm test` | **304 passed** in 14 files | 7 s |
| Browser | `cd web && npm run e2e` | **119 passed** in 11 files | 1.6 min |

Nothing is skipped and nothing is retried. `make check` runs all of it. The approach is described
in [ADR 0013](adr/0013-test-strategy.md).

## Repeated and loaded runs
A browser suite that passes once can still depend on timing, so after the last change it was run
again and again.

| Runs | Conditions | Result |
|---|---|---|
| 4 full runs | Machine otherwise idle | 119 passed every time (1.6 min each) |
| 2 full runs | Every processor core kept busy by other work | 119 passed both times (2.6 min each) |
| 15 repeats | The three keyboard and search tests on their own | 45 of 45 |
| 40 repeats | The unsaved-preference test on its own | 40 of 40 |

These six full runs came after the last change to the application or its tests. The eleven or so
full runs before them produced two single failures: one was a defect in the application and one a
defect in a test. Both are described under "What the tests found" below.

## What each file covers

### Python (`tests/`)
| File | Tests | Covers |
|---|---|---|
| `test_pipeline.py` | 19 | Phases 1 and 2. Briefs are multi-source and fully cited; missing data goes to Open Gaps; uncited claims are dropped; identifiers are masked; triggers fire only where expected and thresholds come from configuration; drafts start pending and are never duplicated; the audit log is complete and tampering is detected; release needs approval and cannot be fooled by a forged object; connectors are read-only and tools allow-listed; the source contains no outbound network or mail code; the model path masks its input, uses structured output, and treats a refusal or a cut-off answer as an error. |
| `test_scheduler.py` | 11 | Only meetings inside the lead window are due; runs happen once; a dry run changes nothing; a rescheduled meeting is briefed again; the second run on the day of the meeting; the day follows the configured time zone; every check is audited. |
| `test_auth.py` | 13 | Nothing is readable without signing in; the cookie's flags; failures audited without the typed text; lockout; CSRF and attribution; sign-out and expiry; extending a session; password change rules; the command line's sign-in commands. |
| `test_api.py` | 25 | Each person sees only their own accounts; another person's records look exactly like missing ones; lists and totals never include them; every private route needs a session and every change the CSRF token; the routes that change anything are exactly the listed ones and none sends; administrator routes; versions and concurrent edits; approval refused unless it matches what is saved; restore; release; dashboard, recommendations, snooze and dismiss per person; briefs on request, and every view refreshed afterwards; security headers; no secret material in any answer. |
| `test_assistant.py` | 66 | Everyday phrasings reach the right answer; every way of asking to send gets the same refusal; summaries are built from cited sources; context follows the conversation and the page; a rewrite is a proposal until applied and goes stale if the draft changes; the assistant never approves, releases or sends; it cannot be talked into another person's data; conversations are private even from an administrator; built-in mode is deterministic and calls no model; with the Claude provider, routine requests never reach the model, model output is re-validated, rewrites are masked on the way out and checked on the way back, and refusals, outages and limits degrade safely. |
| `test_concurrency.py` | 24 | Races between threads and between programs: see [ADR 0009](adr/0009-concurrency-model.md). |

### Components (`web/tests/`)
| File | Tests | Covers |
|---|---|---|
| `tokens.test.ts` | 77 | Every text colour on every surface it is used on reaches 4.5:1, borders and focus rings 3:1, in both themes; every custom property is defined and used. |
| `Assistant.test.tsx` | 29 | Each kind of structured answer; proposals (apply, discard, out of date); confirmations; failures that keep the message. |
| `DraftEditor.test.tsx` | 29 | Save states; approval blocked while unsaved; conflicts; version history and restore; release confirmation. |
| `ui.test.tsx` | 25 | Dialog, menu, tabs, confirmation, loading and error states, page heading and focus. |
| `draftState.test.ts` | 24 | The draft editor's state machine, as pure logic. |
| `api.test.ts` | 22 | The one module that talks to the server: its own `/api` only, the CSRF token on every change and never on a read, no credentials of its own, errors put into words, an ended session reported once. |
| `format.test.ts` | 21 | Dates, relative days, numbers and labels. |
| `session.test.tsx` | 17 | Arriving, themes, a session ending, signing in again. |
| `nav.test.ts` | 15 | Where to return after signing in; what the assistant is told about the page being looked at. |
| `query.test.tsx` | 11 | The read cache: one request however many components ask, the last good copy kept through a network blip, refetching after a change, nothing left behind at sign-out. |
| `Recommendation.test.tsx` | 10 | Why, evidence, urgency, snooze and dismiss. |
| `guardrails.test.ts` | 10 | Scans of the source and of the shipped bundle: no API key and no way to send one, one module talks to the server, no other host is named, text from data never becomes markup or code, nothing about the session in browser storage, no send-email action, no source maps. |
| `Login.test.tsx` | 9 | The sign-in form, its errors and lockout message. |
| `unsaved.test.tsx` | 5 | The registry that guards unsaved work when leaving a page. |

### Browser (`web/e2e/`)
| File | Tests | Covers |
|---|---|---|
| `assistant.spec.ts` | 18 | The assistant beside a page and as a page: priorities, summaries with sources, rewrites as proposals, approval handed back to the person, refusal to send, honest answers to what it cannot place, history across pages. |
| `drafts.spec.ts` | 14 | Edit, save, conflict with a newer version, approval blocked while unsaved, approve, reject, restore, release once. |
| `navigation.spec.ts` | 13 | The eight sections, one heading and title each, the skip link, shortcuts, search, the keyboard from the first instant, focus left where the person put it. |
| `pages.spec.ts` | 13 | Accounts, briefs with citations and gaps, tasks, analytics with table views, in both roles. |
| `settings.spec.ts` | 12 | Theme, density, default snooze, shortcuts switch, password change, a preference that could not be saved. |
| `dashboard.spec.ts` | 11 | Home for each role; a recommendation's reason and evidence; snooze, dismiss and bring back. |
| `auth.spec.ts` | 10 | Sign-in, errors, lockout, keyboard use, sign-out, cookie and headers, CSRF. |
| `isolation.spec.ts` | 8 | Two people in two browsers: pages, API and assistant never cross; administrator pages; a clean page for the next person. |
| `responsive.spec.ts` | 8 | Phone, tablet and desktop layouts; the drawer and the assistant hold focus; no sideways scrolling. |
| `guardrails.spec.ts` | 6 | No key, password or session secret reaches the browser; same-origin requests only; outside connections, injected scripts and framing are blocked; nothing can send; confirmations change nothing; the assistant cannot be argued into acting. |
| `session.spec.ts` | 6 | The warning before a session ends, staying signed in, signing in again with unsaved text kept. |

## What the tests found
Defects that a test exposed during Phase 2.5, all fixed, each now covered by a test that fails
without the fix.

**Found by racing threads and programs**
- Decisions that read and then write (one draft per trigger, approve the text that was read,
  release) were separate steps, so simultaneous requests could act on the same state. Each is now
  one step under a lock, and a draft is released at most once.
- Two writers could append to the audit log at the same moment. Appends now share a lock file
  and chain to the true last entry of the file.
- A release wrote to the outbox before its audit entry. The entry now comes first, and a change
  that cannot be recorded is not made.
- Password guesses sent together were counted after being checked. They are counted first.

**Found in the browser**
- The sign-in error was not reliably focused; the Assistant page had no main heading; signing in
  again with a wrong password gave no explanation; "email the client" and similar phrasings were
  not all refused as requests to send; compact density did not tighten tables; the page behind
  the floating assistant could still be reached with Tab.
- A run started from the interface did not name the person in its first audit entry.
- Regenerating a brief left the account page, the dashboard and the assistant on the old picture
  of the sources for up to five minutes.

**Found by running the browser suite repeatedly (18 Dec 2026)**
- *In the application.* About one run in seven failed a keyboard-search test: `/` pressed right
  after the page appeared did nothing. Measurement showed why. Shortcuts were attached, and the
  page heading focused, just after the first paint, leaving 15 to 120 ms in which the page could
  be seen but a key was ignored. Both now happen before the paint. Looking at the same code
  showed a second, more ordinary problem: when a page finished loading while someone was typing
  in the search box, its heading took the caret, and the rest of what they typed reached the page
  as shortcuts. A heading no longer takes focus out of a field. Two browser tests and four
  component tests cover this.
- *In a test.* About one run in eleven failed the test for a preference that cannot be saved.
  The test dropped the save instantly, and the control occasionally snapped back before the test
  had finished checking its own click. The test now holds the save, sees the choice displayed,
  then drops it. The application was behaving correctly.

## Not covered by any test
The live Claude service, Firefox and Safari, real assistive technology, Windows, load, and
appearance. See [ADR 0013](adr/0013-test-strategy.md) and [`limitations.md`](limitations.md).
