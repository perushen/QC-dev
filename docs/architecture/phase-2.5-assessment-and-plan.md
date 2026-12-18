# Phase 2.5 — Intelligent User Interface: architecture assessment and plan

Status: written before implementation. Decisions that changed during the build are recorded in
`docs/adr/`; remaining gaps are in `docs/limitations.md`.

## 1. What exists today (inspected at commit 537b96d)

| Area | Where | Assessment |
|---|---|---|
| Pipeline | `app/orchestrator.py` (`gather_context → synthesize_brief → evaluate_triggers → generate_drafts`) | Sound and deterministic. Reusable as-is. |
| Sources | `app/connectors/` (5 read-only Protocols + mocks), `app/tools.py` (allow-listed, audited registry) | Reusable. Accounts carry an `owner`, but nothing enforces it. |
| Briefs | `app/synthesis.py`, `app/llm.py` | Citation enforcement and masking are in the right place. Briefs are files in `data/briefs/`. |
| Triggers | `app/triggers.py` | Pure functions: ideal input for a dashboard and recommendations. Results are not stored. |
| Drafts | `app/drafts.py` (SQLite, state machine, `ApprovalGate`) | Strong gate. **No version history**; an edit overwrites the draft. |
| Audit | `app/audit.py` | Append-only and hash-chained. **Timestamps follow the pinned demo clock**, which is wrong for real user actions. |
| Auth | `app/auth.py` | Hashed passwords, sessions, lockout, CSRF. **No roles and no per-user data scoping.** |
| UI | `app/review_ui.py` | One HTML string with inline JS on `http.server`. Fine for a prototype; not maintainable for eight sections, a chat surface and an editor with save states. |
| Scheduling | `app/scheduler.py` | Reusable for "upcoming meetings". |
| Tests | 35 pytest tests | Good coverage of the pipeline and guardrails; the HTTP tests are tied to the stdlib server. |

### Gaps against the Phase 2.5 brief
1. **Authorization.** Every signed-in user can read every account, brief and draft. This is the
   largest gap and must be closed on the server, not in the UI.
2. **No read model for a UI.** There is no service that answers "what matters to this user today".
3. **No assistant layer**, and the only model integration (`llm.py`) is brief synthesis.
4. **Drafts cannot show history** or detect that what a reviewer approves differs from what is saved.
5. **Recommendations do not exist** as first-class objects (explanation, evidence, urgency, state).
6. **Frontend architecture** cannot carry the required surface area.

## 2. Technology evaluation

### Backend: keep `http.server`, or adopt FastAPI?
| | stdlib `http.server` (current) | FastAPI |
|---|---|---|
| New dependencies | none | `fastapi`, `uvicorn` (+ `pydantic`, `starlette` transitively); `httpx` for tests |
| Routing ~35 endpoints | hand-written path parsing | declarative |
| Authorization | must remember a check in every branch | one dependency per router: deny by default |
| Input validation | manual | typed request models, uniform 422s |
| Tests | threaded live server | in-process `TestClient` |
| Path to SSO / TLS / streaming | bespoke | standard ASGI middleware and proxies |

**Decision: adopt FastAPI for the web tier only.** The deciding factor is requirement 8: with
roughly 35 endpoints, authorization has to be structural (a dependency that hands each route a
user-scoped workspace) rather than a convention. The pipeline, CLI, scheduler and tests keep running
on the standard library alone; FastAPI is imported only by `serve`.

### Frontend: server-rendered strings, no-build JavaScript, or React + TypeScript?
| | Inline HTML/JS (current) | No-build ES modules | React + TypeScript + Vite |
|---|---|---|---|
| Toolchain | none | none | Node for building (not for running) |
| Suits editor state, chat, dialogs, routing | no | workable, verbose | yes |
| Type safety against the API | none | JSDoc at best | full |
| Component and unit testing | none | awkward | Vitest + Testing Library |
| Hiring / handover | poor | unusual | standard |

**Decision: React 18 + TypeScript + Vite**, with a deliberately small dependency set:
`react`, `react-dom`, `react-router-dom` at runtime; no UI kit, CSS framework, state library or
chart library (hand-written CSS design tokens and SVG/CSS charts). The compiled bundle is committed
to `app/web/dist` so a Python-only machine can run the app without Node; Node is needed only to
change the UI. No API key or model call ever reaches the browser: the frontend talks only to
`/api/*` on the same origin.

## 3. Target architecture

```
Browser (React SPA)  ──same-origin cookie + CSRF──►  FastAPI  app/web/api.py
                                                       │  Depends(current_user) → Workspace(user)
                                                       ▼
              ┌────────────── user-scoped read/write facade: app/workspace.py ──────────────┐
              │ AccessPolicy (app/access.py) filters every account, brief, draft, artifact  │
              └──┬───────────────┬────────────────┬──────────────────┬──────────────────────┘
                 ▼               ▼                ▼                  ▼
        Snapshot cache     Recommendations    DraftStore +      AssistantService
        (orchestrator.     (triggers + gaps   versions +        (rules router → provider)
        gather_context +   + meetings, per-   ApprovalGate        │
        triggers.evaluate) user snooze)                           ▼
                 │                                        AssistantProvider
                 ▼                                        ├─ MockProvider (deterministic)
        existing connectors, tools, audit, redaction      └─ ClaudeProvider (server-side key)
```

Principles:
- **One door for data.** Routes and the assistant never touch connectors or stores directly for
  reads; they receive a `Workspace` already bound to the signed-in user. An account outside the
  user's scope is indistinguishable from one that does not exist (404, never 403).
- **Deterministic first.** Intent routing, retrieval, recommendations, dashboards and summaries are
  rule-based and built from cited data. A model is called only for (a) messages the rules cannot
  route and (b) free-text draft rewrites. Mock mode makes zero model calls.
- **Propose, then apply.** Anything the assistant wants to change is stored as a proposal and shown
  as a before/after; it is applied only by an explicit user action, and only if the draft has not
  changed since. Approval and release remain separate human steps behind the existing gate.
- **Approve what you see.** Approval must quote the draft version and the exact text on screen;
  the server refuses if either differs from what is saved.

## 4. Implementation plan

| # | Workstream | Deliverable |
|---|---|---|
| 1 | Foundations | Roles and display names on users; `AccessPolicy`; account `coverage`; second mock owner; audit log on wall-clock time |
| 2 | Draft versions | `draft_versions` table, optimistic concurrency, restore, approve-what-you-see |
| 3 | Read model | Snapshot cache; `Workspace` (accounts, timeline, briefs, drafts, tasks, artifacts) |
| 4 | Recommendations | Stable keys, explanation, evidence, urgency, per-user dismiss / snooze / restore |
| 5 | Assistant | Rules router, structured blocks, proposals, conversation memory, provider abstraction (mock + Claude) |
| 6 | API | FastAPI app: auth, dashboard, accounts, briefs, drafts, tasks, assistant, analytics, settings |
| 7 | Frontend | App shell + Home, Accounts, Briefs, Drafts, Tasks, Assistant, Analytics, Settings; accessible, responsive |
| 8 | Tests | pytest API/integration, Vitest unit, Playwright end-to-end with screenshots |
| 9 | Docs | README, ADRs, limitations |

Order: 1 → 2 → 3 → 4 → 5 → 6 (backend complete and tested) → 7 → 8 → 9.

## 5. Preserved guarantees (must still hold, each has a test)
- Connectors are read-only; tools are allow-listed.
- Every brief claim cites a retrieved artifact; missing data goes to Open Gaps.
- Identifiers are masked before any model call; no raw identifiers in the audit log.
- Drafts start `PENDING_REVIEW`; only `APPROVED` drafts can be released, and release writes to a
  local outbox only. Nothing sends email or mutates the CRM.
- Every retrieval, redaction, draft change and now every user data access is audited.
- `make demo` and the CLI keep working without FastAPI or Node installed.
