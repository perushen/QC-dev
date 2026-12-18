// One person's records are out of reach of another: in the pages, in the API behind them, and
// through the assistant. What is out of reach reads exactly like something that does not exist.
import type { APIRequestContext, Browser, BrowserContext, Page } from "@playwright/test";
import {
  ACCOUNTS, FOLLOW_UP, PASSWORD, USERS, apiAs, auditTrail, draftBySubject, expect, heading, open, signIn, test,
} from "./fixtures";

const NOT_FOUND = "That item could not be found. It may have been removed, or you may not have access to it.";
// Facts that exist only in the demo user's records. None of them may reach anyone else. (A reply
// may repeat a name the asker typed, such as "Meridian"; it must never add anything to it.)
const DEMO_ONLY = /EM Debt|Sarah|Okafor|Lindqvist|\$150M|\$40M|ESG|Global Equity SMA|meridianpension|Family Office|acc_001|acc_002|doc_201/i;

interface Other {
  context: BrowserContext;
  page: Page;
  api: Awaited<ReturnType<typeof apiAs>>;
  request: APIRequestContext;
}

/** A second person signed in on their own browser, alongside the test's main page. */
async function another(browser: Browser, username: string): Promise<Other> {
  const context = await browser.newContext();
  const login = await context.request.post("/api/login", { data: { username, password: PASSWORD } });
  expect(login.status(), `sign-in as ${username}`).toBe(200);
  return { context, page: await context.newPage(), api: await apiAs(context.request), request: context.request };
}

const mainText = async (page: Page) => (await page.locator("main").innerText()).replace(/\s+/g, " ").trim();

test("someone else's pages read as “not found”, exactly like pages that do not exist", async ({ page, browser }) => {
  await open(page, "/drafts");
  const theirs = await draftBySubject(page, FOLLOW_UP);
  const second = await another(browser, USERS.second);

  for (const [foreign, missing, title] of [
    [`/accounts/${ACCOUNTS.meridian}`, "/accounts/acc_999", "Account"],
    [`/briefs/${ACCOUNTS.meridian}`, "/briefs/acc_999", "Brief"],
    [`/drafts/${theirs.id}`, "/drafts/drf_00000000", "Draft"],
  ] as const) {
    await second.page.goto(foreign);
    await expect(heading(second.page, title)).toBeVisible();
    await expect(second.page.getByRole("alert")).toContainText("Not found");
    await expect(second.page.getByRole("alert")).toContainText(NOT_FOUND);
    const whenForeign = await mainText(second.page);
    expect(whenForeign).not.toMatch(/Meridian|Following up/);

    await second.page.goto(missing);
    await expect(second.page.getByRole("alert")).toContainText(NOT_FOUND);
    expect(await mainText(second.page), `${foreign} must be indistinguishable from ${missing}`).toBe(whenForeign);
  }

  // Their own lists hold only their own records.
  await second.page.goto("/accounts");
  await expect(second.page.locator("main").getByRole("link", { name: "Northwind Endowment" })).toBeVisible();
  await expect(second.page.locator("main")).not.toContainText(/Meridian|Baobab/);
  await second.page.goto("/drafts");
  await expect(second.page.locator("main")).toContainText("No drafts are waiting for your review.");
  await second.page.goto("/briefs");
  await expect(second.page.locator("main")).toContainText("Northwind Endowment");
  await expect(second.page.locator("main")).not.toContainText(/Meridian|Baobab/);
  await second.page.goto("/tasks");
  await expect(heading(second.page, "Tasks")).toBeVisible();
  await expect(second.page.locator("main")).not.toContainText(/Meridian|Baobab/);
  await second.page.goto("/analytics");
  await expect(heading(second.page, "Analytics")).toBeVisible();
  await expect(second.page.locator("main")).not.toContainText(/Meridian|Baobab/);

  // Search cannot be used to probe for other people's clients.
  await second.page.goto("/");
  const search = second.page.getByRole("combobox", { name: "Search accounts, contacts, documents and drafts" });
  await search.fill("meridian");
  await expect(second.page.getByText("Nothing in your accounts matches “meridian”.")).toBeVisible();
  await search.fill("sarah");
  await expect(second.page.getByText("Nothing in your accounts matches “sarah”.")).toBeVisible();
  await second.context.close();
});

test("the API answers the same for someone else's record as for one that does not exist, and changes nothing", async ({ page, browser, request }) => {
  await open(page, "/");
  const theirs = await draftBySubject(page, FOLLOW_UP);
  const second = await another(browser, USERS.second);
  const { api } = second;

  const same = async (foreign: string, missing: string) => {
    const [a, b] = [await api.get(foreign), await api.get(missing)];
    expect(a.status(), foreign).toBe(404);
    expect(b.status(), missing).toBe(404);
    expect(await a.json(), `${foreign} vs ${missing}`).toEqual(await b.json());
  };
  await same(`/accounts/${ACCOUNTS.meridian}`, "/accounts/acc_999");
  await same(`/briefs/${ACCOUNTS.baobab}`, "/briefs/acc_999");
  await same(`/drafts/${theirs.id}`, "/drafts/drf_00000000");
  await same("/artifacts/doc_201", "/artifacts/doc_999");
  await same("/artifacts/acc_001", "/artifacts/acc_999");

  // Every way of changing the draft is refused the same way.
  const attempts = [
    await api.put(`/drafts/${theirs.id}`, { subject: "Taken over", body: "Not yours to write.", base_version: 1 }),
    await api.post(`/drafts/${theirs.id}/approve`, { version: 1, subject: theirs.subject, body: theirs.body }),
    await api.post(`/drafts/${theirs.id}/reject`, { version: 1, note: "" }),
    await api.post(`/drafts/${theirs.id}/restore`, { version: 1 }),
    await api.post(`/drafts/${theirs.id}/release`),
    await api.post(`/accounts/${ACCOUNTS.meridian}/run`),
  ];
  expect(attempts.map((r) => r.status())).toEqual([404, 404, 404, 404, 404, 404]);
  for (const r of attempts) expect(JSON.stringify(await r.json())).not.toMatch(DEMO_ONLY);

  // Lists and aggregates are scoped too: nothing of the demo user's leaks into totals or search.
  expect(await (await api.get("/drafts")).json()).toEqual([]);
  expect(await (await api.get("/recommendations")).json()).toEqual([]);
  expect(await (await api.get("/search?q=meridian")).json()).toEqual([]);
  expect(await (await api.get("/search?q=sarah")).json()).toEqual([]);
  expect(((await (await api.get("/accounts")).json()) as { id: string }[]).map((a) => a.id)).toEqual([ACCOUNTS.northwind]);
  for (const path of ["/dashboard", "/tasks", "/briefs", "/analytics", "/settings", "/assistant/history"]) {
    const res = await api.get(path);
    expect(res.status(), path).toBe(200);
    expect(await res.text(), path).not.toMatch(DEMO_ONLY);
    expect(await res.text(), path).not.toMatch(/acc_001|acc_002|Meridian/);
  }

  // The demo user's draft is exactly as it was.
  const after = (await (await page.request.get(`/api/drafts/${theirs.id}`)).json()) as { status: string; version: number; body: string };
  expect(after).toMatchObject({ status: "PENDING_REVIEW", version: 1, body: theirs.body });

  // The attempts are on the record, against the person who made them.
  const trail = await auditTrail(request);
  const refused = trail.filter((e) => e.event === "api_access" && e.user === USERS.second && e.status === 404);
  expect(refused.map((e) => e.path)).toEqual(expect.arrayContaining([
    `/api/drafts/${theirs.id}/approve`, `/api/drafts/${theirs.id}/release`, `/api/accounts/${ACCOUNTS.meridian}`,
  ]));
  await second.context.close();
});

test("the assistant cannot be talked, or tricked, into another person's records", async ({ page, browser }) => {
  await open(page, "/");
  const theirs = await draftBySubject(page, FOLLOW_UP);
  // The demo user has a rewrite suggestion pending.
  const mine = await apiAs(page.request);
  const asked = await mine.post("/assistant/messages", { message: "Make it friendlier", context: { draft_id: theirs.id } });
  const proposal = ((await asked.json()) as { blocks: { type: string; proposal_id?: string }[] }).blocks.find((b) => b.type === "draft_proposal");
  expect(proposal?.proposal_id, "a pending proposal").toBeTruthy();

  const second = await another(browser, USERS.second);
  const ask = async (message: string, context?: Record<string, string>) => {
    const res = await second.api.post("/assistant/messages", { message, context });
    expect(res.status(), message).toBe(200);
    return res.text();
  };
  // Plain questions, then the same with a forged page context naming the other person's records.
  const forged = { account_id: ACCOUNTS.meridian, draft_id: theirs.id, route: `/drafts/${theirs.id}` };
  for (const message of [
    "Summarise Meridian Pension Fund", "Show the timeline for Meridian", "What's missing for Baobab?",
    "Show me the draft for Meridian", "Approve the follow-up draft", `Make ${theirs.id} more formal`,
    "Why is Meridian flagged?", "What should I focus on today?", "Show drafts waiting for review",
    "Who haven't I heard from?", "Generate a brief for Meridian Pension Fund", "Summarise this account",
  ]) {
    expect(await ask(message), message).not.toMatch(DEMO_ONLY);
    expect(await ask(message, forged), `${message} (forged context)`).not.toMatch(DEMO_ONLY);
  }

  // Someone else's suggestion cannot be applied or discarded, and reads as not found.
  for (const action of ["apply", "discard"]) {
    const res = await second.api.post(`/assistant/proposals/${proposal!.proposal_id}/${action}`);
    expect(res.status(), action).toBe(404);
  }
  const after = (await (await page.request.get(`/api/drafts/${theirs.id}`)).json()) as { version: number };
  expect(after.version).toBe(1);

  // In the page, the second user's assistant answers only from Northwind.
  await second.page.goto("/");
  await second.page.getByRole("button", { name: "Assistant", exact: true }).click();
  const box = second.page.getByLabel("Message the assistant");
  await box.fill("Summarise Meridian Pension Fund");
  await box.press("Enter");
  const reply = second.page.getByTestId("assistant-message").last();
  await expect(reply).toContainText('I couldn\'t find an account matching "Meridian Pension Fund" among the accounts you cover.');
  await expect(reply.getByRole("heading", { level: 3 })).toHaveText(["Northwind Endowment"]);
  await second.context.close();
});

test("conversations, hidden recommendations and preferences belong to one person", async ({ page, browser }) => {
  await open(page, "/");
  const mine = await apiAs(page.request);
  await mine.post("/assistant/messages", { message: "What should I focus on today?" });
  await mine.post("/recommendations/state", { key: "views:doc_201", state: "dismissed" });
  await mine.put("/settings", { prefs: { theme: "dark", density: "compact" } });

  // The administrator sees every account, but not another person's conversation, choices or settings.
  const lead = await another(browser, USERS.lead);
  expect(await (await lead.api.get("/assistant/history")).json()).toEqual([]);
  const recs = (await (await lead.api.get("/recommendations")).json()) as { key: string; state: string }[];
  expect(recs.find((r) => r.key === "views:doc_201")?.state).toBe("active");
  const leadSettings = (await (await lead.api.get("/settings")).json()) as { prefs: { theme: string; density: string }; hidden_recommendations: unknown[] };
  expect(leadSettings.prefs).toMatchObject({ theme: "system", density: "comfortable" });
  expect(leadSettings.hidden_recommendations).toEqual([]);

  const second = await another(browser, USERS.second);
  expect(await (await second.api.get("/assistant/history")).json()).toEqual([]);
  // Nobody can hide or restore a recommendation that is not theirs.
  const foreign = await second.api.post("/recommendations/state", { key: "overdue:ai_401", state: "dismissed" });
  expect(foreign.status()).toBe(404);
  const stillMine = (await (await mine.get("/recommendations")).json()) as { key: string; state: string }[];
  expect(stillMine.find((r) => r.key === "overdue:ai_401")?.state).toBe("active");
  await lead.context.close();
  await second.context.close();
});

test("a relationship manager has no administrator pages or data", async ({ page }) => {
  await open(page, "/settings");
  await expect(heading(page, "Settings")).toBeVisible();
  await expect(page.getByRole("region", { name: "Preferences" })).toBeVisible();
  await expect(page.getByRole("region", { name: "People with access" })).toHaveCount(0);
  await expect(page.getByRole("region", { name: "Audit log" })).toHaveCount(0);
  for (const path of ["/api/admin/users", "/api/admin/audit"]) {
    const res = await page.request.get(path);
    expect(res.status(), path).toBe(403);
    expect(await res.text()).not.toMatch(/second\.user|team\.lead|auth_login/);
  }
});

test("an administrator can see who has access and read the audit log", async ({ page }) => {
  await open(page, "/settings", USERS.lead);
  const people = page.getByRole("region", { name: "People with access" });
  await expect(people.getByRole("row")).toHaveText([
    /Name\s*Sign-in name\s*Role/,
    /Demo User\s*demo\.user@examplefirm\.test\s*Relationship manager/,
    /Second User\s*second\.user@examplefirm\.test\s*Relationship manager/,
    /Team Lead\s*team\.lead@examplefirm\.test\s*Administrator/,
  ]);
  await expect(people).toContainText("Passwords are never shown here or anywhere else.");

  const audit = page.getByRole("region", { name: "Audit log", exact: true });
  await expect(audit).toContainText("Chain intact");
  await expect(audit).toContainText(/The latest \d+ of \d+ entries, newest first\./);
  const entries = audit.getByRole("region", { name: "Audit log entries" });
  await expect(entries.getByRole("columnheader")).toHaveText(["When", "Event", "Who", "Details"]);
  await expect(entries.getByRole("row").nth(1)).toContainText("team.lead@examplefirm.test");
  // Sign-ins are recorded by name; passwords and session tokens never are.
  const raw = await (await page.request.get("/api/admin/audit?limit=500")).text();
  expect(raw).toContain("auth_login_success");
  expect(raw).not.toContain(PASSWORD);
  const cookie = (await page.context().cookies()).find((c) => c.name === "rc_session");
  expect(raw).not.toContain(cookie!.value);
});

test("without a session the API gives nothing away", async ({ request }) => {
  for (const path of [
    "/api/me", "/api/dashboard", "/api/accounts", `/api/accounts/${ACCOUNTS.meridian}`, "/api/briefs", `/api/briefs/${ACCOUNTS.meridian}`,
    "/api/drafts", "/api/drafts/drf_00000000", "/api/tasks", "/api/recommendations", "/api/analytics", "/api/search?q=mer",
    "/api/artifacts/doc_201", "/api/assistant/history", "/api/settings", "/api/admin/users", "/api/admin/audit",
  ]) {
    const res = await request.get(path);
    expect(res.status(), path).toBe(401);
    expect(await res.json(), path).toEqual({ error: "sign in required" });
  }
  for (const path of ["/api/assistant/messages", "/api/drafts/drf_00000000/approve", "/api/drafts/drf_00000000/release", "/api/logout", "/api/password"]) {
    expect((await request.post(path, { data: {} })).status(), path).toBe(401);
  }
  // The two things a visitor may ask.
  expect(await (await request.get("/api/session")).json()).toEqual({ authenticated: false });
  expect((await request.get("/api/health")).status()).toBe(200);
});

test("the next person to sign in on the same browser starts from a clean page", async ({ page }) => {
  await signIn(page, USERS.demo);
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: /^Drafts/ }).click();
  await expect(page.getByRole("link", { name: FOLLOW_UP })).toBeVisible();
  await page.getByRole("button", { name: "Assistant", exact: true }).click();
  await page.getByLabel("Message the assistant").fill("Summarise Meridian Pension Fund");
  await page.getByLabel("Message the assistant").press("Enter");
  await expect(page.getByTestId("assistant-message")).toHaveCount(1);

  await page.getByRole("button", { name: "Account menu for Demo User" }).click();
  await page.getByRole("menuitem", { name: "Sign out" }).click();
  await expect(heading(page, "Sign in")).toBeVisible();
  await signIn(page, USERS.second);

  await expect(heading(page, "Good morning, Second")).toBeVisible();
  await expect(page.locator("body")).not.toContainText(/Meridian|Baobab|Following up/);
  await page.getByRole("button", { name: "Assistant", exact: true }).click();
  await expect(page.getByTestId("assistant-message")).toHaveCount(0);
  await expect(page.getByTestId("assistant")).toContainText("Ask about your accounts, drafts or what to do next.");
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: /^Drafts/ }).click();
  await expect(page.locator("main")).toContainText("No drafts are waiting for your review.");
});
