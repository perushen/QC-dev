# 0010 — Sign-in, sessions and password changes

Status: accepted (Phase 2.5). Local accounts are a stand-in: replace with the firm's single
sign-on before real use.

## Context
Phase 2.5 makes data access depend on who is signed in ([0003](0003-user-scoped-workspace.md)), so
sign-in is now a security boundary and not a courtesy screen. The product has no identity provider
to talk to yet. Whatever stands in for one has to be safe enough to demonstrate with, honest about
what it is not, and easy to remove. Separately, a reviewer can spend a long time editing one draft:
a session that ends under them must not cost them the text.

## Decision
**Accounts.** Local accounts in `data/users.json` (permission `0600`), added and removed from the
command line only (`python3 -m app.cli user add | remove | list | demo`). Passwords are stored as
PBKDF2-HMAC-SHA256 with 600,000 iterations and a per-user salt, and must be at least 12 characters.
Two roles: `rm` (sees the accounts they own) and `admin` (sees all accounts, the list of people and
the audit log). There is no self-registration and no password reset; an administrator re-adds the
person.

**Sessions.** A random token in a cookie that script cannot read (`HttpOnly`, `SameSite=Strict`,
`Secure` when `Config.COOKIE_SECURE` is set). Sessions live in the server's memory for 480 minutes
and are not extended by activity. Every request that changes something must also carry the
session's CSRF token in the `X-CSRF-Token` header; the token is handed to the page by `GET /api/me`
and kept in memory only. Nothing about the session is written to browser storage.

**Guessing.** Five consecutive failures lock a username for 300 seconds (429). Attempts are counted
before the password is checked, an unknown username costs the same time as a known one, and the
answer never says which of the two was wrong. Free text typed into the username box is not written
to the audit log.

**Changing a password** asks for the current one. Wrong guesses there are limited exactly like
sign-in attempts, so a borrowed session cannot be used to discover the password, and a successful
change ends every other session of that person. The page says how many were ended.

**When a session ends, work is kept.**
- 120 seconds before the end a dialog counts down and offers "Stay signed in"
  (`POST /api/session/refresh`, a full new lifetime) or "Sign out". It mentions unsaved changes.
- At the end, or on any 401, the page does not navigate. A dialog, "Sign in again to continue",
  asks for the password of the same person, over the page as it was. Unsaved text is still in the
  editor and can be saved after signing in. Everything behind the dialog is inert meanwhile.
- If a *different* person signs in on that screen, the page reloads from scratch, so nothing of
  the previous person's (cached data, unsaved text) is shown to them.
- Signing out is a full page load, which drops every in-memory trace of the session.

**Headers.** Every response carries a content security policy that allows scripts, styles, images
and connections from the application's own origin only, plus `X-Frame-Options: DENY`,
`X-Content-Type-Options: nosniff` and `Referrer-Policy: no-referrer`. API answers are `no-store`.
The interactive API documentation is switched off.

**Listening.** `serve` binds to this machine by default. Asked to listen more widely without
`COOKIE_SECURE`, it prints a warning to put it behind TLS.

## How it stays true
| Check | Where |
|---|---|
| Nothing readable without signing in; the cookie's flags; failures audited without the typed text; lockout; expiry; extending a session; a password change needing the current password, limiting guesses and ending the person's other sessions only | `tests/test_auth.py` |
| Guesses sent together are each counted; password changes at the same moment; an expired session used by several calls at once | `tests/test_concurrency.py` |
| Every private route answers 401 without a session; changes need the CSRF token; security headers | `tests/test_api.py`, `tests/test_auth.py` |
| The warning two minutes before the end, "Stay signed in", signing in again with the unsaved text still there, a wrong password explained | `web/tests/session.test.tsx`, `web/e2e/session.spec.ts` |
| The next person to sign in on the same browser starts from a clean page | `web/e2e/isolation.spec.ts` |
| The sign-in form: the same answer for a wrong password and an unknown email, the error announced and focused, lockout, keyboard use, the cookie hidden from scripts | `web/tests/Login.test.tsx`, `web/e2e/auth.spec.ts` |
| The API key in the server's environment never reaches the browser, in any response or script | `web/e2e/guardrails.spec.ts` |

That an unknown username takes as long as a known one is a property of the code (the hash is always
computed); no test measures the timing.

## Consequences
- **Not production sign-in.** No single sign-on, no second factor, no password reset, no account
  self-service. The seam is small: `AuthService` issues sessions and answers "who is this"; an
  SSO callback would replace `login` and leave the rest alone.
- Restarting the server signs everyone out, and the application cannot run as several processes
  ([0009](0009-concurrency-model.md)).
- The lock is per username, not per network address, and a table entry is kept for every username
  tried. Rate limiting at a reverse proxy belongs in front of this in any shared deployment.
- A session is not extended by use. That is deliberate (a fixed working day), and it is why the
  warning exists.
- Browser tests drive the page's own timers to reach the warning and the expiry; that the server
  itself refuses an expired session is checked in the Python tests.

## Where to look
`app/auth.py` · `app/web/api.py` (`login`, `refresh`, `password`, the guard on private routes) ·
`web/src/store/session.tsx` · `web/src/components/Shell.tsx` (`SessionDialogs`) ·
`web/src/pages/Login.tsx`
