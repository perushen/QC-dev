# 0009 — Concurrency model

Status: accepted (Phase 2.5)

## Context
Phases 1 and 2 ran one command at a time. The web application changes that in two ways. The server
answers many requests at once, each on its own thread, and the same `data/` directory is now used
by several programs together: the server, scheduled runs and commands typed in a terminal. Every
guardrail that was true "because nothing else is running" had to be made true on purpose: one draft
per trigger, approval of the text that was read, release at most once, an unbroken audit chain, a
password-guess limit that counts every guess.

## Decision
One server process with a thread pool, plain locks, and all-or-nothing writes. No queue, no
database server, no background workers.

| Shared thing | How it is kept consistent |
|---|---|
| Drafts and their versions (SQLite) | One connection per store, used by one thread at a time under a re-entrant lock. A decision that reads and then writes runs inside `DraftStore.exclusive()`: the thread lock plus `BEGIN IMMEDIATE`, which takes the database's write lock up front so other processes wait too. The audit entry is written inside the same block, and the change is kept only if the block finishes. |
| Per-person state (dismissed and snoozed recommendations, preferences, assistant history, proposals) | Its own connection and lock on the same database file, following the same pattern. |
| Audit log (JSON lines) | Every append takes a thread lock and a lock file shared by all processes, reads the hash of the true last line of the file, and chains to it. If the last line cannot be read, nothing is appended and the action that needed the entry fails. |
| `users.json` | Read-modify-write under a thread lock and a lock file. Written with `atomic_write_text` (temporary file, flush to disk, rename) with permission `0600` from the moment the file exists. |
| Any other file a reader may open while it is replaced | `atomic_write_text`: a reader sees the old file or the new one, never half of one, and a failed write leaves the old file and no debris. |
| Password attempts | Counted under the lock *before* the password is checked, so guesses sent together are each counted and cannot slip past the limit. |
| Pipeline runs started from the interface | One at a time, under a lock (`run_lock`), so two people regenerating briefs cannot interleave their writes. Reads carry on meanwhile. |
| The five-minute picture of the sources | Built by one reader at a time; `invalidate()` waits for a read in progress, so an older picture is never kept as if it were newer ([0003](0003-user-scoped-workspace.md)). |
| Sessions, lockout counters | In memory, under the sign-in lock. This is what ties the application to one server process. |

Optimistic checks cover what locks cannot: a save names the version it started from, and an
approval quotes the text on screen ([0005](0005-propose-then-apply-and-approve-what-you-see.md)).
The lock makes the check and the change one step; the check is what detects that someone else got
there first.

## How it stays true
`tests/test_concurrency.py` (24 tests) races real threads, and for the audit log three separate
programs writing to one file, against each guarantee: one draft per trigger from simultaneous
runs; an approval never covers text the reviewer did not see; a draft is released once however
many callers race; nothing reaches the outbox without an audit entry; a change that cannot be
recorded is not made; writers in one program and in separate programs keep one unbroken chain;
guesses sent together are each counted; password changes at the same moment do not undo each
other; a file being replaced is always read whole; many people using the application at once
never see a server error.

## Consequences
- **One server process.** Sessions and lockout counters are not shared between processes, so the
  application must not be started with several workers or behind a load balancer as it stands.
  Moving them to the database is the change that lifts this.
- Writes queue behind one lock per store. At the size this tool is built for (a team, not a
  company) that is invisible; it would not suit heavy write traffic.
- Regenerating a brief blocks other regenerations, not reading.
- A damaged last line in the audit log stops everything that must be recorded, by design. Repair
  is a person's decision, not the program's.
- The Windows branch of the lock file (`msvcrt`) is written but has not been exercised by the
  tests, which ran on Linux.

## Where to look
`app/fileio.py` · `app/drafts.py` (`exclusive`) · `app/audit.py` · `app/auth.py` ·
`app/userstate.py` · `app/workspace.py` (`SnapshotCache`) · `app/web/api.py` (`run_lock`) ·
`tests/test_concurrency.py`
