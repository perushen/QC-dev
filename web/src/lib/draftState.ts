// The draft editor's state machine, kept free of React so the rules can be tested directly:
//  - what is on screen is either exactly what is saved, or it is "unsaved";
//  - an unsaved or mid-save draft can never be approved (the server enforces the same rule);
//  - if a newer version arrives while there are unsaved edits, nothing is overwritten silently.

export interface SavedCopy {
  subject: string;
  body: string;
  version: number;
}

export interface EditorState {
  saved: SavedCopy;
  subject: string;
  body: string;
  saving: boolean;
  error: string | null;
  /** A newer saved version that arrived while this editor had unsaved edits. */
  conflict: SavedCopy | null;
}

export type EditorAction =
  | { type: "edit"; field: "subject" | "body"; value: string }
  | { type: "save_started" }
  | { type: "save_succeeded"; saved: SavedCopy }
  | { type: "save_failed"; message: string }
  | { type: "error_cleared" }
  | { type: "server_changed"; saved: SavedCopy }
  | { type: "take_server" }
  | { type: "keep_mine" }
  | { type: "discard_edits" };

export type SaveStatus = "saved" | "unsaved" | "saving" | "error" | "conflict";

export function initEditor(saved: SavedCopy): EditorState {
  return { saved, subject: saved.subject, body: saved.body, saving: false, error: null, conflict: null };
}

export function isDirty(s: EditorState): boolean {
  return s.subject !== s.saved.subject || s.body !== s.saved.body;
}

export function saveStatus(s: EditorState): SaveStatus {
  if (s.conflict) return "conflict";
  if (s.saving) return "saving";
  if (s.error) return "error";
  return isDirty(s) ? "unsaved" : "saved";
}

/** Why the text cannot be saved as it stands, or null if it can. */
export function validationError(s: EditorState): string | null {
  if (!s.subject.trim()) return "Add a subject before saving.";
  if (!s.body.trim()) return "The message is empty.";
  if (s.subject.length > 300) return "The subject is too long (300 characters at most).";
  if (s.body.length > 20_000) return "The message is too long (20,000 characters at most).";
  return null;
}

export function canSave(s: EditorState): boolean {
  return isDirty(s) && !s.saving && !s.conflict && validationError(s) === null;
}

/** Approval is only offered for text that is saved, settled and still awaiting review. */
export function canApprove(s: EditorState, draftStatus: string): boolean {
  return draftStatus === "PENDING_REVIEW" && saveStatus(s) === "saved";
}

export function approveBlocker(s: EditorState, draftStatus: string): string | null {
  if (draftStatus !== "PENDING_REVIEW") return "This draft has already been decided.";
  switch (saveStatus(s)) {
    case "unsaved":
      return "Save your changes before approving, so that what you approve is what is stored.";
    case "saving":
      return "Wait for the save to finish.";
    case "error":
      return "Your last save did not go through. Save again before approving.";
    case "conflict":
      return "A newer version exists. Choose which text to keep before approving.";
    default:
      return null;
  }
}

export type DraftAction = "save" | "approve" | "reject" | "release" | "restore";

/** Why the server refused a change to a draft (HTTP 409), in the reviewer's words. The server's own
 * message names internal identifiers, so it is never shown. */
export function refusalText(code: string | undefined, action: DraftAction): string {
  if (code === "approval_required") return "This draft has to be approved before it can be released.";
  if (code === "invalid_state") {
    return action === "release" ? "This draft has already been released, or is no longer approved."
      : "This draft has already been decided, so it can no longer be changed.";
  }
  return action === "save" ? "A newer version of this draft was saved while you were editing."
    : "This draft changed while you were reviewing it.";
}

export function editorReducer(s: EditorState, a: EditorAction): EditorState {
  switch (a.type) {
    case "edit":
      return { ...s, [a.field]: a.value, error: null };
    case "save_started":
      return { ...s, saving: true, error: null };
    case "save_succeeded":
      // The user may have kept typing while the request was in flight: keep their text; it simply
      // shows as unsaved against the copy the server now holds.
      return { ...s, saved: a.saved, saving: false, error: null, conflict: null };
    case "save_failed":
      return { ...s, saving: false, error: a.message };
    case "error_cleared":
      // The cause of a failed save has gone (the person signed in again): the text is simply unsaved.
      return s.error ? { ...s, error: null } : s;
    case "server_changed":
      if (a.saved.version === s.saved.version && a.saved.subject === s.saved.subject && a.saved.body === s.saved.body) {
        return s;
      }
      if (isDirty(s)) return { ...s, saving: false, conflict: a.saved };
      return { ...initEditor(a.saved) };
    case "take_server":
      return s.conflict ? initEditor(s.conflict) : s;
    case "keep_mine":
      // Keep the unsaved text, now based on the newest version; saving adds a version on top of it.
      return s.conflict ? { ...s, saved: s.conflict, conflict: null, error: null } : s;
    case "discard_edits":
      return { ...s, subject: s.saved.subject, body: s.saved.body, error: null };
    default:
      return s;
  }
}
