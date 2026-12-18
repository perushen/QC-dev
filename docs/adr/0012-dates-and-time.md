# 0012 — Dates and time

Status: accepted (Phase 2.5; changes wording that Phases 1 and 2 produced)

## Context
A relationship tool is mostly dates: last contact, next meeting, due, overdue, "18 days quiet".
Before Phase 2.5 the same day could be written three ways (an ISO date in a brief, a locale date
in the old review page, a timestamp in a draft), and "today" depended on which clock was asked.
A date that can be misread is a fact that can be got wrong in front of a client, and `03/04/2026`
is two different days depending on who reads it.

## Decision
**One style everywhere: `30 Nov 2026`.** Day, three-letter month, four-digit year. It cannot be
read as another day in any locale. With a time: `30 Nov 2026, 14:00`. The long form
`Monday 30 November 2026` appears once, in the Home heading.

**Assembled by hand, on both sides.** The server (`Config.day`) and the interface
(`web/src/lib/format.ts`) each build the string from numbers and a fixed list of month names, and
do not ask the platform's locale data. Locale data differs between browsers and versions
("12 Sep" in one, "12 Sept" in another), and the assistant's sentences, which the server writes,
must match the tables beside them, which the browser writes.

**Three clocks, kept apart.**

| Clock | What it is | Used for |
|---|---|---|
| Business clock | `Config.now()`: the real time, or the fixed `Config.AS_OF` in the demo (30 Nov 2026, 09:00 UTC) | What is overdue, what is stale, which meetings are coming, every "as of" |
| Audit clock | The real time in UTC, always | Every audit entry, even while the business clock is pinned |
| Session clock | The server's real clock, sent to the page as time remaining | Session expiry and its warning |

The audit log has to say when things really happened, so pinning the demo date must never touch
it. The page measures session time as a duration from the moment it was told, so a wrong clock on
the person's computer does not matter.

**Relative wording comes from the server's date.** "In 2 days", "18 days ago", "today" and the
greeting are measured from `as_of`, which the server sends with `GET /api/me`, and never from the
browser's clock. The top bar shows that date, marked "demo clock" when it is pinned. Days are
whole calendar days, not 24-hour blocks, and are not thrown by a clock change.

**A bare date is a calendar day.** `2026-12-02` with no time means that day wherever the reader
is; it is not midnight UTC shifted into yesterday. A timestamp is shown on the reader's own
calendar day.

**"The day" for scheduling is the business time zone.** `Config.TIMEZONE`
(`Africa/Johannesburg`) decides which day a meeting falls on for the day-of refresh, and it is
the zone the server uses when it writes a date into a brief, a draft or an assistant answer.

**A missing date is said, never invented.** "Not recorded" in the interface, "an unknown date" in
server prose. A value that is not a date is shown as it arrived instead of breaking the page.

## How it stays true
| Check | Where |
|---|---|
| One style; time only when the record has one; no invented dates; bare dates in every time zone; whole calendar days; relative wording from the server's date; greeting by the server's hour | `web/tests/format.test.ts` (run in the business time zone, with other zones set inside tests) |
| The day follows the configured time zone (23:30 UTC on 2 Dec is 3 Dec in Johannesburg) | `tests/test_scheduler.py` |
| Text the server writes (assistant answers, draft subjects and bodies, the reason behind a recommendation) reads `2 Dec 2026`, the same as the tables the browser draws beside it | `web/e2e/assistant.spec.ts`, `web/e2e/drafts.spec.ts`, `web/e2e/dashboard.spec.ts`, `web/e2e/pages.spec.ts` |
| Browser tests run with a fixed locale and time zone, so a date that depended on the machine would fail | `web/playwright.config.ts` |

## Consequences
- **Output wording from Phases 1 and 2 changed.** Briefs, draft bodies and command-line output
  that used to say `2026-11-25` now say `25 Nov 2026`. Anything that parsed the old text needs to
  read the structured fields instead, which still carry ISO timestamps.
- **Two zones can meet on one page.** Sentences written by the server use the business time zone;
  tables drawn by the browser use the reader's. For a reader in the business time zone they
  always agree. For a reader elsewhere, a late-evening timestamp can show one day in a sentence
  and the next in a table. Sending the zone to the page and formatting everything in it is the
  fix; it is listed in [`../limitations.md`](../limitations.md).
- English month names only.
- With the demo clock pinned, "today" is 30 Nov 2026 until `Config.AS_OF` is set to `None`.

## Where to look
`app/config.py` (`now`, `tz`, `day`, `AS_OF`, `TIMEZONE`) · `app/cli.py` (the audit clock) ·
`web/src/lib/format.ts` · `web/src/store/session.tsx` (time remaining)
