import { Link } from "react-router";
import { BarList, ChartFigure, Meter, PartsBar, StatTile } from "../components/Charts";
import { Badge, Card, PageHeader, PageSkeleton, QueryView } from "../components/ui";
import { fmtDate, fmtRelative, plural, triggerLabel } from "../lib/format";
import { useQuery } from "../lib/query";
import { useMe } from "../store/session";
import type { Analytics } from "../types";

function Body({ a }: { a: Analytics }) {
  const me = useMe();
  const d = a.drafts;

  // Draft outcomes: one whole split into three named parts. Colour says which part (identity), in a
  // fixed order that never changes with the numbers.
  const outcome = [
    { key: "PENDING_REVIEW", label: "Awaiting review", value: d.by_status.PENDING_REVIEW, color: "var(--viz-1)" },
    { key: "REJECTED", label: "Rejected", value: d.by_status.REJECTED, color: "var(--viz-2)" },
    { key: "APPROVED", label: "Approved", value: d.by_status.APPROVED, color: "var(--viz-3)" },
  ];

  const triggers = Object.entries(a.triggers)
    .map(([type, n]) => ({ key: type, label: triggerLabel(type), value: n }))
    .sort((x, y) => y.value - x.value);

  // Urgency is a severity scale, so it wears the reserved status colours, always with icon and word.
  const urgency = [
    { key: "high", label: "High", value: a.recommendations.by_urgency.high, icon: "alert" as const, color: "var(--status-critical)" },
    { key: "medium", label: "Medium", value: a.recommendations.by_urgency.medium, icon: "dot" as const, color: "var(--status-warning)" },
    { key: "low", label: "Low", value: a.recommendations.by_urgency.low, icon: "minus" as const, color: "var(--viz-muted)" },
  ];
  const activeRecs = urgency.reduce((n, u) => n + u.value, 0);
  const hidden = (a.recommendations.by_state.snoozed ?? 0) + (a.recommendations.by_state.dismissed ?? 0);

  // Longest silence first; accounts with no message on record lead the list.
  const silence = (days: number | null) => (days === null ? Number.MAX_SAFE_INTEGER : days);
  const quiet = [...a.relationships]
    .sort((x, y) => silence(y.days_since_inbound) - silence(x.days_since_inbound))
    .map((r) => ({
      key: r.account_id,
      label: r.account_name,
      to: `/accounts/${r.account_id}`,
      value: r.days_since_inbound,
      valueText: r.days_since_inbound === null ? undefined : plural(r.days_since_inbound, "day"),
      note: r.days_since_inbound === null ? "No message from this client on record"
        : r.days_since_inbound >= a.stale_after_days ? `Quiet for ${a.stale_after_days} days or more` : "Within the normal rhythm",
    }));

  return (
    <>
      <section className="stats" aria-label="Summary">
        <StatTile label="Drafts prepared" value={d.total} sub={`${plural(d.by_kind.EMAIL_FOLLOWUP, "follow-up")}, ${plural(d.by_kind.TASK_REMINDER, "reminder")}`} />
        <StatTile label="Reviewed" value={`${d.decided} of ${d.total}`} sub={`${d.by_status.PENDING_REVIEW} still awaiting review`} />
        <StatTile label="Briefs ready" value={`${a.briefs.with_brief} of ${a.briefs.accounts}`} sub={`${plural(a.briefs.open_gaps, "open gap")} listed`} />
        <StatTile label="Active recommendations" value={activeRecs} sub={hidden ? `${hidden} snoozed or dismissed` : "None hidden"} />
      </section>

      <div className="chart-grid">
        <Card>
          <ChartFigure
            title="Draft outcomes"
            subtitle="Where every prepared draft stands"
            empty={d.total === 0 && "No drafts have been prepared yet."}
            table={{ columns: ["Status", "Drafts"], rows: outcome.map((o) => [o.label, o.value]) }}
          >
            <PartsBar parts={outcome} unit="drafts" />
          </ChartFigure>
          <Meter
            label="Edited before approval"
            value={d.edited_before_approval}
            max={d.approved}
            text={d.approved ? `${d.edited_before_approval} of ${d.approved} approved (${Math.round((d.edit_rate ?? 0) * 100)}%)` : "No approvals yet"}
          />
        </Card>

        <Card>
          <ChartFigure
            title="What prompted follow-ups"
            subtitle="Stalled-conversation signals currently detected"
            empty={triggers.length === 0 && "No stalled conversations detected."}
            table={{ columns: ["Signal", "Count"], rows: triggers.map((t) => [t.label, t.value]) }}
          >
            <BarList rows={triggers} />
          </ChartFigure>
        </Card>

        <Card>
          <ChartFigure
            title="Days since each client last wrote"
            subtitle={`A relationship counts as quiet after ${a.stale_after_days} days`}
            empty={quiet.length === 0 && "No accounts to show."}
            table={{
              columns: ["Account", "Days since last message"],
              rows: quiet.map((r) => [r.label, r.value === null ? "No message on record" : r.value]),
            }}
          >
            <BarList rows={quiet} nullText="No message on record" reference={{ value: a.stale_after_days, label: `Quiet after ${a.stale_after_days} days` }} />
          </ChartFigure>
        </Card>

        <Card>
          <ChartFigure
            title="Active recommendations by urgency"
            subtitle="What is currently asking for your attention"
            empty={activeRecs === 0 && "Nothing is currently recommended."}
            table={{ columns: ["Urgency", "Recommendations"], rows: urgency.map((u) => [u.label, u.value]) }}
          >
            <BarList rows={urgency} />
          </ChartFigure>
        </Card>
      </div>

      <Card title="Brief coverage by account" flush>
        <div className="table-wrap">
          <table className="table table--roomy">
            <thead>
              <tr>
                <th scope="col">Account</th>
                <th scope="col">Brief</th>
                <th scope="col" className="num">Sourced points</th>
                <th scope="col" className="num">Open gaps</th>
                <th scope="col">Next meeting</th>
              </tr>
            </thead>
            <tbody>
              {a.briefs.per_account.map((b) => (
                <tr key={b.account_id}>
                  <th scope="row"><Link to={`/accounts/${b.account_id}`}>{b.account_name}</Link></th>
                  <td>
                    {b.has_brief
                      ? <><Badge tone="success" icon="check">Ready</Badge> <Link to={`/briefs/${b.account_id}`}>{fmtDate(b.generated_at)}</Link></>
                      : <Badge tone="neutral">Not generated</Badge>}
                  </td>
                  <td className="num">{b.has_brief ? b.claims : "–"}</td>
                  <td className="num">{b.has_brief ? b.open_gaps : "–"}</td>
                  <td>{b.next_meeting ? `${fmtDate(b.next_meeting)} (${fmtRelative(b.next_meeting, me.as_of)})` : "None scheduled"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>

      <Card title="Your review activity">
        <section className="stats stats--inline" aria-label="Your review activity">
          <StatTile label="Drafts you approved" value={a.my_review_activity.approved} />
          <StatTile label="Drafts you rejected" value={a.my_review_activity.rejected} />
          <StatTile label="Edits you saved" value={a.my_review_activity.edited} />
        </section>
        <p className="muted small">Counted from the audit log, which records every decision with the reviewer's name.</p>
      </Card>
    </>
  );
}

export function AnalyticsPage() {
  const me = useMe();
  const q = useQuery<Analytics>("/analytics");
  return (
    <>
      <PageHeader
        title="Analytics"
        subtitle={q.data ? `Figures for ${q.data.scope}, as of ${fmtDate(me.as_of)}.` : `As of ${fmtDate(me.as_of)}.`}
      />
      <QueryView query={q} skeleton={<PageSkeleton />}>
        {(a) => <Body a={a} />}
      </QueryView>
    </>
  );
}
