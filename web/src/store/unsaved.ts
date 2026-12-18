// A registry of editors holding text that has not been saved. Two things read it:
//  - the shell asks before an in-app navigation would unmount a "page" editor;
//  - the browser asks before the tab is closed or reloaded while anything at all is unsaved.
// "panel" editors live in the assistant panel, which stays mounted across navigation.
import { useEffect, useSyncExternalStore } from "react";

type Scope = "page" | "panel";

const entries = new Map<symbol, { label: string; scope: Scope }>();
const listeners = new Set<() => void>();
let snapshot: { page: string[]; all: string[] } = { page: [], all: [] };

function onBeforeUnload(e: BeforeUnloadEvent): void {
  e.preventDefault();
  e.returnValue = ""; // some browsers still require this for the prompt to appear
}

function changed(): void {
  const all = [...entries.values()];
  snapshot = { page: all.filter((e) => e.scope === "page").map((e) => e.label), all: all.map((e) => e.label) };
  if (entries.size) window.addEventListener("beforeunload", onBeforeUnload);
  else window.removeEventListener("beforeunload", onBeforeUnload);
  listeners.forEach((fn) => fn());
}

function subscribe(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** Register (or clear) unsaved work for as long as the calling component is mounted. */
export function useUnsavedGuard(dirty: boolean, label: string, scope: Scope = "page"): void {
  useEffect(() => {
    if (!dirty) return;
    const key = Symbol(label);
    entries.set(key, { label, scope });
    changed();
    return () => {
      entries.delete(key);
      changed();
    };
  }, [dirty, label, scope]);
}

export function useUnsaved(): { page: string[]; all: string[] } {
  return useSyncExternalStore(subscribe, () => snapshot);
}

/** For non-React callers (the navigation blocker reads the current value at the moment of leaving). */
export function unsavedPageWork(): string[] {
  return snapshot.page;
}
