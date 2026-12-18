import { useRef, useState, type FormEvent } from "react";
import { ApiError, messageOf, post } from "../api";
import { Icon, type IconName } from "../components/Icon";
import { RecommendationCard } from "../components/domain";
import {
  Badge, Banner, Button, Card, DefList, Field, PageHeader, PageSkeleton, QueryView, Skeleton,
} from "../components/ui";
import { cx, fmtDateTime, humanize, plural, shortUser, snoozeLabel } from "../lib/format";
import { useQuery } from "../lib/query";
import { useMe, useSession } from "../store/session";
import { useToast } from "../store/toast";
import type { AdminUser, AuditEvent, AuditPage, Prefs, SettingsData, Tone } from "../types";

// ---------------------------------------------------------------- preferences
interface Option<T extends string> {
  value: T;
  label: string;
  icon?: IconName;
}

/** A small set of mutually exclusive choices, built on native radio buttons so arrow keys, focus
 * and screen-reader announcements all come from the browser. */
function Choice<T extends string>({ legend, hint, name, value, options, onChange }: {
  legend: string; hint?: string; name: string; value: T; options: Option<T>[]; onChange: (v: T) => void;
}) {
  return (
    <fieldset className="choice">
      <legend className="field__label">{legend}</legend>
      <div className="choice__options">
        {options.map((o) => (
          <label key={o.value} className={cx("choice__option", o.value === value && "choice__option--on")}>
            <input type="radio" name={name} value={o.value} checked={o.value === value} onChange={() => onChange(o.value)} />
            {o.icon ? <Icon name={o.icon} size={15} /> : null}
            <span>{o.label}</span>
          </label>
        ))}
      </div>
      {hint ? <p className="field__hint">{hint}</p> : null}
    </fieldset>
  );
}

const THEMES: Option<Prefs["theme"]>[] = [
  { value: "system", label: "Match my device", icon: "sliders" },
  { value: "light", label: "Light", icon: "sun" },
  { value: "dark", label: "Dark", icon: "moon" },
];
const DENSITIES: Option<Prefs["density"]>[] = [
  { value: "comfortable", label: "Comfortable" },
  { value: "compact", label: "Compact" },
];
const TONE_HINT: Record<Tone, string> = {
  formal: "Formal",
  friendly: "Friendly",
  concise: "Concise",
};

function Preferences({ data }: { data: SettingsData }) {
  const me = useMe();
  const { savePrefs } = useSession();
  const toast = useToast();
  const [pending, setPending] = useState<Partial<Prefs>>({});
  const [saving, setSaving] = useState(0);
  const queue = useRef<Promise<void>>(Promise.resolve());
  const outstanding = useRef(0);
  // A control shows the new choice at once and stays usable (disabling it mid-save would drop
  // keyboard focus). Saves run one at a time; when the last one settles the controls show what is
  // stored, so a failed save snaps back and says so rather than showing a setting that isn't kept.
  const prefs = { ...me.prefs, ...pending };

  const change = (changes: Partial<Prefs>) => {
    setPending((p) => ({ ...p, ...changes }));
    outstanding.current += 1;
    setSaving(outstanding.current);
    queue.current = queue.current.then(async () => {
      try {
        await savePrefs(changes);
        toast({ tone: "success", text: "Preference saved." });
      } catch (err) {
        toast({ tone: "error", text: `That preference was not saved. ${messageOf(err)}` });
      } finally {
        outstanding.current -= 1;
        setSaving(outstanding.current);
        if (outstanding.current === 0) setPending({});
      }
    });
  };

  return (
    <Card title="Preferences">
      <div className="settings-grid" aria-busy={saving > 0 || undefined}>
        <Choice legend="Theme" name="theme" value={prefs.theme} options={THEMES} onChange={(theme) => change({ theme })} />
        <Choice legend="Density" name="density" value={prefs.density} options={DENSITIES}
          hint="Compact fits more rows on screen." onChange={(density) => change({ density })} />
        <Field label="Default snooze" hint="Listed first in every recommendation's Snooze menu.">
          {(p) => (
            <select {...p} className="input" value={prefs.default_snooze_hours}
              onChange={(e) => change({ default_snooze_hours: Number(e.target.value) })}>
              {data.choices.default_snooze_hours.map((h) => <option key={h} value={h}>{snoozeLabel(h)}</option>)}
            </select>
          )}
        </Field>
        <Field label="Default rewrite tone" hint="Used when you ask the assistant to rewrite a draft without naming a tone.">
          {(p) => (
            <select {...p} className="input" value={prefs.default_tone}
              onChange={(e) => change({ default_tone: e.target.value as Tone })}>
              {data.choices.default_tone.map((t) => <option key={t} value={t}>{TONE_HINT[t] ?? humanize(t)}</option>)}
            </select>
          )}
        </Field>
        <div className="field settings-grid__wide">
          <label className="check">
            <input type="checkbox" checked={prefs.shortcuts} onChange={(e) => change({ shortcuts: e.target.checked })} />
            <span>Single-key shortcuts</span>
          </label>
          <p className="field__hint">
            Letters such as <kbd>a</kbd> for the assistant and <kbd>g</kbd> then <kbd>d</kbd> for Drafts. Turn this off if you
            use speech input or find they fire by accident. Shortcuts that use Ctrl or ⌘ always work.
          </p>
        </div>
      </div>
    </Card>
  );
}

// ---------------------------------------------------------------- password
function PasswordForm({ minLength }: { minLength: number }) {
  const toast = useToast();
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [again, setAgain] = useState("");
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState<{ current?: string; next?: string; again?: string; form?: string }>({});

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const found: typeof errors = {};
    if (!current) found.current = "Enter your current password.";
    if (next.length < minLength) found.next = `Use at least ${minLength} characters.`;
    else if (next === current) found.next = "Choose a password you are not already using.";
    if (again !== next) found.again = "The two new passwords do not match.";
    setErrors(found);
    if (Object.keys(found).length) return;
    setBusy(true);
    try {
      const out = await post<{ other_sessions_ended: number }>("/password", { current, new: next });
      setCurrent("");
      setNext("");
      setAgain("");
      toast({
        tone: "success",
        text: out.other_sessions_ended
          ? `Password changed. ${plural(out.other_sessions_ended, "other session")} signed out.`
          : "Password changed.",
      });
    } catch (err) {
      // The server says which rule failed without ever echoing what was typed.
      const wrongCurrent = err instanceof ApiError && err.status === 400 && /current/i.test(err.message);
      setErrors(wrongCurrent ? { current: "That is not your current password." } : { form: messageOf(err) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card title="Password">
      <form className="form form--narrow" onSubmit={(e) => void submit(e)} noValidate>
        {errors.form ? <Banner tone="danger">{errors.form}</Banner> : null}
        <Field label="Current password" error={errors.current}>
          {(p) => <input {...p} className="input" type="password" autoComplete="current-password" value={current}
            onChange={(e) => setCurrent(e.target.value)} />}
        </Field>
        <Field label="New password" hint={`At least ${minLength} characters. A phrase of several words works well.`} error={errors.next}>
          {(p) => <input {...p} className="input" type="password" autoComplete="new-password" value={next}
            onChange={(e) => setNext(e.target.value)} />}
        </Field>
        <Field label="New password again" error={errors.again}>
          {(p) => <input {...p} className="input" type="password" autoComplete="new-password" value={again}
            onChange={(e) => setAgain(e.target.value)} />}
        </Field>
        <div className="form__actions">
          <Button type="submit" variant="primary" busy={busy}>Change password</Button>
          <span className="muted small">Changing it signs you out everywhere else.</span>
        </div>
      </form>
    </Card>
  );
}

// ---------------------------------------------------------------- administration
function UsersTable() {
  const q = useQuery<AdminUser[]>("/admin/users");
  return (
    <Card title="People with access" flush>
      <QueryView query={q} skeleton={<div className="card__pad"><Skeleton lines={3} /></div>} compact>
        {(users) => (
          <div className="table-wrap">
            <table className="table table--roomy">
              <thead>
                <tr><th scope="col">Name</th><th scope="col">Sign-in name</th><th scope="col">Role</th></tr>
              </thead>
              <tbody>
                {users.map((u) => (
                  <tr key={u.username}>
                    <th scope="row">{u.name || shortUser(u.username)}</th>
                    <td>{u.username}</td>
                    <td>{u.role === "admin" ? <Badge tone="info" icon="shield">Administrator</Badge> : <Badge>Relationship manager</Badge>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </QueryView>
      <p className="card__pad muted small">People are added and removed on the server with the <code>user</code> command. Passwords are never shown here or anywhere else.</p>
    </Card>
  );
}

const AUDIT_CORE = new Set(["ts", "event", "actor", "run_id", "user"]);

/** Everything else recorded with an event, as short "name: value" text. */
function auditDetail(e: AuditEvent): string {
  return Object.entries(e)
    .filter(([k, v]) => !AUDIT_CORE.has(k) && v !== null && v !== "" && v !== undefined)
    .map(([k, v]) => `${humanize(k).toLowerCase()}: ${typeof v === "object" ? JSON.stringify(v) : String(v)}`)
    .join(" · ");
}

function AuditTable() {
  const q = useQuery<AuditPage>("/admin/audit?limit=100");
  return (
    <Card
      title="Audit log"
      flush
      action={q.data ? (
        q.data.chain_valid
          ? <Badge tone="success" icon="check">Chain intact</Badge>
          : <Badge tone="danger" icon="alert">Chain broken</Badge>
      ) : null}
    >
      <QueryView query={q} skeleton={<div className="card__pad"><Skeleton lines={6} /></div>} compact>
        {(page) => (
          <>
            {page.chain_valid ? null : (
              <div className="card__pad">
                <Banner tone="danger">The audit log no longer verifies: an entry was changed or removed after it was written. Treat the records below with caution and investigate.</Banner>
              </div>
            )}
            <p className="card__pad muted small">
              The latest {Math.min(page.events.length, page.total)} of {plural(page.total, "entry", "entries")}, newest first. Every entry is
              chained to the one before it, so any later edit is detectable.
            </p>
            <div className="table-wrap table-wrap--tall" tabIndex={0} role="region" aria-label="Audit log entries">
              <table className="table table--compact">
                <thead>
                  <tr><th scope="col">When</th><th scope="col">Event</th><th scope="col">Who</th><th scope="col">Details</th></tr>
                </thead>
                <tbody>
                  {page.events.map((e, i) => (
                    <tr key={`${e.ts}-${i}`}>
                      <td className="nowrap">{fmtDateTime(e.ts)}</td>
                      <td>{humanize(e.event)}</td>
                      <td className="nowrap">{typeof e.user === "string" ? e.user : typeof e.actor === "string" ? e.actor : "–"}</td>
                      <td className="audit__detail">{auditDetail(e) || "–"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </QueryView>
    </Card>
  );
}

// ---------------------------------------------------------------- page
function Body({ data }: { data: SettingsData }) {
  const me = useMe();
  const a = data.assistant;
  return (
    <div className="stack">
      <Preferences data={data} />

      <Card title={`Hidden recommendations (${data.hidden_recommendations.length})`}>
        {data.hidden_recommendations.length ? (
          <div className="stack stack--tight">
            {data.hidden_recommendations.map((r) => <RecommendationCard key={r.key} rec={r} compact />)}
          </div>
        ) : (
          <p className="muted">Nothing is snoozed or dismissed. Recommendations you hide appear here so you can bring them back.</p>
        )}
      </Card>

      <Card title="Assistant and models">
        <DefList
          items={[
            ["Assistant", a.model_calls
              ? <><Badge tone="info" icon="sparkle">Claude</Badge> Questions the built-in rules cannot answer, and rewrites, are sent to {a.model ?? "the configured model"} after email addresses, phone numbers, account numbers and tax IDs are masked.</>
              : <><Badge icon="shield">Built-in</Badge> Answers are computed from your data on this server. No model is called.</>],
            ["Briefs", me.brief_model_calls
              ? "Written by the configured model from source records with email addresses, phone numbers, account numbers and tax IDs masked, then checked so every point cites a source."
              : "Assembled by built-in rules from your source records. No model is called."],
            ["API keys", "Held only by the server process. They are never sent to this page, stored in the browser, or written to the audit log."],
            ["Sending", "Nothing is ever sent to a client from here. Approved drafts are released to a local outbox for you to send yourself."],
          ]}
        />
      </Card>

      <PasswordForm minLength={data.policy.min_password_length} />

      <Card title="Session and privacy">
        <DefList
          items={[
            ["Signed in as", `${me.name} (${me.username})`],
            ["Role", me.role === "admin" ? "Administrator: can see every account, the people list and the audit log" : "Relationship manager: can see only the accounts you own or cover"],
            ["Session length", `${plural(Math.round(data.policy.session_minutes / 60), "hour")}, then you are asked to sign in again. You are warned shortly before.`],
            ["Time zone", `${data.policy.timezone} for dates in generated text and for scheduled runs. Times on screen follow this device's clock.`],
            ["Audit", "Every sign-in, data request, assistant question, edit, approval and release is recorded with your sign-in name."],
          ]}
        />
      </Card>

      {me.role === "admin" ? (
        <>
          <h2 className="section-title">Administration</h2>
          <UsersTable />
          <AuditTable />
        </>
      ) : null}
    </div>
  );
}

export function SettingsPage() {
  const q = useQuery<SettingsData>("/settings");
  return (
    <>
      <PageHeader title="Settings" subtitle="How the workspace looks and behaves for you, and how your sign-in is protected." />
      <QueryView query={q} skeleton={<PageSkeleton />}>
        {(data) => <Body data={data} />}
      </QueryView>
    </>
  );
}
