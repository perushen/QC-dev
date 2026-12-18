// Analytics, Briefs and Tasks: the figures match the records, every brief point shows its sources,
// gaps are listed and not guessed, and generating a brief is always confirmed by a person.
import type { Page } from "@playwright/test";
import {
  ACCOUNTS, FOLLOW_UP, USERS, apiAs, auditTrail, dialog, draftBySubject, expect, heading, open, test, toast,
  type DraftRow,
} from "./fixtures";

const figure = (page: Page, name: string) => page.getByRole("figure", { name });
const region = (page: Page, name: string | RegExp) => page.getByRole("region", { name });
const texts = (page: Page, name: string) => figure(page, name).getByRole("listitem");

interface Claim {
  text: string;
  citations: { id: string; label: string }[];
}
interface BriefBody {
  run_id: string;
  sections: { key: string; title: string; claims: Claim[] }[];
  open_gaps: string[];
  sources: { id: string; label: string }[];
}

// ---------------------------------------------------------------- analytics
test("analytics shows the figures for the signed-in person's accounts", async ({ page }) => {
  await open(page, "/analytics");
  await expect(heading(page, "Analytics")).toBeVisible();
  await expect(page).toHaveTitle("Analytics · Relationship Copilot");
  await expect(page.locator("main")).toContainText("Figures for your accounts, as of 30 Nov 2026.");

  const summary = region(page, "Summary");
  await expect(summary).toContainText("Drafts prepared31 follow-up, 2 reminders");
  await expect(summary).toContainText("Reviewed0 of 33 still awaiting review");
  await expect(summary).toContainText("Briefs ready2 of 24 open gaps listed");
  await expect(summary).toContainText("Active recommendations6None hidden");

  // Every value is printed next to its mark: nothing depends on colour or on hovering.
  await expect(figure(page, "Draft outcomes").getByRole("img"))
    .toHaveAccessibleName("3 drafts: Awaiting review 3 (100%), Rejected 0 (0%), Approved 0 (0%)");
  await expect(texts(page, "Draft outcomes")).toHaveText(["Awaiting review3100%", "Rejected00%", "Approved00%"]);
  await expect(page.getByRole("meter", { name: "Edited before approval" })).toHaveAttribute("aria-valuetext", "No approvals yet");
  await expect(texts(page, "What prompted follow-ups")).toContainText([
    "Proposal viewed repeatedly, no reply", "Our last email unanswered", "Action item overdue",
  ]);
  await expect(texts(page, "Days since each client last wrote")).toContainText([
    /Meridian Pension Fund\s*18 days\s*Quiet for 14 days or more/, /Baobab Family Office\s*6 days\s*Within the normal rhythm/,
  ]);
  await expect(figure(page, "Days since each client last wrote")).toContainText("Quiet after 14 days"); // the threshold is named
  await expect(texts(page, "Active recommendations by urgency")).toContainText([/High\s*3/, /Medium\s*1/, /Low\s*2/]);

  const coverage = region(page, "Brief coverage by account");
  await expect(coverage.getByRole("row", { name: /Baobab Family Office/ })).toContainText("None scheduled");
  await expect(coverage.getByRole("row", { name: /Meridian Pension Fund/ })).toContainText("2 Dec 2026 (in 2 days)");
  await expect(coverage.getByRole("row", { name: /Meridian Pension Fund/ }).getByRole("cell").nth(1)).toHaveText("14");
  await expect(coverage.getByRole("row", { name: /Baobab Family Office/ }).getByRole("cell").nth(2)).toHaveText("4");

  const activity = region(page, "Your review activity");
  await expect(activity).toContainText("Drafts you approved0");
  await expect(activity).toContainText("Drafts you rejected0");
  await expect(activity).toContainText("Edits you saved0");
  await expect(activity).toContainText("Counted from the audit log, which records every decision with the reviewer's name.");
  await expect(page.getByRole("region", { name: "Your review activity" })).toHaveCount(1); // one landmark, not two nested

  // The figures link to the records behind them.
  await figure(page, "Days since each client last wrote").getByRole("link", { name: "Meridian Pension Fund" }).click();
  await expect(heading(page, "Meridian Pension Fund")).toBeVisible();
});

test("every chart can be read as a table with the same numbers", async ({ page }) => {
  await open(page, "/analytics");
  const cases: { name: string; columns: string[]; rows: string[][] }[] = [
    { name: "Draft outcomes", columns: ["Status", "Drafts"], rows: [["Awaiting review", "3"], ["Rejected", "0"], ["Approved", "0"]] },
    {
      name: "What prompted follow-ups", columns: ["Signal", "Count"],
      rows: [["Proposal viewed repeatedly, no reply", "1"], ["Our last email unanswered", "1"], ["Action item overdue", "1"]],
    },
    {
      name: "Days since each client last wrote", columns: ["Account", "Days since last message"],
      rows: [["Meridian Pension Fund", "18"], ["Baobab Family Office", "6"]],
    },
    { name: "Active recommendations by urgency", columns: ["Urgency", "Recommendations"], rows: [["High", "3"], ["Medium", "1"], ["Low", "2"]] },
  ];
  for (const c of cases) {
    const fig = figure(page, c.name);
    const toggle = fig.getByRole("button", { name: "Show table" });
    await expect(toggle).toHaveAttribute("aria-pressed", "false");
    await expect(fig.getByRole("table")).toHaveCount(0);
    await toggle.focus();
    await page.keyboard.press("Enter");

    const back = fig.getByRole("button", { name: "Show chart" });
    await expect(back).toHaveAttribute("aria-pressed", "true");
    await expect(back).toBeFocused(); // switching views keeps the reader's place
    await expect(fig.getByRole("columnheader")).toHaveText(c.columns);
    const rows = fig.getByRole("row");
    await expect(rows).toHaveCount(c.rows.length + 1);
    for (const [i, row] of c.rows.entries()) {
      await expect(rows.nth(i + 1).getByRole("rowheader")).toHaveText(row[0]!);
      await expect(rows.nth(i + 1).getByRole("cell")).toHaveText(row[1]!);
    }

    await back.click();
    await expect(fig.getByRole("table")).toHaveCount(0);
    await expect(fig.getByRole("button", { name: "Show table" })).toBeVisible();
  }
});

test("a bar shows its detail on hover and on keyboard focus", async ({ page }) => {
  await open(page, "/analytics");
  const bars = figure(page, "What prompted follow-ups").locator(".bar");
  await expect(bars).toHaveCount(3);
  const tip = bars.first().locator(".bar__tip");
  await expect(tip).toHaveCSS("opacity", "0");
  await bars.first().hover();
  await expect(tip).toHaveCSS("opacity", "1");
  await expect(tip).toHaveText(/^1\s*Proposal viewed repeatedly, no reply$/);

  // The same detail without a mouse: each bar is a stop in the Tab order.
  await page.mouse.move(0, 0);
  await figure(page, "What prompted follow-ups").getByRole("button", { name: "Show table" }).focus();
  await page.keyboard.press("Tab");
  await expect(bars.first()).toBeFocused();
  await expect(tip).toHaveCSS("opacity", "1");
  await page.keyboard.press("Tab");
  await expect(bars.nth(1)).toBeFocused();
  await expect(bars.nth(1).locator(".bar__tip")).toHaveCSS("opacity", "1");
});

test("the figures follow the work: edits, decisions and hidden recommendations are counted", async ({ page }) => {
  await open(page, "/analytics");
  await expect(region(page, "Summary")).toContainText("Reviewed0 of 3");

  // Edit and approve the client follow-up, reject one reminder, snooze one recommendation.
  const api = await apiAs(page.request);
  const followUp = await draftBySubject(page, FOLLOW_UP);
  const saved = (await (await api.put(`/drafts/${followUp.id}`, {
    subject: followUp.subject, body: `${followUp.body}\n\nP.S. Happy to talk it through.`, base_version: followUp.version,
  })).json()) as DraftRow;
  expect((await api.post(`/drafts/${followUp.id}/approve`, { version: saved.version, subject: saved.subject, body: saved.body })).status()).toBe(200);
  const reminder = ((await (await api.get("/drafts")).json()) as DraftRow[]).find((d) => d.kind === "TASK_REMINDER")!;
  expect((await api.post(`/drafts/${reminder.id}/reject`, { version: reminder.version, note: "Not needed" })).status()).toBe(200);
  const recs = (await (await api.get("/recommendations")).json()) as { key: string }[];
  expect((await api.post("/recommendations/state", { key: recs[0]!.key, state: "snoozed", hours: 24 })).status()).toBe(200);

  await page.reload();
  const summary = region(page, "Summary");
  await expect(summary).toContainText("Reviewed2 of 31 still awaiting review");
  await expect(summary).toContainText("Active recommendations51 snoozed or dismissed");
  await expect(figure(page, "Draft outcomes").getByRole("img"))
    .toHaveAccessibleName("3 drafts: Awaiting review 1 (33%), Rejected 1 (33%), Approved 1 (33%)");
  await expect(texts(page, "Draft outcomes")).toHaveText(["Awaiting review133%", "Rejected133%", "Approved133%"]);
  const meter = page.getByRole("meter", { name: "Edited before approval" });
  await expect(meter).toHaveAttribute("aria-valuetext", "1 of 1 approved (100%)");
  await expect(meter).toHaveAttribute("aria-valuenow", "1");
  await expect(meter).toHaveAttribute("aria-valuemax", "1");
  const activity = region(page, "Your review activity");
  await expect(activity).toContainText("Drafts you approved1");
  await expect(activity).toContainText("Drafts you rejected1");
  await expect(activity).toContainText("Edits you saved1");
});

test("another person's analytics cover only their own accounts, with honest empty charts", async ({ page }) => {
  await open(page, "/analytics", USERS.second);
  await expect(page.locator("main")).toContainText("Figures for your accounts, as of 30 Nov 2026.");
  const summary = region(page, "Summary");
  await expect(summary).toContainText("Drafts prepared00 follow-ups, 0 reminders");
  await expect(summary).toContainText("Briefs ready1 of 11 open gap listed");
  await expect(summary).toContainText("Active recommendations0None hidden");

  // With nothing to plot a chart says so; it does not draw an empty axis or offer an empty table.
  await expect(figure(page, "Draft outcomes")).toContainText("No drafts have been prepared yet.");
  await expect(figure(page, "Draft outcomes").getByRole("button")).toHaveCount(0);
  await expect(figure(page, "What prompted follow-ups")).toContainText("No stalled conversations detected.");
  await expect(figure(page, "Active recommendations by urgency")).toContainText("Nothing is currently recommended.");
  await expect(texts(page, "Days since each client last wrote")).toContainText([/Northwind Endowment\s*2 days\s*Within the normal rhythm/]);

  const main = page.locator("main");
  await expect(main).not.toContainText("Meridian");
  await expect(main).not.toContainText("Baobab");
});

test("an administrator's analytics cover every account and say so", async ({ page }) => {
  await open(page, "/analytics", USERS.lead);
  await expect(page.locator("main")).toContainText("Figures for all accounts, as of 30 Nov 2026.");
  await expect(region(page, "Summary")).toContainText("Briefs ready3 of 35 open gaps listed");
  await expect(region(page, "Brief coverage by account").getByRole("rowheader"))
    .toHaveText(["Baobab Family Office", "Meridian Pension Fund", "Northwind Endowment"]);
  await expect(texts(page, "Days since each client last wrote")).toHaveCount(3);
});

// ---------------------------------------------------------------- briefs
test("the briefs list shows what is ready and leads to each brief", async ({ page }) => {
  await open(page, "/briefs");
  await expect(heading(page, "Briefs")).toBeVisible();
  const rows = page.getByRole("row");
  await expect(rows).toHaveCount(3);
  const meridian = page.getByRole("row", { name: /Meridian Pension Fund/ });
  await expect(meridian).toContainText("Ready");
  await expect(meridian.getByRole("cell").nth(1)).toHaveText("14");
  await expect(meridian.getByRole("cell").nth(2)).toHaveText("0");
  await expect(meridian).toContainText("2 Dec 2026 (in 2 days)");
  const baobab = page.getByRole("row", { name: /Baobab Family Office/ });
  await expect(baobab.getByRole("cell").nth(1)).toHaveText("5");
  await expect(baobab.getByRole("cell").nth(2)).toHaveText("4");
  await expect(baobab).toContainText("None scheduled");

  await meridian.getByRole("link", { name: "Open brief" }).click();
  await expect(page).toHaveURL(new RegExp(`/briefs/${ACCOUNTS.meridian}$`));
  await expect(heading(page, "Brief: Meridian Pension Fund")).toBeVisible();
  await page.getByRole("link", { name: "Briefs", exact: true }).first().click();
  await expect(heading(page, "Briefs")).toBeVisible();
});

test("every point in a brief is followed by the records it rests on", async ({ page }) => {
  await open(page, `/briefs/${ACCOUNTS.meridian}`);
  await expect(heading(page, "Brief: Meridian Pension Fund")).toBeVisible();
  await expect(page.locator("main")).toContainText(
    "Generated 30 Nov 2026, 11:00 · 14 sourced points · 0 open gaps · meeting 2 Dec 2026 (in 2 days)",
  );
  await expect(page.locator("main")).toContainText("Anything the sources don't say is listed under Open gaps rather than inferred.");

  for (const title of ["Summary", "Past proposals & decisions", "Recent threads", "Market & company notes", "Open questions", "Talking points"]) {
    await expect(region(page, title)).toBeVisible();
  }
  // On screen: no point stands without at least one source button.
  const points = page.locator("main ul.claims > li");
  await expect(points).toHaveCount(14);
  for (const point of await points.all()) {
    expect(await point.getByRole("button", { name: /^Source:/ }).count(), await point.innerText()).toBeGreaterThan(0);
  }
  // In the data: every point cites records, and each cited record can be opened by this person.
  const brief = (await (await page.request.get(`/api/briefs/${ACCOUNTS.meridian}`)).json()) as BriefBody;
  const claims = brief.sections.flatMap((s) => s.claims);
  expect(claims).toHaveLength(14);
  const cited = new Set<string>();
  for (const c of claims) {
    expect(c.citations.length, c.text).toBeGreaterThan(0);
    c.citations.forEach((x) => cited.add(x.id));
  }
  // "Sources used" is every record the run read: it contains everything cited, and each entry
  // is a record of this account that this person can open.
  const listed = new Set(brief.sources.map((s) => s.id));
  expect(listed.size).toBe(17);
  for (const id of cited) expect(listed.has(id), `cited record ${id} is listed under Sources used`).toBe(true);
  for (const id of listed) {
    const res = await page.request.get(`/api/artifacts/${id}`);
    expect(res.status(), `source ${id}`).toBe(200);
    expect(((await res.json()) as { account_id: string }).account_id).toBe(ACCOUNTS.meridian);
  }

  // A source opens in place, and closing it returns to the point being read.
  const sources = region(page, "Sources used (17)");
  await expect(sources.getByRole("button", { name: /^Source:/ })).toHaveCount(17);
  await expect(sources).toContainText(`Run reference ${brief.run_id}.`);
  const talking = region(page, "Talking points");
  await talking.getByRole("button", { name: "+2 more" }).click();
  const view = talking.getByRole("button", { name: "Source: Viewed: Meridian EM Debt Mandate Proposal v2, 27 Nov 2026" });
  await view.click();
  const record = dialog(page, "Source record");
  await expect(record).toBeVisible();
  await expect(record).toContainText("Meridian EM Debt Mandate Proposal v2");
  await page.keyboard.press("Escape");
  await expect(record).toBeHidden();
  await expect(view).toBeFocused();
});

test("what the sources do not say is listed as a gap, never filled in", async ({ page }) => {
  await open(page, `/briefs/${ACCOUNTS.baobab}`);
  await expect(heading(page, "Brief: Baobab Family Office")).toBeVisible();
  await expect(page.locator("main")).toContainText("5 sourced points · 4 open gaps");
  await expect(page.locator("main")).not.toContainText("· meeting"); // no meeting on record, so none is shown

  const gaps = region(page, "Open gaps");
  await expect(gaps.getByRole("listitem")).toHaveText([
    "No upcoming meeting recorded in CRM.",
    "No decision-maker identified among CRM contacts.",
    "No past decision recorded for deal 'Global Equity SMA' (deal_102).",
    "No external company/market notes found for this account.",
  ]);
  for (const empty of ["Market & company notes", "Open questions"]) {
    await expect(region(page, empty)).toContainText("Nothing in the connected sources for this section.");
    await expect(region(page, empty).getByRole("listitem")).toHaveCount(0);
  }

  // The assistant answers from the same list, for the account on screen.
  await page.getByRole("button", { name: "Ask about gaps" }).click();
  const reply = page.getByTestId("assistant-message").last();
  await expect(reply).toContainText("4 gaps in what the sources tell us about Baobab Family Office. These are listed rather than guessed.");
  await expect(reply).toContainText("No decision-maker identified among CRM contacts.");
});

test("regenerating a brief asks first, says what it will do, and is recorded with the person's name", async ({ page, request }) => {
  await open(page, `/briefs/${ACCOUNTS.meridian}`);
  const before = (await (await page.request.get(`/api/briefs/${ACCOUNTS.meridian}`)).json()) as BriefBody;
  const draftsBefore = ((await (await page.request.get("/api/drafts")).json()) as DraftRow[]).map((d) => d.id).sort();
  const runs: string[] = [];
  page.on("request", (r) => {
    if (r.method() === "POST" && r.url().endsWith(`/api/accounts/${ACCOUNTS.meridian}/run`)) runs.push(r.url());
  });

  const button = page.getByRole("button", { name: "Regenerate brief" });
  await button.click();
  const confirm = dialog(page, "Regenerate the brief for Meridian Pension Fund?");
  await expect(confirm).toContainText("This re-reads the connected sources for this account and writes a brief in which every point cites its source.");
  await expect(confirm).toContainText("If a follow-up looks overdue it also queues a draft for your review.");
  await expect(confirm).toContainText("The brief is built by rules on this server; no model is called and nothing is sent to the client.");

  // Cancelling does nothing at all.
  await confirm.getByRole("button", { name: "Cancel" }).click();
  await expect(confirm).toBeHidden();
  await expect(button).toBeFocused();
  expect(runs).toEqual([]);

  await button.click();
  await confirm.getByRole("button", { name: "Generate brief" }).click();
  await expect(toast(page, "Brief for Meridian Pension Fund generated.")).toBeVisible();
  await expect(confirm).toBeHidden();
  expect(runs).toHaveLength(1);

  // The page now shows the new run; the drafts already awaiting review were not duplicated.
  const after = (await (await page.request.get(`/api/briefs/${ACCOUNTS.meridian}`)).json()) as BriefBody;
  expect(after.run_id).not.toBe(before.run_id);
  await expect(region(page, "Sources used (17)")).toContainText(`Run reference ${after.run_id}.`);
  const draftsAfter = ((await (await page.request.get("/api/drafts")).json()) as DraftRow[]).map((d) => d.id).sort();
  expect(draftsAfter).toEqual(draftsBefore);

  const trail = await auditTrail(request);
  const mine = trail.filter((e) => e.run_id === after.run_id);
  expect(mine.find((e) => e.event === "run_started")).toMatchObject({ user: USERS.demo, accounts: [ACCOUNTS.meridian], llm: false });
  expect(mine.find((e) => e.event === "run_requested")).toMatchObject({ user: USERS.demo, account_id: ACCOUNTS.meridian });
  expect(mine.map((e) => e.event)).toEqual(expect.arrayContaining(["tool_call", "run_finished"]));
  expect(trail.some((e) => e.event === "release_to_outbox")).toBe(false); // generating never releases anything
});

// ---------------------------------------------------------------- tasks
test("tasks lists what is overdue, open and done, and the reminders drafted for review", async ({ page }) => {
  await open(page, "/tasks");
  await expect(heading(page, "Tasks")).toBeVisible();
  await expect(page.locator("main")).toContainText("Tasks are read-only here: update them in the CRM.");
  await expect(page.locator("main").getByRole("status").filter({ hasText: "action item" })).toHaveText("2 action items, 1 overdue");

  const overdue = region(page, /^Overdue/);
  await expect(overdue.getByRole("heading", { level: 2 })).toHaveText("Overdue 1");
  await expect(overdue.getByRole("listitem")).toHaveCount(1);
  await expect(overdue.getByRole("listitem")).toContainText("Send ESG screening methodology note to Meridian");
  await expect(overdue.getByRole("listitem")).toContainText("Due 25 Nov 2026 · Yours");
  await expect(overdue.getByRole("listitem")).toContainText("5 days overdue");
  await expect(region(page, /^Open/)).toContainText("No other open items.");
  const done = region(page, /^Completed/);
  await expect(done.getByRole("listitem")).toContainText("Share sample SMA reporting pack");
  await expect(done.getByRole("listitem")).toContainText("Done");

  // Tasks come from the CRM and cannot be changed here: the only controls are links and the filter.
  await expect(overdue.getByRole("button")).toHaveCount(0);
  await expect(done.getByRole("button")).toHaveCount(0);

  const reminders = region(page, /^Reminders drafted for you/);
  await expect(reminders.getByRole("listitem")).toHaveCount(2);
  await expect(reminders.getByRole("listitem").first()).toContainText("Internal reminder · Meridian Pension Fund · version 1");
  await expect(reminders.getByRole("listitem").first()).toContainText("Awaiting review");
  await reminders.getByRole("link", { name: "Overdue: Send ESG screening methodology note to Meridian" }).click();
  await expect(heading(page, "Overdue: Send ESG screening methodology note to Meridian")).toBeVisible();
  await expect(page.getByTestId("save-state")).toHaveText("Saved · version 1");
});

test("an administrator sees everyone's tasks and can narrow them to their own", async ({ page }) => {
  await open(page, "/tasks", USERS.lead);
  const count = page.locator("main").getByRole("status").filter({ hasText: "action item" });
  await expect(count).toHaveText("3 action items, 1 overdue");
  await expect(region(page, /^Overdue/).getByRole("listitem")).toContainText(`Owner: ${USERS.demo}`);
  const openItems = region(page, /^Open/);
  await expect(openItems.getByRole("listitem")).toContainText("Circulate revised fee schedule to Northwind");
  await expect(openItems.getByRole("listitem")).toContainText(`Due 3 Dec 2026 · Owner: ${USERS.second}`);

  const mine = page.getByRole("checkbox", { name: "Only items I own" });
  await mine.focus();
  await page.keyboard.press("Space");
  await expect(mine).toBeChecked();
  await expect(count).toHaveText("0 action items");
  await expect(region(page, /^Overdue/)).toContainText("Nothing is overdue");
  await expect(region(page, /^Open/)).toContainText("No other open items.");
  await expect(region(page, /^Completed/)).toHaveCount(0);
  await expect(region(page, /^Reminders drafted for you/).getByRole("listitem")).toHaveCount(2); // reminders are not action items

  await mine.uncheck();
  await expect(count).toHaveText("3 action items, 1 overdue");
});

test("another relationship manager sees only their own tasks", async ({ page }) => {
  await open(page, "/tasks", USERS.second);
  await expect(page.locator("main").getByRole("status").filter({ hasText: "action item" })).toHaveText("1 action item");
  await expect(region(page, /^Overdue/)).toContainText("Nothing is overdue");
  const openItems = region(page, /^Open/);
  await expect(openItems.getByRole("listitem")).toHaveCount(1);
  await expect(openItems.getByRole("listitem")).toContainText("Circulate revised fee schedule to Northwind");
  await expect(openItems.getByRole("listitem")).toContainText("Due 3 Dec 2026 · Yours");
  await expect(region(page, /^Reminders drafted for you/)).toContainText("Reminders are drafted when a follow-up or an action needs chasing.");
  await expect(page.locator("main")).not.toContainText("Meridian");
  await expect(page.locator("main")).not.toContainText("Baobab");
});
