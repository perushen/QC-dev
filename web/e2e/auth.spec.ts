// Signing in and out, as a person does it in a browser.
import { PASSWORD, USERS, expect, heading, open, signIn, test } from "./fixtures";

const NO_MATCH = "That email and password don't match. Check them and try again.";

test("a link to a page asks for sign-in first, then opens the page that was asked for", async ({ page }) => {
  await page.goto("/drafts?show=all");
  await expect(page).toHaveURL(/\/login$/);
  await expect(page).toHaveTitle("Sign in · Relationship Copilot");
  await expect(heading(page, "Sign in")).toBeVisible();

  await page.getByLabel("Work email").fill(USERS.demo);
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Sign in" }).click();

  await expect(heading(page, "Drafts")).toBeVisible();
  await expect(page).toHaveURL(/\/drafts\?show=all$/);
  await expect(page.getByRole("tab", { name: /^All/ })).toHaveAttribute("aria-selected", "true");
});

test("a wrong password and an unknown email get the same answer", async ({ page }) => {
  await page.goto("/login");
  await page.getByLabel("Work email").fill(USERS.demo);
  await page.getByLabel("Password").fill("not the password");
  await page.getByRole("button", { name: "Sign in" }).click();
  const alert = page.getByRole("alert");
  await expect(alert).toHaveText(NO_MATCH);
  await expect(alert).toBeFocused(); // announced, and the next Tab continues from the message
  await expect(page.getByLabel("Password")).toHaveValue(""); // the wrong password is not left in the box
  await expect(page.getByLabel("Work email")).toHaveValue(USERS.demo);

  await page.getByLabel("Work email").fill("nobody@examplefirm.test");
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(alert).toHaveText(NO_MATCH);
  await expect(page).toHaveURL(/\/login$/);
});

test("an empty form says what is missing without asking the server", async ({ page }) => {
  let asked = false;
  page.on("request", (r) => {
    if (r.url().endsWith("/api/login")) asked = true;
  });
  await page.goto("/login");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByText("Enter your work email.")).toBeVisible();
  await expect(page.getByText("Enter your password.")).toBeVisible();
  expect(asked).toBe(false);
});

test("repeated wrong passwords lock sign-in, even for the right password", async ({ page }) => {
  for (let i = 0; i < 5; i += 1) {
    const res = await page.request.post("/api/login", { data: { username: USERS.demo, password: `wrong ${i}` } });
    expect(res.status()).toBe(401);
  }
  await page.goto("/login");
  await page.getByLabel("Work email").fill(USERS.demo);
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("alert")).toHaveText("Too many failed attempts; try again later.");
  await expect(page).toHaveURL(/\/login$/);

  // The lock is per sign-in name: a colleague is not shut out by someone else's mistakes.
  const other = await page.request.post("/api/login", { data: { username: USERS.second, password: PASSWORD } });
  expect(other.status()).toBe(200);
});

test("the password can be shown while typing and is hidden again afterwards", async ({ page }) => {
  await page.goto("/login");
  const password = page.getByLabel("Password");
  await password.fill("typed in the open");
  await expect(password).toHaveAttribute("type", "password");
  await page.getByRole("button", { name: "Show password" }).click();
  await expect(password).toHaveAttribute("type", "text");
  await page.getByRole("button", { name: "Hide password" }).click();
  await expect(password).toHaveAttribute("type", "password");
});

test("the sign-in form works from the keyboard alone", async ({ page }) => {
  await page.goto("/login");
  await page.getByLabel("Work email").focus();
  await page.keyboard.type(USERS.demo);
  await page.keyboard.press("Tab");
  await expect(page.getByLabel("Password")).toBeFocused();
  await page.keyboard.type(PASSWORD);
  await page.keyboard.press("Enter");
  await expect(heading(page, "Good morning, Demo")).toBeVisible();
});

test("signing out ends the session in the browser and on the server", async ({ page }) => {
  await signIn(page);
  await page.getByRole("button", { name: "Account menu for Demo User" }).click();
  await page.getByRole("menuitem", { name: "Sign out" }).click();
  await expect(page).toHaveURL(/\/login$/);
  await expect(heading(page, "Sign in")).toBeVisible();

  expect((await page.request.get("/api/me")).status()).toBe(401);
  await page.goto("/drafts");
  await expect(page).toHaveURL(/\/login$/);
  // Going back does not bring the signed-in pages back either.
  await page.goBack();
  await expect(page.getByRole("navigation", { name: "Main" })).toHaveCount(0);
});

test("someone already signed in skips the sign-in page", async ({ page }) => {
  await open(page, "/");
  await page.goto("/login");
  await expect(heading(page, "Good morning, Demo")).toBeVisible();
  await expect(page).toHaveURL(/\/$/);
});

test("the session cookie cannot be read by scripts, and pages carry the security headers", async ({ page, context }) => {
  await signIn(page);
  const cookie = (await context.cookies()).find((c) => c.name === "rc_session");
  expect(cookie, "session cookie").toBeTruthy();
  expect(cookie!.httpOnly).toBe(true);
  expect(cookie!.sameSite).toBe("Strict");
  expect(await page.evaluate(() => document.cookie)).not.toContain("rc_session");
  // Nothing about the session is kept where scripts can reach it.
  const stored = await page.evaluate(() => JSON.stringify([{ ...localStorage }, { ...sessionStorage }]));
  expect(stored).not.toContain(cookie!.value);

  const res = await page.request.get("/");
  const headers = res.headers();
  expect(headers["content-security-policy"]).toContain("script-src 'self'");
  expect(headers["content-security-policy"]).toContain("frame-ancestors 'none'");
  expect(headers["x-frame-options"]).toBe("DENY");
  expect(headers["x-content-type-options"]).toBe("nosniff");
  expect(headers["referrer-policy"]).toBe("no-referrer");
  expect((await page.request.get("/api/me")).headers()["cache-control"]).toBe("no-store");
});

test("a change that does not carry the page's token is refused", async ({ page }) => {
  await open(page, "/");
  // The cookie alone is not enough: this is what a forged request from another site would look like.
  const forged = await page.request.put("/api/settings", { data: { prefs: { theme: "dark" } } });
  expect(forged.status()).toBe(403);
  const wrong = await page.request.put("/api/settings", { data: { prefs: { theme: "dark" } }, headers: { "X-CSRF-Token": "guess" } });
  expect(wrong.status()).toBe(403);
  const settings = await (await page.request.get("/api/settings")).json() as { prefs: { theme: string } };
  expect(settings.prefs.theme).toBe("system");
});
