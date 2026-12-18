# 0001 — FastAPI for the web tier only

Status: accepted (Phase 2.5)

## Context
The Phase 1 and 2 review page was one HTML string served by Python's `http.server`, with paths
parsed by hand. Phase 2.5 needs 36 API routes. Every one of them has to know who is asking, request
bodies need validating, and the tests should not need a live socket. The rest of the product
(pipeline, connectors, guardrails, scheduler, command line) runs on the standard library alone, and
that is worth keeping: `python -m app.cli demo` works on a machine with nothing but Python.

## Decision
1. **FastAPI and uvicorn serve the JSON API and the compiled interface.** Only `app/web/api.py`
   imports them, and only `python -m app.cli serve` imports that module. Nothing else changed its
   dependencies.
2. **Authorization is part of the route table.** Every route except `GET /api/health`,
   `GET /api/session` and `POST /api/login` is registered on a router whose dependency requires a
   valid session and, for anything that is not a read, the session's CSRF token. A route added
   later is private unless someone deliberately makes it public. Handlers are not given a username
   to check; they are given a `Workspace` already limited to that person
   ([0003](0003-user-scoped-workspace.md)).
3. **One error shape.** `{"error": "..."}`, plus `code` for the three refusals the interface must
   tell apart (`stale`, `invalid_state`, `approval_required`, all HTTP 409) and `fields` for
   validation errors (422). An unexpected exception is recorded in the audit log by type only and
   answered with a generic 500.
4. **The interactive documentation pages and the OpenAPI schema are switched off.** They load
   scripts from a public CDN, which the content security policy forbids, and they would publish the
   route list to anyone who can reach the port.
5. **An unknown address under `/api/` answers 404 in JSON, for every method**, so the fallback that
   serves the interface can never answer an API call with a web page.
6. **Handlers are ordinary functions, not `async`.** FastAPI runs them on a thread pool, which
   keeps the SQLite, file and password-hashing code simple. It is also the reason for the locking
   rules in [0009](0009-concurrency-model.md).

## Consequences
- New Python dependencies: `fastapi` and `uvicorn` (which bring `pydantic` and `starlette`), and
  `httpx` for the in-process test client only. `tests/test_pipeline.py` fails if any module under
  `app/` other than `llm.py` refers to a network client or a mail library.
- One server process ([0009](0009-concurrency-model.md), [limitations](../limitations.md)).
- `app/review_ui.py` is gone. What it did (sign in, review, approve, release) is covered by the new
  API and browser tests.

## Alternatives considered
- **Keep `http.server`.** Authorization would have been an `if` in every branch, which is exactly
  the kind of rule that gets forgotten in route number 37.
- **Flask.** Similar weight, without typed request models or dependency injection.
- **Django.** Brings an ORM, migrations and an admin site that this product has no use for.

## Where to look
`app/web/api.py` · `tests/test_api.py` (including the allow-list of the 17 routes that change
anything) · `tests/conftest.py` (the browser stand-in used by the API tests)
