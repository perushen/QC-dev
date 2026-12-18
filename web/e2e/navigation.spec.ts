// Getting around: the eight sections, the keyboard, search, and addresses that lead nowhere.
import { ACCOUNTS, dialog, expect, heading, open, test } from "./fixtures";

const SECTIONS: [link: string | RegExp, h1: string, title: string, path: RegExp][] = [
  ["Accounts", "Accounts", "Accounts", /\/accounts$/],
  ["Briefs", "Briefs", "Briefs", /\/briefs$/],
  [/^Drafts/, "Drafts", "Drafts", /\/drafts$/],
  [/^Tasks/, "Tasks", "Tasks", /\/tasks$/],
  ["Assistant", "Assistant", "Assistant", /\/assistant$/],
  ["Analytics", "Analytics", "Analytics", /\/analytics$/],
  ["Settings", "Settings", "Settings", /\/settings$/],
  ["Home", "Good morning, Demo", "Home", /\/$/],
];

test("every section opens from the navigation with one main heading, its own title and a current-page marker", async ({ page }) => {
  await open(page, "/");
  const nav = page.getByRole("navigation", { name: "Main" });
  await expect(nav.getByRole("link")).toHaveText([
    "Home", "Accounts", "Briefs", /^Drafts\s*3$/, /^Tasks\s*1$/, "Assistant", "Analytics", "Settings",
  ]);
  await expect(nav.getByRole("link", { name: "Drafts 3 awaiting review" })).toBeVisible(); // the badge is read out in words
  await expect(nav.getByRole("link", { name: "Tasks 1 overdue" })).toBeVisible();
  await expect(nav.getByText("Draft-only. Nothing is sent without your approval.")).toBeVisible();

  for (const [link, h1, title, path] of SECTIONS) {
    await nav.getByRole("link", { name: link }).click();
    await expect(heading(page, h1)).toBeVisible();
    await expect(page.getByRole("heading", { level: 1 })).toHaveCount(1);
    await expect(page).toHaveTitle(`${title} · Relationship Copilot`);
    await expect(page).toHaveURL(path);
    await expect(nav.locator("[aria-current='page']")).toHaveText(typeof link === "string" ? link : /^(Drafts|Tasks)/);
  }
});

test("after moving to a page, the keyboard starts from that page's heading", async ({ page }) => {
  await open(page, "/");
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Accounts" }).click();
  await expect(heading(page, "Accounts")).toBeFocused();
  const filter = page.getByRole("searchbox", { name: "Filter accounts" });
  await expect(filter).toBeVisible(); // the list has loaded; the heading still has focus
  await expect(heading(page, "Accounts")).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(filter).toBeFocused();
});

test("the skip link is the first stop and jumps past the navigation", async ({ page }) => {
  await open(page, "/accounts");
  const skip = page.getByRole("link", { name: "Skip to main content" });
  await skip.focus();
  await expect(skip).toBeInViewport(); // hidden until it has focus, then plainly visible
  await page.keyboard.press("Enter");
  await expect(page.locator("#main")).toBeFocused();
  await expect(page.getByRole("searchbox", { name: "Filter accounts" })).toBeVisible();
  await page.keyboard.press("Tab");
  await expect(page.getByRole("searchbox", { name: "Filter accounts" })).toBeFocused();
});

test("single-key shortcuts move between sections, focus search and open the assistant", async ({ page }) => {
  await open(page, "/");
  await expect(heading(page, "Good morning, Demo")).toBeFocused();

  await page.keyboard.press("g");
  await page.keyboard.press("d");
  await expect(heading(page, "Drafts")).toBeVisible();
  await page.keyboard.press("g");
  await page.keyboard.press("t");
  await expect(heading(page, "Tasks")).toBeVisible();
  await page.keyboard.press("g");
  await page.keyboard.press("h");
  await expect(heading(page, "Good morning, Demo")).toBeVisible();

  const assistantButton = page.getByRole("button", { name: "Assistant", exact: true });
  await expect(assistantButton).toHaveAttribute("aria-pressed", "false");
  await page.keyboard.press("a");
  await expect(page.getByRole("complementary", { name: "Assistant" })).toBeVisible();
  await expect(assistantButton).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByLabel("Message the assistant")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("complementary", { name: "Assistant" })).toBeHidden();
  await expect(assistantButton).toBeFocused(); // closing hands focus back to where it was opened from

  await page.keyboard.press("/");
  await expect(page.getByRole("combobox", { name: "Search accounts, contacts, documents and drafts" })).toBeFocused();
});

test("“?” lists the shortcuts, and the list closes with Escape", async ({ page }) => {
  await open(page, "/");
  await page.keyboard.press("?");
  const help = dialog(page, "Keyboard shortcuts");
  await expect(help).toBeVisible();
  await expect(help.getByRole("row", { name: /Go to Drafts/ })).toHaveText(/g\s*then\s*d/);
  await expect(help.getByRole("row", { name: /Search \(works while typing\)/ })).toHaveText(/Ctrl\s*\+\s*K/);
  await expect(help.getByRole("row", { name: /Save the draft being edited/ })).toHaveText(/Ctrl\s*\+\s*S/);

  // Shortcuts never act behind an open dialog.
  await page.keyboard.press("g");
  await page.keyboard.press("d");
  await expect(heading(page, "Good morning, Demo")).toBeVisible();
  await expect(help).toBeVisible();

  await page.keyboard.press("Escape");
  await expect(help).toBeHidden();
  // The same list is reachable without knowing the key.
  await page.getByRole("button", { name: "Account menu for Demo User" }).click();
  await page.getByRole("menuitem", { name: "Keyboard shortcuts" }).click();
  await expect(help).toBeVisible();
});

test("letters typed into a box are text, never shortcuts", async ({ page }) => {
  await open(page, "/");
  const search = page.getByRole("combobox", { name: "Search accounts, contacts, documents and drafts" });
  await search.focus();
  await page.keyboard.type("gd a?");
  await expect(search).toHaveValue("gd a?");
  await expect(heading(page, "Good morning, Demo")).toBeVisible();
  await expect(dialog(page, "Keyboard shortcuts")).toBeHidden();
  await expect(page.getByRole("complementary", { name: "Assistant" })).toBeHidden();

  // Ctrl+K is the one shortcut that works from inside a text box.
  await page.getByRole("button", { name: "Assistant", exact: true }).click();
  const message = page.getByLabel("Message the assistant");
  await message.fill("g d");
  await page.keyboard.press("Control+k");
  await expect(search).toBeFocused();
  await expect(message).toHaveValue("g d");
});

test("the keyboard works from the first instant the page exists", async ({ page }) => {
  // Press "/" the moment the top bar is in the page, before the browser has even painted it. Nobody
  // is that fast, but a shortcut that only starts working "a little later" is how a keystroke gets
  // lost on a slow machine: the heading must already have focus and the shortcuts must already be
  // listening when the page first shows.
  await page.addInitScript(() => {
    const seen = { pressed: false, focusBefore: "", focusAfter: "" };
    (window as unknown as { __firstKey: typeof seen }).__firstKey = seen;
    new MutationObserver((_, observer) => {
      const box = document.querySelector('[role="combobox"]');
      if (!box) return;
      observer.disconnect();
      const where = () => (document.activeElement === box ? "search" : (document.activeElement?.tagName ?? ""));
      seen.focusBefore = where();
      (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent("keydown", { key: "/", bubbles: true, cancelable: true }));
      seen.pressed = true;
      seen.focusAfter = where();
    }).observe(document, { childList: true, subtree: true });
  });
  await open(page, "/");
  const seen = await page.evaluate(() => (window as unknown as { __firstKey: unknown }).__firstKey);
  expect(seen).toEqual({ pressed: true, focusBefore: "H1", focusAfter: "search" });
  await expect(page.getByRole("combobox", { name: "Search accounts, contacts, documents and drafts" })).toBeFocused();
});

test("a page that finishes loading leaves the caret where the person put it", async ({ page }) => {
  await open(page, "/accounts");
  // Hold the account's data back, as a slow connection would.
  let release!: () => void;
  const held = new Promise<void>((resolve) => { release = resolve; });
  await page.route(`**/api/accounts/${ACCOUNTS.meridian}`, async (route) => {
    await held;
    await route.continue();
  });
  await page.locator("main").getByRole("link", { name: "Meridian Pension Fund" }).click();
  await expect(heading(page, "Account")).toBeFocused(); // the stand-in heading, while the account loads

  // They do not wait: "/" and a search, typed while the page is still loading.
  const search = page.getByRole("combobox", { name: "Search accounts, contacts, documents and drafts" });
  await page.keyboard.press("/");
  await page.keyboard.type("bao");
  await expect(search).toHaveValue("bao");

  release();
  await expect(heading(page, "Meridian Pension Fund")).toBeVisible();
  // The account arrived with its own heading. The caret stays in the box, and what is typed next
  // is still text: the "a" below would open the assistant if focus had moved to the page.
  await expect(search).toBeFocused();
  await page.keyboard.type("bab");
  await expect(search).toHaveValue("baobab");
  await expect(page.getByRole("button", { name: "Assistant", exact: true })).toHaveAttribute("aria-pressed", "false");
});

test("search finds accounts, documents, tasks and drafts, and works from the keyboard", async ({ page }) => {
  await open(page, "/");
  const search = page.getByRole("combobox", { name: "Search accounts, contacts, documents and drafts" });
  await page.keyboard.press("/");
  await page.keyboard.type("mer");
  const results = page.getByRole("listbox", { name: "Search results" });
  await expect(results.getByRole("option")).toHaveText([
    /Meridian Pension Fund\s*Account · Client/,
    /Meridian EM Debt Mandate Proposal v2\s*Document · Proposal · Meridian Pension Fund/,
    /Meridian relationship memo 2026-Q3\s*Document · Memo · Meridian Pension Fund/,
    /Send ESG screening methodology note to Meridian\s*Task · Due 25 Nov 2026 · Meridian Pension Fund/,
    /Follow up with Meridian Pension Fund by 2 Dec 2026\s*Draft · Awaiting review · Meridian Pension Fund/,
    /Overdue: Send ESG screening methodology note to Meridian\s*Draft · Awaiting review · Meridian Pension Fund/,
  ]);
  await expect(search).toHaveAttribute("aria-expanded", "true");
  await expect(results.getByRole("option").first()).toHaveAttribute("aria-selected", "true");

  // Arrow keys move the highlight (and wrap); Enter opens the highlighted result.
  await page.keyboard.press("ArrowUp");
  await expect(results.getByRole("option").last()).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  await expect(results.getByRole("option").nth(4)).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("Enter");
  await expect(heading(page, "Follow up with Meridian Pension Fund by 2 Dec 2026")).toBeVisible();
  await expect(page).toHaveURL(/\/drafts\/drf_/);
  await expect(search).toHaveValue("");

  await search.fill("meridian pension");
  await results.getByRole("option", { name: /Meridian Pension Fund\s*Account/ }).click();
  await expect(heading(page, "Meridian Pension Fund")).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`/accounts/${ACCOUNTS.meridian}$`));
});

test("search says when nothing matches, and Escape clears then leaves the box", async ({ page }) => {
  await open(page, "/");
  const search = page.getByRole("combobox", { name: "Search accounts, contacts, documents and drafts" });
  await search.fill("zebra crossing");
  await expect(page.getByText("Nothing in your accounts matches “zebra crossing”.")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(search).toHaveValue("");
  await expect(search).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(search).not.toBeFocused();
});

test("an address that leads nowhere says so and offers the way back", async ({ page }) => {
  await open(page, "/reports/2026/q4");
  await expect(heading(page, "Page not found")).toBeVisible();
  await expect(page.locator("main")).toContainText("There is nothing at this address");
  await expect(page.getByRole("navigation", { name: "Main" })).toBeVisible(); // still inside the application
  await page.locator("main").getByRole("link", { name: "Go to Home" }).click();
  await expect(heading(page, "Good morning, Demo")).toBeVisible();
});

test("an account's sections are tabs that work with the arrow keys and survive a reload", async ({ page }) => {
  await open(page, `/accounts/${ACCOUNTS.meridian}`);
  await expect(heading(page, "Meridian Pension Fund")).toBeVisible();
  const tabs = page.getByRole("tablist", { name: "Account sections" });
  await expect(tabs.getByRole("tab")).toHaveText([/^Overview$/, /^Timeline\s*13$/, /^Documents & notes\s*4$/, /^Actions & drafts\s*4$/]);
  await expect(tabs.getByRole("tab", { name: "Overview" })).toHaveAttribute("aria-selected", "true");
  // Identifiers in CRM notes are masked before they are shown.
  await expect(page.getByRole("region", { name: "CRM notes" })).toContainText("Settlement account on file: [ACCOUNT_NO_1]");

  await tabs.getByRole("tab", { name: "Overview" }).focus();
  await page.keyboard.press("ArrowRight");
  const timeline = tabs.getByRole("tab", { name: /^Timeline/ });
  await expect(timeline).toBeFocused();
  await expect(timeline).toHaveAttribute("aria-selected", "true");
  await expect(page.getByRole("tabpanel", { name: /^Timeline/ })).toBeVisible();
  await expect(page).toHaveURL(/\?tab=timeline$/);

  await page.keyboard.press("End");
  await expect(tabs.getByRole("tab", { name: /^Actions & drafts/ })).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("ArrowRight"); // wraps to the first
  await expect(tabs.getByRole("tab", { name: "Overview" })).toHaveAttribute("aria-selected", "true");

  await tabs.getByRole("tab", { name: /^Documents & notes/ }).click();
  await page.reload();
  await expect(page.getByRole("tab", { name: /^Documents & notes/ })).toHaveAttribute("aria-selected", "true");
  await expect(page.getByRole("tabpanel")).toContainText("Meridian EM Debt Mandate Proposal v2");
  await expect(page.getByRole("tabpanel")).toContainText("4 client views");
});

test("the accounts list filters as you type", async ({ page }) => {
  await open(page, "/accounts");
  const main = page.locator("main");
  await expect(main.getByText("The accounts you own or cover. Other accounts are not visible to you.")).toBeVisible();
  const count = main.getByRole("status").filter({ hasText: /accounts?$/ });
  await expect(count).toHaveText("2 accounts");
  await main.getByRole("searchbox", { name: "Filter accounts" }).fill("baobab");
  await expect(count).toHaveText("1 account");
  await expect(main.getByRole("link", { name: "Baobab Family Office" })).toBeVisible();
  await expect(main.getByRole("link", { name: "Meridian Pension Fund" })).toHaveCount(0);
  await main.getByRole("searchbox", { name: "Filter accounts" }).fill("no such client");
  await expect(count).toHaveText("0 accounts");
  await expect(main.getByText("Nothing matches “no such client”.")).toBeVisible();
  await main.getByRole("button", { name: "Clear filter" }).click();
  await expect(count).toHaveText("2 accounts");
});
