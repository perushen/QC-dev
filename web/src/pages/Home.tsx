import { Link } from "react-router";
import { StatTile } from "../components/Charts";
import { ActionItemList, DraftList, MeetingList, RecommendationCard, RelationshipList, SectionCount } from "../components/domain";
import { Button, Card, EmptyState, PageHeader, PageSkeleton, QueryView } from "../components/ui";
import { firstName, fmtHoursUntil, fmtLongDay, greeting, plural } from "../lib/format";
import { useQuery } from "../lib/query";
import { useAssistant } from "../store/assistant";
import { useMe } from "../store/session";
import type { Dashboard } from "../types";

function HomeBody({ d }: { d: Dashboard }) {
  const next = d.meetings[0];
  const oldest = d.overdue_actions.reduce((m, i) => Math.max(m, i.days_overdue), 0);
  const priorityKeys = new Set(d.priorities.map((r) => r.key));
  const others = d.recommendations.filter((r) => !priorityKeys.has(r.key));

  return (
    <>
      <section className="stats" aria-label="At a glance">
        <StatTile
          label="Upcoming meetings"
          value={d.counts.meetings}
          sub={next ? `Next: ${next.account_name}, ${fmtHoursUntil(next.hours_until)}` : "None scheduled"}
          to="/briefs"
        />
        <StatTile
          label="Overdue actions"
          value={d.counts.overdue_actions}
          sub={d.counts.overdue_actions ? `Oldest is ${plural(oldest, "day")} late` : "Nothing is overdue"}
          to="/tasks"
          tone={d.counts.overdue_actions ? "attention" : undefined}
        />
        <StatTile
          label="Drafts awaiting review"
          value={d.counts.pending_drafts}
          sub="Nothing is sent until you approve"
          to="/drafts"
        />
        <StatTile
          label="Quiet relationships"
          value={d.counts.stale_relationships}
          sub={d.counts.stale_relationships ? "No recent word from the client" : "Every client has been in touch"}
          to="/accounts"
        />
      </section>

      <div className="home-grid">
        <div className="stack">
          <Card title={<SectionCount n={d.priorities.length}>Today's priorities</SectionCount>} id="priorities">
            {d.priorities.length ? (
              <div className="stack stack--tight">
                {d.priorities.map((r) => <RecommendationCard key={r.key} rec={r} />)}
              </div>
            ) : (
              <EmptyState
                icon="check-circle"
                title="You're up to date"
                text="Nothing urgent across your accounts. Snoozed and dismissed recommendations can be restored in Settings."
              />
            )}
          </Card>
          {others.length ? (
            <Card title={<SectionCount n={others.length}>Also worth a look</SectionCount>}>
              <div className="stack stack--tight">
                {others.map((r) => <RecommendationCard key={r.key} rec={r} />)}
              </div>
            </Card>
          ) : null}
        </div>

        <div className="stack">
          <Card title={<SectionCount n={d.meetings.length}>Upcoming meetings</SectionCount>} id="meetings">
            {d.meetings.length
              ? <MeetingList meetings={d.meetings} />
              : <EmptyState icon="calendar" title="No meetings scheduled" text="Meetings recorded in the CRM appear here with their brief." />}
          </Card>
          <Card
            title={<SectionCount n={d.overdue_actions.length}>Overdue actions</SectionCount>}
            action={<Link to="/tasks">All tasks</Link>}
          >
            {d.overdue_actions.length
              ? <ActionItemList items={d.overdue_actions} />
              : <EmptyState icon="check-circle" title="Nothing overdue" />}
          </Card>
          <Card
            title={<SectionCount n={d.pending_drafts.length}>Drafts awaiting review</SectionCount>}
            action={<Link to="/drafts">All drafts</Link>}
          >
            {d.pending_drafts.length
              ? <DraftList drafts={d.pending_drafts} />
              : <EmptyState icon="mail" title="No drafts to review" text="Follow-ups are drafted when a conversation stalls." />}
          </Card>
          <Card title={<SectionCount n={d.stale_relationships.length}>Quiet relationships</SectionCount>}>
            {d.stale_relationships.length
              ? <RelationshipList items={d.stale_relationships} />
              : <EmptyState icon="message" title="Everyone has been in touch" />}
          </Card>
        </div>
      </div>
    </>
  );
}

export function HomePage() {
  const me = useMe();
  const assistant = useAssistant();
  const q = useQuery<Dashboard>("/dashboard");
  const scope = q.data
    ? `${plural(q.data.counts.accounts, "account")} ${me.role === "admin" ? "across the team" : "you cover"}`
    : "";
  return (
    <>
      <PageHeader
        title={`${greeting(me.as_of)}, ${firstName(me.name)}`}
        docTitle="Home"
        subtitle={`${fmtLongDay(me.as_of)}${scope ? ` · ${scope}` : ""}`}
        actions={
          <Button icon="sparkle" onClick={() => assistant.ask("What should I focus on today?")}>
            Ask what to focus on
          </Button>
        }
      />
      <QueryView query={q} skeleton={<PageSkeleton />}>
        {(d) => <HomeBody d={d} />}
      </QueryView>
    </>
  );
}
