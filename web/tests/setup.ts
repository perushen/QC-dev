// Test environment for the unit and component tests (Vitest + jsdom).
// jsdom leaves out a few browser features the interface relies on; they are stood in for here so
// the components under test run the same code paths they run in a browser.
import { cleanup } from "@testing-library/react";
import { afterEach, vi } from "vitest";

// One fixed zone, so "a bare date is a calendar day" assertions do not depend on the machine.
process.env.TZ = "Africa/Johannesburg";

// React's act() warnings are only raised when this flag is set; Testing Library needs it too.
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// ---- <dialog>: jsdom has the element but not the modal methods.
const dialog = HTMLDialogElement.prototype as HTMLDialogElement & { showModal?: () => void; close?: () => void };
if (typeof dialog.showModal !== "function") {
  dialog.showModal = function showModal(this: HTMLDialogElement) {
    this.setAttribute("open", "");
  };
  dialog.close = function close(this: HTMLDialogElement) {
    this.removeAttribute("open");
    this.dispatchEvent(new Event("close"));
  };
}

// ---- matchMedia: a controllable stand-in. Tests call setMedia("(max-width: 719px)", true).
type Listener = (e: { matches: boolean; media: string }) => void;
const mediaState = new Map<string, boolean>();
const mediaListeners = new Map<string, Set<Listener>>();

export function setMedia(query: string, matches: boolean): void {
  mediaState.set(query, matches);
  mediaListeners.get(query)?.forEach((fn) => fn({ matches, media: query }));
}

window.matchMedia = ((query: string) => ({
  get matches() {
    return mediaState.get(query) ?? false;
  },
  media: query,
  onchange: null,
  addEventListener: (_: string, fn: Listener) => {
    if (!mediaListeners.has(query)) mediaListeners.set(query, new Set());
    mediaListeners.get(query)!.add(fn);
  },
  removeEventListener: (_: string, fn: Listener) => mediaListeners.get(query)?.delete(fn),
  addListener: () => undefined,
  removeListener: () => undefined,
  dispatchEvent: () => false,
})) as unknown as typeof window.matchMedia;

if (typeof Element.prototype.scrollIntoView !== "function") Element.prototype.scrollIntoView = () => undefined;

afterEach(() => {
  cleanup();
  mediaState.clear();
  mediaListeners.clear();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  try {
    localStorage.clear();
  } catch {
    /* storage is optional */
  }
  delete document.documentElement.dataset.theme;
  delete document.documentElement.dataset.density;
});
