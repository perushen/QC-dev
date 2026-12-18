// Settings: preferences that are stored per person and take effect across the application, the
// password change, and the plain statements about models, keys, sending and the session.
import type { Page } from "@playwright/test";
import { PASSWORD, USERS, expect, heading, open, signIn, test, toast } from "./fixtures";

const NEW_PASSWORD = "a brand new phrase for tests"; // exists only on the throwaway test server
const prefsNow = async (page: Page) =>
  ((await (await page.request.get("/api/me")).json()) as { prefs: Record<string, unknown> }).prefs;
const pageBackground = (page: Page) => page.evaluate(() => getComputedStyle(document.body).backgroundColor);
const search = (page: Page) => page.getByRole("combobox", { name: "Search accounts, contacts, documents and drafts" });

async function openSettings(page: Page, username: string = USERS.demo): Promise<void> {
  await open(page, "/settings", username);
  await expect(heading(page, "Settings")).toBeVisible();
  await expect(page.getByRole("region", { name: "Preferences" })).toBeVisible();
}

test("the theme changes at once, is stored for the person, and is remembered on this device", async ({ page }) => {
  await openSettings(page);
  const html = page.locator("html");
  const theme = page.getByRole("group", { name: "Theme" });
  await expect(theme.getByRole("radio", { name: "Match my device" })).toBeChecked();
  await expect(html).not.toHaveAttribute("data-theme");
  const light = await pageBackground(page);

  await theme.getByRole("radio", { name: "Dark" }).check();
  await expect(html).toHaveAttribute("data-theme", "dark");
  await expect(toast(page, "Preference saved.")).toBeVisible();
  await expect(theme.getByRole("radio", { name: "Dark" })).toBeChecked();
  const dark = await pageBackground(page);
  expect(dark).not.toBe(light);
  expect(dark).toBe("rgb(13, 15, 18)");
  expect((await prefsNow(page)).theme).toBe("dark");

  await page.reload();
  await expect(html).toHaveAttribute("data-theme", "dark");
  await expect(page.getByRole("group", { name: "Theme" }).getByRole("radio", { name: "Dark" })).toBeChecked();

  // Signed out, the sign-in page keeps the look last used on this device.
  await page.getByRole("button", { name: "Account menu for Demo User" }).click();
  await page.getByRole("menuitem", { name: "Sign out" }).click();
  await expect(page).toHaveURL(/\/login$/);
  await expect(html).toHaveAttribute("data-theme", "dark");
  expect(await pageBackground(page)).toBe(dark);

  // Back in, "Match my device" hands the choice back to the device setting.
  await signIn(page);
  await page.goto("/settings");
  await page.getByRole("group", { name: "Theme" }).getByRole("radio", { name: "Match my device" }).check();
  await expect(html).not.toHaveAttribute("data-theme");
  expect(await pageBackground(page)).toBe(light);
});

test("with no choice made, the theme follows the device setting", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "dark" });
  await openSettings(page);
  await expect(page.locator("html")).not.toHaveAttribute("data-theme");
  expect(await pageBackground(page)).toBe("rgb(13, 15, 18)");

  // An explicit choice wins over the device.
  await page.getByRole("group", { name: "Theme" }).getByRole("radio", { name: "Light" }).check();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  expect(await pageBackground(page)).toBe("rgb(245, 246, 248)");
});

test("compact density tightens the layout and survives a reload", async ({ page }) => {
  await open(page, "/briefs");
  const row = page.getByRole("row", { name: /Meridian Pension Fund/ });
  await expect(row).toBeVisible();
  const comfortable = (await row.boundingBox())!.height;

  await page.goto("/settings");
  const density = page.getByRole("group", { name: "Density" });
  await density.getByRole("radio", { name: "Compact" }).check();
  await expect(page.locator("html")).toHaveAttribute("data-density", "compact");
  await expect(toast(page, "Preference saved.")).toBeVisible();

  await page.goto("/briefs");
  await expect(page.locator("html")).toHaveAttribute("data-density", "compact");
  await expect(row).toBeVisible();
  expect((await row.boundingBox())!.height).toBeLessThan(comfortable);
});

test("the default snooze is listed first on every recommendation", async ({ page }) => {
  await openSettings(page);
  const snooze = page.getByRole("combobox", { name: "Default snooze" });
  await expect(snooze).toHaveValue("24");
  await snooze.selectOption({ label: "3 days" });
  await expect(toast(page, "Preference saved.")).toBeVisible();
  expect((await prefsNow(page)).default_snooze_hours).toBe(72);

  await page.goto("/");
  await page.locator("main").getByRole("article").first().getByRole("button", { name: "Snooze" }).click();
  await expect(page.getByRole("menu", { name: "Snooze" }).getByRole("menuitem"))
    .toHaveText(["For 3 days (your default)", "For 1 day", "For 1 week"]);
});

test("the default rewrite tone is used when a rewrite names no tone", async ({ page }) => {
  await openSettings(page);
  await page.getByRole("combobox", { name: "Default rewrite tone" }).selectOption({ label: "Concise" });
  await expect(toast(page, "Preference saved.")).toBeVisible();

  await page.getByRole("button", { name: "Assistant", exact: true }).click();
  const box = page.getByLabel("Message the assistant");
  await box.fill("Rewrite the follow-up for Meridian");
  await box.press("Enter");
  const reply = page.getByTestId("assistant-message").last();
  await expect(reply).toContainText("Here is a more concise version of the draft for Meridian Pension Fund.");

  // Naming a tone still wins over the default.
  await box.fill("Make the Meridian follow-up friendlier");
  await box.press("Enter");
  await expect(page.getByTestId("assistant-message").last()).toContainText("Here is a friendlier version of the draft");
});

test("single-key shortcuts can be switched off; Ctrl shortcuts keep working", async ({ page }) => {
  await openSettings(page);
  const toggle = page.getByRole("checkbox", { name: "Single-key shortcuts" });
  await expect(toggle).toBeChecked();
  await toggle.uncheck();
  await expect(toast(page, "Preference saved.")).toBeVisible();
  expect((await prefsNow(page)).shortcuts).toBe(false);

  // Letters typed outside a text box now do nothing.
  await heading(page, "Settings").focus();
  await page.keyboard.press("g");
  await page.keyboard.press("d");
  await page.keyboard.press("a");
  await page.keyboard.press("?");
  await page.keyboard.press("/");
  await expect(page).toHaveURL(/\/settings$/);
  await expect(page.getByRole("complementary", { name: "Assistant" })).toBeHidden();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(search(page)).not.toBeFocused();

  // The list of shortcuts is still one menu away and says what changed.
  await page.getByRole("button", { name: "Account menu for Demo User" }).click();
  await page.getByRole("menuitem", { name: "Keyboard shortcuts" }).click();
  const help = page.getByRole("dialog", { name: "Keyboard shortcuts" });
  await expect(help).toContainText("Single-key shortcuts are switched off in Settings. Shortcuts with Ctrl, Enter and Esc still work.");
  await page.keyboard.press("Escape");
  await expect(help).toBeHidden();

  await page.keyboard.press("Control+k");
  await expect(search(page)).toBeFocused();

  // Switched back on, they work again without a reload.
  await toggle.check();
  await expect(toast(page, "Preference saved.").last()).toBeVisible();
  await heading(page, "Settings").focus();
  await page.keyboard.press("g");
  await page.keyboard.press("d");
  await expect(heading(page, "Drafts")).toBeVisible();
});

test("a preference that could not be saved snaps back and says so", async ({ page }) => {
  await openSettings(page);
  // The save is held and then dropped, as a lost connection would do it: the control shows the
  // choice first and gives it up afterwards. (Dropping it at once would race the click, which
  // checks that the radio it pressed is still the one selected.)
  let drop!: () => void;
  const held = new Promise<void>((resolve) => { drop = resolve; });
  await page.route("**/api/settings", async (route) => {
    if (route.request().method() !== "PUT") return route.continue();
    await held;
    await route.abort();
  });
  const density = page.getByRole("group", { name: "Density" });
  await density.getByRole("radio", { name: "Compact" }).check();
  await expect(page.locator("html")).toHaveAttribute("data-density", "comfortable"); // chosen, not yet in effect
  drop();
  await expect(toast(page, /^That preference was not saved\. Can't reach the server\./)).toBeVisible();
  await expect(density.getByRole("radio", { name: "Comfortable" })).toBeChecked();
  await expect(page.locator("html")).toHaveAttribute("data-density", "comfortable");
  expect((await prefsNow(page)).density).toBe("comfortable");

  // Once the connection is back the same control saves normally.
  await page.unroute("**/api/settings");
  await density.getByRole("radio", { name: "Compact" }).check();
  await expect(toast(page, "Preference saved.")).toBeVisible();
  await expect(density.getByRole("radio", { name: "Compact" })).toBeChecked();
  expect((await prefsNow(page)).density).toBe("compact");
});

test("the server refuses a preference outside the offered choices", async ({ page }) => {
  await openSettings(page);
  const me = (await (await page.request.get("/api/me")).json()) as { csrf: string };
  const put = (prefs: unknown) => page.request.put("/api/settings", { data: { prefs }, headers: { "X-CSRF-Token": me.csrf } });
  expect((await put({ theme: "neon" })).status()).toBe(400);
  expect((await put({ default_snooze_hours: 100000 })).status()).toBe(400);
  expect((await put({ role: "admin" })).status()).toBe(400);
  const prefs = await prefsNow(page);
  expect(prefs).toMatchObject({ theme: "system", default_snooze_hours: 24 });
  expect(prefs).not.toHaveProperty("role");
});

test("the password form explains each problem before anything is sent", async ({ page }) => {
  await openSettings(page);
  const form = page.getByRole("region", { name: "Password" });
  const sent: string[] = [];
  page.on("request", (r) => {
    if (r.url().endsWith("/api/password")) sent.push(r.method());
  });

  await form.getByRole("button", { name: "Change password" }).click();
  await expect(form.getByText("Enter your current password.")).toBeVisible();
  await expect(form.getByText("Use at least 12 characters.")).toBeVisible();
  await expect(form.getByLabel("Current password")).toHaveAttribute("aria-invalid", "true");

  await form.getByLabel("Current password").fill(PASSWORD);
  await form.getByLabel("New password", { exact: true }).fill("short");
  await form.getByLabel("New password again").fill("short");
  await form.getByRole("button", { name: "Change password" }).click();
  await expect(form.getByText("Use at least 12 characters.")).toBeVisible();
  await expect(form.getByText("Enter your current password.")).toHaveCount(0);

  await form.getByLabel("New password", { exact: true }).fill(PASSWORD);
  await form.getByLabel("New password again").fill(PASSWORD);
  await form.getByRole("button", { name: "Change password" }).click();
  await expect(form.getByText("Choose a password you are not already using.")).toBeVisible();

  await form.getByLabel("New password", { exact: true }).fill(NEW_PASSWORD);
  await form.getByLabel("New password again").fill(`${NEW_PASSWORD}!`);
  await form.getByRole("button", { name: "Change password" }).click();
  await expect(form.getByText("The two new passwords do not match.")).toBeVisible();
  expect(sent, "nothing is sent while the form has problems").toEqual([]);

  // The current password is checked by the server, which says so without echoing anything typed.
  await form.getByLabel("Current password").fill("not the current password");
  await form.getByLabel("New password again").fill(NEW_PASSWORD);
  await form.getByRole("button", { name: "Change password" }).click();
  await expect(form.getByText("That is not your current password.")).toBeVisible();
  expect(sent).toEqual(["POST"]);

  // Nothing changed: the old password still signs in.
  const again = await page.request.post("/api/login", { data: { username: USERS.demo, password: PASSWORD } });
  expect(again.status()).toBe(200);
});

test("changing the password signs out every other session and replaces the old password", async ({ page, request }) => {
  // The same person is also signed in somewhere else.
  const elsewhere = await request.post("/api/login", { data: { username: USERS.demo, password: PASSWORD } });
  expect(elsewhere.status()).toBe(200);
  expect((await request.get("/api/me")).status()).toBe(200);

  await openSettings(page);
  const form = page.getByRole("region", { name: "Password" });
  await form.getByLabel("Current password").fill(PASSWORD);
  await form.getByLabel("New password", { exact: true }).fill(NEW_PASSWORD);
  await form.getByLabel("New password again").fill(NEW_PASSWORD);
  await form.getByRole("button", { name: "Change password" }).click();
  await expect(toast(page, "Password changed. 1 other session signed out.")).toBeVisible();
  await expect(form.getByLabel("Current password")).toHaveValue("");
  await expect(form.getByLabel("New password", { exact: true })).toHaveValue("");
  await expect(form.getByLabel("New password again")).toHaveValue("");

  // This screen stays signed in; the other session is over.
  expect((await page.request.get("/api/me")).status()).toBe(200);
  expect((await request.get("/api/me")).status()).toBe(401);
  await page.reload();
  await expect(heading(page, "Settings")).toBeVisible();

  // From now on only the new password works.
  await page.getByRole("button", { name: "Account menu for Demo User" }).click();
  await page.getByRole("menuitem", { name: "Sign out" }).click();
  await expect(page).toHaveURL(/\/login$/);
  await page.getByLabel("Work email").fill(USERS.demo);
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("alert")).toContainText("That email and password don't match.");
  await page.getByLabel("Password").fill(NEW_PASSWORD);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(heading(page, "Good morning, Demo")).toBeVisible();
});

test("says plainly how models, keys, sending and the session are handled", async ({ page }) => {
  await openSettings(page);
  const models = page.getByRole("region", { name: "Assistant and models" });
  await expect(models).toContainText("Answers are computed from your data on this server. No model is called.");
  await expect(models).toContainText("Assembled by built-in rules from your source records. No model is called.");
  await expect(models).toContainText("Held only by the server process. They are never sent to this page, stored in the browser, or written to the audit log.");
  await expect(models).toContainText("Nothing is ever sent to a client from here. Approved drafts are released to a local outbox for you to send yourself.");

  const session = page.getByRole("region", { name: "Session and privacy" });
  await expect(session).toContainText("Demo User (demo.user@examplefirm.test)");
  await expect(session).toContainText("Relationship manager: can see only the accounts you own or cover");
  await expect(session).toContainText("8 hours, then you are asked to sign in again. You are warned shortly before.");
  await expect(session).toContainText("Africa/Johannesburg for dates in generated text and for scheduled runs.");
  await expect(session).toContainText("Every sign-in, data request, assistant question, edit, approval and release is recorded with your sign-in name.");

  // A relationship manager's settings carry no administration section.
  await expect(page.getByRole("heading", { name: "Administration" })).toHaveCount(0);
});

test("the settings can be worked entirely from the keyboard", async ({ page }) => {
  await openSettings(page);
  const theme = page.getByRole("group", { name: "Theme" });
  await theme.getByRole("radio", { name: "Match my device" }).focus();
  await page.keyboard.press("ArrowRight");
  await expect(theme.getByRole("radio", { name: "Light" })).toBeChecked();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  await page.keyboard.press("ArrowRight");
  await expect(theme.getByRole("radio", { name: "Dark" })).toBeChecked();
  await expect(theme.getByRole("radio", { name: "Dark" })).toBeFocused(); // saving never drops focus
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");

  await page.keyboard.press("Tab");
  await expect(page.getByRole("group", { name: "Density" }).getByRole("radio", { name: "Comfortable" })).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(page.getByRole("combobox", { name: "Default snooze" })).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(page.getByRole("combobox", { name: "Default rewrite tone" })).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(page.getByRole("checkbox", { name: "Single-key shortcuts" })).toBeFocused();
  await page.keyboard.press("Space");
  await expect(page.getByRole("checkbox", { name: "Single-key shortcuts" })).not.toBeChecked();
  await expect.poll(async () => await prefsNow(page)).toMatchObject({ theme: "dark", shortcuts: false });
});
