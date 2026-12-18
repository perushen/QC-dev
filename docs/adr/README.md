# Architecture decision records

Each record states one decision that shapes Relationship Copilot: the situation, what was decided,
what it costs, and where the code and its tests are. They were written during Phase 2.5 (the web
application). The plan made before the build is in
[`../architecture/phase-2.5-assessment-and-plan.md`](../architecture/phase-2.5-assessment-and-plan.md),
what is still open is in [`../limitations.md`](../limitations.md), and the latest test run is in
[`../test-results.md`](../test-results.md).

| # | Decision | In one line |
|---|---|---|
| [0001](0001-fastapi-web-tier.md) | FastAPI for the web tier only | Authorization is part of the route table; the pipeline and command line stay on the standard library. |
| [0002](0002-react-typescript-vite-frontend.md) | React, TypeScript and Vite with three runtime dependencies | No UI kit, chart library or state library; exact pins; the compiled bundle is committed. |
| [0003](0003-user-scoped-workspace.md) | One door for data, scoped to the signed-in person | Out of scope looks exactly like nonexistent (404), in the UI and in the assistant. |
| [0004](0004-assistant-deterministic-first.md) | The assistant is a code-driven workflow with a provider seam | Rules answer first; a model is optional, constrained and never able to act. |
| [0005](0005-propose-then-apply-and-approve-what-you-see.md) | Propose, then apply; approve what you see | Draft versions, optimistic saves, and approval that quotes the exact text on screen. |
| [0006](0006-draft-only-and-release-once.md) | Draft-only, with one audited exit used at most once | Nothing sends; release writes one line to a local outbox after the audit entry. |
| [0007](0007-audit-log.md) | Audit on real time, with everything attributed | Hash-chained, shared safely between processes, and an action that cannot be recorded does not happen. |
| [0008](0008-charts-and-colour.md) | Charts and colour | Four chart forms in plain HTML and CSS; a validated three-colour palette per theme. |
| [0009](0009-concurrency-model.md) | Concurrency model | One process, many threads, several programs sharing `data/`: locks and all-or-nothing writes. |
| [0010](0010-authentication-and-sessions.md) | Sign-in, sessions and password changes | Local accounts as a stand-in for SSO, hardened; session expiry that does not lose work. |
| [0011](0011-accessibility-and-responsive-shell.md) | Accessibility and the responsive shell | The browser's own dialog, inert covered content, keyboard access throughout, three layouts. |
| [0012](0012-dates-and-time.md) | Dates and time | One date style, assembled by hand; the business clock and the audit clock are different clocks. |
| [0013](0013-test-strategy.md) | Test strategy | Three layers; browser tests run the real server; guardrails are tested as behaviour. |
