// What happens when a session runs out: the person is warned, work on screen is kept, and
// signing in again carries on from the same place.
import { FOLLOW_UP, PASSWORD, dialog, expect, heading, open, openFollowUp, test, toast } from "./fixtures";

const TYPED = "Hi Sarah,\n\nText typed just before the session ended.\n\nBest";

test("when the session ends mid-edit, the text survives signing in again", async ({ page, context }) => {
  const draft = await openFollowUp(page);
  const message = page.getByLabel("Message", { exact: true });
  await message.fill(TYPED);
  await context.clearCookies(); // the session is gone (it expired, or was ended from another window)

  await page.getByRole("button", { name: "Save changes" }).click();
  const again = dialog(page, "Sign in again to continue");
  await expect(again).toBeVisible();
  await expect(again).toContainText("Your session has ended. Your unsaved work is still on this page; sign in to save it.");
  await expect(again).toContainText("Signed in as demo.user@examplefirm.test");
  await expect(again.getByLabel("Password")).toBeFocused();
  await expect(toast(page, "The draft was not saved. Your session has ended. Sign in again to continue.")).toBeVisible();
  // The page behind is still there, text included, but cannot be used until the person is back.
  await expect(message).toHaveValue(TYPED);
  expect(await page.evaluate(() => document.querySelector("dialog[open]")?.matches(":modal"))).toBe(true);
  await page.keyboard.press("Escape");
  await expect(again).toBeVisible(); // not something to dismiss

  await again.getByLabel("Password").fill(PASSWORD);
  await again.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(again).toBeHidden();
  await expect(toast(page, "Signed in again. You can carry on where you left off.")).toBeVisible();
  await expect(heading(page, FOLLOW_UP)).toBeVisible();
  await expect(message).toHaveValue(TYPED);
  await expect(page.getByTestId("save-state")).toHaveText("Unsaved changes"); // unsaved, no longer "failed"

  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByTestId("save-state")).toHaveText("Saved · version 2");
  const stored = (await (await page.request.get(`/api/drafts/${draft.id}`)).json()) as { body: string; version: number };
  expect(stored).toMatchObject({ body: TYPED, version: 2 });
});

test("a wrong password when signing in again is explained, and the right one still works", async ({ page, context }) => {
  await open(page, "/accounts");
  await expect(page.locator("main").getByRole("link", { name: "Meridian Pension Fund" })).toBeVisible(); // fully loaded
  await context.clearCookies();
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Briefs" }).click();
  const again = dialog(page, "Sign in again to continue");
  await expect(again).toContainText("Your session has ended. Sign in to carry on where you left off.");

  await again.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(again.getByText("Enter your password.")).toBeVisible();
  await again.getByLabel("Password").fill("not the password");
  await again.getByLabel("Password").press("Enter");
  await expect(again.getByText("That password doesn't match. Try again.")).toBeVisible();
  await expect(again.getByLabel("Password")).toHaveValue("");

  await again.getByLabel("Password").fill(PASSWORD);
  await again.getByLabel("Password").press("Enter");
  await expect(again).toBeHidden();
  await expect(heading(page, "Briefs")).toBeVisible();
  await expect(page.locator("main").getByRole("link", { name: "Meridian Pension Fund" }).first()).toBeVisible(); // the page loaded once signed in
});

test("“Sign out instead” leaves for the sign-in page", async ({ page, context }) => {
  await open(page, "/tasks");
  await expect(page.locator("main").getByText("2 action items, 1 overdue")).toBeVisible(); // fully loaded
  await context.clearCookies();
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Briefs" }).click();
  const again = dialog(page, "Sign in again to continue");
  await again.getByRole("button", { name: "Sign out instead" }).click();
  await expect(page).toHaveURL(/\/login$/);
  await expect(heading(page, "Sign in")).toBeVisible();
});

test("a warning appears two minutes before the end, and “Stay signed in” extends the session", async ({ page }) => {
  await page.clock.install();
  await open(page, "/");
  await expect(heading(page, "Good morning, Demo")).toBeVisible();
  const warning = dialog(page, "Your session is about to end");
  await expect(warning).toBeHidden();

  await page.clock.fastForward("07:57:30"); // an eight-hour session: still more than two minutes left
  await expect(warning).toBeHidden();
  await page.clock.fastForward("01:00");
  await expect(warning).toBeVisible();
  await expect(warning).toContainText(/For your security you will be signed out in 1:\d\d\./);
  await expect(warning.getByRole("button", { name: "Stay signed in" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(warning).toBeVisible(); // a choice has to be made

  await warning.getByRole("button", { name: "Stay signed in" }).click();
  await expect(warning).toBeHidden();
  await expect(toast(page, "You are still signed in.")).toBeVisible();
  // The clock starts again: the old end time passes without a lock or a second warning.
  await page.clock.fastForward("05:00");
  await expect(warning).toBeHidden();
  await expect(dialog(page, "Sign in again to continue")).toBeHidden();
  await expect(heading(page, "Good morning, Demo")).toBeVisible();
});

test("the warning says when there is unsaved work, and offers to sign out", async ({ page }) => {
  await page.clock.install();
  await openFollowUp(page);
  await page.getByLabel("Message", { exact: true }).fill(TYPED);
  await page.clock.fastForward("07:58:30");
  const warning = dialog(page, "Your session is about to end");
  await expect(warning).toContainText("You have unsaved changes.");
  await warning.getByRole("button", { name: "Sign out", exact: true }).click();
  await expect(page).toHaveURL(/\/login$/);
});

test("left alone past the end, the screen locks until the person signs in again", async ({ page }) => {
  await page.clock.install();
  await openFollowUp(page);
  const message = page.getByLabel("Message", { exact: true });
  await message.fill(TYPED);
  await page.clock.fastForward("08:00:05");

  const again = dialog(page, "Sign in again to continue");
  await expect(again).toBeVisible();
  await expect(dialog(page, "Your session is about to end")).toBeHidden(); // one question at a time
  await expect(again).toContainText("Your unsaved work is still on this page; sign in to save it.");
  await again.getByLabel("Password").fill(PASSWORD);
  await again.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(again).toBeHidden();
  await expect(message).toHaveValue(TYPED);
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByTestId("save-state")).toHaveText("Saved · version 2");
});
