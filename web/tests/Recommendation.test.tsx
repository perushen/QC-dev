// Proactive recommendations: explanation, evidence and urgency on the card; snooze, dismiss and
// restore under the user's control; and "generate a brief" behind an explicit confirmation.
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";
import { GenerateBriefButton, RecommendationCard } from "../src/components/domain";
import { clearCache } from "../src/lib/query";
import type { Me, Recommendation } from "../src/types";
import { me, mockApi, renderSignedIn, signedIn } from "./helpers";

afterEach(() => {
  clearCache();
});

const rec = (over: Partial<Recommendation> = {}): Recommendation => ({
  key: "stale:acc_002:msg_9", account_id: "acc_002", account_name: "Harbor Family Office", type: "STALE_OUTBOUND",
  title: "Follow up with Harbor Family Office",
  explanation: "Our last email was sent on 12 Nov 2026 and has had no reply in the 18 days since.",
  urgency: "medium", score: 55, urgency_reason: "18 days without a reply; flagged after 10",
  evidence: [{ id: "msg_9", label: "Email: fee schedule" }],
  actions: [{ kind: "open_draft", label: "Review draft", target: "d7" }, { kind: "open_account", label: "Open account", target: "acc_002" }],
  state: "active", snoozed_until: null, ...over,
});

async function showCard(r: Recommendation, routes: Parameters<typeof mockApi>[0] = {}, who: Me = me()) {
  const server = mockApi({ ...signedIn(who), "POST /recommendations/state": { body: { ok: true } }, ...routes });
  renderSignedIn(<RecommendationCard rec={r} />);
  const card = await screen.findByRole("article", { name: r.title });
  return { server, card, user: userEvent.setup() };
}

describe("a recommendation", () => {
  it("says what to do, why now, and what it is based on", async () => {
    const { card } = await showCard(rec());
    expect(card.textContent).toContain("Medium urgency"); // in words, not by colour alone
    expect(card.textContent).toContain("18 days without a reply; flagged after 10");
    expect(within(card).getByText(/Our last email was sent on 12 Nov 2026/)).toBeTruthy();
    expect(within(card).getByRole("button", { name: /Source:\s*Email: fee schedule/ })).toBeTruthy();
    expect(within(card).getByRole("link", { name: "Review draft" }).getAttribute("href")).toBe("/drafts/d7");
    expect(within(card).getByRole("link", { name: "Open account" }).getAttribute("href")).toBe("/accounts/acc_002");
    expect(within(card).getByRole("link", { name: "Harbor Family Office" }).getAttribute("href")).toBe("/accounts/acc_002");
  });

  it("can be questioned: 'Why?' asks the assistant about this exact recommendation", async () => {
    const { server, card, user } = await showCard(rec(), {
      "POST /assistant/messages": { body: { id: 2, role: "assistant", created_at: "2026-11-30T09:00:00+00:00", text: "Because." } },
    });
    await user.click(within(card).getByRole("button", { name: "Why?" }));
    await waitFor(() => expect(server.of("POST", "/assistant/messages")).toHaveLength(1));
    expect(server.of("POST", "/assistant/messages")[0]!.body).toEqual({
      message: "Why is this recommended?", context: { route: "/", rec_key: "stale:acc_002:msg_9" },
    });
  });

  it("can be snoozed for one of the configured lengths, with the user's default first", async () => {
    const who = me({ prefs: { ...me().prefs, default_snooze_hours: 72 } });
    const { server, card, user } = await showCard(rec(), {}, who);
    await user.click(within(card).getByRole("button", { name: "Snooze" }));
    expect(screen.getAllByRole("menuitem").map((i) => i.textContent)).toEqual([
      "For 3 days (your default)", "For 1 day", "For 1 week",
    ]);
    await user.click(screen.getByRole("menuitem", { name: "For 1 week" }));
    expect(await screen.findByText("Snoozed for 1 week. It will come back on its own.")).toBeTruthy();
    expect(server.of("POST", "/recommendations/state").map((c) => c.body)).toEqual([
      { key: "stale:acc_002:msg_9", state: "snoozed", hours: 168 },
    ]);
  });

  it("can be dismissed, and the dismissal undone from the confirmation", async () => {
    const { server, card, user } = await showCard(rec());
    await user.click(within(card).getByRole("button", { name: "Dismiss" }));
    expect(await screen.findByText("Dismissed. You can bring it back from Settings.")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(server.of("POST", "/recommendations/state")).toHaveLength(2));
    expect(server.of("POST", "/recommendations/state").map((c) => c.body)).toEqual([
      { key: "stale:acc_002:msg_9", state: "dismissed", hours: null },
      { key: "stale:acc_002:msg_9", state: "active", hours: null },
    ]);
  });

  it("says so when the change could not be saved", async () => {
    const { card, user } = await showCard(rec(), { "POST /recommendations/state": { status: 500 } });
    await user.click(within(card).getByRole("button", { name: "Dismiss" }));
    expect((await screen.findByRole("alert")).textContent).toContain("Something went wrong on the server. Try again.");
  });

  it("shows when a snoozed one returns, and can be restored early", async () => {
    const { server, card, user } = await showCard(rec({ state: "snoozed", snoozed_until: "2026-12-03T09:00:00+00:00" }));
    expect(card.textContent).toContain("Snoozed until 3 Dec 2026, 11:00");
    expect(within(card).queryByRole("button", { name: "Dismiss" })).toBeNull();
    await user.click(within(card).getByRole("button", { name: "Restore" }));
    expect(await screen.findByText("Recommendation restored.")).toBeTruthy();
    expect(server.of("POST", "/recommendations/state")[0]!.body).toEqual({ key: "stale:acc_002:msg_9", state: "active", hours: null });
  });
});

describe("generating a brief", () => {
  const run = { body: { run_id: "run_1", brief: { account_id: "acc_001" }, hits: 1, new_drafts: [{ id: "d9" }] } };

  async function showButton(who: Me, routes: Parameters<typeof mockApi>[0] = {}) {
    const server = mockApi({ ...signedIn(who), "POST /accounts/acc_001/run": run, ...routes });
    renderSignedIn(<GenerateBriefButton accountId="acc_001" accountName="Meridian Pension Fund" hasBrief={false} />);
    return { server, user: userEvent.setup(), trigger: await screen.findByRole("button", { name: "Generate brief" }) };
  }

  it("asks first, and says that no model is called in built-in mode", async () => {
    const { server, user, trigger } = await showButton(me());
    await user.click(trigger);
    const question = await screen.findByRole("dialog", { name: "Generate the brief for Meridian Pension Fund?" });
    expect(question.textContent).toContain("every point cites its source");
    expect(question.textContent).toContain("no model is called and nothing is sent to the client");
    expect(server.of("POST", "/accounts/acc_001/run")).toHaveLength(0);

    await user.click(within(question).getByRole("button", { name: "Cancel" }));
    expect(server.of("POST", "/accounts/acc_001/run")).toHaveLength(0);
  });

  it("says so when a model will write the brief, and that the data it sees is masked", async () => {
    const { user, trigger } = await showButton(me({ brief_model_calls: true }));
    await user.click(trigger);
    const question = await screen.findByRole("dialog", { name: "Generate the brief for Meridian Pension Fund?" });
    expect(question.textContent).toContain("written by the configured Claude model from a masked copy of the account data");
  });

  it("runs once confirmed, and reports any drafts it queued for review", async () => {
    const { server, user, trigger } = await showButton(me());
    await user.click(trigger);
    const question = await screen.findByRole("dialog", { name: "Generate the brief for Meridian Pension Fund?" });
    await user.click(within(question).getByRole("button", { name: "Generate brief" }));
    expect(await screen.findByText("Brief for Meridian Pension Fund generated. 1 new draft queued for your review.")).toBeTruthy();
    expect(server.of("POST", "/accounts/acc_001/run")).toHaveLength(1);
    await user.click(screen.getByRole("button", { name: "Open brief" }));
    expect(screen.getByTestId("location").textContent).toBe("/briefs/acc_001");
  });

  it("keeps the question open with the reason when the run fails", async () => {
    const { user, trigger } = await showButton(me(), { "POST /accounts/acc_001/run": { status: 503 } });
    await user.click(trigger);
    const question = await screen.findByRole("dialog", { name: "Generate the brief for Meridian Pension Fund?" });
    await user.click(within(question).getByRole("button", { name: "Generate brief" }));
    expect((await within(question).findByRole("alert")).textContent).toBe("The service is temporarily unavailable. Try again shortly.");
  });
});
