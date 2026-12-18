# 0013 — Test strategy

Status: accepted (Phase 2.5)

## Context
The brief asks for automated API, UI and integration tests and for the application to be verified
in a browser. The product's promises are mostly things that must *not* happen: nothing is sent, no
one sees another person's records, nothing unsaved is approved, no key reaches the browser. A
promise like that is not tested by checking that a button is absent. It is tested by trying to do
the forbidden thing every way available and checking that it was refused, that nothing changed,
and that the attempt was recorded.

## Decision
Three layers, each run by one command, each able to fail the build on its own.

| Layer | Tool | Runs against | What it is for |
|---|---|---|---|
| Python | pytest (6 files) | The services and the HTTP application in-process, on a temporary data directory | The pipeline and its guardrails, sign-in, every route, per-person isolation, the assistant, and races between threads and processes |
| Components | Vitest and Testing Library in jsdom (14 files) | The TypeScript source | Pure logic (draft state, dates, the read cache), each component's behaviour and focus handling, the stores, colour contrast, and scans of the source and the shipped bundle |
| Browser | Playwright in Chromium (11 files) | The real server serving the committed bundle | Whole journeys as a person makes them, the guardrails as a browser enforces them, isolation between real sessions, three screen sizes, session expiry |

The numbers from the latest run are in [`../test-results.md`](../test-results.md).

**The browser tests use the real application.** `web/e2e/server.py` starts the same FastAPI
application as `serve`, in built-in (no model) mode, on a throwaway directory holding the demo
data and three demo logins. Nothing is mocked in the browser except where a test needs a slow
network. The server adds two test-only routes that the shipped application does not have:
`POST /__e2e__/reset` swaps in a fresh instance before every test, and `GET /__e2e__/has-key`
answers true or false, never the value.

**The key canary.** The test server is started with a made-up value where a model API key would
live. The guardrail tests first confirm through `has-key` that the server really holds it, then
search every response body, every script and the page's storage for it. Without the first step
the second would pass on an empty environment and prove nothing. The test was checked once by
leaking the value on purpose and watching it fail.

**Determinism.** The business clock is pinned (`Config.AS_OF`), the browser's locale and time zone
are fixed, the data is reset before every test, and tests run one at a time because they share
one server. There are no retries: a test that passes on the second attempt has failed.

**Every test also checks the console.** A fixture collects console errors, uncaught exceptions and
any 5xx answer during each browser test, and the test fails if the list is not empty.

**Guardrails as behaviour.** For each promise there is a test that attempts the violation:
- *Draft-only:* every route that changes anything is on a listed 17 and none could send; the
  browser blocks connections to other hosts; no control offers to send; the assistant, asked to
  send, explains and does nothing.
- *Isolation:* another person's record and a record that does not exist get the same answer, byte
  for byte, from pages, from the API and from the assistant, including when the question is
  phrased to trick it.
- *Approval:* approving with unsaved changes, with a stale version, or with text that differs
  from what is saved is refused, in the component, in the API and under a race.
- *Audit:* an action whose audit entry cannot be written does not happen.

**A fix comes with a test that fails without it.** When a defect is found, the test is written
first and run against the unfixed code, to see it fail for the right reason.

**Names are sentences.** A test is named for the behaviour it protects ("a draft is released once
however many callers race"), so a failure reads as a broken promise and the list of tests reads
as a specification.

## What is not covered
- The live Claude service. The Claude provider is exercised against a stand-in client that
  returns the documented response shapes, including refusals; no test spends money or needs a
  key.
- Firefox, Safari and real assistive technology.
- Windows (the file-lock branch for it is untested).
- Load, soak and performance.
- Appearance. The screenshots in `docs/screenshots/` document a run; nothing compares pixels.
- A real identity provider, a real CRM, a real sender.

## Consequences
- The browser suite takes about a minute and a half, because it runs serially against one
  server. Running files in parallel would need one server per worker.
- The bundle under test is the built one, so `npm run build` must come before `npm run e2e`.
  `make e2e` and `make check` build first.
- Playwright is pinned to the version whose Chromium is installed on the build machine.
- No retries means a timing-dependent test stops the run. That happened once and found a real
  gap in the application rather than in the test; see [`../test-results.md`](../test-results.md).

## Where to look
`tests/` · `web/tests/` · `web/e2e/` · `web/playwright.config.ts` · `web/vite.config.ts` (Vitest
settings) · `Makefile` (`test`, `ui-test`, `e2e`, `check`)
