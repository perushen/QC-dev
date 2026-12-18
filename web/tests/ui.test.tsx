// The generic building blocks, mostly from a keyboard's point of view.
import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { MemoryRouter } from "react-router";
import { describe, expect, it, vi } from "vitest";
import { ApiError } from "../src/api";
import {
  Button, ConfirmDialog, Dialog, ErrorState, Field, Menu, PageHeader, QueryView, TabPanel, Tabs,
} from "../src/components/ui";

const focused = () => document.activeElement as HTMLElement;

describe("Tabs", () => {
  const TABS = [{ id: "overview", label: "Overview" }, { id: "timeline", label: "Timeline", count: 14 }, { id: "drafts", label: "Drafts" }];

  function Harness() {
    const [active, setActive] = useState("overview");
    return (
      <>
        <Tabs tabs={TABS} active={active} onChange={setActive} label="Account sections" />
        <TabPanel id={active}>Content of {active}</TabPanel>
      </>
    );
  }

  it("is one stop in the tab order, with arrow keys moving between tabs", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    const tabs = screen.getAllByRole("tab");
    expect(tabs.map((t) => t.tabIndex)).toEqual([0, -1, -1]);
    await user.tab();
    expect(focused()).toBe(tabs[0]);

    await user.keyboard("{ArrowRight}");
    expect(focused()).toBe(tabs[1]);
    expect(tabs[1]!.getAttribute("aria-selected")).toBe("true");
    expect(tabs.map((t) => t.tabIndex)).toEqual([-1, 0, -1]);
    expect(screen.getByRole("tabpanel").textContent).toBe("Content of timeline");

    await user.keyboard("{End}");
    expect(focused()).toBe(tabs[2]);
    await user.keyboard("{ArrowRight}"); // wraps
    expect(focused()).toBe(tabs[0]);
    await user.keyboard("{ArrowLeft}");
    expect(focused()).toBe(tabs[2]);
    await user.keyboard("{Home}");
    expect(focused()).toBe(tabs[0]);

    await user.tab(); // leaves the tab list for the panel
    expect(focused()).toBe(screen.getByRole("tabpanel"));
  });

  it("ties each tab to its panel for assistive technology", () => {
    render(<Harness />);
    const list = screen.getByRole("tablist", { name: "Account sections" });
    const first = within(list).getByRole("tab", { name: "Overview" });
    const panel = screen.getByRole("tabpanel");
    expect(first.getAttribute("aria-controls")).toBe(panel.id);
    expect(panel.getAttribute("aria-labelledby")).toBe(first.id);
    expect(within(list).getByRole("tab", { name: /Timeline\s*14/ })).toBeTruthy();
  });
});

describe("Menu", () => {
  function setup() {
    const chosen = vi.fn();
    render(
      <>
        <Menu label="Snooze" items={[
          { label: "For 1 day", onSelect: () => chosen(24) },
          { label: "For 3 days", onSelect: () => chosen(72) },
          { label: "For 1 week", onSelect: () => chosen(168) },
        ]} />
        <button>Elsewhere</button>
      </>,
    );
    return { chosen, user: userEvent.setup(), trigger: screen.getByRole("button", { name: "Snooze" }) };
  }

  it("opens onto its first item and closes on Escape, giving focus back", async () => {
    const { user, trigger, chosen } = setup();
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByRole("menu")).toBeNull();
    await user.click(trigger);
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    const items = screen.getAllByRole("menuitem");
    expect(focused()).toBe(items[0]);

    await user.keyboard("{ArrowDown}{ArrowDown}");
    expect(focused()).toBe(items[2]);
    await user.keyboard("{ArrowDown}"); // wraps
    expect(focused()).toBe(items[0]);
    await user.keyboard("{ArrowUp}");
    expect(focused()).toBe(items[2]);
    await user.keyboard("{Home}");
    expect(focused()).toBe(items[0]);
    await user.keyboard("{End}");
    expect(focused()).toBe(items[2]);

    await user.keyboard("{Escape}");
    expect(screen.queryByRole("menu")).toBeNull();
    expect(focused()).toBe(trigger);
    expect(chosen).not.toHaveBeenCalled();
  });

  it("opens from the keyboard and runs the chosen item once", async () => {
    const { user, trigger, chosen } = setup();
    trigger.focus();
    await user.keyboard("{ArrowDown}");
    expect(screen.getByRole("menu", { name: "Snooze" })).toBeTruthy();
    await user.keyboard("{ArrowDown}{Enter}");
    expect(chosen).toHaveBeenCalledTimes(1);
    expect(chosen).toHaveBeenCalledWith(72);
    expect(screen.queryByRole("menu")).toBeNull();
    expect(focused()).toBe(trigger);
  });

  it("closes when the user clicks somewhere else", async () => {
    const { user, trigger } = setup();
    await user.click(trigger);
    await user.click(screen.getByRole("button", { name: "Elsewhere" }));
    expect(screen.queryByRole("menu")).toBeNull();
  });
});

describe("Dialog", () => {
  it("is a labelled modal that closes through its owner", async () => {
    const onClose = vi.fn();
    const user = userEvent.setup();
    const showModal = vi.spyOn(HTMLDialogElement.prototype, "showModal");
    const { rerender } = render(<Dialog open={false} onClose={onClose} title="Source record">Body</Dialog>);
    expect(screen.queryByRole("dialog", { name: "Source record" })).toBeNull();
    expect(screen.queryByText("Body")).toBeNull(); // nothing is rendered while closed

    rerender(<Dialog open onClose={onClose} title="Source record">Body</Dialog>);
    const dialog = screen.getByRole("dialog", { name: "Source record" }) as HTMLDialogElement;
    expect(showModal).toHaveBeenCalledTimes(1); // modal: the browser traps focus and makes the page inert
    expect(dialog.open).toBe(true);

    await user.click(within(dialog).getByRole("button", { name: "Close" }));
    expect(onClose).toHaveBeenCalledTimes(1);
    fireEvent(dialog, new Event("cancel", { cancelable: true })); // Escape
    expect(onClose).toHaveBeenCalledTimes(2);
    fireEvent.mouseDown(dialog); // a click on the backdrop
    expect(onClose).toHaveBeenCalledTimes(3);
    fireEvent.mouseDown(screen.getByText("Body")); // a click inside is not a dismissal
    expect(onClose).toHaveBeenCalledTimes(3);

    rerender(<Dialog open={false} onClose={onClose} title="Source record">Body</Dialog>);
    expect(dialog.open).toBe(false);
  });

  it("cannot be dismissed when it must be answered", () => {
    const onClose = vi.fn();
    render(<Dialog open onClose={onClose} title="Sign in again" dismissable={false}>Body</Dialog>);
    const dialog = screen.getByRole("dialog", { name: "Sign in again" });
    expect(within(dialog).queryByRole("button", { name: "Close" })).toBeNull();
    const escape = new Event("cancel", { cancelable: true });
    fireEvent(dialog, escape);
    fireEvent.mouseDown(dialog);
    expect(onClose).not.toHaveBeenCalled();
    expect(escape.defaultPrevented).toBe(true); // and the browser is stopped from closing it by itself
  });
});

describe("ConfirmDialog", () => {
  const base = { open: true, title: "Approve version 2?", confirmLabel: "Approve", onConfirm: () => undefined, onCancel: () => undefined };

  it("puts focus on Cancel, so Enter never confirms by accident", () => {
    render(<ConfirmDialog {...base}>Text</ConfirmDialog>);
    expect(focused()).toBe(screen.getByRole("button", { name: "Cancel" }));
  });

  it("confirms and cancels through its owner", async () => {
    const onConfirm = vi.fn();
    const onCancel = vi.fn();
    const user = userEvent.setup();
    render(<ConfirmDialog {...base} onConfirm={onConfirm} onCancel={onCancel}>Text</ConfirmDialog>);
    await user.click(screen.getByRole("button", { name: "Approve" }));
    expect(onConfirm).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it("cannot be cancelled or confirmed twice while the request is in flight", async () => {
    const onConfirm = vi.fn();
    const onCancel = vi.fn();
    const user = userEvent.setup();
    render(<ConfirmDialog {...base} busy onConfirm={onConfirm} onCancel={onCancel}>Text</ConfirmDialog>);
    const confirm = screen.getByRole("button", { name: "Approve" }) as HTMLButtonElement;
    expect(confirm.disabled).toBe(true);
    expect(confirm.getAttribute("aria-busy")).toBe("true");
    expect((screen.getByRole("button", { name: "Cancel" }) as HTMLButtonElement).disabled).toBe(true);
    await user.click(confirm);
    fireEvent(screen.getByRole("dialog"), new Event("cancel", { cancelable: true }));
    expect(onConfirm).not.toHaveBeenCalled();
    expect(onCancel).not.toHaveBeenCalled();
  });

  it("shows why it failed, inside the question", () => {
    render(<ConfirmDialog {...base} error="Something went wrong on the server. Try again.">Text</ConfirmDialog>);
    expect(within(screen.getByRole("dialog")).getByRole("alert").textContent).toBe("Something went wrong on the server. Try again.");
  });
});

describe("Field", () => {
  it("ties the label, hint and error to the control", () => {
    render(
      <Field label="Message" hint="7 words" error="The message is empty.">
        {(p) => <textarea {...p} defaultValue="" />}
      </Field>,
    );
    const control = screen.getByLabelText("Message");
    const describedBy = control.getAttribute("aria-describedby")!.split(" ");
    expect(describedBy.map((id) => document.getElementById(id)?.textContent)).toEqual(["7 words", "The message is empty."]);
    expect(control.getAttribute("aria-invalid")).toBe("true");
    expect(screen.getByRole("alert").textContent).toBe("The message is empty.");
  });

  it("adds nothing when there is no hint or error", () => {
    render(<Field label="Subject">{(p) => <input {...p} />}</Field>);
    const control = screen.getByLabelText("Subject");
    expect(control.hasAttribute("aria-describedby")).toBe(false);
    expect(control.hasAttribute("aria-invalid")).toBe(false);
  });
});

describe("Button", () => {
  it("is never a submit button by accident, and cannot be pressed while busy", async () => {
    const onClick = vi.fn();
    const user = userEvent.setup();
    render(<form onSubmit={() => { throw new Error("submitted"); }}><Button onClick={onClick}>Save</Button><Button busy onClick={onClick}>Saving</Button></form>);
    const [save, saving] = screen.getAllByRole("button") as HTMLButtonElement[];
    expect(save!.type).toBe("button");
    await user.click(save!);
    await user.click(saving!);
    expect(onClick).toHaveBeenCalledTimes(1);
  });
});

describe("loading, empty and error states", () => {
  const idle = { data: undefined, error: undefined, loading: true, refreshing: false, reload: () => undefined };

  it("shows a labelled placeholder while loading", () => {
    render(<QueryView query={idle}>{() => <p>data</p>}</QueryView>);
    expect(screen.getByRole("status", { name: "Loading" })).toBeTruthy();
    expect(screen.queryByText("data")).toBeNull();
  });

  it("offers a retry when the server could not be reached", async () => {
    const reload = vi.fn();
    const user = userEvent.setup();
    render(
      <QueryView query={{ ...idle, loading: false, error: new ApiError(0, "Can't reach the server. Check your connection and try again."), reload }}>
        {() => <p>data</p>}
      </QueryView>,
    );
    const alert = screen.getByRole("alert");
    expect(alert.textContent).toContain("Can't reach the server");
    await user.click(within(alert).getByRole("button", { name: "Try again" }));
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it.each([
    [404, "Not found"],
    [403, "No access"],
  ])("does not offer a pointless retry for %i", (status, title) => {
    render(<ErrorState error={new ApiError(status, "Explanation.")} onRetry={() => undefined} />);
    expect(screen.getByText(title)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  });

  it("keeps showing the last data, marked as stale, when a refresh fails", () => {
    render(
      <QueryView query={{ ...idle, loading: false, data: { n: 1 }, error: new ApiError(503, "The service is temporarily unavailable. Try again shortly.") }}>
        {(d: { n: number }) => <p>value {d.n}</p>}
      </QueryView>,
    );
    expect(screen.getByText("value 1")).toBeTruthy();
    expect(screen.getByRole("status").textContent).toContain("Showing the last loaded data. The service is temporarily unavailable.");
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
  });

  it("marks the region busy while newer data is on its way", () => {
    const { container } = render(
      <QueryView query={{ ...idle, loading: false, refreshing: true, data: 1 }}>{(d: number) => <p>value {d}</p>}</QueryView>,
    );
    expect(container.querySelector("[aria-busy='true']")).not.toBeNull();
    expect(screen.getByText("value 1")).toBeTruthy(); // no flash back to a skeleton
  });
});

describe("PageHeader", () => {
  it("names the browser tab and moves focus to the new page's heading", () => {
    render(<MemoryRouter><PageHeader title="Drafts" subtitle="Nothing is sent from this tool." back={{ to: "/", label: "Home" }} /></MemoryRouter>);
    const heading = screen.getByRole("heading", { level: 1, name: "Drafts" });
    expect(document.title).toBe("Drafts · Relationship Copilot");
    expect(focused()).toBe(heading);
    expect(screen.getByRole("link", { name: "Home" }).getAttribute("href")).toBe("/");
  });

  it.each(["input", "textarea", "select"] as const)("leaves the caret in a %s someone is using when the page arrives", (tag) => {
    // A page that finishes loading while the person is typing in the search box, or to the
    // assistant, must not send the rest of their sentence to the page as shortcuts.
    const field = document.body.appendChild(document.createElement(tag));
    try {
      field.focus();
      render(<MemoryRouter><PageHeader title="Meridian Pension Fund" /></MemoryRouter>);
      expect(document.title).toBe("Meridian Pension Fund · Relationship Copilot");
      expect(focused()).toBe(field);
    } finally {
      field.remove();
    }
  });

  it("takes focus from a link or a button, which is how a person got to the new page", () => {
    const link = document.body.appendChild(document.createElement("a"));
    link.href = "/accounts";
    try {
      link.focus();
      expect(focused()).toBe(link);
      render(<MemoryRouter><PageHeader title="Accounts" /></MemoryRouter>);
      expect(focused()).toBe(screen.getByRole("heading", { level: 1, name: "Accounts" }));
    } finally {
      link.remove();
    }
  });
});
