// Reviewing and editing one draft. The rules that matter live in lib/draftState.ts:
// what is on screen is either exactly what is stored or visibly "unsaved", and only stored,
// settled text can be approved. The server enforces the same rule on every approval.
import { useEffect, useReducer, useState, type KeyboardEvent, type ReactNode } from "react";
import { Link } from "react-router";
import { ApiError, messageOf, post, put } from "../api";
import {
  approveBlocker, canApprove, canSave, editorReducer, initEditor, isDirty, refusalText, saveStatus, validationError,
  type DraftAction, type EditorState, type SaveStatus, type SavedCopy,
} from "../lib/draftState";
import { cx, draftKindLabel, fmtDateTime, plural, shortUser, triggerLabel, versionSourceLabel } from "../lib/format";
import { prime, useQuery } from "../lib/query";
import { invalidateWork, useAssistant } from "../store/assistant";
import { useSession } from "../store/session";
import { useToast } from "../store/toast";
import { useUnsavedGuard } from "../store/unsaved";
import type { Draft, DraftVersion } from "../types";
import { CiteChips, DraftStatusBadge } from "./domain";
import { Icon } from "./Icon";
import { Banner, Button, Card, ConfirmDialog, DefList, Dialog, Field, LinkButton, QueryView, Skeleton } from "./ui";

const copyOf = (d: Draft | DraftVersion): SavedCopy => ({ subject: d.subject, body: d.body, version: d.version });

function SaveState({ status, version, error }: { status: SaveStatus; version: number; error: string | null }) {
  const view: Record<SaveStatus, { icon: ReactNode; text: string }> = {
    saved: { icon: <Icon name="check" size={15} />, text: `Saved · version ${version}` },
    unsaved: { icon: <Icon name="dot" size={15} />, text: "Unsaved changes" },
    saving: { icon: <span className="spinner" aria-hidden="true" />, text: "Saving…" },
    error: { icon: <Icon name="alert" size={15} />, text: `Not saved: ${error ?? "try again"}` },
    conflict: { icon: <Icon name="alert" size={15} />, text: "A newer version exists" },
  };
  return (
    <span className={cx("savestate", `savestate--${status}`)} role="status" aria-live="polite" data-testid="save-state">
      {view[status].icon}
      {view[status].text}
    </span>
  );
}

interface Editing {
  state: EditorState;
  editable: boolean;
  status: SaveStatus;
  invalid: string | null;
  setField: (field: "subject" | "body", value: string) => void;
  save: () => Promise<void>;
  takeServer: () => void;
  keepMine: () => void;
  discard: () => void;
  onKeyDown: (e: KeyboardEvent<HTMLElement>) => void;
  /** Adopt a copy the server just returned (after approve, reject, restore, release). */
  adopt: (d: Draft) => void;
}

function useEditing(draft: Draft, reload: () => void, scope: "page" | "panel"): Editing {
  const toast = useToast();
  const [state, dispatch] = useReducer(editorReducer, draft, (d) => initEditor(copyOf(d)));
  const editable = draft.status === "PENDING_REVIEW";

  // A newer copy can arrive at any time: an assistant suggestion applied in the panel, a restore,
  // or the same draft saved in another tab. The reducer adopts it, or flags a conflict if there
  // are unsaved edits here.
  useEffect(() => {
    dispatch({ type: "server_changed", saved: { subject: draft.subject, body: draft.body, version: draft.version } });
  }, [draft.subject, draft.body, draft.version]);

  // Once a draft is decided its stored text is the record: never keep showing stale unsaved edits.
  useEffect(() => {
    if (!editable) dispatch({ type: "discard_edits" });
  }, [editable]);

  useUnsavedGuard(editable && isDirty(state), `the draft "${state.saved.subject}"`, scope);

  // A save that failed because the session had ended is no longer a failure once the person has
  // signed in again: the text is simply unsaved, and the status should say so.
  const signedIn = useSession().status === "authenticated";
  useEffect(() => {
    if (signedIn) dispatch({ type: "error_cleared" });
  }, [signedIn]);

  const save = async () => {
    if (!canSave(state)) return;
    dispatch({ type: "save_started" });
    try {
      const saved = await put<Draft>(`/drafts/${draft.id}`, {
        subject: state.subject, body: state.body, base_version: state.saved.version,
      });
      dispatch({ type: "save_succeeded", saved: copyOf(saved) });
      prime(`/drafts/${draft.id}`, saved);
      invalidateWork();
    } catch (err) {
      const refused = err instanceof ApiError && err.status === 409;
      const message = refused ? refusalText(err.code, "save") : messageOf(err);
      dispatch({ type: "save_failed", message });
      // A refusal means the stored draft moved on: fetch it. A newer version then shows as a conflict
      // (the unsaved text is kept); a decision made elsewhere locks the editor.
      if (refused) reload();
      if (!refused || err.code === "invalid_state") toast({ tone: "error", text: `The draft was not saved. ${message}` });
    }
  };

  return {
    state,
    editable,
    status: saveStatus(state),
    invalid: isDirty(state) ? validationError(state) : null,
    setField: (field, value) => dispatch({ type: "edit", field, value }),
    save,
    takeServer: () => dispatch({ type: "take_server" }),
    keepMine: () => dispatch({ type: "keep_mine" }),
    discard: () => dispatch({ type: "discard_edits" }),
    onKeyDown: (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
        e.preventDefault();
        void save();
      }
    },
    adopt: (d) => {
      prime(`/drafts/${d.id}`, d);
      invalidateWork();
    },
  };
}

function ConflictBanner({ ed }: { ed: Editing }) {
  if (!ed.state.conflict) return null;
  return (
    <Banner
      tone="warning"
      actions={
        <>
          <Button size="sm" onClick={ed.takeServer}>Load version {ed.state.conflict.version}</Button>
          <Button size="sm" variant="ghost" onClick={ed.keepMine}>Keep my text</Button>
        </>
      }
    >
      <strong>Version {ed.state.conflict.version} was saved while you were editing.</strong> Your unsaved text is still
      here. Load the newer version to discard your edits, or keep your text and save it as the next version. Either
      way the history keeps both.
    </Banner>
  );
}

function Fields({ ed, draft, rows }: { ed: Editing; draft: Draft; rows: number }) {
  const words = ed.state.body.trim() ? ed.state.body.trim().split(/\s+/).length : 0;
  return (
    <div className="editor__fields" onKeyDown={ed.onKeyDown}>
      <Field label="Subject">
        {(p) => (
          <input
            {...p}
            className="input"
            type="text"
            value={ed.state.subject}
            maxLength={300}
            readOnly={!ed.editable}
            onChange={(e) => ed.setField("subject", e.target.value)}
          />
        )}
      </Field>
      <Field
        label={draft.kind === "EMAIL_FOLLOWUP" ? "Message" : "Reminder"}
        error={ed.invalid}
        hint={`${plural(words, "word")}${ed.editable ? " · Ctrl+S saves" : ""}`}
      >
        {(p) => (
          <textarea
            {...p}
            className="input input--area"
            rows={rows}
            value={ed.state.body}
            readOnly={!ed.editable}
            spellCheck
            onChange={(e) => ed.setField("body", e.target.value)}
          />
        )}
      </Field>
    </div>
  );
}

// ---------------------------------------------------------------- compact editor (assistant panel)
function CompactInner({ draft, reload }: { draft: Draft; reload: () => void }) {
  const ed = useEditing(draft, reload, "panel");
  return (
    <div className="editor editor--compact">
      <div className="editor__bar">
        <span className="editor__to">To {draft.to || "no recipient"}</span>
        <DraftStatusBadge draft={draft} />
      </div>
      <ConflictBanner ed={ed} />
      <Fields ed={ed} draft={draft} rows={8} />
      <div className="editor__foot">
        <SaveState status={ed.status} version={ed.state.saved.version} error={ed.state.error} />
        <span className="editor__spacer" />
        <LinkButton to={`/drafts/${draft.id}`} size="sm" variant="ghost" icon="arrow-up-right">Open full editor</LinkButton>
        {ed.editable ? (
          <Button size="sm" variant="primary" onClick={() => void ed.save()} disabled={!canSave(ed.state)} busy={ed.state.saving}>
            Save
          </Button>
        ) : null}
      </div>
    </div>
  );
}

export function DraftEditorCompact({ draftId }: { draftId: string }) {
  const q = useQuery<Draft>(`/drafts/${draftId}`);
  return (
    <QueryView query={q} skeleton={<Skeleton lines={5} />} compact>
      {(d) => <CompactInner key={d.id} draft={d} reload={q.reload} />}
    </QueryView>
  );
}

// ---------------------------------------------------------------- full editor (Drafts page)
type Pending = null | "approve" | "reject" | "release" | { restore: DraftVersion };

function FullInner({ draft, reload }: { draft: Draft; reload: () => void }) {
  const ed = useEditing(draft, reload, "page");
  const toast = useToast();
  const assistant = useAssistant();
  const [pending, setPending] = useState<Pending>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState("");
  const [viewing, setViewing] = useState<DraftVersion | null>(null);

  const dirty = isDirty(ed.state);
  const blocker = approveBlocker(ed.state, draft.status);
  const versions = [...(draft.versions ?? [])].reverse();
  const isEmail = draft.kind === "EMAIL_FOLLOWUP";

  const close = () => {
    if (busy) return;
    setPending(null);
    setError(null);
  };

  const run = async (action: Exclude<DraftAction, "save">, body: unknown, done: string) => {
    setBusy(true);
    setError(null);
    try {
      ed.adopt(await post<Draft>(`/drafts/${draft.id}/${action}`, body));
      setPending(null);
      setNote("");
      toast({ tone: "success", text: done });
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        // The draft changed underneath this question. Close it rather than leave "Approve" one
        // click away: a decision has to be made against text the reviewer has actually read.
        setPending(null);
        reload();
        toast({
          tone: "error",
          text: `${refusalText(err.code, action)} Nothing was changed. The current draft is now shown: read it before deciding.`,
        });
      } else {
        setError(messageOf(err));
      }
    } finally {
      setBusy(false);
    }
  };

  // What is sent for approval is exactly the text on screen; the server refuses if it differs from
  // what is stored, so an approval can never cover words the reviewer has not saved.
  const approve = () => run("approve", { version: ed.state.saved.version, subject: ed.state.subject, body: ed.state.body },
    `Approved version ${ed.state.saved.version}. Nothing has been sent.`);
  const reject = () => run("reject", { version: ed.state.saved.version, note }, "Draft rejected.");
  const release = () => run("release", {}, "Released to the local outbox.");
  const restore = (v: DraftVersion) => run("restore", { version: v.version }, `Version ${v.version} restored as a new version.`);

  return (
    <div className="draft-layout">
      <div className="stack">
        <Card flush>
          <div className="editor">
            <div className="editor__bar">
              <div className="editor__to">
                <span className="label">{isEmail ? "To" : "Reminder for"}</span> {draft.to || "No recipient"}
              </div>
              <SaveState status={ed.status} version={ed.state.saved.version} error={ed.state.error} />
            </div>
            <ConflictBanner ed={ed} />
            {!ed.editable ? (
              <Banner tone={draft.status === "APPROVED" ? "success" : "info"}>
                {draft.status === "APPROVED"
                  ? <>Approved by {shortUser(draft.reviewer)} at version {draft.version}. The text is locked.{" "}
                      {draft.released ? "It has been released to the local outbox." : "It has not been released yet."}</>
                  : <>Rejected by {shortUser(draft.reviewer)}. The text is kept for the record and cannot be changed.</>}
              </Banner>
            ) : null}
            <Fields ed={ed} draft={draft} rows={16} />
            <div className="editor__foot">
              {ed.editable ? (
                <>
                  <Button variant="primary" icon="check" onClick={() => void ed.save()} disabled={!canSave(ed.state)} busy={ed.state.saving}>
                    Save changes
                  </Button>
                  <Button variant="ghost" onClick={ed.discard} disabled={!dirty || ed.state.saving}>Discard changes</Button>
                  <span className="editor__spacer" />
                  <Button variant="danger" onClick={() => setPending("reject")} disabled={ed.state.saving}>Reject</Button>
                  <Button
                    variant="primary"
                    icon="shield"
                    onClick={() => setPending("approve")}
                    disabled={!canApprove(ed.state, draft.status)}
                    aria-describedby={blocker ? "approve-blocker" : undefined}
                  >
                    Approve
                  </Button>
                </>
              ) : draft.status === "APPROVED" && !draft.released ? (
                <>
                  <span className="editor__spacer" />
                  <Button variant="primary" icon="send" onClick={() => setPending("release")}>Release to outbox</Button>
                </>
              ) : null}
            </div>
            {ed.editable && blocker ? (
              <p className="editor__blocker" id="approve-blocker" data-testid="approve-blocker">
                <Icon name="lock" size={14} />
                {blocker}
              </p>
            ) : null}
          </div>
        </Card>

        {ed.editable ? (
          <Card title="Ask the assistant for a rewrite">
            <p className="muted">
              The assistant suggests; you decide. A suggestion is shown as a comparison and changes nothing until you
              apply it. It works from the saved version{dirty ? ", so save or discard your changes first." : "."}
            </p>
            <div className="chiprow">
              {(["More formal", "Friendlier", "More concise"] as const).map((label) => (
                <Button
                  key={label}
                  size="sm"
                  icon="sparkle"
                  disabled={dirty || ed.state.saving}
                  onClick={() => assistant.ask(`Make it ${label.toLowerCase()}`, { draft_id: draft.id })}
                >
                  {label}
                </Button>
              ))}
            </div>
          </Card>
        ) : null}
      </div>

      <aside className="stack" aria-label="Draft details">
        <Card title="Details">
          <DefList
            items={[
              ["Status", <DraftStatusBadge key="s" draft={draft} />],
              ["Account", <Link key="a" to={`/accounts/${draft.account_id}`}>{draft.account_name}</Link>],
              ["Type", draftKindLabel(draft.kind)],
              ["Trigger", triggerLabel(draft.trigger_type)],
              ["Created", fmtDateTime(draft.created_at)],
              ["Reviewer", draft.reviewer ? shortUser(draft.reviewer) : "Not yet reviewed"],
            ]}
          />
        </Card>
        <Card title="Why this was drafted">
          <p className="prose">{draft.rationale || "No rationale recorded."}</p>
          <CiteChips citations={draft.citations} label="Evidence" max={4} />
          <p className="muted small">Internal only. This reasoning is never part of the message.</p>
        </Card>
        <Card title={`Version history (${versions.length})`}>
          <ol className="versions">
            {versions.map((v) => (
              <li key={v.version} className={cx("version", v.version === draft.version && "version--current")}>
                <div className="version__main">
                  <p className="version__title">
                    Version {v.version}
                    {v.version === draft.version ? <span className="version__tag">Current</span> : null}
                  </p>
                  <p className="version__sub">{versionSourceLabel(v.source)}</p>
                  <p className="version__sub">{shortUser(v.author)} · {fmtDateTime(v.created_at)}</p>
                </div>
                <div className="version__actions">
                  <Button size="sm" variant="ghost" onClick={() => setViewing(v)} aria-label={`View version ${v.version}`}>View</Button>
                  {ed.editable && v.version !== draft.version ? (
                    <Button
                      size="sm"
                      variant="ghost"
                      icon="undo"
                      disabled={dirty}
                      title={dirty ? "Save or discard your changes first" : undefined}
                      aria-label={`Restore version ${v.version}`}
                      onClick={() => setPending({ restore: v })}
                    >
                      Restore
                    </Button>
                  ) : null}
                </div>
              </li>
            ))}
          </ol>
        </Card>
      </aside>

      <ConfirmDialog
        open={pending === "approve"}
        title={`Approve version ${ed.state.saved.version}?`}
        confirmLabel="Approve"
        busy={busy}
        error={error}
        onConfirm={() => void approve()}
        onCancel={close}
      >
        <p>
          You are approving the {isEmail ? "follow-up" : "reminder"} for <strong>{draft.account_name}</strong>
          {isEmail ? <> addressed to <strong>{draft.to}</strong></> : null}, exactly as shown, under your name.
        </p>
        <p className="muted">
          Approval does not send anything. It locks the text and allows it to be released to the local outbox as a
          separate step.
        </p>
      </ConfirmDialog>

      <ConfirmDialog
        open={pending === "reject"}
        title="Reject this draft?"
        confirmLabel="Reject draft"
        tone="danger"
        busy={busy}
        error={error}
        onConfirm={() => void reject()}
        onCancel={close}
      >
        <p>Rejecting closes the draft. It is kept for the record and cannot be reopened.</p>
        <Field label="Reason (optional)" hint="Recorded in the audit log.">
          {(p) => <textarea {...p} className="input input--area" rows={3} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} />}
        </Field>
      </ConfirmDialog>

      <ConfirmDialog
        open={pending === "release"}
        title="Release to the outbox?"
        confirmLabel="Release to outbox"
        busy={busy}
        error={error}
        onConfirm={() => void release()}
        onCancel={close}
      >
        <p>
          This writes the approved text to the local outbox, where a person-controlled sender picks it up.
          Relationship Copilot itself never sends email.
        </p>
        <p className="muted">A draft can be released once.</p>
      </ConfirmDialog>

      <ConfirmDialog
        open={typeof pending === "object" && pending !== null}
        title={typeof pending === "object" && pending ? `Restore version ${pending.restore.version}?` : "Restore"}
        confirmLabel="Restore as new version"
        busy={busy}
        error={error}
        onConfirm={() => {
          if (typeof pending === "object" && pending) void restore(pending.restore);
        }}
        onCancel={close}
      >
        <p>
          The text of that version is saved again as version {draft.version + 1}. Nothing is deleted: every earlier
          version stays in the history.
        </p>
      </ConfirmDialog>

      <Dialog open={viewing !== null} onClose={() => setViewing(null)} title={viewing ? `Version ${viewing.version}` : "Version"} size="lg">
        {viewing ? (
          <div className="version-view">
            <p className="muted">
              {versionSourceLabel(viewing.source)} · {shortUser(viewing.author)} · {fmtDateTime(viewing.created_at)}
            </p>
            <p className="version-view__subject">{viewing.subject}</p>
            <pre className="version-view__body">{viewing.body}</pre>
          </div>
        ) : null}
      </Dialog>
    </div>
  );
}

export function DraftEditorFull({ draft, reload }: { draft: Draft; reload: () => void }) {
  return <FullInner key={draft.id} draft={draft} reload={reload} />;
}
