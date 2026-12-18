import { useState } from "react";
import { ActionItemList, DraftList, SectionCount } from "../components/domain";
import { Card, EmptyState, PageHeader, PageSkeleton, QueryView } from "../components/ui";
import { plural } from "../lib/format";
import { useQuery } from "../lib/query";
import type { Tasks } from "../types";

export function TasksPage() {
  const q = useQuery<Tasks>("/tasks");
  const [mineOnly, setMineOnly] = useState(false);
  return (
    <>
      <PageHeader title="Tasks" subtitle="Action items from the CRM for your accounts, and the reminders drafted for you. Tasks are read-only here: update them in the CRM." />
      <QueryView query={q} skeleton={<PageSkeleton />}>
        {(t) => {
          const items = t.action_items.filter((i) => !mineOnly || i.owner_is_me);
          const overdue = items.filter((i) => i.overdue);
          const open = items.filter((i) => i.status === "open" && !i.overdue);
          const done = items.filter((i) => i.status !== "open");
          return (
            <>
              <div className="toolbar">
                <label className="check">
                  <input type="checkbox" checked={mineOnly} onChange={(e) => setMineOnly(e.target.checked)} />
                  <span>Only items I own</span>
                </label>
                <span className="muted" role="status">
                  {plural(items.length, "action item")}{overdue.length ? `, ${overdue.length} overdue` : ""}
                </span>
              </div>
              <div className="stack">
                <Card title={<SectionCount n={overdue.length}>Overdue</SectionCount>}>
                  {overdue.length ? <ActionItemList items={overdue} /> : <EmptyState icon="check-circle" title="Nothing is overdue" />}
                </Card>
                <Card title={<SectionCount n={open.length}>Open</SectionCount>}>
                  {open.length ? <ActionItemList items={open} /> : <p className="muted">No other open items.</p>}
                </Card>
                <Card title={<SectionCount n={t.reminders.length}>Reminders drafted for you</SectionCount>}>
                  {t.reminders.length
                    ? <DraftList drafts={t.reminders} />
                    : <p className="muted">Reminders are drafted when a follow-up or an action needs chasing.</p>}
                </Card>
                {done.length ? (
                  <Card title={<SectionCount n={done.length}>Completed</SectionCount>}>
                    <ActionItemList items={done} />
                  </Card>
                ) : null}
              </div>
            </>
          );
        }}
      </QueryView>
    </>
  );
}
