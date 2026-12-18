# 0003 — One door for data, scoped to the signed-in person

Status: accepted (Phase 2.5)

## Context
Before Phase 2.5 anyone who could sign in could read every account, brief and draft. The brief for
this phase requires user-specific access enforced on the server, and it names the assistant
explicitly: a person must not be able to reach someone else's information by asking for it.

## Decision
1. **Two roles, one rule, one place.** A relationship manager (`rm`) sees the accounts they own in
   the CRM or are listed on (`Account.coverage`). An administrator (`admin`: a team lead or
   compliance) sees every account, the list of people and the audit log. The rule is
   `AccessPolicy.can_view_account` in `app/access.py` and nowhere else.
2. **Everything inherits from its account**: briefs, drafts, tasks, source records, timelines,
   search results, recommendations, analytics and assistant answers.
3. **One door.** API handlers and the assistant never read connectors or stores directly. They are
   handed a `Workspace` built for the signed-in person, and it filters everything it returns.
4. **Out of scope looks exactly like nonexistent.** Both answer 404 with the same body, so the
   existence of another person's account, draft or source record is never confirmed. A 403 is used
   only where the thing itself is no secret: the administration pages exist, and a manager may not
   open them.
5. **Private state is keyed by the session, never by the request.** The assistant conversation and
   its memory, pending proposals, preferences, and snoozed or dismissed recommendations are stored
   under the username of the session on the server. No path or request body contains a user
   identifier, so no request can name another person.
6. **The assistant is not a side door.** It reads through the same `Workspace`. The context the
   browser sends with a message is cut down to four known text fields and still passes the same
   checks. An account name suggested by a model is looked up again through the workspace. A name
   that matches nothing the person covers gets "I couldn't find an account matching … among the
   accounts you cover", never an answer about a different account.
7. **Every authenticated request is recorded** with the person, method, path and status. Query
   strings are not logged. Requests refused for lack of a session are recorded as `api_denied`.

## Consequences
- "Why can't I see account X?" cannot be answered from the interface, by design. An administrator
  checks the owner and coverage in the CRM.
- Scope is evaluated on every request against the current snapshot of the sources. A change of
  owner in the CRM takes effect when the snapshot is next read: within five minutes
  (`Config.SNAPSHOT_TTL_SECONDS`), or at once when anyone regenerates a brief, which re-reads the
  sources and drops the snapshot. `POST /api/snapshot/refresh` does the same on request; the
  interface has no button for it yet.
- A manager's analytics cover only their accounts; an administrator's say "Figures for all
  accounts".
- Anyone who can see an account can approve its drafts. There is no separate approver role and no
  second-person approval ([limitations](../limitations.md)).

## Alternatives considered
- **Filter in each handler.** Works until the handler that forgets. The assistant, which composes
  many reads per message, would have been the likeliest place to leak.
- **403 for out-of-scope records.** Honest, but it confirms that the record exists, which is itself
  information about another person's book.
- **Database row-level security.** The data comes from connectors, not from a database this
  application owns.

## Where to look
`app/access.py` · `app/workspace.py` · `app/userstate.py` · `app/web/api.py` ·
`tests/test_api.py` and `tests/test_assistant.py` (isolation cases) · `web/e2e/isolation.spec.ts`
