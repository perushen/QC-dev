// Dates, numbers and labels. One unambiguous date style everywhere ("30 Nov 2026"), matching the
// wording the server uses in assistant answers. Relative wording ("in 2 days") is always measured
// from the server's clock (`asOf`), which is pinned in the demo, never from the browser's.

const DATE = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric" });
const TIME = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit" });
const LONG_DAY = new Intl.DateTimeFormat("en-GB", { weekday: "long", day: "numeric", month: "long", year: "numeric" });
const SHORT_DAY = new Intl.DateTimeFormat("en-GB", { weekday: "short" });
const MONTH = new Intl.DateTimeFormat("en-GB", { month: "short" });

const DATE_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/;

/** Parse an API timestamp. A bare date is a calendar day, so it is read in local time (not UTC). */
export function parseDate(iso: string): Date {
  const m = DATE_ONLY.exec(iso);
  return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : new Date(iso);
}

export function hasTime(iso: string): boolean {
  return !DATE_ONLY.test(iso);
}

export function fmtDate(iso: string | null | undefined): string {
  return iso ? DATE.format(parseDate(iso)) : "Not recorded";
}

export function fmtTime(iso: string): string {
  return TIME.format(parseDate(iso));
}

export function fmtDateTime(iso: string | null | undefined): string {
  if (!iso) return "Not recorded";
  return hasTime(iso) ? `${fmtDate(iso)}, ${fmtTime(iso)}` : fmtDate(iso);
}

export function fmtLongDay(iso: string): string {
  return LONG_DAY.format(parseDate(iso));
}

export function dayParts(iso: string): { weekday: string; day: string; month: string } {
  const d = parseDate(iso);
  return { weekday: SHORT_DAY.format(d), day: String(d.getDate()), month: MONTH.format(d) };
}

function startOfDay(d: Date): number {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}

/** Whole calendar days from `asOf` to `iso`: negative in the past, positive in the future. */
export function dayDiff(iso: string, asOf: string): number {
  return Math.round((startOfDay(parseDate(iso)) - startOfDay(parseDate(asOf))) / 86_400_000);
}

export function fmtRelative(iso: string | null | undefined, asOf: string): string {
  if (!iso) return "never";
  const d = dayDiff(iso, asOf);
  if (d === 0) return "today";
  if (d === 1) return "tomorrow";
  if (d === -1) return "yesterday";
  return d > 0 ? `in ${d} days` : `${-d} days ago`;
}

export function fmtHoursUntil(hours: number): string {
  if (hours < 1) return "in under an hour";
  if (hours < 36) return `in ${plural(Math.round(hours), "hour")}`;
  return `in ${plural(Math.round(hours / 24), "day")}`;
}

export function fmtMoney(usd: number | null | undefined): string {
  if (usd === null || usd === undefined) return "Not recorded";
  const abs = Math.abs(usd);
  const trim = (n: number) => n.toFixed(1).replace(/\.0$/, "");
  if (abs >= 1e9) return `$${trim(usd / 1e9)}B`;
  if (abs >= 1e6) return `$${trim(usd / 1e6)}M`;
  if (abs >= 1e3) return `$${trim(usd / 1e3)}K`;
  return `$${usd}`;
}

export function plural(n: number, one: string, many?: string): string {
  return `${n} ${n === 1 ? one : (many ?? `${one}s`)}`;
}

/** "PENDING_REVIEW" -> "Pending review"; "term_sheet" -> "Term sheet". */
export function humanize(code: string): string {
  const text = code.replace(/[_-]+/g, " ").trim().toLowerCase();
  return text.charAt(0).toUpperCase() + text.slice(1);
}

export function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return "?";
  return (parts[0]![0]! + (parts.length > 1 ? parts[parts.length - 1]![0]! : "")).toUpperCase();
}

export function snoozeLabel(hours: number): string {
  if (hours % 168 === 0) return plural(hours / 168, "week");
  if (hours % 24 === 0) return plural(hours / 24, "day");
  return plural(hours, "hour");
}

export function greeting(asOf: string): string {
  const h = parseDate(asOf).getHours();
  return h < 12 ? "Good morning" : h < 18 ? "Good afternoon" : "Good evening";
}

export function firstName(name: string): string {
  return name.trim().split(/\s+/)[0] || name;
}

const DRAFT_STATUS: Record<string, string> = {
  PENDING_REVIEW: "Awaiting review",
  APPROVED: "Approved",
  REJECTED: "Rejected",
};
const DRAFT_KIND: Record<string, string> = { EMAIL_FOLLOWUP: "Follow-up email", TASK_REMINDER: "Internal reminder" };
const TRIGGER: Record<string, string> = {
  REPEATED_VIEWS_NO_REPLY: "Proposal viewed repeatedly, no reply",
  STALE_OUTBOUND: "Our last email unanswered",
  OVERDUE_ACTION_ITEM: "Action item overdue",
};
const VERSION_SOURCE: Record<string, string> = { generated: "Generated", manual: "Edited by hand" };

export const draftStatusLabel = (s: string) => DRAFT_STATUS[s] ?? humanize(s);
export const draftKindLabel = (k: string) => DRAFT_KIND[k] ?? humanize(k);
export const triggerLabel = (t: string) => TRIGGER[t] ?? humanize(t);

export function versionSourceLabel(source: string): string {
  if (source.startsWith("assistant:")) return `Assistant suggestion (${source.slice(10)}), applied by you`;
  if (source.startsWith("restore:")) return `Restored from version ${source.slice(9)}`;
  return VERSION_SOURCE[source] ?? humanize(source);
}

/** The bit before the @, for showing who did something without printing a whole address. */
export function shortUser(username: string | null | undefined): string {
  if (!username) return "Unknown";
  return username.split("@")[0]!.split(/[._]/).map((p) => p.charAt(0).toUpperCase() + p.slice(1)).join(" ");
}

export function cx(...parts: (string | false | null | undefined)[]): string {
  return parts.filter(Boolean).join(" ");
}
