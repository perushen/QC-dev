// The same application on a phone, a small laptop and a desktop: nothing scrolls sideways, and
// whatever covers the page keeps keyboard focus to itself.
import type { Page } from "@playwright/test";
import { ACCOUNTS, FOLLOW_UP, draftBySubject, expect, fitsWidth, heading, open, test } from "./fixtures";

/** Press Tab `times` times and name every control that took focus outside the areas matching
 * `allowed`. (Between the last control and the first, focus passes through the browser's own
 * toolbar, where the page reports no focused control; that is the normal cycle, not an escape.) */
async function tabStaysInside(page: Page, allowed: string, times: number): Promise<string[]> {
  const escaped: string[] = [];
  let reached = 0;
  for (let i = 0; i < times; i += 1) {
    await page.keyboard.press("Tab");
    const where = await page.evaluate((sel) => {
      const a = document.activeElement as HTMLElement | null;
      if (!a || a === document.body) return null;
      return a.closest(sel) ? "" : (a.getAttribute("aria-label") || a.textContent || a.tagName).trim().slice(0, 40);
    }, allowed);
    if (where === "") reached += 1;
    else if (where) escaped.push(where);
  }
  expect(reached, "Tab reached controls inside the allowed area").toBeGreaterThan(times / 2);
  return escaped;
}

const box = async (page: Page, selector: string) => {
  const b = await page.locator(selector).boundingBox();
  if (!b) throw new Error(`${selector} has no box`);
  return b;
};

test.describe("on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

  test("no page scrolls sideways", async ({ page }) => {
    await page.goto("/login");
    await expect(heading(page, "Sign in")).toBeVisible();
    expect(await fitsWidth(page), "/login").toBe(true);

    await open(page, "/");
    const draft = await draftBySubject(page, FOLLOW_UP);
    for (const path of [
      "/", "/accounts", `/accounts/${ACCOUNTS.meridian}`, `/accounts/${ACCOUNTS.meridian}?tab=timeline`, "/briefs",
      `/briefs/${ACCOUNTS.meridian}`, "/drafts", `/drafts/${draft.id}`, "/tasks", "/analytics", "/settings", "/assistant", "/nowhere",
    ]) {
      await page.goto(path);
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
      await expect(page.locator(".skeleton")).toHaveCount(0); // content has replaced the placeholders
      expect(await fitsWidth(page), path).toBe(true);
    }
  });

  test("the navigation is a drawer that holds focus while open and gives it back when closed", async ({ page }) => {
    await open(page, "/");
    const nav = page.getByRole("navigation", { name: "Main" });
    const menu = page.getByRole("button", { name: "Open menu" });
    await expect(nav.getByRole("link", { name: "Accounts" })).toBeHidden(); // closed: not on screen, not in the Tab order
    await expect(menu).toHaveAttribute("aria-expanded", "false");

    await menu.click();
    await expect(nav.getByRole("link", { name: "Accounts" })).toBeVisible();
    await expect(menu).toHaveAttribute("aria-expanded", "true");
    await expect(page.getByRole("button", { name: "Close menu" })).toBeFocused();
    await expect(page.locator(".shell__body")).toHaveAttribute("inert", ""); // the page behind is out of reach
    expect(await tabStaysInside(page, "nav.side", 14), "focus left the open drawer").toEqual([]);

    await page.keyboard.press("Escape");
    await expect(nav.getByRole("link", { name: "Accounts" })).toBeHidden();
    await expect(menu).toBeFocused();
    await expect(page.locator(".shell__body")).not.toHaveAttribute("inert", "");

    // Choosing a page closes the drawer and goes there.
    await menu.click();
    await nav.getByRole("link", { name: /^Drafts/ }).click();
    await expect(heading(page, "Drafts")).toBeVisible();
    await expect(nav.getByRole("link", { name: "Accounts" })).toBeHidden();

    // Tapping outside closes it too.
    await menu.click();
    await page.mouse.click(370, 600);
    await expect(nav.getByRole("link", { name: "Accounts" })).toBeHidden();
  });

  test("the assistant takes the whole screen and keeps focus to itself", async ({ page }) => {
    await open(page, "/");
    const toggle = page.getByRole("button", { name: "Assistant", exact: true });
    await toggle.click();
    const panel = page.getByTestId("assistant");
    await expect(panel).toBeVisible();
    const b = await box(page, "[data-testid='assistant']");
    expect(Math.round(b.x)).toBe(0);
    expect(Math.round(b.width)).toBe(390);
    expect(Math.round(b.y)).toBe(0); // it covers the top bar as well

    // Everything it covers is out of the Tab order and hidden from screen readers.
    await expect(page.locator("header.top")).toHaveAttribute("inert", "");
    await expect(page.locator("#main")).toHaveAttribute("inert", "");
    await expect(page.getByLabel("Message the assistant")).toBeFocused();
    // (The skip link stays available and, while the assistant is open, leads into it.)
    await expect(page.locator("a.skip")).toHaveText("Skip to the assistant");
    expect(await tabStaysInside(page, "[data-testid='assistant'], a.skip", 16), "focus left the full-screen assistant").toEqual([]);
    expect(await fitsWidth(page)).toBe(true);

    await page.getByLabel("Message the assistant").fill("What should I focus on today?");
    await page.getByLabel("Message the assistant").press("Enter");
    await expect(page.getByTestId("assistant-message")).toHaveCount(1);
    expect(await fitsWidth(page), "with an answer on screen").toBe(true);

    await page.getByRole("button", { name: "Close assistant" }).click();
    await expect(panel).toBeHidden();
    await expect(toggle).toBeFocused();
    await expect(page.locator("header.top")).not.toHaveAttribute("inert", "");
    await expect(page.locator("#main")).not.toHaveAttribute("inert", "");
  });

  test("a draft can be edited, saved and approved with the on-screen controls", async ({ page }) => {
    await open(page, "/drafts");
    await page.getByRole("link", { name: FOLLOW_UP }).click();
    await expect(heading(page, FOLLOW_UP)).toBeVisible();
    await page.getByLabel("Message", { exact: true }).fill("Hi Sarah,\n\nShort and to the point.\n\nBest");
    await expect(page.getByRole("button", { name: "Approve", exact: true })).toBeDisabled();
    await page.getByRole("button", { name: "Save changes" }).tap();
    await expect(page.getByTestId("save-state")).toHaveText("Saved · version 2");
    await page.getByRole("button", { name: "Approve", exact: true }).tap();
    const confirm = page.getByRole("dialog", { name: "Approve version 2?" });
    await expect(confirm).toBeVisible();
    const d = await confirm.boundingBox();
    expect(d!.x).toBeGreaterThanOrEqual(0);
    expect(d!.x + d!.width).toBeLessThanOrEqual(390); // the question fits the screen
    await confirm.getByRole("button", { name: "Approve" }).tap();
    await expect(page.locator("main")).toContainText("Approved by Demo User at version 2.");
    expect(await fitsWidth(page)).toBe(true);
  });
});

test.describe("on a small laptop or tablet", () => {
  test.use({ viewport: { width: 900, height: 700 } });

  test("the navigation shrinks to icons that keep their names", async ({ page }) => {
    await open(page, "/");
    const nav = page.getByRole("navigation", { name: "Main" });
    expect((await box(page, "nav.side")).width).toBeLessThan(80);
    await expect(page.getByRole("button", { name: "Open menu" })).toBeHidden(); // no drawer at this width
    for (const name of ["Home", "Accounts", "Briefs", "Assistant", "Analytics", "Settings"]) {
      await expect(nav.getByRole("link", { name, exact: true })).toHaveAttribute("title", name); // named for hover and for screen readers
    }
    await nav.getByRole("link", { name: /^Tasks/ }).click();
    await expect(heading(page, "Tasks")).toBeVisible();
    expect(await fitsWidth(page)).toBe(true);
  });

  test("the assistant floats over the page, which cannot be reached until it is closed", async ({ page }) => {
    await open(page, "/");
    const toggle = page.getByRole("button", { name: "Assistant", exact: true });
    await toggle.click();
    await expect(page.getByTestId("assistant")).toBeVisible();
    await expect(page.locator("#main")).toHaveAttribute("inert", "");
    await expect(page.locator("header.top")).not.toHaveAttribute("inert", ""); // the top bar is still in view and in use
    const panel = await box(page, "[data-testid='assistant']");
    const top = await box(page, "header.top");
    expect(panel.y).toBeGreaterThanOrEqual(top.y + top.height - 1); // below the top bar, not over it

    // Focus moves between the panel, the top bar and the navigation rail; never onto the covered page.
    expect(await tabStaysInside(page, "[data-testid='assistant'], header.top, nav.side, a.skip", 40), "focus reached the covered page").toEqual([]);

    // Clicking the dimmed page closes the panel.
    await page.mouse.click(120, 400);
    await expect(page.getByTestId("assistant")).toBeHidden();
    await expect(page.locator("#main")).not.toHaveAttribute("inert", "");
    await expect(heading(page, "Good morning, Demo")).toBeVisible();
  });
});

test.describe("on a desktop", () => {
  test("the assistant docks beside the page and both stay in use", async ({ page }) => {
    await open(page, "/");
    await expect(page.getByRole("navigation", { name: "Main" }).getByText("Accounts")).toBeVisible(); // full labels
    await page.getByRole("button", { name: "Assistant", exact: true }).click();
    await expect(page.getByTestId("assistant")).toBeVisible();
    await expect(page.locator("#main")).not.toHaveAttribute("inert", "");
    await expect(page.locator(".shell__scrim--sheet")).toHaveCount(0);
    const main = await box(page, "#main");
    const panel = await box(page, "[data-testid='assistant']");
    expect(main.x + main.width).toBeLessThanOrEqual(panel.x + 1); // side by side, no overlap
    expect(await fitsWidth(page)).toBe(true);

    // The page is still live beside the open panel.
    await page.locator("main").getByRole("link", { name: /^Drafts awaiting review/ }).click();
    await expect(heading(page, "Drafts")).toBeVisible();
    await expect(page.getByTestId("assistant")).toBeVisible();
  });

  test("narrowing and widening the window never strands the page behind a closed drawer", async ({ page }) => {
    await open(page, "/");
    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByRole("button", { name: "Open menu" }).click();
    await expect(page.locator(".shell__body")).toHaveAttribute("inert", "");
    await page.setViewportSize({ width: 1440, height: 900 });
    await expect(page.locator(".shell__body")).not.toHaveAttribute("inert", "");
    await expect(page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Accounts" })).toBeVisible();
    await page.locator("main").getByRole("button", { name: "Ask what to focus on" }).click();
    await expect(page.getByTestId("assistant-message")).toHaveCount(1);
  });
});
