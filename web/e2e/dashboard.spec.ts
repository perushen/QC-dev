// The personal dashboard: what it shows each person, and what can be done from it.
import { USERS, dialog, expect, heading, open, test, toast } from "./fixtures";

const OVERDUE = "Complete overdue action for Meridian Pension Fund";
const VIEWS = "Follow up with Meridian Pension Fund: proposal is being read, but no reply";
const STALE = "Chase Meridian Pension Fund: your last email has had no reply";
const MEETING = "Prepare for your Meridian Pension Fund meeting";
const NO_MEETING = "No meeting scheduled with Baobab Family Office";

test("home shows the signed-in person's day: counts, priorities in order, and the lists behind them", async ({ page }) => {
  await open(page, "/");
  await expect(page).toHaveTitle("Home · Relationship Copilot");
  await expect(heading(page, "Good morning, Demo")).toBeVisible();
  const main = page.locator("main");
  await expect(main.getByText("Monday 30 November 2026 · 2 accounts you cover")).toBeVisible();

  const glance = main.getByRole("region", { name: "At a glance" });
  await expect(glance.getByRole("link")).toHaveText([
    /Upcoming meetings\s*1\s*Next: Meridian Pension Fund, in 2 days/,
    /Overdue actions\s*1\s*Oldest is 5 days late/,
    /Drafts awaiting review\s*3\s*Nothing is sent until you approve/,
    /Quiet relationships\s*1\s*No recent word from the client/,
  ]);

  // Most urgent first; the order is part of the advice.
  const priorities = main.getByRole("region", { name: /^Today's priorities/ });
  await expect(priorities.getByRole("heading", { level: 2 })).toHaveText(/Today's priorities\s*4/);
  await expect(priorities.getByRole("heading", { level: 3 })).toHaveText([OVERDUE, VIEWS, STALE, MEETING]);
  const first = priorities.getByRole("article", { name: OVERDUE });
  await expect(first).toContainText("High urgency");
  await expect(first).toContainText("5 days overdue, and you meet Meridian Pension Fund in 2 days");
  await expect(first.getByRole("link", { name: "Review reminder" })).toBeVisible();

  const also = main.getByRole("region", { name: /^Also worth a look/ });
  await expect(also.getByRole("heading", { level: 3 })).toHaveText([NO_MEETING, "Identify the decision-maker at Baobab Family Office"]);

  const meetings = main.getByRole("region", { name: /^Upcoming meetings/ });
  await expect(meetings.getByRole("listitem")).toContainText(["Meridian Pension Fund"]);
  await expect(meetings.getByRole("listitem")).toContainText(["2 Dec 2026, 16:00"]); // shown in the browser's time zone
  await expect(main.getByRole("region", { name: /^Overdue actions/ }).getByRole("listitem")).toContainText(["5 days overdue"]);
  await expect(main.getByRole("region", { name: /^Drafts awaiting review/ }).getByRole("listitem")).toHaveCount(3);
  await expect(main.getByRole("region", { name: /^Quiet relationships/ }).getByRole("listitem")).toContainText(["18 days quiet"]);
});

test("each count leads to the page that explains it", async ({ page }) => {
  await open(page, "/");
  const glance = page.getByRole("region", { name: "At a glance" });
  for (const [tile, title] of [
    [/^Upcoming meetings/, "Briefs"],
    [/^Overdue actions/, "Tasks"],
    [/^Drafts awaiting review/, "Drafts"],
    [/^Quiet relationships/, "Accounts"],
  ] as const) {
    await glance.getByRole("link", { name: tile }).click();
    await expect(heading(page, title)).toBeVisible();
    await page.goBack();
    await expect(heading(page, "Good morning, Demo")).toBeVisible();
  }
});

test("a recommendation's evidence opens the record it rests on", async ({ page }) => {
  await open(page, "/");
  const card = page.locator("main").getByRole("article", { name: MEETING });
  const source = card.getByRole("button", { name: /^Source:\s*Meridian Pension Fund/ });
  await source.click();
  const record = dialog(page, "Source record");
  await expect(record).toBeVisible();
  await expect(record.getByRole("heading", { level: 3 })).toHaveText("Meridian Pension Fund");
  await expect(record).toContainText("CRM account · client");
  await expect(record.getByRole("code")).toHaveText("acc_001");
  await page.keyboard.press("Escape");
  await expect(record).toBeHidden();
  await expect(source).toBeFocused(); // closing puts the reader back where they were
});

test("more evidence than fits is one click away", async ({ page }) => {
  await open(page, "/");
  const card = page.locator("main").getByRole("article", { name: VIEWS });
  await expect(card.getByRole("button", { name: /^Source:/ })).toHaveCount(3);
  await card.getByRole("button", { name: "+2 more" }).click();
  await expect(card.getByRole("button", { name: /^Source:/ })).toHaveCount(5);
});

test("“Why?” explains a recommendation with the rule and the records behind it", async ({ page }) => {
  await open(page, "/");
  await page.locator("main").getByRole("article", { name: MEETING }).getByRole("button", { name: "Why?" }).click();
  const assistant = page.getByRole("complementary", { name: "Assistant" });
  await expect(assistant).toBeVisible();
  await expect(assistant.getByText(`Here is why "${MEETING}" is recommended. Each step links to the record it comes from.`)).toBeVisible();
  await expect(assistant.getByText("How this was worked out")).toBeVisible();
  const steps = assistant.getByRole("log").getByRole("list").last().getByRole("listitem");
  await expect(steps.first()).toHaveText(/^Rule: a meeting inside the next 72 hours/);
  await expect(steps).toContainText(["Urgency is medium: Meeting in 2 days."]);
  // The explanation is computed from the user's records, and says so.
  await expect(assistant.getByText(/Computed from your data · no model call/)).toBeVisible();
});

test("a recommendation can be snoozed, and the snooze undone", async ({ page }) => {
  await open(page, "/");
  const main = page.locator("main");
  const card = main.getByRole("article", { name: MEETING });
  await card.getByRole("button", { name: "Snooze" }).click();
  const menu = page.getByRole("menu", { name: "Snooze" });
  await expect(menu.getByRole("menuitem")).toHaveText(["For 1 day (your default)", "For 3 days", "For 1 week"]);
  await menu.getByRole("menuitem", { name: "For 1 day (your default)" }).click();

  await expect(toast(page, "Snoozed for 1 day. It will come back on its own.")).toBeVisible();
  await expect(card).toHaveCount(0);
  await expect(main.getByRole("heading", { level: 2, name: /^Today's priorities/ })).toHaveText(/3/);

  await page.getByRole("region", { name: "Notifications" }).getByRole("button", { name: "Undo" }).click();
  await expect(card).toBeVisible();
  await expect(main.getByRole("heading", { level: 2, name: /^Today's priorities/ })).toHaveText(/4/);
  // The undo is real, not cosmetic: a reload shows the same thing.
  await page.reload();
  await expect(main.getByRole("article", { name: MEETING })).toBeVisible();
});

test("the snooze menu works from the keyboard", async ({ page }) => {
  await open(page, "/");
  const card = page.locator("main").getByRole("article", { name: MEETING });
  const snooze = card.getByRole("button", { name: "Snooze" });
  await snooze.focus();
  await page.keyboard.press("Enter");
  const menu = page.getByRole("menu", { name: "Snooze" });
  await expect(menu.getByRole("menuitem").first()).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(menu.getByRole("menuitem", { name: "For 3 days" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();
  await expect(snooze).toBeFocused();
  await expect(card).toBeVisible(); // Escape chose nothing
});

test("hidden recommendations are listed in Settings and can be brought back", async ({ page }) => {
  await open(page, "/");
  const main = page.locator("main");
  await main.getByRole("article", { name: MEETING }).getByRole("button", { name: "Snooze" }).click();
  await page.getByRole("menuitem", { name: "For 1 day (your default)" }).click();
  await expect(main.getByRole("article", { name: MEETING })).toHaveCount(0);
  await main.getByRole("article", { name: NO_MEETING }).getByRole("button", { name: "Dismiss" }).click();
  await expect(toast(page, "Dismissed. You can bring it back from Settings.")).toBeVisible();
  await expect(main.getByRole("article", { name: NO_MEETING })).toHaveCount(0);

  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Settings" }).click();
  const hidden = page.getByRole("region", { name: /^Hidden recommendations/ });
  await expect(hidden.getByRole("heading", { level: 2 })).toHaveText("Hidden recommendations (2)");
  await expect(hidden.getByRole("article", { name: MEETING })).toContainText("Snoozed until 1 Dec 2026, 11:00");
  await expect(hidden.getByRole("article", { name: NO_MEETING })).toContainText("Dismissed");

  await hidden.getByRole("article", { name: NO_MEETING }).getByRole("button", { name: "Restore" }).click();
  await expect(hidden.getByRole("heading", { level: 2 })).toHaveText("Hidden recommendations (1)");
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Home" }).click();
  await expect(main.getByRole("article", { name: NO_MEETING })).toBeVisible();
  await expect(main.getByRole("article", { name: MEETING })).toHaveCount(0); // still snoozed
});

test("“Ask what to focus on” opens the assistant with today's priorities", async ({ page }) => {
  await open(page, "/");
  await page.getByRole("button", { name: "Ask what to focus on" }).click();
  const assistant = page.getByRole("complementary", { name: "Assistant" });
  await expect(assistant.getByText(/^4 items need your attention\. The most urgent is "Complete overdue action for Meridian Pension Fund"/)).toBeVisible();
  await expect(assistant.getByRole("article")).toHaveCount(4);
});

test("someone with nothing pressing is told so, and sees only their own accounts", async ({ page }) => {
  await open(page, "/", USERS.second);
  await expect(heading(page, "Good morning, Second")).toBeVisible();
  const main = page.locator("main");
  await expect(main.getByText("Monday 30 November 2026 · 1 account you cover")).toBeVisible();
  await expect(main.getByRole("region", { name: /^Today's priorities/ })).toContainText("You're up to date");
  await expect(main.getByRole("article")).toHaveCount(0);
  await expect(main.getByRole("region", { name: /^Upcoming meetings/ })).toContainText("Northwind Endowment");
  await expect(main.getByRole("region", { name: /^Upcoming meetings/ })).toContainText("4 Dec 2026, 18:00");
  await expect(main).not.toContainText("Meridian");
  await expect(main).not.toContainText("Baobab");
  await expect(page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: /^Drafts/ })).toHaveText("Drafts");
});

test("an administrator sees the whole team's accounts", async ({ page }) => {
  await open(page, "/", USERS.lead);
  await expect(heading(page, "Good morning, Team")).toBeVisible();
  await expect(page.locator("main").getByText("Monday 30 November 2026 · 3 accounts across the team")).toBeVisible();
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Accounts" }).click();
  await expect(page.locator("main").getByText("Every account across the team.")).toBeVisible();
  for (const name of ["Meridian Pension Fund", "Baobab Family Office", "Northwind Endowment"]) {
    await expect(page.locator("main").getByRole("link", { name })).toBeVisible();
  }
});
