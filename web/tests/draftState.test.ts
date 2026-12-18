// The rules behind "approve what you see": text on screen is either exactly what is stored or it
// is visibly unsaved, and only stored, settled text can be approved.
import { describe, expect, it } from "vitest";
import {
  approveBlocker, canApprove, canSave, editorReducer, initEditor, isDirty, saveStatus, validationError,
  type EditorAction, type EditorState,
} from "../src/lib/draftState";

const v1 = { subject: "Following up", body: "Hi Sarah,\n\nA short note.", version: 1 };
const v2 = { subject: "Following up", body: "Hi Sarah,\n\nA rewritten note.", version: 2 };
const PENDING = "PENDING_REVIEW";

const run = (actions: EditorAction[], from: EditorState = initEditor(v1)) => actions.reduce(editorReducer, from);
const edit = (value: string, field: "subject" | "body" = "body"): EditorAction => ({ type: "edit", field, value });

describe("a draft that has just loaded", () => {
  it("is saved and can be approved", () => {
    const s = initEditor(v1);
    expect(saveStatus(s)).toBe("saved");
    expect(isDirty(s)).toBe(false);
    expect(canSave(s)).toBe(false); // nothing to save
    expect(canApprove(s, PENDING)).toBe(true);
    expect(approveBlocker(s, PENDING)).toBeNull();
  });

  it("cannot be approved once it has been decided", () => {
    const s = initEditor(v1);
    for (const status of ["APPROVED", "REJECTED"]) {
      expect(canApprove(s, status)).toBe(false);
      expect(approveBlocker(s, status)).toBe("This draft has already been decided.");
    }
  });
});

describe("editing", () => {
  it("makes the draft unsaved and blocks approval until it is saved", () => {
    const s = run([edit("Hi Sarah,\n\nA different note.")]);
    expect(saveStatus(s)).toBe("unsaved");
    expect(canSave(s)).toBe(true);
    expect(canApprove(s, PENDING)).toBe(false);
    expect(approveBlocker(s, PENDING)).toMatch(/^Save your changes before approving/);
  });

  it("counts a subject change as unsaved too", () => {
    const s = run([edit("A new subject", "subject")]);
    expect(saveStatus(s)).toBe("unsaved");
    expect(canApprove(s, PENDING)).toBe(false);
  });

  it("is saved again when the text is typed back to exactly what is stored", () => {
    const s = run([edit("something else"), edit(v1.body)]);
    expect(saveStatus(s)).toBe("saved");
    expect(canApprove(s, PENDING)).toBe(true);
  });

  it("goes back to the stored text when edits are discarded", () => {
    const s = run([edit("something else"), edit("Another subject", "subject"), { type: "discard_edits" }]);
    expect(s.body).toBe(v1.body);
    expect(s.subject).toBe(v1.subject);
    expect(saveStatus(s)).toBe("saved");
  });
});

describe("saving", () => {
  it("blocks approval and a second save while the request is in flight", () => {
    const s = run([edit("new text"), { type: "save_started" }]);
    expect(saveStatus(s)).toBe("saving");
    expect(canSave(s)).toBe(false);
    expect(canApprove(s, PENDING)).toBe(false);
    expect(approveBlocker(s, PENDING)).toBe("Wait for the save to finish.");
  });

  it("allows approval once the server holds exactly the text on screen", () => {
    const s = run([edit(v2.body), { type: "save_started" }, { type: "save_succeeded", saved: v2 }]);
    expect(saveStatus(s)).toBe("saved");
    expect(s.saved.version).toBe(2);
    expect(canApprove(s, PENDING)).toBe(true);
  });

  it("keeps words typed during a save, and shows them as unsaved", () => {
    const s = run([
      edit(v2.body), { type: "save_started" }, edit(`${v2.body} One more line.`), { type: "save_succeeded", saved: v2 },
    ]);
    expect(s.body).toBe(`${v2.body} One more line.`);
    expect(saveStatus(s)).toBe("unsaved");
    expect(canApprove(s, PENDING)).toBe(false);
  });

  it("keeps the text and blocks approval when a save fails", () => {
    const s = run([edit("new text"), { type: "save_started" }, { type: "save_failed", message: "Can't reach the server." }]);
    expect(saveStatus(s)).toBe("error");
    expect(s.body).toBe("new text");
    expect(s.error).toBe("Can't reach the server.");
    expect(canApprove(s, PENDING)).toBe(false);
    expect(approveBlocker(s, PENDING)).toMatch(/did not go through/);
    expect(canSave(s)).toBe(true); // trying again is allowed
  });

  it("clears a save error as soon as the user edits again", () => {
    const s = run([edit("new text"), { type: "save_started" }, { type: "save_failed", message: "x" }, edit("newer text")]);
    expect(saveStatus(s)).toBe("unsaved");
  });

  it("shows the text as unsaved, not failed, once the cause of the failure has gone", () => {
    const failed = run([edit("new text"), { type: "save_started" }, { type: "save_failed", message: "Your session has ended." }]);
    const s = editorReducer(failed, { type: "error_cleared" }); // the person signed in again
    expect(saveStatus(s)).toBe("unsaved");
    expect(s.body).toBe("new text");
    expect(canApprove(s, PENDING)).toBe(false); // still not approvable: it has not been saved
    expect(editorReducer(s, { type: "error_cleared" })).toBe(s); // nothing to clear: nothing changes
  });
});

describe("validation", () => {
  it.each([
    ["an empty subject", edit("   ", "subject"), "Add a subject before saving."],
    ["an empty message", edit(" \n "), "The message is empty."],
    ["a subject over 300 characters", edit("s".repeat(301), "subject"), "The subject is too long (300 characters at most)."],
    ["a message over 20,000 characters", edit("b".repeat(20_001)), "The message is too long (20,000 characters at most)."],
  ])("refuses to save %s", (_name, action, message) => {
    const s = run([action]);
    expect(validationError(s)).toBe(message);
    expect(canSave(s)).toBe(false);
    expect(canApprove(s, PENDING)).toBe(false);
  });

  it("accepts text at the limits", () => {
    const s = run([edit("s".repeat(300), "subject"), edit("b".repeat(20_000))]);
    expect(validationError(s)).toBeNull();
    expect(canSave(s)).toBe(true);
  });
});

describe("a newer version arriving from the server", () => {
  it("is adopted when there are no unsaved edits", () => {
    const s = run([{ type: "server_changed", saved: v2 }]);
    expect(s.body).toBe(v2.body);
    expect(s.saved).toEqual(v2);
    expect(saveStatus(s)).toBe("saved");
  });

  it("changes nothing when it is the copy already held", () => {
    const before = initEditor(v1);
    expect(editorReducer(before, { type: "server_changed", saved: { ...v1 } })).toBe(before);
  });

  it("never overwrites unsaved edits: it raises a conflict instead", () => {
    const s = run([edit("my unsaved words"), { type: "server_changed", saved: v2 }]);
    expect(s.body).toBe("my unsaved words");
    expect(s.conflict).toEqual(v2);
    expect(saveStatus(s)).toBe("conflict");
    expect(canSave(s)).toBe(false);
    expect(canApprove(s, PENDING)).toBe(false);
    expect(approveBlocker(s, PENDING)).toMatch(/^A newer version exists/);
  });

  it("can be loaded, discarding the unsaved edits", () => {
    const s = run([edit("my unsaved words"), { type: "server_changed", saved: v2 }, { type: "take_server" }]);
    expect(s.body).toBe(v2.body);
    expect(s.conflict).toBeNull();
    expect(saveStatus(s)).toBe("saved");
    expect(canApprove(s, PENDING)).toBe(true);
  });

  it("can be set aside, keeping the unsaved edits on top of the newer version", () => {
    const s = run([edit("my unsaved words"), { type: "server_changed", saved: v2 }, { type: "keep_mine" }]);
    expect(s.body).toBe("my unsaved words");
    expect(s.saved).toEqual(v2); // the next save builds on version 2
    expect(saveStatus(s)).toBe("unsaved");
    expect(canSave(s)).toBe(true);
    expect(canApprove(s, PENDING)).toBe(false);
  });

  it("ignores the conflict choices when there is no conflict", () => {
    const s = run([edit("words")]);
    expect(editorReducer(s, { type: "take_server" })).toBe(s);
    expect(editorReducer(s, { type: "keep_mine" })).toBe(s);
  });
});

describe("the approval invariant", () => {
  // A seeded generator, so a failure can be reproduced exactly.
  function prng(seed: number) {
    let x = seed;
    return () => {
      x = (x * 1664525 + 1013904223) % 4294967296;
      return x / 4294967296;
    };
  }

  it("never offers approval for text that differs from what is stored, in any order of events", () => {
    const texts = ["", "a", "Hi Sarah", v1.body, v2.body];
    for (let seed = 1; seed <= 300; seed++) {
      const rand = prng(seed);
      const pick = <T,>(items: T[]): T => items[Math.floor(rand() * items.length)]!;
      let s = initEditor(v1);
      let serverVersion = 1;
      for (let step = 0; step < 40; step++) {
        const copy = () => ({ subject: pick(["Following up", "Other"]), body: pick(texts), version: ++serverVersion });
        const action = pick<EditorAction>([
          edit(pick(texts)),
          edit(pick(["Following up", "Other", ""]), "subject"),
          { type: "save_started" },
          // What the server stores after a save is whatever was on screen when it was sent.
          { type: "save_succeeded", saved: { subject: s.subject, body: s.body, version: ++serverVersion } },
          { type: "save_failed", message: "failed" },
          { type: "error_cleared" },
          { type: "server_changed", saved: copy() },
          { type: "take_server" },
          { type: "keep_mine" },
          { type: "discard_edits" },
        ]);
        s = editorReducer(s, action);
        if (canApprove(s, PENDING)) {
          const where = `seed ${seed}, step ${step}, after ${action.type}`;
          expect(s.subject, where).toBe(s.saved.subject);
          expect(s.body, where).toBe(s.saved.body);
          expect(s.saving, where).toBe(false);
          expect(s.conflict, where).toBeNull();
          expect(s.error, where).toBeNull();
          expect(approveBlocker(s, PENDING), where).toBeNull();
        } else {
          expect(approveBlocker(s, PENDING), `seed ${seed}, step ${step}`).not.toBeNull();
        }
      }
    }
  });
});
