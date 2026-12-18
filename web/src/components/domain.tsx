// Pieces that know about the business: citations, urgency, recommendations, timelines and the
// compact lists shared by the pages and the assistant's structured answers.
import { useId, useState, type ReactNode } from "react";
import { Link, useNavigate } from "react-router";
import { messageOf, post } from "../api";
import {
  cx, dayParts, draftKindLabel, fmtDate, fmtDateTime, fmtHoursUntil, fmtMoney, fmtRelative, fmtTime, hasTime,
  humanize, plural, snoozeLabel,
} from "../lib/format";
import { invalidate, prime } from "../lib/query";
import { invalidateWork, useAssistant } from "../store/assistant";
import { useMe } from "../store/session";
import { useSource } from "../store/source";
import { useToast } from "../store/toast";
import type {
  AccountCard, ActionItem, Brief, Cite, Claim, Draft, Flag, Meeting, Recommendation, RecAction, StaleRelationship,
  TimelineEvent, TimelineKind, Urgency,
} from "../types";
import { Icon, type IconName } from "./Icon";
import { Badge, Button, ConfirmDialog, LinkButton, Menu, type Tone } from "./ui";

// ---------------------------------------------------------------- citations
/** Every sourced statement shows where it came from; a chip opens the underlying record. */
export function CiteChips({ citations, max = 3, label }: { citations: Cite[]; max?: number; label?: string }) {
  const openSource = useSource();
  const [all, setAll] = useState(false);
  if (!citations.length) return null;
  const shown = all ? citations : citations.slice(0, max);
  return (
    <span className="cites">
      {label ? <span className="cites__label">{label}</span> : null}
      {shown.map((c) => (
        <button key={c.id} type="button" className="cite" onClick={() => openSource(c.id)} title={c.label}>
          <Icon name="file" size={12} />
          <span className="sr-only">Source: </span>
          <span className="cite__text">{c.label}</span>
        </button>
      ))}
      {citations.length > max ? (
        <button type="button" className="cite cite--more" aria-expanded={all} onClick={() => setAll((v) => !v)}>
          {all ? "Show fewer" : `+${citations.length - max} more`}
        </button>
      ) : null}
    </span>
  );
}

export function ClaimList({ claims }: { claims: Claim[] }) {
  if (!claims.length) return null;
  return (
    <ul className="claims">
      {claims.map((c, i) => (
        <li key={i}>
          <span className="claims__text">{c.text}</span>
          <CiteChips citations={c.citations} />
        </li>
      ))}
    </ul>
  );
}

/** Things the sources do not say. Listed as gaps so nobody mistakes a guess for a fact. */
export function GapList({ gaps, title = "Open gaps" }: { gaps: string[]; title?: string }) {
  if (!gaps.length) return null;
  return (
    <div className="gaps">
      <p className="gaps__title">
        <Icon name="alert" size={15} />
        {title}
        <span className="gaps__hint">not found in the sources, so listed rather than guessed</span>
      </p>
      <ul>
        {gaps.map((g) => <li key={g}>{g}</li>)}
      </ul>
    </div>
  );
}

// ---------------------------------------------------------------- badges
const URGENCY: Record<Urgency, { tone: Tone; icon: IconName; label: string }> = {
  high: { tone: "danger", icon: "alert", label: "High" },
  medium: { tone: "warning", icon: "dot", label: "Medium" },
  low: { tone: "neutral", icon: "minus", label: "Low" },
};

export function UrgencyBadge({ urgency }: { urgency: Urgency }) {
  const u = URGENCY[urgency];
  return (
    <Badge tone={u.tone} icon={u.icon}>
      {u.label}
      <span className="sr-only"> urgency</span>
    </Badge>
  );
}

export function DraftStatusBadge({ draft }: { draft: Pick<Draft, "status" | "released"> }) {
  if (draft.status === "APPROVED") {
    return draft.released
      ? <Badge tone="success" icon="send">Released to outbox</Badge>
      : <Badge tone="success" icon="check">Approved</Badge>;
  }
  if (draft.status === "REJECTED") return <Badge tone="neutral" icon="x">Rejected</Badge>;
  return <Badge tone="info" icon="clock">Awaiting review</Badge>;
}

const FLAG_TONE: Record<Flag["level"], Tone> = { high: "danger", medium: "warning", info: "info" };
const FLAG_ICON: Record<Flag["level"], IconName> = { high: "alert", medium: "clock", info: "mail" };

export function FlagBadges({ flags }: { flags: Flag[] }) {
  if (!flags.length) return null;
  return (
    <span className="flags">
      {flags.map((f) => <Badge key={f.text} tone={FLAG_TONE[f.level]} icon={FLAG_ICON[f.level]}>{f.text}</Badge>)}
    </span>
  );
}

// ---------------------------------------------------------------- generate / regenerate a brief
export interface RunResult {
  run_id: string;
  brief: Brief;
  hits: number;
  new_drafts: Draft[];
}

/** Ask the server to re-read one account's sources and write its brief. Callers confirm first. */
export async function generateBrief(accountId: string): Promise<RunResult> {
  const out = await post<RunResult>(`/accounts/${encodeURIComponent(accountId)}/run`);
  prime(`/briefs/${accountId}`, out.brief);
  invalidateWork();
  return out;
}

export function briefDoneText(accountName: string, out: RunResult): string {
  const drafts = out.new_drafts.length ? ` ${plural(out.new_drafts.length, "new draft")} queued for your review.` : "";
  return `Brief for ${accountName} generated.${drafts}`;
}

/** Generating a brief is a consequential action (it re-reads sources and may queue drafts), so it
 * always goes through an explicit confirmation. */
export function GenerateBriefButton({ accountId, accountName, hasBrief, variant = "secondary", size = "md", label }: {
  accountId: string; accountName: string; hasBrief: boolean; variant?: "primary" | "secondary" | "ghost";
  size?: "sm" | "md"; label?: string;
}) {
  const me = useMe();
  const toast = useToast();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = async () => {
    setBusy(true);
    setError(null);
    try {
      const out = await generateBrief(accountId);
      setOpen(false);
      toast({
        tone: "success",
        text: briefDoneText(accountName, out),
        action: { label: "Open brief", run: () => navigate(`/briefs/${accountId}`) },
      });
    } catch (err) {
      setError(messageOf(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <Button variant={variant} size={size} icon="refresh" onClick={() => setOpen(true)}>
        {label ?? (hasBrief ? "Regenerate brief" : "Generate brief")}
      </Button>
      <ConfirmDialog
        open={open}
        title={`${hasBrief ? "Regenerate" : "Generate"} the brief for ${accountName}?`}
        confirmLabel="Generate brief"
        busy={busy}
        error={error}
        onConfirm={() => void run()}
        onCancel={() => setOpen(false)}
      >
        <p>
          This re-reads the connected sources for this account and writes a brief in which every point cites its
          source. If a follow-up looks overdue it also queues a draft for your review.
        </p>
        <p className="muted">
          {me.brief_model_calls
            ? "The brief is written by the configured Claude model from a masked copy of the account data. Nothing is sent to the client."
            : "The brief is built by rules on this server; no model is called and nothing is sent to the client."}
        </p>
      </ConfirmDialog>
    </>
  );
}

// ---------------------------------------------------------------- recommendations
function actionTarget(a: RecAction): string {
  if (a.kind === "open_draft") return `/drafts/${a.target}`;
  if (a.kind === "open_brief") return `/briefs/${a.target}`;
  return `/accounts/${a.target}`;
}

export function RecActions({ rec, actions }: { rec?: Recommendation; actions: RecAction[] }) {
  return (
    <>
      {actions.map((a, i) =>
        a.kind === "generate_brief" ? (
          <GenerateBriefButton
            key={a.kind}
            accountId={a.target}
            accountName={rec?.account_name ?? "this account"}
            hasBrief={false}
            variant={i === 0 ? "primary" : "ghost"}
            size="sm"
            label={a.label}
          />
        ) : (
          <LinkButton key={`${a.kind}:${a.target}`} to={actionTarget(a)} variant={i === 0 ? "primary" : "ghost"} size="sm">
            {a.label}
          </LinkButton>
        ),
      )}
    </>
  );
}

/** One proactive recommendation: what to do, why now, the evidence, and the controls to act on it,
 * ask why, snooze it or dismiss it. */
export function RecommendationCard({ rec, compact, hideWhy }: { rec: Recommendation; compact?: boolean; hideWhy?: boolean }) {
  const me = useMe();
  const toast = useToast();
  const assistant = useAssistant();
  const titleId = useId();
  const [busy, setBusy] = useState(false);

  const setState = async (state: "active" | "snoozed" | "dismissed", hours?: number, quiet?: boolean) => {
    setBusy(true);
    try {
      await post("/recommendations/state", { key: rec.key, state, hours: hours ?? null });
      invalidate("/dashboard", "/recommendations", "/accounts", "/settings", "/analytics");
      if (quiet) return;
      toast({
        tone: "success",
        text:
          state === "snoozed" ? `Snoozed for ${snoozeLabel(hours ?? 0)}. It will come back on its own.`
          : state === "dismissed" ? "Dismissed. You can bring it back from Settings."
          : "Recommendation restored.",
        action: state === "active" ? undefined : { label: "Undo", run: () => void setState("active", undefined, true) },
      });
    } catch (err) {
      toast({ tone: "error", text: messageOf(err) });
    } finally {
      setBusy(false);
    }
  };

  const hidden = rec.state !== "active";
  return (
    <article className={cx("rec", `rec--${rec.urgency}`, compact && "rec--compact", hidden && "rec--hidden")} aria-labelledby={titleId}>
      <div className="rec__meta">
        <UrgencyBadge urgency={rec.urgency} />
        <Link to={`/accounts/${rec.account_id}`} className="rec__account">{rec.account_name}</Link>
        <span className="rec__reason">{rec.urgency_reason}</span>
      </div>
      <h3 className="rec__title" id={titleId}>{rec.title}</h3>
      {compact ? null : <p className="rec__text">{rec.explanation}</p>}
      {compact ? null : <CiteChips citations={rec.evidence} label="Evidence" />}
      {hidden ? (
        <p className="rec__state">
          {rec.state === "snoozed" ? `Snoozed until ${fmtDateTime(rec.snoozed_until)}` : "Dismissed"}
        </p>
      ) : null}
      <div className="rec__actions">
        {hidden ? (
          <Button size="sm" icon="undo" busy={busy} onClick={() => void setState("active")}>Restore</Button>
        ) : (
          <>
            <div className="rec__group">
              <RecActions rec={rec} actions={compact ? rec.actions.slice(0, 1) : rec.actions} />
              {hideWhy ? null : (
                <Button size="sm" variant="ghost" icon="sparkle" onClick={() => assistant.ask("Why is this recommended?", { rec_key: rec.key })}>
                  Why?
                </Button>
              )}
            </div>
            <div className="rec__group rec__group--manage">
              <Menu
                label="Snooze"
                icon="clock"
                items={[...me.snooze_choices_hours]
                  .sort((x, y) => Number(y === me.prefs.default_snooze_hours) - Number(x === me.prefs.default_snooze_hours))
                  .map((h) => ({
                    label: `For ${snoozeLabel(h)}${h === me.prefs.default_snooze_hours ? " (your default)" : ""}`,
                    onSelect: () => void setState("snoozed", h),
                  }))}
              />
              <Button size="sm" variant="ghost" icon="x" disabled={busy} onClick={() => void setState("dismissed")}>Dismiss</Button>
            </div>
          </>
        )}
      </div>
    </article>
  );
}

// ---------------------------------------------------------------- timeline
const KIND: Record<TimelineKind, { icon: IconName; label: string }> = {
  inbound: { icon: "message", label: "From the client" },
  outbound: { icon: "send", label: "Sent by us" },
  internal: { icon: "user", label: "Internal note" },
  document: { icon: "file", label: "Document shared" },
  view: { icon: "eye", label: "Document viewed" },
  decision: { icon: "check-circle", label: "Decision" },
  market: { icon: "trending", label: "Market note" },
  action: { icon: "tasks", label: "Action item" },
  meeting: { icon: "calendar", label: "Meeting" },
};

export function Timeline({ events, asOf }: { events: TimelineEvent[]; asOf: string }) {
  if (!events.length) return <p className="muted">No dated events in the connected sources.</p>;
  return (
    <ol className="timeline">
      {events.map((e, i) => {
        const k = KIND[e.kind] ?? { icon: "dot" as IconName, label: humanize(e.kind) };
        return (
          <li key={`${e.at}-${i}`} className={cx("timeline__item", `timeline__item--${e.kind}`, e.future && "timeline__item--future")}>
            <span className="timeline__dot" aria-hidden="true"><Icon name={k.icon} size={14} /></span>
            <div className="timeline__body">
              <p className="timeline__when">
                <time dateTime={e.at}>{fmtDate(e.at)}{hasTime(e.at) ? `, ${fmtTime(e.at)}` : ""}</time>
                <span> · {fmtRelative(e.at, asOf)} · {k.label}</span>
                {e.future ? <Badge tone="info">Upcoming</Badge> : null}
              </p>
              <p className="timeline__title">{e.title}</p>
              {e.detail ? <p className="timeline__detail">{e.detail}</p> : null}
              <CiteChips citations={e.citations} max={2} />
            </div>
          </li>
        );
      })}
    </ol>
  );
}

// ---------------------------------------------------------------- compact lists
export function DateBlock({ iso }: { iso: string }) {
  const p = dayParts(iso);
  return (
    <span className="dateblock" aria-hidden="true">
      <span className="dateblock__month">{p.month}</span>
      <span className="dateblock__day">{p.day}</span>
    </span>
  );
}

export function MeetingList({ meetings }: { meetings: Meeting[] }) {
  return (
    <ul className="rows">
      {meetings.map((m) => (
        <li key={`${m.account_id}-${m.at}`} className="row">
          <DateBlock iso={m.at} />
          <div className="row__main">
            <Link to={`/accounts/${m.account_id}`} className="row__title">{m.account_name}</Link>
            <p className="row__sub">
              <time dateTime={m.at}>{fmtDateTime(m.at)}</time> · {fmtHoursUntil(m.hours_until)}
            </p>
            {m.agenda ? <p className="row__sub">{m.agenda}</p> : null}
          </div>
          <div className="row__end">
            {m.has_brief
              ? <LinkButton to={`/briefs/${m.account_id}`} size="sm">Open brief</LinkButton>
              : <GenerateBriefButton accountId={m.account_id} accountName={m.account_name} hasBrief={false} size="sm" />}
          </div>
        </li>
      ))}
    </ul>
  );
}

export function ActionItemList({ items, showAccount = true }: { items: ActionItem[]; showAccount?: boolean }) {
  return (
    <ul className="rows">
      {items.map((i) => (
        <li key={i.id} className="row">
          <span className={cx("row__icon", i.overdue && "row__icon--danger", i.status !== "open" && "row__icon--done")} aria-hidden="true">
            <Icon name={i.status !== "open" ? "check-circle" : i.overdue ? "alert" : "clock"} size={16} />
          </span>
          <div className="row__main">
            <p className="row__title">{i.description}</p>
            <p className="row__sub">
              {showAccount ? <><Link to={`/accounts/${i.account_id}`}>{i.account_name}</Link> · </> : null}
              Due <time dateTime={i.due}>{fmtDate(i.due)}</time> · {i.owner_is_me ? "Yours" : `Owner: ${i.owner}`}
            </p>
          </div>
          <div className="row__end">
            {i.status !== "open" ? <Badge tone="success" icon="check">{humanize(i.status)}</Badge>
              : i.overdue ? <Badge tone="danger" icon="alert">{plural(i.days_overdue, "day")} overdue</Badge>
              : <Badge tone="neutral">Open</Badge>}
          </div>
        </li>
      ))}
    </ul>
  );
}

export function DraftList({ drafts, showAccount = true }: { drafts: Draft[]; showAccount?: boolean }) {
  return (
    <ul className="rows">
      {drafts.map((d) => (
        <li key={d.id} className="row">
          <span className="row__icon" aria-hidden="true"><Icon name={d.kind === "EMAIL_FOLLOWUP" ? "mail" : "tasks"} size={16} /></span>
          <div className="row__main">
            <Link to={`/drafts/${d.id}`} className="row__title">{d.subject}</Link>
            <p className="row__sub">
              {draftKindLabel(d.kind)}
              {showAccount ? <> · <Link to={`/accounts/${d.account_id}`}>{d.account_name}</Link></> : null}
              {" · "}version {d.version}
            </p>
          </div>
          <div className="row__end"><DraftStatusBadge draft={d} /></div>
        </li>
      ))}
    </ul>
  );
}

export function RelationshipList({ items }: { items: StaleRelationship[] }) {
  return (
    <ul className="rows">
      {items.map((s) => (
        <li key={s.account_id} className="row">
          <span className="row__icon" aria-hidden="true"><Icon name="clock" size={16} /></span>
          <div className="row__main">
            <Link to={`/accounts/${s.account_id}`} className="row__title">{s.account_name}</Link>
            <p className="row__sub">
              {s.last_inbound ? `Last heard from them ${fmtDate(s.last_inbound)}` : "No message from the client on record"}
              {s.last_outbound ? ` · we last wrote ${fmtDate(s.last_outbound)}` : ""}
            </p>
          </div>
          <div className="row__end">
            <Badge tone="warning" icon="clock">
              {s.days_since_inbound === null ? "No reply on record" : `${plural(s.days_since_inbound, "day")} quiet`}
            </Badge>
          </div>
        </li>
      ))}
    </ul>
  );
}

export function AccountCardView({ account, asOf, compact }: { account: AccountCard; asOf: string; compact?: boolean }) {
  const deal = account.deals[0];
  return (
    <article className={cx("acct", compact && "acct--compact")}>
      <header className="acct__head">
        <div>
          <h3 className="acct__name"><Link to={`/accounts/${account.id}`}>{account.name}</Link></h3>
          <p className="acct__type">{humanize(account.type)}{account.owner_is_me ? "" : ` · covered with ${account.owner}`}</p>
        </div>
        <FlagBadges flags={account.flags} />
      </header>
      {compact ? null : <p className="acct__summary">{account.summary}</p>}
      <dl className="acct__facts">
        <div><dt>Deal</dt><dd>{deal ? `${deal.name} · ${deal.stage} · ${fmtMoney(deal.amount_usd)}` : "None recorded"}</dd></div>
        <div><dt>Next meeting</dt><dd>{account.next_meeting ? `${fmtDate(account.next_meeting)} (${fmtRelative(account.next_meeting, asOf)})` : "None scheduled"}</dd></div>
        <div><dt>Last heard</dt><dd>{account.last_inbound ? `${fmtDate(account.last_inbound)} (${fmtRelative(account.last_inbound, asOf)})` : "No reply on record"}</dd></div>
      </dl>
    </article>
  );
}

export function SectionCount({ n, children }: { n: number; children: ReactNode }) {
  return <>{children} <span className="count">{n}</span></>;
}
