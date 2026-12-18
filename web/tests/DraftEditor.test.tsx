// The draft page, driven the way a reviewer drives it. The promise being tested: what you approve
// is what you see, what you see is what is stored, and nothing is overwritten or decided silently.
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";
import { clearCache, prime } from "../src/lib/query";
import { DraftPage } from "../src/pages/Drafts";
import type { Draft } from "../src/types";
import { draft, draftServer, mockApi, networkDown, renderSignedIn, signedIn } from "./helpers";

afterEach(() => {
  clearCache();
});

const ORIGINAL = draft().body;

async function openDraft(initial: Draft = draft(), extra: Parameters<typeof mockApi>[0] = {}) {
  const drafts = draftServer(initial);
  const server = mockApi({ ...signedIn(), ...drafts.routes, ...extra });
  renderSignedIn(<DraftPage />, { at: `/drafts/${initial.id}`, path: "/drafts/:id" });
  const label = initial.kind === "EMAIL_FOLLOWUP" ? "Message" : "Reminder";
  const body = (await screen.findByLabelText(label)) as HTMLTextAreaElement;
  return { server, drafts, body, user: userEvent.setup() };
}

const button = (name: string | RegExp) => screen.getByRole("button", { name }) as HTMLButtonElement;
const saveState = () => screen.getByTestId("save-state").textContent;
const blocker = () => screen.queryByTestId("approve-blocker")?.textContent ?? null;
const dialog = (name: string) => screen.findByRole("dialog", { name });

describe("opening a draft", () => {
  it("shows the stored text as saved, with approval available", async () => {
    const { body, server } = await openDraft();
    expect(body.value).toBe(ORIGINAL);
    expect((screen.getByLabelText("Subject") as HTMLInputElement).value).toBe("Following up");
    expect(saveState()).toBe("Saved · version 1");
    expect(button("Approve").disabled).toBe(false);
    expect(button("Save changes").disabled).toBe(true);
    expect(blocker()).toBeNull();
    expect(document.title).toBe("Draft: Following up · Relationship Copilot");
    expect(server.calls.filter((c) => c.method !== "GET")).toEqual([]); // looking changes nothing
  });

  it("says why the draft exists, with its evidence, and that the reasoning stays internal", async () => {
    await openDraft();
    expect(screen.getByText("Viewed four times with no reply.")).toBeTruthy();
    expect(screen.getByRole("button", { name: /Source:\s*Proposal v2/ })).toBeTruthy();
    expect(screen.getByText("Internal only. This reasoning is never part of the message.")).toBeTruthy();
  });

  it("shows a decided draft read-only, with no way to edit or decide again", async () => {
    const { body } = await openDraft(draft({ status: "REJECTED", reviewer: "demo.user@examplefirm.test" }));
    expect(body.readOnly).toBe(true);
    expect((screen.getByLabelText("Subject") as HTMLInputElement).readOnly).toBe(true);
    for (const name of ["Save changes", "Approve", "Reject", "Release to outbox", "More formal"]) {
      expect(screen.queryByRole("button", { name }), name).toBeNull();
    }
    expect(screen.getByText(/Rejected by Demo User\. The text is kept for the record/)).toBeTruthy();
  });
});

describe("editing", () => {
  it("blocks approval the moment the text differs from what is stored, and says why", async () => {
    const { body, user, server } = await openDraft();
    await user.type(body, " One more thing.");
    expect(saveState()).toBe("Unsaved changes");
    expect(button("Approve").disabled).toBe(true);
    expect(blocker()).toMatch(/^Save your changes before approving/);
    expect(button("Approve").getAttribute("aria-describedby")).toBe("approve-blocker");
    expect(button("Save changes").disabled).toBe(false);
    expect(button("More formal").disabled).toBe(true); // a rewrite works from the saved text
    expect(server.calls.filter((c) => c.method !== "GET")).toEqual([]); // typing alone stores nothing
  });

  it("treats a changed subject the same way", async () => {
    const { user } = await openDraft();
    await user.type(screen.getByLabelText("Subject"), " (updated)");
    expect(saveState()).toBe("Unsaved changes");
    expect(button("Approve").disabled).toBe(true);
  });

  it("lets changes be discarded, which makes the draft approvable again", async () => {
    const { body, user } = await openDraft();
    await user.type(body, " One more thing.");
    await user.click(button("Discard changes"));
    expect(body.value).toBe(ORIGINAL);
    expect(saveState()).toBe("Saved · version 1");
    expect(button("Approve").disabled).toBe(false);
  });

  it("will not save an empty message", async () => {
    const { body, user, server } = await openDraft();
    await user.clear(body);
    expect(button("Save changes").disabled).toBe(true);
    expect(screen.getByText("The message is empty.")).toBeTruthy();
    expect(body.getAttribute("aria-invalid")).toBe("true");
    expect(server.of("PUT", "/drafts/d1")).toHaveLength(0);
  });
});

describe("saving", () => {
  it("stores exactly the text on screen, on top of the version it was based on", async () => {
    const { body, user, server } = await openDraft();
    await user.type(body, " One more thing.");
    await user.click(button("Save changes"));
    await waitFor(() => expect(saveState()).toBe("Saved · version 2"));
    expect(server.of("PUT", "/drafts/d1").map((c) => c.body)).toEqual([
      { subject: "Following up", body: `${ORIGINAL} One more thing.`, base_version: 1 },
    ]);
    expect(button("Approve").disabled).toBe(false);
    expect(blocker()).toBeNull();
    expect(screen.getByText("Version history (2)")).toBeTruthy();
    expect(screen.getByText("Edited by hand")).toBeTruthy();
  });

  it("saves with Ctrl+S from inside the text", async () => {
    const { body, user, server } = await openDraft();
    await user.type(body, " Typed.");
    await user.keyboard("{Control>}s{/Control}");
    await waitFor(() => expect(saveState()).toBe("Saved · version 2"));
    expect(server.of("PUT", "/drafts/d1")).toHaveLength(1);
  });

  it("does nothing on Ctrl+S when there is nothing to save", async () => {
    const { body, user, server } = await openDraft();
    await user.click(body);
    await user.keyboard("{Control>}s{/Control}");
    expect(server.of("PUT", "/drafts/d1")).toHaveLength(0);
  });

  it("keeps the text and keeps approval blocked when a save does not go through", async () => {
    const { body, user } = await openDraft(draft(), { "PUT /drafts/d1": networkDown() });
    await user.type(body, " One more thing.");
    await user.click(button("Save changes"));
    await waitFor(() => expect(saveState()).toMatch(/^Not saved: Can't reach the server/));
    expect(body.value).toBe(`${ORIGINAL} One more thing.`);
    expect(button("Approve").disabled).toBe(true);
    expect(blocker()).toMatch(/did not go through/);
    expect(button("Save changes").disabled).toBe(false); // trying again is the way out
    expect(screen.getByRole("alert").textContent).toContain("The draft was not saved.");
  });
});

describe("approving", () => {
  it("asks first, and does nothing if the question is cancelled", async () => {
    const { user, server } = await openDraft();
    await user.click(button("Approve"));
    const question = await dialog("Approve version 1?");
    expect(question.textContent).toContain("Meridian Pension Fund");
    expect(question.textContent).toContain("client@example.test");
    expect(question.textContent).toContain("Approval does not send anything.");
    await user.click(within(question).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog", { name: "Approve version 1?" })).toBeNull();
    expect(server.of("POST", "/drafts/d1/approve")).toHaveLength(0);
    expect(saveState()).toBe("Saved · version 1");
  });

  it("sends exactly the stored text and its version, then locks the draft", async () => {
    const { body, user, server } = await openDraft();
    await user.type(body, " Thanks again.");
    await user.click(button("Save changes"));
    await waitFor(() => expect(saveState()).toBe("Saved · version 2"));

    await user.click(button("Approve"));
    const question = await dialog("Approve version 2?");
    await user.click(within(question).getByRole("button", { name: "Approve" }));
    expect(await screen.findByText("Approved version 2. Nothing has been sent.")).toBeTruthy();
    expect(server.of("POST", "/drafts/d1/approve").map((c) => c.body)).toEqual([
      { version: 2, subject: "Following up", body: `${ORIGINAL} Thanks again.` },
    ]);
    expect(body.readOnly).toBe(true);
    expect(screen.queryByRole("button", { name: "Save changes" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Approve" })).toBeNull();
    expect(screen.getByText(/Approved by Demo User at version 2\. The text is locked\./)).toBeTruthy();
    expect(server.of("POST", "/drafts/d1/release")).toHaveLength(0); // approving is not releasing
  });

  it("closes the question and shows the newer text when the draft changed elsewhere in the meantime", async () => {
    const { body, user, drafts, server } = await openDraft();
    await user.click(button("Approve"));
    const question = await dialog("Approve version 1?");
    drafts.savedElsewhere("Text saved from another window."); // this screen still shows version 1
    await user.click(within(question).getByRole("button", { name: "Approve" }));

    const notice = await screen.findByRole("alert");
    expect(notice.textContent).toBe(
      "This draft changed while you were reviewing it. Nothing was changed. The current draft is now shown: read it before deciding.",
    );
    expect(notice.textContent).not.toContain("d1"); // no internal identifiers in what a person reads
    // The question is gone: approving version 2 takes a fresh, deliberate click on text now visible.
    expect(screen.queryByRole("dialog", { name: /^Approve version/ })).toBeNull();
    await waitFor(() => expect(body.value).toBe("Text saved from another window."));
    expect(saveState()).toBe("Saved · version 2");
    expect(drafts.current.status).toBe("PENDING_REVIEW");
    expect(server.of("POST", "/drafts/d1/approve")).toHaveLength(1);
  });

  it("shows other failures inside the question, so the reviewer can try again", async () => {
    const { user } = await openDraft(draft(), { "POST /drafts/d1/approve": { status: 500 } });
    await user.click(button("Approve"));
    const question = await dialog("Approve version 1?");
    await user.click(within(question).getByRole("button", { name: "Approve" }));
    expect((await within(question).findByRole("alert")).textContent).toBe("Something went wrong on the server. Try again.");
    expect(saveState()).toBe("Saved · version 1");
  });
});

describe("a newer version arriving while there are unsaved edits", () => {
  // The same thing an assistant suggestion applied in the side panel does: the stored draft moves
  // to version 2 and the page is handed the new copy.
  async function editThenReceiveNewer() {
    const opened = await openDraft();
    await opened.user.type(opened.body, " My edit.");
    const newer = opened.drafts.savedElsewhere("Rewritten by a suggestion.", "assistant:formal");
    act(() => prime("/drafts/d1", newer));
    return opened;
  }

  it("never overwrites the unsaved words; it asks which text to keep", async () => {
    const { body } = await editThenReceiveNewer();
    expect(body.value).toBe(`${ORIGINAL} My edit.`);
    expect(saveState()).toBe("A newer version exists");
    expect(screen.getByText("Version 2 was saved while you were editing.")).toBeTruthy();
    expect(button("Approve").disabled).toBe(true);
    expect(blocker()).toMatch(/^A newer version exists/);
    expect(button("Save changes").disabled).toBe(true); // not until a choice is made
  });

  it("can keep the unsaved words and save them as the next version", async () => {
    const { body, user, server } = await editThenReceiveNewer();
    await user.click(button("Keep my text"));
    expect(saveState()).toBe("Unsaved changes");
    await user.click(button("Save changes"));
    await waitFor(() => expect(saveState()).toBe("Saved · version 3"));
    expect(server.of("PUT", "/drafts/d1").map((c) => c.body)).toEqual([
      { subject: "Following up", body: `${ORIGINAL} My edit.`, base_version: 2 },
    ]);
    expect(body.value).toBe(`${ORIGINAL} My edit.`);
    expect(screen.getByText("Version history (3)")).toBeTruthy(); // both texts are in the history
  });

  it("can load the newer version instead", async () => {
    const { body, user, server } = await editThenReceiveNewer();
    await user.click(button("Load version 2"));
    expect(body.value).toBe("Rewritten by a suggestion.");
    expect(saveState()).toBe("Saved · version 2");
    expect(button("Approve").disabled).toBe(false);
    expect(server.of("PUT", "/drafts/d1")).toHaveLength(0);
  });

  it("is also caught when it only shows up as a refused save", async () => {
    const { body, user, drafts } = await openDraft();
    await user.type(body, " My edit.");
    drafts.savedElsewhere("Saved in another window."); // this page has not heard yet
    await user.click(button("Save changes"));
    await waitFor(() => expect(saveState()).toBe("A newer version exists"));
    expect(body.value).toBe(`${ORIGINAL} My edit.`);
    expect(screen.getByText("Version 2 was saved while you were editing.")).toBeTruthy();
    expect(drafts.current.body).toBe("Saved in another window."); // and nothing was overwritten
  });
});

describe("a draft decided elsewhere while it was being edited", () => {
  it("drops to read-only and says the changes were not saved", async () => {
    const { body, user, drafts } = await openDraft();
    await user.type(body, " My edit.");
    drafts.replace({ ...drafts.current, status: "APPROVED", reviewer: "second.user@examplefirm.test" });
    await user.click(button("Save changes"));
    expect((await screen.findByRole("alert")).textContent).toBe(
      "The draft was not saved. This draft has already been decided, so it can no longer be changed.",
    );
    await waitFor(() => expect(body.readOnly).toBe(true));
    expect(body.value).toBe(ORIGINAL); // the record is the approved text, not the abandoned edit
    expect(screen.getByText(/Approved by Second User at version 1/)).toBeTruthy();
  });
});

describe("rejecting", () => {
  it("asks first and records the reason", async () => {
    const { body, user, server } = await openDraft();
    await user.click(button("Reject"));
    const question = await dialog("Reject this draft?");
    await user.type(within(question).getByLabelText("Reason (optional)"), "Already handled by phone.");
    await user.click(within(question).getByRole("button", { name: "Reject draft" }));
    expect(await screen.findByText("Draft rejected.")).toBeTruthy();
    expect(server.of("POST", "/drafts/d1/reject").map((c) => c.body)).toEqual([{ version: 1, note: "Already handled by phone." }]);
    expect(body.readOnly).toBe(true);
    expect(screen.queryByRole("button", { name: "Release to outbox" })).toBeNull(); // a rejected draft can never be released
  });
});

describe("releasing", () => {
  const approved = () => draft({ status: "APPROVED", reviewer: "demo.user@examplefirm.test" });

  it("is a separate, confirmed step that is only offered once the draft is approved", async () => {
    const { user, server } = await openDraft(approved());
    expect(screen.getByText(/It has not been released yet\./)).toBeTruthy();
    await user.click(button("Release to outbox"));
    const question = await dialog("Release to the outbox?");
    expect(question.textContent).toContain("Relationship Copilot itself never sends email.");
    expect(server.of("POST", "/drafts/d1/release")).toHaveLength(0);
    await user.click(within(question).getByRole("button", { name: "Release to outbox" }));
    expect(await screen.findByText("Released to the local outbox.")).toBeTruthy();
    expect(server.of("POST", "/drafts/d1/release")).toHaveLength(1);
  });

  it("is offered once only", async () => {
    await openDraft({ ...approved(), released: true });
    expect(screen.getByText(/It has been released to the local outbox\./)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Release to outbox" })).toBeNull();
  });

  it("is never offered for a draft still awaiting review", async () => {
    await openDraft();
    expect(screen.queryByRole("button", { name: "Release to outbox" })).toBeNull();
  });
});

describe("version history", () => {
  const twoVersions = () => draft({
    version: 2, body: "Second text.", edited: true,
    versions: [
      { version: 1, subject: "Following up", body: "First text.", author: "system:web", source: "generated", created_at: "2026-11-30T09:00:00+00:00" },
      { version: 2, subject: "Following up", body: "Second text.", author: "demo.user@examplefirm.test", source: "assistant:formal", created_at: "2026-11-30T09:10:00+00:00" },
    ],
  });

  it("lists every version, newest first, with who made it and how", async () => {
    await openDraft(twoVersions());
    const items = screen.getAllByRole("listitem").filter((li) => li.className.includes("version"));
    expect(items.map((li) => li.querySelector(".version__title")?.textContent)).toEqual(["Version 2Current", "Version 1"]);
    expect(items[0]!.textContent).toContain("Assistant suggestion (formal), applied by you");
    expect(items[0]!.textContent).toContain("Demo User · 30 Nov 2026, 11:10");
    expect(items[1]!.textContent).toContain("Generated");
    expect(items[1]!.textContent).toContain("System · 30 Nov 2026, 11:00");
  });

  it("shows an old version without changing anything", async () => {
    const { user, server, body } = await openDraft(twoVersions());
    await user.click(button("View version 1"));
    const view = await dialog("Version 1");
    expect(view.textContent).toContain("First text.");
    expect(body.value).toBe("Second text.");
    expect(server.calls.filter((c) => c.method !== "GET")).toEqual([]);
  });

  it("restores an old version as a new one, after asking, and keeps the history", async () => {
    const { user, server, body } = await openDraft(twoVersions());
    await user.click(button("Restore version 1"));
    const question = await dialog("Restore version 1?");
    expect(question.textContent).toContain("saved again as version 3");
    expect(question.textContent).toContain("Nothing is deleted");
    await user.click(within(question).getByRole("button", { name: "Restore as new version" }));
    expect(await screen.findByText("Version 1 restored as a new version.")).toBeTruthy();
    expect(server.of("POST", "/drafts/d1/restore").map((c) => c.body)).toEqual([{ version: 1 }]);
    await waitFor(() => expect(body.value).toBe("First text."));
    expect(saveState()).toBe("Saved · version 3");
    expect(screen.getByText("Version history (3)")).toBeTruthy();
    expect(screen.getByText("Restored from version 1")).toBeTruthy();
  });

  it("will not restore over unsaved edits", async () => {
    const { user, body } = await openDraft(twoVersions());
    await user.type(body, " Unsaved.");
    expect(button("Restore version 1").disabled).toBe(true);
    expect(button("Restore version 1").title).toBe("Save or discard your changes first");
  });
});

describe("asking the assistant for a rewrite", () => {
  it("sends the request with this draft as its subject, and changes nothing by itself", async () => {
    const { user, server, body } = await openDraft(draft(), {
      "POST /assistant/messages": { body: { id: 2, role: "assistant", created_at: "2026-11-30T09:00:00+00:00", text: "Here is a more formal version." } },
    });
    await user.click(button("More formal"));
    await waitFor(() => expect(server.of("POST", "/assistant/messages")).toHaveLength(1));
    expect(server.of("POST", "/assistant/messages")[0]!.body).toEqual({
      message: "Make it more formal",
      context: { route: "/drafts/d1", draft_id: "d1" },
    });
    expect(body.value).toBe(ORIGINAL);
    expect(saveState()).toBe("Saved · version 1");
    expect(server.of("PUT", "/drafts/d1")).toHaveLength(0);
  });
});
