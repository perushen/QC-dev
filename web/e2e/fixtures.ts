// Shared set-up for the browser tests: a fresh application before every test, the demo logins,
// and a check that the browser console stayed clean.
import { expect, test as base, type APIRequestContext, type Page } from "@playwright/test";

export { expect };

// A test-only password for logins that exist only inside the test server's temporary directory.
export const PASSWORD = process.env.RC_E2E_PASSWORD ?? "correct horse battery";
export const USERS = {
  demo: "demo.user@examplefirm.test", // owns Meridian Pension Fund and Baobab Family Office
  second: "second.user@examplefirm.test", // owns Northwind Endowment
  lead: "team.lead@examplefirm.test", // administrator: sees everything
} as const;
export const ACCOUNTS = { meridian: "acc_001", baobab: "acc_002", northwind: "acc_003" } as const;
export const FOLLOW_UP = "Following up: EM Debt Mandate"; // the demo user's client-facing draft

interface Fixtures {
  /** Console errors, uncaught exceptions and server faults seen during the test. Must end empty. */
  problems: string[];
}

export const test = base.extend<Fixtures>({
  problems: [
    async ({ page, request }, use) => {
      await request.post("/__e2e__/reset");
      const problems: string[] = [];
      page.on("console", (m) => {
        // A 4xx shows up here as "Failed to load resource"; tests that expect a refusal assert it
        // directly, so only real script errors are collected.
        if (m.type() === "error" && !m.text().startsWith("Failed to load resource")) problems.push(`console: ${m.text()}`);
      });
      page.on("pageerror", (e) => problems.push(`uncaught: ${e.message}`));
      page.on("response", (r) => {
        if (r.status() >= 500) problems.push(`${r.status()} ${r.request().method()} ${new URL(r.url()).pathname}`);
      });
      await use(problems);
      expect(problems, "console errors, uncaught exceptions or server faults during the test").toEqual([]);
    },
    { auto: true },
  ],
});

/** Sign in through the form, the way a person does. */
export async function signIn(page: Page, username: string = USERS.demo, password: string = PASSWORD): Promise<void> {
  await page.goto("/login");
  await page.getByLabel("Work email").fill(username);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("banner")).toBeVisible(); // the top bar: on screen at every width
}

/** Sign in without the form (the session cookie lands in the page's context), then open a page. */
export async function open(page: Page, path = "/", username: string = USERS.demo): Promise<void> {
  const res = await page.request.post("/api/login", { data: { username, password: PASSWORD } });
  expect(res.status(), "sign-in").toBe(200);
  await page.goto(path);
  await expect(page.getByRole("banner")).toBeVisible(); // the top bar: on screen at every width
}

/** Call the API as the signed-in page would, CSRF token included. */
export async function apiAs(request: APIRequestContext) {
  const me = await (await request.get("/api/me")).json() as { csrf: string };
  const headers = { "X-CSRF-Token": me.csrf };
  return {
    get: (path: string) => request.get(`/api${path}`),
    post: (path: string, data: unknown = {}) => request.post(`/api${path}`, { data, headers }),
    put: (path: string, data: unknown) => request.put(`/api${path}`, { data, headers }),
  };
}

export interface DraftRow {
  id: string;
  kind: string;
  subject: string;
  status: string;
  version: number;
  released?: boolean;
  body: string;
}

export async function draftBySubject(page: Page, subject: string): Promise<DraftRow> {
  const drafts = (await (await page.request.get("/api/drafts")).json()) as DraftRow[];
  const found = drafts.find((d) => d.subject === subject);
  if (!found) throw new Error(`no draft with subject "${subject}"`);
  return found;
}

/** Open the demo user's client follow-up in the full editor. */
export async function openFollowUp(page: Page): Promise<DraftRow> {
  await open(page, "/drafts");
  const draft = await draftBySubject(page, FOLLOW_UP);
  await page.getByRole("link", { name: FOLLOW_UP }).click();
  await expect(page.getByRole("heading", { level: 1, name: FOLLOW_UP })).toBeVisible();
  await expect(page.getByTestId("save-state")).toHaveText("Saved · version 1");
  return draft;
}

/** Save a new version of a draft from "somewhere else" (another tab, a colleague's screen): the
 * page under test is not told. */
export async function saveElsewhere(page: Page, draft: DraftRow, body: string): Promise<DraftRow> {
  const api = await apiAs(page.request);
  const res = await api.put(`/drafts/${draft.id}`, { subject: draft.subject, body, base_version: draft.version });
  expect(res.status(), "save from elsewhere").toBe(200);
  return (await res.json()) as DraftRow;
}

export interface AuditEvent {
  event: string;
  ts: string;
  [field: string]: unknown;
}

/** The audit log as the administrator reads it, newest first, with its chain verified. Uses the
 * test's own request context, so the page's session is not disturbed. */
export async function auditTrail(request: APIRequestContext): Promise<AuditEvent[]> {
  const login = await request.post("/api/login", { data: { username: USERS.lead, password: PASSWORD } });
  expect(login.status(), "administrator sign-in").toBe(200);
  const res = await request.get("/api/admin/audit?limit=500");
  expect(res.status()).toBe(200);
  const body = (await res.json()) as { chain_valid: boolean; events: AuditEvent[] };
  expect(body.chain_valid, "audit chain").toBe(true);
  return body.events;
}

export const heading = (page: Page, name: string | RegExp) => page.getByRole("heading", { level: 1, name });
export const toast = (page: Page, text: string | RegExp) => page.getByRole("region", { name: "Notifications" }).getByText(text);
export const dialog = (page: Page, name: string | RegExp) => page.getByRole("dialog", { name });

/** True when nothing on the page is wider than the window (no sideways scrolling). */
export async function fitsWidth(page: Page): Promise<boolean> {
  return page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);
}
