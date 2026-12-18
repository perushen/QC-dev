// Reviewing a draft: what is approved is exactly what is stored, every version is kept, and
// nothing leaves without an explicit decision.
import {
  FOLLOW_UP, apiAs, auditTrail, dialog, draftBySubject, expect, heading, open, openFollowUp, saveElsewhere, test, toast,
  type DraftRow,
} from "./fixtures";

const REMINDER = "Overdue: Send ESG screening methodology note to Meridian";
const CALL_REMINDER = "Follow up with Meridian Pension Fund by 2 Dec 2026";
const BLOCKED_UNSAVED = "Save your changes before approving, so that what you approve is what is stored.";
const EDITED = "Hi Sarah,\n\nA shorter note, written by me.\n\nBest regards";

const draftNow = async (page: import("@playwright/test").Page, id: string) =>
  (await (await page.request.get(`/api/drafts/${id}`)).json()) as DraftRow & { versions: { version: number; source: string; body: string }[] };

test("a draft can only be approved once the screen matches what is stored", async ({ page, request }) => {
  const draft = await openFollowUp(page);
  const state = page.getByTestId("save-state");
  const approve = page.getByRole("button", { name: "Approve", exact: true });
  const message = page.getByLabel("Message", { exact: true });
  await expect(page.locator("main")).toContainText("To sarah.okafor@meridianpension.test");
  await expect(approve).toBeEnabled();
  await expect(page.getByTestId("approve-blocker")).toHaveCount(0);

  // Typing makes the screen differ from the stored draft: say so, and take approval away.
  await message.fill(EDITED);
  await expect(state).toHaveText("Unsaved changes");
  await expect(approve).toBeDisabled();
  await expect(page.getByTestId("approve-blocker")).toHaveText(BLOCKED_UNSAVED);
  await expect(approve).toHaveAccessibleDescription(BLOCKED_UNSAVED); // the reason is announced with the button
  for (const tone of ["More formal", "Friendlier", "More concise"]) {
    await expect(page.getByRole("button", { name: tone })).toBeDisabled();
  }
  expect((await draftNow(page, draft.id)).version).toBe(1); // nothing was stored by typing

  // Ctrl+S saves from inside the text.
  await message.press("Control+s");
  await expect(state).toHaveText("Saved · version 2");
  await expect(approve).toBeEnabled();
  await expect(page.getByTestId("approve-blocker")).toHaveCount(0);
  const history = page.getByRole("region", { name: /^Version history/ });
  await expect(history.getByRole("heading", { level: 2 })).toHaveText("Version history (2)");
  await expect(history.getByRole("listitem").first()).toContainText("Version 2");
  await expect(history.getByRole("listitem").first()).toContainText("Current");
  await expect(history.getByRole("listitem").first()).toContainText("Edited by hand");
  await expect(history.getByRole("listitem").first()).toContainText("Demo User");

  // Approval names what is being approved and says plainly that nothing is sent.
  await approve.click();
  const confirm = dialog(page, "Approve version 2?");
  await expect(confirm).toContainText("You are approving the follow-up for Meridian Pension Fund addressed to sarah.okafor@meridianpension.test, exactly as shown, under your name.");
  await expect(confirm).toContainText("Approval does not send anything.");
  await confirm.getByRole("button", { name: "Approve" }).click();
  await expect(toast(page, "Approved version 2. Nothing has been sent.")).toBeVisible();
  await expect(page.locator("main")).toContainText("Approved by Demo User at version 2. The text is locked. It has not been released yet.");
  await expect(message).toHaveValue(EDITED);
  await expect(message).not.toBeEditable();
  await expect(page.getByLabel("Subject")).not.toBeEditable();
  await expect(page.getByRole("button", { name: "Save changes" })).toHaveCount(0);
  await expect(approve).toHaveCount(0);

  const stored = await draftNow(page, draft.id);
  expect(stored).toMatchObject({ status: "APPROVED", version: 2, body: EDITED, released: false });

  // Release is a second, separate decision, and it can be made once.
  await page.getByRole("button", { name: "Release to outbox" }).click();
  const release = dialog(page, "Release to the outbox?");
  await expect(release).toContainText("Relationship Copilot itself never sends email.");
  await expect(release).toContainText("A draft can be released once.");
  await release.getByRole("button", { name: "Release to outbox" }).click();
  await expect(toast(page, "Released to the local outbox.")).toBeVisible();
  await expect(page.locator("main")).toContainText("It has been released to the local outbox.");
  await expect(page.getByRole("region", { name: "Details" })).toContainText("Released to outbox");
  await expect(page.getByRole("button", { name: "Release to outbox" })).toHaveCount(0);
  const again = await (await apiAs(page.request)).post(`/drafts/${draft.id}/release`);
  expect(again.status()).toBe(409);

  // Every step is on the record, attributed to the person who took it.
  const trail = await auditTrail(request);
  const about = trail.filter((e) => e.draft_id === draft.id).map((e) => e.event);
  expect(about).toEqual(expect.arrayContaining(["draft_edited", "draft_transition", "release_requested", "release_to_outbox", "release_blocked"]));
  expect(trail.find((e) => e.event === "release_to_outbox" && e.draft_id === draft.id)).toMatchObject({
    approved_by: "demo.user@examplefirm.test", version: 2,
  });
  expect(trail.filter((e) => e.event === "release_to_outbox" && e.draft_id === draft.id)).toHaveLength(1);
});

test("the server refuses an approval that does not match the stored text, whatever the screen says", async ({ page, request }) => {
  const draft = await openFollowUp(page);
  const api = await apiAs(page.request);
  const unseen = await api.post(`/drafts/${draft.id}/approve`, { version: 1, subject: draft.subject, body: "Text nobody saved." });
  expect(unseen.status()).toBe(409);
  expect(((await unseen.json()) as { code: string }).code).toBe("stale");
  const wrongVersion = await api.post(`/drafts/${draft.id}/approve`, { version: 7, subject: draft.subject, body: draft.body });
  expect(wrongVersion.status()).toBe(409);
  const unapproved = await api.post(`/drafts/${draft.id}/release`);
  expect(unapproved.status()).toBe(409);
  expect(((await unapproved.json()) as { code: string }).code).toBe("approval_required");
  expect((await draftNow(page, draft.id)).status).toBe("PENDING_REVIEW");
  const trail = await auditTrail(request);
  expect(trail.some((e) => e.event === "approve_blocked_unsaved" && e.draft_id === draft.id)).toBe(true);
  expect(trail.some((e) => e.event === "release_blocked" && e.draft_id === draft.id)).toBe(true);
});

test("while a save is in flight the status says so and approval waits", async ({ page }) => {
  await openFollowUp(page);
  let release: () => void = () => undefined;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/api/drafts/*", async (route) => {
    if (route.request().method() === "PUT") await held;
    await route.continue();
  });
  await page.getByLabel("Message", { exact: true }).fill(EDITED);
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByTestId("save-state")).toHaveText("Saving…");
  await expect(page.getByRole("button", { name: "Approve", exact: true })).toBeDisabled();
  await expect(page.getByTestId("approve-blocker")).toHaveText("Wait for the save to finish.");
  release();
  await expect(page.getByTestId("save-state")).toHaveText("Saved · version 2");
  await expect(page.getByRole("button", { name: "Approve", exact: true })).toBeEnabled();
});

test("a save that fails is reported, keeps the text, and blocks approval until it succeeds", async ({ page }) => {
  const draft = await openFollowUp(page);
  await page.route("**/api/drafts/*", (route) => (route.request().method() === "PUT" ? route.abort() : route.continue()));
  const message = page.getByLabel("Message", { exact: true });
  await message.fill(EDITED);
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByTestId("save-state")).toHaveText("Not saved: Can't reach the server. Check your connection and try again.");
  await expect(toast(page, "The draft was not saved. Can't reach the server. Check your connection and try again.")).toBeVisible();
  await expect(page.getByTestId("approve-blocker")).toHaveText("Your last save did not go through. Save again before approving.");
  await expect(page.getByRole("button", { name: "Approve", exact: true })).toBeDisabled();
  await expect(message).toHaveValue(EDITED);
  expect((await draftNow(page, draft.id)).version).toBe(1);

  await page.unroute("**/api/drafts/*");
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByTestId("save-state")).toHaveText("Saved · version 2");
  await expect(page.getByRole("button", { name: "Approve", exact: true })).toBeEnabled();
});

test("leaving a page with unsaved text asks first", async ({ page }) => {
  await openFollowUp(page);
  const message = page.getByLabel("Message", { exact: true });
  const unloadBlocked = () => page.evaluate(() => {
    const e = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(e);
    return e.defaultPrevented;
  });
  expect(await unloadBlocked()).toBe(false); // nothing to lose yet: closing the tab is not interrupted

  await message.fill(EDITED);
  await expect(page.getByTestId("save-state")).toHaveText("Unsaved changes");
  expect(await unloadBlocked()).toBe(true); // closing or reloading the tab now asks

  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Home" }).click();
  const leave = dialog(page, "Leave without saving?");
  await expect(leave).toContainText(`You have unsaved changes to the draft "${FOLLOW_UP}". If you leave now they will be lost.`);
  await leave.getByRole("button", { name: "Cancel" }).click();
  await expect(heading(page, FOLLOW_UP)).toBeVisible();
  await expect(message).toHaveValue(EDITED);

  // The keyboard route out is guarded too.
  await heading(page, FOLLOW_UP).focus();
  await page.keyboard.press("g");
  await page.keyboard.press("h");
  await expect(leave).toBeVisible();
  await leave.getByRole("button", { name: "Leave without saving" }).click();
  await expect(heading(page, "Good morning, Demo")).toBeVisible();
  expect(await unloadBlocked()).toBe(false);

  await page.goBack();
  await expect(page.getByLabel("Message", { exact: true })).not.toHaveValue(EDITED); // the stored draft, untouched
  await expect(page.getByTestId("save-state")).toHaveText("Saved · version 1");
});

test("unsaved changes can be discarded, and an empty message cannot be saved", async ({ page }) => {
  const draft = await openFollowUp(page);
  const message = page.getByLabel("Message", { exact: true });
  const save = page.getByRole("button", { name: "Save changes" });
  await expect(save).toBeDisabled(); // nothing to save yet
  await expect(page.getByRole("button", { name: "Discard changes" })).toBeDisabled();

  await message.fill("   ");
  await expect(page.locator("main").getByText("The message is empty.")).toBeVisible();
  await expect(message).toHaveAttribute("aria-invalid", "true");
  await expect(save).toBeDisabled();
  await page.getByLabel("Subject").fill("");
  await expect(page.locator("main").getByText("Add a subject before saving.")).toBeVisible();

  await page.getByRole("button", { name: "Discard changes" }).click();
  await expect(message).toHaveValue(draft.body);
  await expect(page.getByLabel("Subject")).toHaveValue(FOLLOW_UP);
  await expect(page.getByTestId("save-state")).toHaveText("Saved · version 1");
  await expect(page.getByRole("button", { name: "Approve", exact: true })).toBeEnabled();
  expect((await draftNow(page, draft.id)).version).toBe(1);
});

test("every version is kept, can be read, and can be restored as a new version", async ({ page }) => {
  const draft = await openFollowUp(page);
  const message = page.getByLabel("Message", { exact: true });
  await message.fill(EDITED);
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByTestId("save-state")).toHaveText("Saved · version 2");

  const history = page.getByRole("region", { name: /^Version history/ });
  await history.getByRole("button", { name: "View version 1" }).click();
  const viewer = dialog(page, "Version 1");
  await expect(viewer).toContainText("Generated · System · 30 Nov 2026, 11:00");
  await expect(viewer).toContainText(FOLLOW_UP);
  await expect(viewer.locator("pre")).toHaveText(draft.body);
  await page.keyboard.press("Escape");
  await expect(viewer).toBeHidden();

  // Restoring is refused while there is unsaved text it would overwrite.
  await message.fill(`${EDITED}\n\nPS`);
  await expect(history.getByRole("button", { name: "Restore version 1" })).toBeDisabled();
  await page.getByRole("button", { name: "Discard changes" }).click();

  await history.getByRole("button", { name: "Restore version 1" }).click();
  const confirm = dialog(page, "Restore version 1?");
  await expect(confirm).toContainText("The text of that version is saved again as version 3. Nothing is deleted");
  await confirm.getByRole("button", { name: "Restore as new version" }).click();
  await expect(toast(page, "Version 1 restored as a new version.")).toBeVisible();
  await expect(page.getByTestId("save-state")).toHaveText("Saved · version 3");
  await expect(message).toHaveValue(draft.body);
  await expect(history.getByRole("heading", { level: 2 })).toHaveText("Version history (3)");
  await expect(history.getByRole("listitem").first()).toContainText("Restored from version 1");

  const stored = await draftNow(page, draft.id);
  expect(stored.versions.map((v) => [v.version, v.source])).toEqual([[1, "generated"], [2, "manual"], [3, "restore:v1"]]);
  expect(stored.versions[1]!.body).toBe(EDITED); // the edit that was replaced is still in the history
});

test("a draft can be rejected with a reason, and stays on the record", async ({ page, request }) => {
  await open(page, "/drafts");
  const draft = await draftBySubject(page, REMINDER);
  await page.getByRole("link", { name: REMINDER }).click();
  await expect(heading(page, REMINDER)).toBeVisible();
  await expect(page.getByLabel("Reminder", { exact: true })).toHaveValue(/was due 25 Nov 2026 \(5 days overdue\)/);

  await page.getByRole("button", { name: "Reject", exact: true }).click();
  const confirm = dialog(page, "Reject this draft?");
  await expect(confirm).toContainText("It is kept for the record and cannot be reopened.");
  await confirm.getByLabel("Reason (optional)").fill("Already sent the note by hand on Friday.");
  await confirm.getByRole("button", { name: "Reject draft" }).click();
  await expect(toast(page, "Draft rejected.")).toBeVisible();
  await expect(page.locator("main")).toContainText("Rejected by Demo User. The text is kept for the record and cannot be changed.");
  await expect(page.getByLabel("Reminder", { exact: true })).not.toBeEditable();
  await expect(page.getByRole("button", { name: "Approve", exact: true })).toHaveCount(0);

  // The list and the counts follow.
  await page.getByRole("link", { name: "Drafts", exact: true }).first().click();
  const tabs = page.getByRole("tablist", { name: "Filter drafts by status" });
  await expect(tabs.getByRole("tab")).toHaveText([/^Awaiting review\s*2$/, /^Approved\s*0$/, /^Rejected\s*1$/, /^All\s*3$/]);
  await tabs.getByRole("tab", { name: /^Rejected/ }).click();
  await expect(page).toHaveURL(/\/drafts\?show=rejected$/);
  await expect(page.getByRole("tabpanel").getByRole("listitem")).toHaveCount(1);
  await expect(page.getByRole("tabpanel").getByRole("link", { name: REMINDER })).toBeVisible();
  await expect(page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Drafts 2 awaiting review" })).toBeVisible();

  const api = await apiAs(page.request);
  expect((await api.post(`/drafts/${draft.id}/approve`, { version: 1, subject: draft.subject, body: draft.body })).status()).toBe(409);
  const trail = await auditTrail(request);
  expect(trail.find((e) => e.event === "draft_transition" && e.draft_id === draft.id)).toMatchObject({
    to: "REJECTED", reviewer: "demo.user@examplefirm.test", note: "Already sent the note by hand on Friday.",
  });
});

test("the list can be filtered by status, and an empty filter says so", async ({ page }) => {
  await open(page, "/drafts");
  const tabs = page.getByRole("tablist", { name: "Filter drafts by status" });
  await expect(tabs.getByRole("tab")).toHaveText([/^Awaiting review\s*3$/, /^Approved\s*0$/, /^Rejected\s*0$/, /^All\s*3$/]);
  await expect(page.getByRole("tabpanel").getByRole("listitem")).toHaveCount(3);
  await expect(page.getByRole("tabpanel").getByRole("listitem").first()).toContainText("Follow-up email");
  await expect(page.getByRole("tabpanel").getByRole("listitem").first()).toContainText("version 1");

  await tabs.getByRole("tab", { name: /^Approved/ }).click();
  await expect(page.getByRole("tabpanel")).toContainText("No drafts have been approved yet.");
  await tabs.getByRole("tab", { name: /^All/ }).click();
  await expect(page.getByRole("tabpanel").getByRole("link", { name: CALL_REMINDER })).toBeVisible();
});

test("an approval made on an out-of-date screen is refused, and the question is closed", async ({ page }) => {
  const draft = await openFollowUp(page);
  const newer = "Hi Sarah,\n\nThis text was saved from another window.\n\nRegards";
  await saveElsewhere(page, draft, newer);

  // This screen still shows version 1 and still offers to approve it.
  await page.getByRole("button", { name: "Approve", exact: true }).click();
  const confirm = dialog(page, "Approve version 1?");
  await confirm.getByRole("button", { name: "Approve" }).click();

  await expect(toast(page, "This draft changed while you were reviewing it. Nothing was changed. The current draft is now shown: read it before deciding.")).toBeVisible();
  await expect(confirm).toBeHidden(); // "Approve" is not left one click away from text nobody has read
  await expect(page.getByLabel("Message", { exact: true })).toHaveValue(newer);
  await expect(page.getByTestId("save-state")).toHaveText("Saved · version 2");
  expect((await draftNow(page, draft.id)).status).toBe("PENDING_REVIEW");

  // Having read the current text, the reviewer can approve it.
  await page.getByRole("button", { name: "Approve", exact: true }).click();
  await dialog(page, "Approve version 2?").getByRole("button", { name: "Approve" }).click();
  await expect(toast(page, "Approved version 2. Nothing has been sent.")).toBeVisible();
  expect(await draftNow(page, draft.id)).toMatchObject({ status: "APPROVED", version: 2, body: newer });
});

test("saving over a newer version is refused; the reviewer chooses which text to keep", async ({ page }) => {
  const draft = await openFollowUp(page);
  const mine = "Hi Sarah,\n\nMy unsaved wording.\n\nBest";
  const theirs = "Hi Sarah,\n\nA colleague's saved wording.\n\nBest";
  const message = page.getByLabel("Message", { exact: true });
  await message.fill(mine);
  await saveElsewhere(page, draft, theirs);

  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByTestId("save-state")).toHaveText("A newer version exists");
  const banner = page.locator("main").getByText("Version 2 was saved while you were editing.");
  await expect(banner).toBeVisible();
  await expect(message).toHaveValue(mine); // nothing typed is lost
  await expect(page.getByRole("button", { name: "Save changes" })).toBeDisabled();
  await expect(page.getByRole("button", { name: "Approve", exact: true })).toBeDisabled();
  await expect(page.getByTestId("approve-blocker")).toHaveText("A newer version exists. Choose which text to keep before approving.");
  expect((await draftNow(page, draft.id)).body).toBe(theirs);

  await page.getByRole("button", { name: "Keep my text" }).click();
  await expect(banner).toBeHidden();
  await expect(page.getByTestId("save-state")).toHaveText("Unsaved changes");
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByTestId("save-state")).toHaveText("Saved · version 3");
  const stored = await draftNow(page, draft.id);
  expect(stored.versions.map((v) => v.body)).toEqual([draft.body, theirs, mine]); // both wordings are in the history
});

test("the newer version can be loaded instead, discarding the unsaved text", async ({ page }) => {
  const draft = await openFollowUp(page);
  const theirs = "Hi Sarah,\n\nA colleague's saved wording.\n\nBest";
  const message = page.getByLabel("Message", { exact: true });
  await message.fill("Hi Sarah,\n\nMy unsaved wording.");
  await saveElsewhere(page, draft, theirs);
  await page.getByRole("button", { name: "Save changes" }).click();
  await page.getByRole("button", { name: "Load version 2" }).click();
  await expect(message).toHaveValue(theirs);
  await expect(page.getByTestId("save-state")).toHaveText("Saved · version 2");
  await expect(page.getByRole("button", { name: "Approve", exact: true })).toBeEnabled();
  expect((await draftNow(page, draft.id)).version).toBe(2);
});

test("a draft decided elsewhere locks the editor instead of accepting more edits", async ({ page }) => {
  const draft = await openFollowUp(page);
  const message = page.getByLabel("Message", { exact: true });
  await message.fill("Hi Sarah,\n\nStill typing when the draft was rejected elsewhere.");
  const api = await apiAs(page.request);
  expect((await api.post(`/drafts/${draft.id}/reject`, { version: 1, note: "" })).status()).toBe(200);

  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(toast(page, "The draft was not saved. This draft has already been decided, so it can no longer be changed.")).toBeVisible();
  await expect(page.locator("main")).toContainText("Rejected by Demo User. The text is kept for the record and cannot be changed.");
  await expect(message).toHaveValue(draft.body); // the record, not the abandoned edit
  await expect(message).not.toBeEditable();
  await expect(page.getByRole("button", { name: "Save changes" })).toHaveCount(0);
  expect(await draftNow(page, draft.id)).toMatchObject({ status: "REJECTED", version: 1 });
});

test("the reasoning behind a draft is shown with its sources and kept apart from the message", async ({ page }) => {
  await openFollowUp(page);
  const why = page.getByRole("region", { name: "Why this was drafted" });
  await expect(why).toContainText("viewed 4x by external contacts since it was shared 18 Nov 2026; no inbound reply logged.");
  await expect(why).toContainText("Internal only. This reasoning is never part of the message.");
  await expect(why.getByRole("button", { name: /^Source:/ })).toHaveCount(4);
  await why.getByRole("button", { name: /^Source:\s*Meridian EM Debt Mandate Proposal v2/ }).click();
  await expect(dialog(page, "Source record")).toContainText("Meridian EM Debt Mandate Proposal v2");
  await page.keyboard.press("Escape");
  const details = page.getByRole("region", { name: "Details" });
  await expect(details).toContainText("Awaiting review");
  await expect(details).toContainText("Proposal viewed repeatedly, no reply");
  await expect(details).toContainText("Not yet reviewed");
  await expect(page.getByLabel("Message", { exact: true })).not.toHaveValue(/viewed 4x/); // reasoning never leaks into the text
});
