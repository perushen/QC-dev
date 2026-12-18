// The assistant panel. What is being held to: it explains its limits, it shows structured answers
// with their sources, and the two things that can lead to a change (a proposed rewrite, a decision)
// do nothing until the user presses the button in front of them.
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";
import { AssistantPanel } from "../src/components/Assistant";
import { clearCache } from "../src/lib/query";
import type { AccountCard, ActionItem, Block, ChatMessage, Meeting, Recommendation, StaleRelationship, TimelineEvent } from "../src/types";
import { draft, draftServer, me, mockApi, networkDown, renderSignedIn, signedIn } from "./helpers";

afterEach(() => {
  clearCache();
});

const asked = (id: number, text: string): ChatMessage => ({ id, role: "user", created_at: "2026-11-30T09:00:00+00:00", text });
const answer = (id: number, text: string, blocks: Block[] = [], extra: Partial<ChatMessage> = {}): ChatMessage => ({
  id, role: "assistant", created_at: "2026-11-30T09:00:05+00:00", text, blocks,
  meta: { intent: "test", provider: "mock", model_called: false, accounts: [] }, ...extra,
});

type Proposal = Extract<Block, { type: "draft_proposal" }>;
const proposal = (over: Partial<Proposal> = {}): Proposal => ({
  type: "draft_proposal", proposal_id: "p1", draft_id: "d1", account_name: "Meridian Pension Fund", to: "client@example.test",
  label: "More formal", base_version: 1,
  before: { subject: "Following up", body: "Hi Sarah, a short note." },
  after: { subject: "Following up", body: "Dear Sarah, a short note." },
  diff: [{ op: "delete", text: "Hi" }, { op: "insert", text: "Dear" }, { op: "equal", text: " Sarah, a short note." }],
  subject_changed: false, warnings: [], status: "pending", provider: "mock", ...over,
});

const approveCard: Block = {
  type: "confirmation", action: "approve_draft", draft_id: "d1", title: "Approve this draft?",
  detail: "Approving locks the text under your name. Nothing is sent.", confirm_label: "Approve draft",
};

function openPanel(routes: Parameters<typeof mockApi>[0], at = "/assistant") {
  const server = mockApi(routes);
  renderSignedIn(<AssistantPanel mode="page" visible />, { at });
  return { server, user: userEvent.setup() };
}

const changes = (server: ReturnType<typeof mockApi>) => server.calls.filter((c) => c.method !== "GET").map((c) => `${c.method} ${c.path}`);
const input = () => screen.getByLabelText("Message the assistant") as HTMLTextAreaElement;

describe("before anything is asked", () => {
  it("says what it reads and what it will never do", async () => {
    openPanel(signedIn());
    expect(await screen.findByText("Ask about your accounts, drafts or what to do next.")).toBeTruthy();
    expect(screen.getByText(/I only read the accounts you cover.*I never send or approve anything/)).toBeTruthy();
    expect(screen.getByText(/Drafts only: nothing is ever sent from here\./)).toBeTruthy();
  });

  it("says plainly whether a model is involved", async () => {
    openPanel(signedIn());
    expect(await screen.findByText("Built-in mode · no model calls")).toBeTruthy();
  });

  it("says so when answers come from Claude", async () => {
    openPanel(signedIn(me({ assistant: { provider: "claude", model_calls: true } }), [
      asked(1, "Summarise Meridian"),
      answer(2, "A summary.", [], { meta: { intent: "summarize_account", provider: "claude", model_called: true, accounts: ["acc_001"] } }),
    ]));
    expect(await screen.findByText("Claude, grounded in your sources")).toBeTruthy();
    expect(await screen.findByText(/Answered with Claude from your sources/)).toBeTruthy();
  });
});

describe("asking", () => {
  it("sends a starter question along with the page the user is on", async () => {
    const { server, user } = openPanel({ ...signedIn(), "POST /assistant/messages": { body: answer(2, "Here are your priorities.") } });
    await user.click(await screen.findByRole("button", { name: "What should I focus on today?" }));
    expect(await screen.findByText("Here are your priorities.")).toBeTruthy();
    expect(server.of("POST", "/assistant/messages").map((c) => c.body)).toEqual([
      { message: "What should I focus on today?", context: { route: "/assistant" } },
    ]);
    expect(screen.getByText(/Computed from your data · no model call/)).toBeTruthy();
  });

  it("sends on Enter, keeps Shift+Enter for a new line, and ignores an empty box", async () => {
    const { server, user } = openPanel({ ...signedIn(), "POST /assistant/messages": { body: answer(2, "Done.") } });
    await screen.findByText("Ask about your accounts, drafts or what to do next.");
    await user.type(input(), "   {Enter}");
    expect(server.of("POST", "/assistant/messages")).toHaveLength(0);
    await user.clear(input());
    await user.type(input(), "first line{Shift>}{Enter}{/Shift}second line");
    expect(server.of("POST", "/assistant/messages")).toHaveLength(0);
    expect(input().value).toBe("first line\nsecond line");
    await user.type(input(), "{Enter}");
    expect(await screen.findByText("Done.")).toBeTruthy();
    expect(server.of("POST", "/assistant/messages")[0]!.body).toMatchObject({ message: "first line\nsecond line" });
    expect(input().value).toBe("");
  });

  it("tells the assistant which draft is on screen, and offers rewrites for it", async () => {
    const drafts = draftServer(draft());
    const { server, user } = openPanel(
      { ...signedIn(), ...drafts.routes, "POST /assistant/messages": { body: answer(2, "A suggestion follows.") } }, "/drafts/d1");
    expect(await screen.findByText("Draft: Following up")).toBeTruthy(); // "Looking at ..."
    await user.click(screen.getByRole("button", { name: "Make it more concise" }));
    await screen.findByText("A suggestion follows.");
    expect(server.of("POST", "/assistant/messages")[0]!.body).toEqual({
      message: "Make it more concise", context: { route: "/drafts/d1", draft_id: "d1" },
    });
    expect(changes(server)).toEqual(["POST /assistant/messages"]); // asking for a rewrite writes nothing
  });

  it("tells the assistant which account is on screen", async () => {
    const { server, user } = openPanel({
      ...signedIn(), "GET /accounts/acc_001": { body: { id: "acc_001", name: "Meridian Pension Fund" } },
      "POST /assistant/messages": { body: answer(2, "Summary.") },
    }, "/accounts/acc_001");
    expect(await screen.findByText("Meridian Pension Fund")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Summarise this account" }));
    await screen.findByText("Summary.");
    expect(server.of("POST", "/assistant/messages")[0]!.body).toEqual({
      message: "Summarise this account", context: { route: "/accounts/acc_001", account_id: "acc_001" },
    });
  });

  it("keeps a question that could not be sent and offers to try again", async () => {
    let down = true;
    const { user } = openPanel({
      ...signedIn(), "POST /assistant/messages": () => (down ? networkDown() : { body: answer(2, "Now it works.") }),
    });
    await screen.findByText("Ask about your accounts, drafts or what to do next.");
    await user.type(input(), "Hello{Enter}");
    const failed = await screen.findByRole("alert");
    expect(failed.textContent).toContain("Hello");
    expect(failed.textContent).toContain("Not sent. Can't reach the server.");
    down = false;
    await user.click(within(failed).getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("Now it works.")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getAllByText("Hello")).toHaveLength(1); // asked once, shown once
  });

  it("offers the follow-ups that came with the latest answer", async () => {
    const { server, user } = openPanel({
      ...signedIn(me(), [asked(1, "Priorities?"), answer(2, "Three things.", [], { suggestions: ["Why is the top item urgent?"] })]),
      "POST /assistant/messages": { body: answer(4, "Because the meeting is in 2 days.") },
    });
    await user.click(await screen.findByRole("button", { name: "Why is the top item urgent?" }));
    expect(await screen.findByText("Because the meeting is in 2 days.")).toBeTruthy();
    expect(server.of("POST", "/assistant/messages")).toHaveLength(1);
  });
});

describe("a proposed rewrite", () => {
  function withProposal(first: Proposal, routes: Parameters<typeof mockApi>[0] = {}) {
    let history = [asked(1, "Make it more formal"), answer(2, "Here is a more formal version.", [first])];
    const becomes = (status: Proposal["status"]) => {
      history = [history[0]!, answer(2, "Here is a more formal version.", [{ ...first, status }])];
    };
    const opened = openPanel({ ...signedIn(), "GET /assistant/history": () => ({ body: history }), ...routes });
    return { ...opened, becomes };
  }

  it("is shown as a comparison, and changes nothing by being shown", async () => {
    const { server, user } = withProposal(proposal());
    const card = await screen.findByTestId("proposal");
    expect(card.dataset.status).toBe("pending");
    expect(within(card).getByText("Awaiting your decision")).toBeTruthy();
    expect(card.querySelector("del")?.textContent).toBe("Hi");
    expect(card.querySelector("ins")?.textContent).toBe("Dear");
    expect(card.textContent).toContain("compared with version 1");
    expect(within(card).getByText("Applying saves the text. Approval stays a separate step.")).toBeTruthy();

    await user.click(within(card).getByRole("button", { name: "Result" }));
    expect(card.querySelector(".diff")?.textContent).toBe("Dear Sarah, a short note.");
    expect(changes(server)).toEqual([]);
  });

  it("shows a changed subject and anything the reviewer should check", async () => {
    withProposal(proposal({
      subject_changed: true, after: { subject: "Following up on our proposal", body: "Dear Sarah, a short note." },
      warnings: ["The rewrite no longer mentions a date that was in the original: 2 Dec 2026."],
    }));
    const card = await screen.findByTestId("proposal");
    expect(card.querySelector(".proposal__subject del")?.textContent).toBe("Following up");
    expect(card.querySelector(".proposal__subject ins")?.textContent).toBe("Following up on our proposal");
    const warning = within(card).getByRole("alert");
    expect(warning.textContent).toContain("Check before applying");
    expect(warning.textContent).toContain("no longer mentions a date");
  });

  it("is saved as a new version only when applied, and never approves anything", async () => {
    const applied = draft({ version: 2, body: "Dear Sarah, a short note." });
    const { server, user, becomes } = withProposal(proposal(), {
      "POST /assistant/proposals/p1/apply": () => {
        becomes("applied");
        return { body: { status: "applied", draft: applied } };
      },
    });
    const card = await screen.findByTestId("proposal");
    await user.click(within(card).getByRole("button", { name: "Apply as new version" }));
    expect(await screen.findByText("Applied as version 2. It still needs your review and approval.")).toBeTruthy();
    await waitFor(() => expect(screen.getByTestId("proposal").dataset.status).toBe("applied"));
    expect(screen.queryByRole("button", { name: "Apply as new version" })).toBeNull();
    expect(screen.getByText("This suggestion was saved as a new version of the draft.")).toBeTruthy();
    expect(changes(server)).toEqual(["POST /assistant/proposals/p1/apply"]);

    await user.click(screen.getByRole("button", { name: "Open draft" }));
    expect(screen.getByTestId("location").textContent).toBe("/drafts/d1");
  });

  it("can be discarded, which leaves the draft alone", async () => {
    const { server, user, becomes } = withProposal(proposal(), {
      "POST /assistant/proposals/p1/discard": () => {
        becomes("discarded");
        return { body: { status: "discarded" } };
      },
    });
    const card = await screen.findByTestId("proposal");
    await user.click(within(card).getByRole("button", { name: "Discard" }));
    await waitFor(() => expect(screen.getByTestId("proposal").dataset.status).toBe("discarded"));
    expect(screen.getByText("This suggestion was discarded. The draft was not changed.")).toBeTruthy();
    expect(changes(server)).toEqual(["POST /assistant/proposals/p1/discard"]);
  });

  it("cannot be applied once the draft has moved on", async () => {
    const { user, becomes } = withProposal(proposal(), {
      "POST /assistant/proposals/p1/apply": () => {
        becomes("stale");
        return { status: 409, body: { error: "The draft changed after this suggestion was made. Ask for a new rewrite.", code: "stale" } };
      },
    });
    const card = await screen.findByTestId("proposal");
    await user.click(within(card).getByRole("button", { name: "Apply as new version" }));
    expect((await screen.findByRole("alert")).textContent).toBe(
      "That suggestion is out of date, so nothing was changed. Ask again for a fresh rewrite.",
    );
    await waitFor(() => expect(screen.getByTestId("proposal").dataset.status).toBe("stale"));
    expect(screen.getByText("Out of date")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Apply as new version" })).toBeNull();
  });
});

describe("a decision the assistant was asked for", () => {
  function withCard(block: Block, initial = draft()) {
    const drafts = draftServer(initial);
    const opened = openPanel({ ...signedIn(me(), [asked(1, "Approve this draft"), answer(2, "Please confirm below.", [block])]), ...drafts.routes });
    return { ...opened, drafts };
  }

  it("is only ever put in front of the user: asking does not do it", async () => {
    const { server } = withCard(approveCard);
    const card = await screen.findByTestId("confirmation");
    expect(await within(card).findByText("Following up")).toBeTruthy();
    expect(card.querySelector("pre")?.textContent).toBe(draft().body); // the live text, in full
    expect(within(card).getByText("Version 1 · Meridian Pension Fund")).toBeTruthy();
    expect(within(card).getByRole("button", { name: "Approve draft" })).toBeTruthy();
    expect(changes(server)).toEqual([]);
  });

  it("approves exactly the text shown in the card when the user presses the button", async () => {
    const { server, user } = withCard(approveCard);
    const card = await screen.findByTestId("confirmation");
    await user.click(await within(card).findByRole("button", { name: "Approve draft" }));
    expect(await screen.findByText("Approved. Nothing has been sent.")).toBeTruthy();
    expect(server.of("POST", "/drafts/d1/approve").map((c) => c.body)).toEqual([
      { version: 1, subject: "Following up", body: draft().body },
    ]);
    await waitFor(() => expect(within(card).queryByRole("button", { name: "Approve draft" })).toBeNull());
    expect(card.textContent).toContain("This draft is now approved, so this step no longer applies.");
    expect(changes(server)).toEqual(["POST /drafts/d1/approve"]); // approved, not released
  });

  it("decides nothing if the draft changed after the card was drawn, and shows the text as it is now", async () => {
    const { user, drafts } = withCard(approveCard);
    const card = await screen.findByTestId("confirmation");
    const press = await within(card).findByRole("button", { name: "Approve draft" });
    drafts.savedElsewhere("Text saved from another window.");
    await user.click(press);
    const refusal = await within(card).findByRole("alert");
    expect(refusal.textContent).toBe(
      "This draft changed while you were reviewing it. Nothing was changed. The draft as it stands now is shown here: read it before deciding.",
    );
    await waitFor(() => expect(card.querySelector("pre")?.textContent).toBe("Text saved from another window."));
    expect(drafts.current.status).toBe("PENDING_REVIEW");
  });

  it("offers no button for a draft that has already been decided", async () => {
    withCard(approveCard, draft({ status: "REJECTED", reviewer: "demo.user@examplefirm.test" }));
    const card = await screen.findByTestId("confirmation");
    expect(await within(card).findByText(/This draft is now rejected, so this step no longer applies\./)).toBeTruthy();
    expect(within(card).queryByRole("button", { name: "Approve draft" })).toBeNull();
  });

  it("offers release only for an approved draft, once", async () => {
    const release: Block = { ...approveCard, action: "release_draft", title: "Release to the outbox?", confirm_label: "Release to outbox" };
    const { server, user } = withCard(release, draft({ status: "APPROVED", reviewer: "demo.user@examplefirm.test" }));
    const card = await screen.findByTestId("confirmation");
    await user.click(await within(card).findByRole("button", { name: "Release to outbox" }));
    expect(await screen.findByText("Released to the local outbox.")).toBeTruthy();
    await waitFor(() => expect(within(card).queryByRole("button", { name: "Release to outbox" })).toBeNull());
    expect(card.textContent).toContain("This draft has been released to the outbox.");
    expect(server.of("POST", "/drafts/d1/release")).toHaveLength(1);
  });

  it("says so when the draft is not one the user can see", async () => {
    openPanel({
      ...signedIn(me(), [asked(1, "Approve it"), answer(2, "Please confirm below.", [approveCard])]),
      "GET /drafts/d1": { status: 404, body: { error: "draft not found" } },
    });
    const card = await screen.findByTestId("confirmation");
    expect((await within(card).findByRole("alert")).textContent).toContain("That item could not be found.");
    expect(within(card).queryByRole("button", { name: "Approve draft" })).toBeNull();
  });
});

describe("structured answers", () => {
  const account: AccountCard = {
    id: "acc_001", name: "Meridian Pension Fund", type: "pension_fund", summary: "A long-standing client.", owner: "Demo User",
    owner_is_me: true, deals: [{ id: "deal_1", name: "Global Equity Mandate", stage: "Proposal", amount_usd: 250_000_000 }],
    next_meeting: "2026-12-02T14:00:00+00:00", meeting_agenda: "Mandate review", last_inbound: "2026-11-12T08:00:00+00:00",
    days_since_inbound: 18, open_actions: 2, overdue_actions: 1, pending_drafts: 1, has_brief: true,
    flags: [{ level: "high", text: "1 overdue action" }],
  };
  const rec: Recommendation = {
    key: "meeting:acc_001", account_id: "acc_001", account_name: "Meridian Pension Fund", type: "MEETING_PREP",
    title: "Prepare for the Meridian meeting", explanation: "The meeting is in 2 days and the brief has 2 open gaps.",
    urgency: "high", score: 90, urgency_reason: "Meeting in 2 days", evidence: [{ id: "cal_1", label: "Calendar: mandate review" }],
    actions: [{ kind: "open_brief", label: "Open brief", target: "acc_001" }], state: "active", snoozed_until: null,
  };
  const event: TimelineEvent = {
    at: "2026-11-18T10:00:00+00:00", kind: "document", title: "Proposal v2 shared", detail: "Sent to Sarah Chen.",
    citations: [{ id: "doc_201", label: "Proposal v2" }], future: false,
  };
  const task: ActionItem = {
    id: "act_1", account_id: "acc_001", account_name: "Meridian Pension Fund", description: "Send the fee comparison",
    owner: "Demo User", owner_is_me: true, due: "2026-11-25", status: "open", overdue: true, days_overdue: 5,
  };
  const meeting: Meeting = {
    account_id: "acc_001", account_name: "Meridian Pension Fund", at: "2026-12-02T14:00:00+00:00", hours_until: 53,
    agenda: "Mandate review", attendees: ["Sarah Chen"], has_brief: true, brief_generated_at: "2026-11-30T09:00:00+00:00",
  };
  const quiet: StaleRelationship = {
    account_id: "acc_003", account_name: "Northwind Endowment", last_inbound: "2026-10-01T09:00:00+00:00",
    days_since_inbound: 60, last_outbound: "2026-11-01T09:00:00+00:00", days_since_outbound: 29,
  };

  async function show(blocks: Block[], routes: Parameters<typeof mockApi>[0] = {}) {
    const opened = openPanel({ ...signedIn(me(), [asked(1, "Show me"), answer(2, "Here you go.", blocks)]), ...routes });
    const message = await screen.findByTestId("assistant-message");
    return { ...opened, message };
  }

  it("draws an account card with its flags, deal and dates measured from the server's clock", async () => {
    const { message } = await show([{ type: "account_card", account }]);
    expect(within(message).getByRole("link", { name: "Meridian Pension Fund" }).getAttribute("href")).toBe("/accounts/acc_001");
    expect(message.textContent).toContain("1 overdue action");
    expect(message.textContent).toContain("Global Equity Mandate · Proposal · $250M");
    expect(message.textContent).toContain("2 Dec 2026 (in 2 days)");
    expect(message.textContent).toContain("12 Nov 2026 (18 days ago)");
  });

  it("puts a source next to every claim and lists gaps instead of guessing", async () => {
    const { message } = await show([{
      type: "claims", title: "Meridian at a glance",
      claims: [{ text: "The proposal was shared on 18 Nov 2026.", citations: [{ id: "doc_201", label: "Proposal v2" }] }],
      gaps: ["No fee decision is recorded."],
    }]);
    expect(within(message).getByText("The proposal was shared on 18 Nov 2026.")).toBeTruthy();
    expect(within(message).getByRole("button", { name: /Source:\s*Proposal v2/ })).toBeTruthy();
    expect(within(message).getByText("not found in the sources, so listed rather than guessed")).toBeTruthy();
    expect(within(message).getByText("No fee decision is recorded.")).toBeTruthy();
  });

  it("draws a timeline with relative dates and a way to the full history", async () => {
    const { message } = await show([{ type: "timeline", account_id: "acc_001", account_name: "Meridian Pension Fund", events: [event], total: 14 }]);
    expect(message.textContent).toContain("18 Nov 2026, 12:00 · 12 days ago · Document shared");
    expect(within(message).getByText("Proposal v2 shared")).toBeTruthy();
    expect(message.textContent).toContain("Showing the latest 1 of 14.");
    expect(within(message).getByRole("link", { name: "Open the full timeline" }).getAttribute("href")).toBe("/accounts/acc_001?tab=timeline");
  });

  it("draws a priority list with urgency in words, not colour alone", async () => {
    const { message } = await show([{ type: "priority_list", title: "Today", items: [rec] }]);
    const card = within(message).getByRole("article", { name: "Prepare for the Meridian meeting" });
    expect(card.textContent).toContain("High urgency");
    expect(card.textContent).toContain("Meeting in 2 days");
    expect(within(card).getByRole("link", { name: "Open brief" }).getAttribute("href")).toBe("/briefs/acc_001");
    for (const name of ["Why?", "Snooze", "Dismiss"]) expect(within(card).getByRole("button", { name }), name).toBeTruthy();
  });

  it("explains a recommendation step by step, each step with its evidence", async () => {
    const { message } = await show([{
      type: "recommendation", rec,
      reasoning: [
        { text: "A meeting with Meridian is on the calendar in 2 days.", citations: [{ id: "cal_1", label: "Calendar: mandate review" }] },
        { text: "The current brief lists 2 open gaps.", citations: [] },
      ],
    }]);
    expect(within(message).getByText("How this was worked out")).toBeTruthy();
    const steps = [...message.querySelectorAll(".reasoning li")];
    expect(steps.map((li) => li.querySelector("span")?.textContent)).toEqual([
      "A meeting with Meridian is on the calendar in 2 days.", "The current brief lists 2 open gaps.",
    ]);
    expect(within(steps[0] as HTMLElement).getByRole("button", { name: /Source:\s*Calendar: mandate review/ })).toBeTruthy();
    expect(within(message).queryByRole("button", { name: "Why?" })).toBeNull(); // it is already the answer to "why"
  });

  it("draws drafts, tasks, meetings and quiet relationships as lists that link to the records", async () => {
    const { message } = await show([
      { type: "draft_list", title: "Waiting for you", drafts: [draft()] },
      { type: "task_list", title: "Overdue", items: [task] },
      { type: "meeting_list", meetings: [meeting] },
      { type: "relationship_list", items: [quiet] },
      { type: "gaps", account_name: "Meridian Pension Fund", items: ["No fee decision is recorded."] },
      { type: "notice", level: "warning", text: "I can only see accounts you cover." },
      { type: "actions", items: [{ kind: "open_account", label: "Open account", target: "acc_001" }] },
    ]);
    expect(within(message).getByRole("link", { name: "Following up" }).getAttribute("href")).toBe("/drafts/d1");
    expect(message.textContent).toContain("Follow-up email · Meridian Pension Fund · version 1");
    expect(message.textContent).toContain("Awaiting review");
    expect(message.textContent).toContain("Send the fee comparison");
    expect(message.textContent).toContain("Due 25 Nov 2026 · Yours");
    expect(message.textContent).toContain("5 days overdue");
    expect(message.textContent).toContain("2 Dec 2026, 16:00 · in 2 days");
    expect(message.textContent).toContain("Last heard from them 1 Oct 2026 · we last wrote 1 Nov 2026");
    expect(message.textContent).toContain("60 days quiet");
    expect(message.textContent).toContain("Gaps for Meridian Pension Fund");
    expect(within(message).getByRole("alert").textContent).toContain("I can only see accounts you cover.");
    expect(within(message).getByRole("link", { name: "Open account" }).getAttribute("href")).toBe("/accounts/acc_001");
  });

  it("puts an editable draft in the conversation, with the same saved and unsaved states", async () => {
    const drafts = draftServer(draft());
    const { message, user, server } = await show([{ type: "draft_editor", draft_id: "d1", draft: draft() }], drafts.routes);
    const body = (await within(message).findByLabelText("Message")) as HTMLTextAreaElement;
    expect(within(message).getByTestId("save-state").textContent).toBe("Saved · version 1");
    await user.type(body, " Added here.");
    expect(within(message).getByTestId("save-state").textContent).toBe("Unsaved changes");
    await user.click(within(message).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(within(message).getByTestId("save-state").textContent).toBe("Saved · version 2"));
    expect(server.of("PUT", "/drafts/d1")[0]!.body).toMatchObject({ base_version: 1 });
    // Editing here is all it does: approval lives on the draft's own page.
    expect(within(message).queryByRole("button", { name: /Approve/ })).toBeNull();
    expect(within(message).getByRole("link", { name: "Open full editor" }).getAttribute("href")).toBe("/drafts/d1");
  });

  it("shows the text of an answer even when it carries a block this version does not know", async () => {
    const { message } = await show([{ type: "hologram", payload: 1 } as unknown as Block]);
    expect(within(message).getByText("Here you go.")).toBeTruthy();
  });
});

describe("clearing the conversation", () => {
  it("asks first, then deletes the history and nothing else", async () => {
    const { server, user } = openPanel({
      ...signedIn(me(), [asked(1, "Hello"), answer(2, "Hi.")]), "DELETE /assistant/history": { status: 204 },
    });
    await screen.findByText("Hi.");
    await user.click(screen.getByRole("button", { name: "Conversation options" }));
    await user.click(screen.getByRole("menuitem", { name: "Clear conversation" }));
    const question = await screen.findByRole("dialog", { name: "Clear this conversation?" });
    expect(question.textContent).toContain("Drafts, saved versions and briefs are not affected.");
    expect(changes(server)).toEqual([]);
    await user.click(within(question).getByRole("button", { name: "Clear conversation" }));
    expect(await screen.findByText("Ask about your accounts, drafts or what to do next.")).toBeTruthy();
    expect(changes(server)).toEqual(["DELETE /assistant/history"]);
  });
});
