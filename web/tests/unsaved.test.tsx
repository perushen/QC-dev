// The registry that stops unsaved text from being lost to a navigation, a reload or a closed tab.
import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { unsavedPageWork, useUnsaved, useUnsavedGuard } from "../src/store/unsaved";

function Editor({ dirty, label, scope }: { dirty: boolean; label: string; scope?: "page" | "panel" }) {
  useUnsavedGuard(dirty, label, scope);
  return null;
}

function Count() {
  const { page, all } = useUnsaved();
  return <output data-testid="count">{page.length}/{all.length}</output>;
}

/** What the browser does when the tab is closed or reloaded: true if it would ask first. */
function closingTabAsks(): boolean {
  const event = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(event);
  return event.defaultPrevented;
}

describe("unsaved work", () => {
  it("is registered only while there is something unsaved", () => {
    const view = render(<Editor dirty={false} label="the draft" />);
    expect(unsavedPageWork()).toEqual([]);
    view.rerender(<Editor dirty label="the draft" />);
    expect(unsavedPageWork()).toEqual(["the draft"]);
    view.rerender(<Editor dirty={false} label="the draft" />); // saved or discarded
    expect(unsavedPageWork()).toEqual([]);
  });

  it("is forgotten when its editor goes away", () => {
    const view = render(<Editor dirty label="the draft" />);
    expect(unsavedPageWork()).toEqual(["the draft"]);
    view.unmount();
    expect(unsavedPageWork()).toEqual([]);
  });

  it("asks before the tab is closed, and only then", () => {
    expect(closingTabAsks()).toBe(false);
    const view = render(<Editor dirty label="the draft" />);
    expect(closingTabAsks()).toBe(true);
    view.unmount();
    expect(closingTabAsks()).toBe(false);
  });

  it("treats the assistant panel's editor differently: it survives navigation, but not a closed tab", () => {
    const view = render(
      <>
        <Editor dirty label="the suggestion being edited" scope="panel" />
        <Count />
      </>,
    );
    expect(unsavedPageWork()).toEqual([]); // moving to another page is safe: the panel stays mounted
    expect(view.getByTestId("count").textContent).toBe("0/1");
    expect(closingTabAsks()).toBe(true);
    view.unmount();
  });

  it("tracks several editors at once and tells its readers when the list changes", () => {
    const view = render(
      <>
        <Editor dirty label="draft one" />
        <Editor dirty label="draft two" />
        <Count />
      </>,
    );
    expect(unsavedPageWork()).toEqual(["draft one", "draft two"]);
    expect(view.getByTestId("count").textContent).toBe("2/2");
    view.rerender(
      <>
        <Editor dirty={false} label="draft one" />
        <Editor dirty label="draft two" />
        <Count />
      </>,
    );
    expect(unsavedPageWork()).toEqual(["draft two"]);
    expect(view.getByTestId("count").textContent).toBe("1/1");
    expect(closingTabAsks()).toBe(true);
    view.unmount();
    expect(closingTabAsks()).toBe(false);
  });
});
