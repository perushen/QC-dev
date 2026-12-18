import { describe, expect, it } from "vitest";
import {
  cx, dayDiff, dayParts, draftKindLabel, draftStatusLabel, firstName, fmtDate, fmtDateTime, fmtHoursUntil, fmtLongDay,
  fmtMoney, fmtRelative, fmtTime, greeting, humanize, initials, plural, shortUser, snoozeLabel, triggerLabel,
  versionSourceLabel,
} from "../src/lib/format";

/** Run with the machine's clock set to another time zone (the test processes are separate from each other). */
function inZone(tz: string, fn: () => void): void {
  const before = process.env.TZ;
  process.env.TZ = tz;
  try {
    fn();
  } finally {
    if (before === undefined) delete process.env.TZ;
    else process.env.TZ = before;
  }
}

describe("dates", () => {
  it("runs these tests in the business time zone", () => {
    expect(new Date(2026, 10, 30, 12).getTimezoneOffset()).toBe(-120); // Africa/Johannesburg, UTC+2
  });

  it("prints one unambiguous style, the same one the server writes", () => {
    expect(fmtDate("2026-11-30")).toBe("30 Nov 2026");
    expect(fmtDate("2026-06-05")).toBe("5 Jun 2026");
    expect(fmtDate("2026-09-12")).toBe("12 Sep 2026"); // not "Sept", whatever the browser's locale data says
    expect(fmtDate("2026-11-30T09:00:00+00:00")).toBe("30 Nov 2026");
  });

  it("shows a time only when the record has one", () => {
    expect(fmtDateTime("2026-11-30T09:00:00+00:00")).toBe("30 Nov 2026, 11:00");
    expect(fmtDateTime("2026-11-30")).toBe("30 Nov 2026");
    expect(fmtTime("2026-11-30T07:05:00Z")).toBe("09:05");
  });

  it("says so when there is no date, and never invents one", () => {
    expect(fmtDate(null)).toBe("Not recorded");
    expect(fmtDate(undefined)).toBe("Not recorded");
    expect(fmtDate("")).toBe("Not recorded");
    expect(fmtDateTime(null)).toBe("Not recorded");
    expect(fmtRelative(null, "2026-11-30")).toBe("never");
  });

  it("shows a value that is not a date as it arrived rather than failing", () => {
    expect(fmtDate("next week")).toBe("next week");
    expect(fmtDateTime("next week")).toBe("next week");
    expect(fmtLongDay("next week")).toBe("next week");
    expect(dayParts("next week").day).toBe("?");
  });

  it("writes the long form used in the page heading", () => {
    expect(fmtLongDay("2026-11-30T09:00:00+00:00")).toBe("Monday 30 November 2026");
    expect(dayParts("2026-12-02T14:00:00+00:00")).toEqual({ weekday: "Wed", day: "2", month: "Dec" });
  });

  it("reads a bare date as that calendar day in every time zone", () => {
    for (const tz of ["America/Los_Angeles", "UTC", "Africa/Johannesburg", "Pacific/Auckland"]) {
      inZone(tz, () => {
        expect(fmtDate("2026-11-30"), tz).toBe("30 Nov 2026");
        expect(fmtLongDay("2026-11-30"), tz).toBe("Monday 30 November 2026");
        expect(dayDiff("2026-12-02", "2026-11-30"), tz).toBe(2);
      });
    }
  });

  it("shows a timestamp on the viewer's own calendar day", () => {
    // 23:30 UTC on the 30th is already the 1st in Johannesburg and still the 30th in Los Angeles.
    inZone("Africa/Johannesburg", () => expect(fmtDateTime("2026-11-30T23:30:00Z")).toBe("1 Dec 2026, 01:30"));
    inZone("America/Los_Angeles", () => expect(fmtDateTime("2026-11-30T23:30:00Z")).toBe("30 Nov 2026, 15:30"));
  });
});

describe("relative days", () => {
  const asOf = "2026-11-30T09:00:00+00:00";

  it("counts whole calendar days, not 24-hour blocks", () => {
    expect(dayDiff("2026-11-30T21:59:00+00:00", asOf)).toBe(0); // 23:59 local, same day
    expect(dayDiff("2026-11-30T22:00:00+00:00", asOf)).toBe(1); // midnight local
    expect(dayDiff("2026-11-25", asOf)).toBe(-5);
    expect(dayDiff("2026-12-02T14:00:00+00:00", asOf)).toBe(2);
  });

  it("is not thrown by a clock change", () => {
    // US clocks go back on 1 Nov 2026: that local day is 25 hours long.
    inZone("America/Los_Angeles", () => {
      expect(dayDiff("2026-11-02", "2026-10-31")).toBe(2);
      expect(dayDiff("2026-03-09", "2026-03-07")).toBe(2); // and forward on 8 Mar 2026
    });
  });

  it("uses plain words", () => {
    expect(fmtRelative("2026-11-30", asOf)).toBe("today");
    expect(fmtRelative("2026-12-01", asOf)).toBe("tomorrow");
    expect(fmtRelative("2026-11-29", asOf)).toBe("yesterday");
    expect(fmtRelative("2026-12-04", asOf)).toBe("in 4 days");
    expect(fmtRelative("2026-11-18", asOf)).toBe("12 days ago");
  });

  it("measures from the server's date, never the browser's", () => {
    // Nothing here reads the real clock: the same inputs always give the same answer.
    expect(fmtRelative("2026-12-02", "2026-11-30")).toBe("in 2 days");
    expect(fmtRelative("2026-12-02", "2026-12-02")).toBe("today");
  });

  it("describes time until a meeting the way the server does", () => {
    expect(fmtHoursUntil(0.4)).toBe("in under an hour");
    expect(fmtHoursUntil(1)).toBe("in 1 hour");
    expect(fmtHoursUntil(5.2)).toBe("in 5 hours");
    expect(fmtHoursUntil(35)).toBe("in 35 hours");
    expect(fmtHoursUntil(36)).toBe("in 2 days");
    expect(fmtHoursUntil(53)).toBe("in 2 days");
    expect(fmtHoursUntil(24 * 9)).toBe("in 9 days");
  });

  it("greets by the hour on the server's clock", () => {
    expect(greeting("2026-11-30T09:00:00+00:00")).toBe("Good morning"); // 11:00 local
    expect(greeting("2026-11-30T12:00:00+00:00")).toBe("Good afternoon"); // 14:00
    expect(greeting("2026-11-30T17:30:00+00:00")).toBe("Good evening"); // 19:30
  });
});

describe("numbers and labels", () => {
  it("abbreviates money without false precision", () => {
    expect(fmtMoney(250_000_000)).toBe("$250M");
    expect(fmtMoney(1_500_000_000)).toBe("$1.5B");
    expect(fmtMoney(75_500)).toBe("$75.5K");
    expect(fmtMoney(950)).toBe("$950");
    expect(fmtMoney(0)).toBe("$0");
    expect(fmtMoney(null)).toBe("Not recorded");
    expect(fmtMoney(undefined)).toBe("Not recorded");
  });

  it("gets singular and plural right", () => {
    expect(plural(1, "draft")).toBe("1 draft");
    expect(plural(0, "draft")).toBe("0 drafts");
    expect(plural(3, "draft")).toBe("3 drafts");
    expect(plural(2, "reply", "replies")).toBe("2 replies");
  });

  it("turns codes into words", () => {
    expect(humanize("PENDING_REVIEW")).toBe("Pending review");
    expect(humanize("term-sheet")).toBe("Term sheet");
    expect(draftStatusLabel("PENDING_REVIEW")).toBe("Awaiting review");
    expect(draftStatusLabel("SOMETHING_NEW")).toBe("Something new");
    expect(draftKindLabel("EMAIL_FOLLOWUP")).toBe("Follow-up email");
    expect(draftKindLabel("TASK_REMINDER")).toBe("Internal reminder");
    expect(triggerLabel("STALE_OUTBOUND")).toBe("Our last email unanswered");
    expect(triggerLabel("NEW_RULE")).toBe("New rule");
  });

  it("explains where each draft version came from", () => {
    expect(versionSourceLabel("generated")).toBe("Generated");
    expect(versionSourceLabel("manual")).toBe("Edited by hand");
    expect(versionSourceLabel("assistant:formal")).toBe("Assistant suggestion (formal), applied by you");
    expect(versionSourceLabel("restore:v2")).toBe("Restored from version 2");
  });

  it("labels snooze lengths", () => {
    expect(snoozeLabel(24)).toBe("1 day");
    expect(snoozeLabel(72)).toBe("3 days");
    expect(snoozeLabel(168)).toBe("1 week");
    expect(snoozeLabel(336)).toBe("2 weeks");
    expect(snoozeLabel(5)).toBe("5 hours");
  });

  it("shortens names for display", () => {
    expect(initials("Demo User")).toBe("DU");
    expect(initials("  Ada   Lovelace King ")).toBe("AK");
    expect(initials("Cher")).toBe("C");
    expect(initials("")).toBe("?");
    expect(firstName("Demo User")).toBe("Demo");
    expect(shortUser("demo.user@examplefirm.test")).toBe("Demo User");
    expect(shortUser("system:web")).toBe("System");
    expect(shortUser(null)).toBe("Unknown");
  });

  it("joins class names, skipping the ones that are off", () => {
    expect(cx("a", false, null, undefined, "b", "")).toBe("a b");
  });
});
