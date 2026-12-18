/** True for something a person types or chooses in. A key pressed there is text, never a shortcut,
 * and focus is never taken away from it behind their back. */
export function isEditable(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName);
}
