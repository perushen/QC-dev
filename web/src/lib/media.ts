// One media query as React state. Used where behaviour, not just appearance, depends on the layout
// in use (for example: the navigation is a modal drawer only on a narrow screen).
import { useSyncExternalStore } from "react";

export const NARROW = "(max-width: 719px)"; // must match the drawer breakpoint in shell.css
export const OVERLAY = "(max-width: 1279px)"; // below this the assistant floats over the page (shell.css)

export function useMedia(query: string): boolean {
  return useSyncExternalStore(
    (notify) => {
      const list = window.matchMedia(query);
      list.addEventListener("change", notify);
      return () => list.removeEventListener("change", notify);
    },
    () => window.matchMedia(query).matches,
    () => false,
  );
}
