// The conversational assistant. One instance serves both the side panel and the full-page view,
// so a conversation (and any half-edited draft inside it) survives moving around the app.
//
// The assistant never changes anything by itself. Its answers arrive as text plus structured
// blocks; the two block types that can lead to a change are rendered here as explicit decisions:
//  - draft_proposal: a before/after comparison the user applies or discards;
//  - confirmation:   the live record plus a button the user presses through the normal draft API.
import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { Link, useLocation, useNavigate } from "react-router";
import { ApiError, messageOf, post } from "../api";
import { refusalText } from "../lib/draftState";
import { cx, fmtTime } from "../lib/format";
import { prime, useQuery } from "../lib/query";
import { invalidateWork, routeContext, useAssistant } from "../store/assistant";
import { useMe } from "../store/session";
import { useToast } from "../store/toast";
import type { AccountDetail, Block, ChatMessage, ConfirmAction, Draft } from "../types";
import {
  AccountCardView, ActionItemList, briefDoneText, CiteChips, ClaimList, DraftList, DraftStatusBadge, GapList,
  generateBrief, MeetingList, RecActions, RecommendationCard, RelationshipList, Timeline,
} from "./domain";
import { DraftEditorCompact } from "./DraftEditor";
import { Icon } from "./Icon";
import { Badge, Banner, Button, ConfirmDialog, ErrorState, IconButton, LinkButton, Menu, QueryView, Skeleton } from "./ui";

type ProposalBlock = Extract<Block, { type: "draft_proposal" }>;
type ConfirmBlock = Extract<Block, { type: "confirmation" }>;

// ---------------------------------------------------------------- a proposed rewrite
function ProposalView({ block }: { block: ProposalBlock }) {
  const assistant = useAssistant();
  const toast = useToast();
  const navigate = useNavigate();
  const location = useLocation();
  const [busy, setBusy] = useState<"apply" | "discard" | null>(null);
  const [view, setView] = useState<"changes" | "result">("changes");

  const resolve = async (action: "apply" | "discard") => {
    setBusy(action);
    try {
      const draft = await assistant.resolveProposal(block.proposal_id, action);
      if (action === "apply" && draft) {
        prime(`/drafts/${draft.id}`, draft);
        toast({
          tone: "success",
          text: `Applied as version ${draft.version}. It still needs your review and approval.`,
          // No shortcut to the page the user is already on.
          action: location.pathname === `/drafts/${draft.id}` ? undefined
            : { label: "Open draft", run: () => navigate(`/drafts/${draft.id}`) },
        });
      }
    } catch (err) {
      const outOfDate = err instanceof ApiError && err.status === 409;
      toast({
        tone: "error",
        text: outOfDate ? "That suggestion is out of date, so nothing was changed. Ask again for a fresh rewrite." : messageOf(err),
      });
      assistant.reload(); // show the suggestion's real state
    } finally {
      setBusy(null);
    }
  };

  const outcome = {
    applied: { tone: "success" as const, text: "Applied" },
    discarded: { tone: "neutral" as const, text: "Discarded" },
    stale: { tone: "warning" as const, text: "Out of date" },
  };

  return (
    <div className="proposal" data-testid="proposal" data-status={block.status}>
      <div className="proposal__head">
        <div>
          <p className="proposal__label">{block.label}</p>
          <p className="proposal__sub">
            <Link to={`/drafts/${block.draft_id}`}>{block.account_name}</Link> · compared with version {block.base_version}
          </p>
        </div>
        {block.status === "pending" ? <Badge tone="info" icon="clock">Awaiting your decision</Badge>
          : <Badge tone={outcome[block.status].tone}>{outcome[block.status].text}</Badge>}
      </div>

      <div className="proposal__toggle" role="group" aria-label="Show">
        <button type="button" className={cx("seg", view === "changes" && "seg--on")} aria-pressed={view === "changes"} onClick={() => setView("changes")}>
          Changes
        </button>
        <button type="button" className={cx("seg", view === "result" && "seg--on")} aria-pressed={view === "result"} onClick={() => setView("result")}>
          Result
        </button>
      </div>

      {block.subject_changed ? (
        <p className="proposal__subject">
          <span className="label">Subject</span>{" "}
          {view === "changes" ? <><del>{block.before.subject}</del> <ins>{block.after.subject}</ins></> : block.after.subject}
        </p>
      ) : null}

      {view === "changes" ? (
        <div className="diff" aria-label="Proposed changes: removed text is struck through, added text is underlined">
          {block.diff.map((part, i) =>
            part.op === "insert" ? <ins key={i}>{part.text}</ins>
            : part.op === "delete" ? <del key={i}>{part.text}</del>
            : <span key={i}>{part.text}</span>,
          )}
        </div>
      ) : (
        <div className="diff">{block.after.body}</div>
      )}

      {block.warnings.length ? (
        <Banner tone="warning">
          <strong>Check before applying</strong>
          <ul className="plain">{block.warnings.map((w) => <li key={w}>{w}</li>)}</ul>
        </Banner>
      ) : null}

      {block.status === "pending" ? (
        <div className="proposal__actions">
          <Button variant="primary" size="sm" icon="check" busy={busy === "apply"} disabled={busy !== null} onClick={() => void resolve("apply")}>
            Apply as new version
          </Button>
          <Button size="sm" variant="ghost" busy={busy === "discard"} disabled={busy !== null} onClick={() => void resolve("discard")}>
            Discard
          </Button>
          <span className="proposal__hint">Applying saves the text. Approval stays a separate step.</span>
        </div>
      ) : (
        <p className="proposal__hint">
          {block.status === "applied" ? "This suggestion was saved as a new version of the draft."
            : block.status === "stale" ? "The draft changed after this was suggested, so it can no longer be applied. Ask again for a fresh rewrite."
            : "This suggestion was discarded. The draft was not changed."}
        </p>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- a decision the user must make
const DRAFT_ACTION: Record<Exclude<ConfirmAction, "generate_brief">, {
  path: "approve" | "reject" | "release"; needs: Draft["status"]; done: string; danger?: boolean;
}> = {
  approve_draft: { path: "approve", needs: "PENDING_REVIEW", done: "Approved. Nothing has been sent." },
  reject_draft: { path: "reject", needs: "PENDING_REVIEW", done: "Draft rejected.", danger: true },
  release_draft: { path: "release", needs: "APPROVED", done: "Released to the local outbox." },
};

function DraftDecision({ block, draft, reload }: { block: ConfirmBlock; draft: Draft; reload: () => void }) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const spec = DRAFT_ACTION[block.action as Exclude<ConfirmAction, "generate_brief">];
  const available = draft.status === spec.needs && !(block.action === "release_draft" && draft.released);

  const confirm = async () => {
    setBusy(true);
    setError(null);
    try {
      // The decision is made against the text displayed in this card; the server checks it still matches.
      const body = block.action === "approve_draft" ? { version: draft.version, subject: draft.subject, body: draft.body }
        : block.action === "reject_draft" ? { version: draft.version, note: "" } : {};
      prime(`/drafts/${draft.id}`, await post<Draft>(`/drafts/${draft.id}/${spec.path}`, body));
      invalidateWork();
      toast({ tone: "success", text: spec.done });
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        // The record moved on since this card was drawn: show it as it is now, and say so.
        setError(`${refusalText(err.code, spec.path)} Nothing was changed. The draft as it stands now is shown here: read it before deciding.`);
        reload();
      } else {
        setError(messageOf(err));
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <div className="confirm__record">
        <p className="confirm__line"><span className="label">To</span> {draft.to || "No recipient"} <DraftStatusBadge draft={draft} /></p>
        <p className="confirm__subject">{draft.subject}</p>
        <pre className="confirm__body" tabIndex={0} aria-label={`Draft text, version ${draft.version}`}>{draft.body}</pre>
        <p className="muted small">Version {draft.version} · {draft.account_name}</p>
      </div>
      {error ? <Banner tone="danger">{error}</Banner> : null}
      {available ? (
        <div className="confirm__actions">
          <Button variant={spec.danger ? "danger" : "primary"} size="sm" busy={busy} onClick={() => void confirm()}>
            {block.confirm_label}
          </Button>
          <LinkButton to={`/drafts/${draft.id}`} size="sm" variant="ghost" icon="arrow-up-right">Open draft</LinkButton>
        </div>
      ) : (
        <p className="proposal__hint">
          {draft.released ? "This draft has been released to the outbox." : `This draft is now ${draft.status.toLowerCase().replace("_", " ")}, so this step no longer applies.`}{" "}
          <Link to={`/drafts/${draft.id}`}>Open draft</Link>
        </p>
      )}
    </>
  );
}

function DraftDecisionLoader({ block }: { block: ConfirmBlock }) {
  const q = useQuery<Draft>(`/drafts/${block.draft_id}`);
  return (
    <QueryView query={q} skeleton={<Skeleton lines={3} />} compact>
      {(d) => <DraftDecision block={block} draft={d} reload={q.reload} />}
    </QueryView>
  );
}

function BriefDecision({ block }: { block: ConfirmBlock }) {
  const toast = useToast();
  const navigate = useNavigate();
  const accountId = block.account_id ?? "";
  const q = useQuery<AccountDetail>(`/accounts/${accountId}`);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  const confirm = async () => {
    setBusy(true);
    setError(null);
    try {
      const out = await generateBrief(accountId);
      setDone(true);
      toast({ tone: "success", text: briefDoneText(q.data?.name ?? "the account", out), action: { label: "Open brief", run: () => navigate(`/briefs/${accountId}`) } });
    } catch (err) {
      setError(messageOf(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      {error ? <Banner tone="danger">{error}</Banner> : null}
      {done ? (
        <p className="proposal__hint">The brief was generated. <Link to={`/briefs/${accountId}`}>Open brief</Link></p>
      ) : (
        <div className="confirm__actions">
          <Button variant="primary" size="sm" icon="refresh" busy={busy} onClick={() => void confirm()}>{block.confirm_label}</Button>
        </div>
      )}
    </>
  );
}

function ConfirmationView({ block }: { block: ConfirmBlock }) {
  return (
    <div className="confirm" data-testid="confirmation">
      <p className="confirm__title"><Icon name="shield" size={16} />{block.title}</p>
      <p className="confirm__detail">{block.detail}</p>
      {block.action === "generate_brief" ? <BriefDecision block={block} /> : <DraftDecisionLoader block={block} />}
    </div>
  );
}

// ---------------------------------------------------------------- structured answer blocks
function BlockView({ block, asOf }: { block: Block; asOf: string }) {
  switch (block.type) {
    case "notice":
      return <Banner tone={block.level === "warning" ? "warning" : "info"}>{block.text}</Banner>;
    case "account_card":
      return <AccountCardView account={block.account} asOf={asOf} compact />;
    case "account_list":
      return (
        <div className="block">
          <p className="block__title">{block.title}</p>
          <div className="stack stack--tight">
            {block.accounts.map((a) => <AccountCardView key={a.id} account={a} asOf={asOf} compact />)}
          </div>
        </div>
      );
    case "claims":
      return (
        <div className="block">
          <p className="block__title">{block.title}</p>
          <ClaimList claims={block.claims} />
          <GapList gaps={block.gaps} />
        </div>
      );
    case "timeline":
      return (
        <div className="block">
          <p className="block__title">Timeline · {block.account_name}</p>
          <Timeline events={block.events} asOf={asOf} />
          <p className="block__more">
            {block.total > block.events.length ? `Showing the latest ${block.events.length} of ${block.total}. ` : ""}
            <Link to={`/accounts/${block.account_id}?tab=timeline`}>Open the full timeline</Link>
          </p>
        </div>
      );
    case "priority_list":
      return (
        <div className="block">
          <p className="block__title">{block.title}</p>
          <div className="stack stack--tight">
            {block.items.map((r) => <RecommendationCard key={r.key} rec={r} compact />)}
          </div>
        </div>
      );
    case "recommendation":
      return (
        <div className="block">
          <RecommendationCard rec={block.rec} hideWhy />
          <p className="block__title">How this was worked out</p>
          <ol className="reasoning">
            {block.reasoning.map((s, i) => (
              <li key={i}>
                <span>{s.text}</span>
                <CiteChips citations={s.citations} max={3} />
              </li>
            ))}
          </ol>
        </div>
      );
    case "draft_list":
      return (
        <div className="block">
          <p className="block__title">{block.title}</p>
          <DraftList drafts={block.drafts} />
        </div>
      );
    case "draft_editor":
      return <div className="block"><DraftEditorCompact draftId={block.draft_id} /></div>;
    case "draft_proposal":
      return <ProposalView block={block} />;
    case "confirmation":
      return <ConfirmationView block={block} />;
    case "task_list":
      return (
        <div className="block">
          <p className="block__title">{block.title}</p>
          <ActionItemList items={block.items} />
        </div>
      );
    case "meeting_list":
      return <div className="block"><MeetingList meetings={block.meetings} /></div>;
    case "relationship_list":
      return <div className="block"><RelationshipList items={block.items} /></div>;
    case "gaps":
      return <GapList gaps={block.items} title={`Gaps for ${block.account_name}`} />;
    case "actions":
      return <div className="chiprow"><RecActions actions={block.items} /></div>;
    default:
      return null; // a block type this version does not know: show the text answer only
  }
}

function MessageView({ message, latest, asOf, onSuggest }: {
  message: ChatMessage; latest: boolean; asOf: string; onSuggest: (text: string) => void;
}) {
  if (message.role === "user") {
    return (
      <div className="msg msg--user">
        <p className="sr-only">You asked:</p>
        <div className="msg__bubble">{message.text}</div>
      </div>
    );
  }
  return (
    <div className="msg msg--assistant" data-testid="assistant-message">
      <p className="sr-only">Assistant:</p>
      <div className="msg__body">
        <p className="msg__text">{message.text}</p>
        {(message.blocks ?? []).map((b, i) => <BlockView key={i} block={b} asOf={asOf} />)}
        <p className="msg__meta">
          {message.meta?.model_called ? "Answered with Claude from your sources" : "Computed from your data · no model call"}
          {" · "}
          <time dateTime={message.created_at}>{fmtTime(message.created_at)}</time>
        </p>
        {latest && message.suggestions?.length ? (
          <div className="chiprow" aria-label="Suggested follow-ups">
            {message.suggestions.map((s) => (
              <button key={s} type="button" className="chip" onClick={() => onSuggest(s)}>{s}</button>
            ))}
          </div>
        ) : null}
      </div>
    </div>
  );
}

const STARTERS = [
  "What should I focus on today?",
  "Show drafts waiting for review",
  "What meetings are coming up?",
  "Who haven't I heard from?",
];

function contextPrompts(ctx: { account_id?: string; draft_id?: string }): string[] {
  if (ctx.draft_id) return ["Make it more formal", "Make it friendlier", "Make it more concise"];
  if (ctx.account_id) return ["Summarise this account", "Why is this account flagged?", "What's missing for this account?"];
  return [];
}

// ---------------------------------------------------------------- the panel
export function AssistantPanel({ mode, visible }: { mode: "panel" | "page"; visible: boolean }) {
  const me = useMe();
  const a = useAssistant();
  const location = useLocation();
  const [text, setText] = useState("");
  const [confirmClear, setConfirmClear] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [clearError, setClearError] = useState<string | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const ctx = routeContext(location.pathname);
  const account = useQuery<AccountDetail>(visible && ctx.account_id ? `/accounts/${ctx.account_id}` : null);
  const draft = useQuery<Draft>(visible && ctx.draft_id ? `/drafts/${ctx.draft_id}` : null);
  const about = ctx.draft_id ? (draft.data ? `Draft: ${draft.data.subject}` : null) : ctx.account_id ? (account.data?.name ?? null) : null;

  // Bring the latest question to the top of the view so its answer reads from the start (a short
  // answer simply ends up at the bottom), and put the cursor in the box when the panel opens.
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const asked = el.querySelectorAll<HTMLElement>(".msg--user, .msg--failed");
    const last = asked[asked.length - 1];
    el.scrollTop = last ? last.offsetTop - 12 : el.scrollHeight;
  }, [a.messages.length, a.sending, a.failed, visible]);
  useEffect(() => {
    if (visible) a.inputRef.current?.focus({ preventScroll: true });
  }, [visible, a.inputRef]);

  const submit = (value: string) => {
    const message = value.trim();
    if (!message || a.sending) return;
    setText("");
    void a.send(message);
  };
  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    submit(text);
  };
  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      submit(text);
    }
  };
  // Esc closes the side panel from anywhere inside it, not only from the message box. A menu opened
  // from the panel takes the key first (it stops it there); so does a dialog, checked for here.
  const onPanelKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== "Escape" || mode !== "panel" || e.nativeEvent.isComposing) return;
    if ((e.target as HTMLElement).closest("dialog")) return;
    a.setOpen(false);
  };

  const clear = async () => {
    setClearing(true);
    setClearError(null);
    try {
      await a.clear();
      setConfirmClear(false);
    } catch (err) {
      setClearError(messageOf(err));
    } finally {
      setClearing(false);
    }
  };

  const lastAssistant = [...a.messages].reverse().find((m) => m.role === "assistant");
  const prompts = contextPrompts(ctx);
  // On its own page the assistant is the page, so its title is the page's main heading.
  const Title = mode === "page" ? "h1" : "h2";

  return (
    // One element for both modes (so its state survives switching): a side panel is complementary
    // content; on the Assistant page it is the page's main content.
    <div
      className={cx("assistant", `assistant--${mode}`)}
      role={mode === "page" ? "main" : "complementary"}
      aria-label="Assistant"
      hidden={!visible}
      data-testid="assistant"
      onKeyDown={onPanelKeyDown}
    >
      <header className="assistant__head">
        <span className="assistant__mark" aria-hidden="true"><Icon name="sparkle" size={17} /></span>
        <div className="assistant__titles">
          <Title>Assistant</Title>
          <p>{me.assistant.model_calls ? "Claude, grounded in your sources" : "Built-in mode · no model calls"}</p>
        </div>
        <Menu
          iconOnly
          label="Conversation options"
          icon="more"
          items={[{ label: "Clear conversation", icon: "x", danger: true, onSelect: () => setConfirmClear(true) }]}
        />
        {mode === "panel" ? <IconButton label="Close assistant" icon="x" onClick={() => a.setOpen(false)} /> : null}
      </header>

      <div className="assistant__scroll" ref={scroller} role="log" aria-label="Conversation" tabIndex={0}>
        {a.loading ? (
          <Skeleton lines={4} />
        ) : a.loadError ? (
          <ErrorState error={new Error(a.loadError)} onRetry={a.reload} compact />
        ) : a.messages.length === 0 && !a.failed ? (
          <div className="assistant__welcome">
            <p className="assistant__hello">Ask about your accounts, drafts or what to do next.</p>
            <p className="muted">
              I only read the accounts you cover, I show the source behind what I say, and I never send or approve
              anything. A rewrite is a suggestion you apply or discard.
            </p>
            <div className="chiprow chiprow--stack">
              {STARTERS.map((s) => <button key={s} type="button" className="chip" onClick={() => submit(s)}>{s}</button>)}
            </div>
          </div>
        ) : (
          a.messages.map((m) => (
            <MessageView key={m.id} message={m} asOf={me.as_of} latest={m.id === lastAssistant?.id && !a.sending} onSuggest={submit} />
          ))
        )}
        {a.sending ? (
          <div className="msg msg--assistant" role="status">
            <div className="typing"><span /><span /><span /><span className="sr-only">The assistant is working on an answer</span></div>
          </div>
        ) : null}
        {a.failed ? (
          <div className="msg msg--failed" role="alert">
            <div className="msg__bubble">{a.failed.text}</div>
            <p className="msg__error">
              <Icon name="alert" size={14} /> Not sent. {a.failed.message}{" "}
              <button type="button" className="linklike" onClick={a.retry}>Try again</button>
            </p>
          </div>
        ) : null}
      </div>

      <footer className="assistant__foot">
        {about ? (
          <p className="assistant__about"><Icon name="eye" size={13} /> Looking at <strong>{about}</strong></p>
        ) : null}
        {prompts.length ? (
          <div className="chiprow" aria-label="Suggestions for this page">
            {prompts.map((s) => <button key={s} type="button" className="chip chip--quiet" onClick={() => submit(s)}>{s}</button>)}
          </div>
        ) : null}
        <form className="composer" onSubmit={onSubmit}>
          <label htmlFor="assistant-input" className="sr-only">Message the assistant</label>
          <textarea
            id="assistant-input"
            ref={a.inputRef}
            className="composer__input"
            rows={Math.min(5, Math.max(1, text.split("\n").length))}
            maxLength={2000}
            placeholder="Ask about an account or a draft"
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={onKeyDown}
          />
          <button type="submit" className="composer__send" aria-label="Send message" disabled={!text.trim() || a.sending}>
            <Icon name="send" size={17} />
          </button>
        </form>
        <p className="assistant__note">Enter to send · Shift+Enter for a new line · Drafts only: nothing is ever sent from here.</p>
      </footer>

      <ConfirmDialog
        open={confirmClear}
        title="Clear this conversation?"
        confirmLabel="Clear conversation"
        tone="danger"
        busy={clearing}
        error={clearError}
        onConfirm={() => void clear()}
        onCancel={() => setConfirmClear(false)}
      >
        <p>This deletes your conversation history with the assistant. Drafts, saved versions and briefs are not affected.</p>
      </ConfirmDialog>
    </div>
  );
}
