import { useParams, useSearchParams } from "react-router";
import { DraftList } from "../components/domain";
import { DraftEditorFull } from "../components/DraftEditor";
import { Banner, Card, EmptyState, PageHeader, PageSkeleton, QueryView, TabPanel, Tabs } from "../components/ui";
import { draftKindLabel } from "../lib/format";
import { useQuery } from "../lib/query";
import type { Draft, DraftStatus } from "../types";

const FILTERS: { id: string; label: string; status: DraftStatus | null; empty: string }[] = [
  { id: "pending", label: "Awaiting review", status: "PENDING_REVIEW", empty: "No drafts are waiting for your review." },
  { id: "approved", label: "Approved", status: "APPROVED", empty: "No drafts have been approved yet." },
  { id: "rejected", label: "Rejected", status: "REJECTED", empty: "No drafts have been rejected." },
  { id: "all", label: "All", status: null, empty: "No drafts have been prepared yet." },
];

export function DraftsPage() {
  const q = useQuery<Draft[]>("/drafts");
  const [params, setParams] = useSearchParams();
  const active = FILTERS.find((f) => f.id === params.get("show")) ?? FILTERS[0]!;
  return (
    <>
      <PageHeader
        title="Drafts"
        subtitle="Follow-ups and reminders prepared for you. Each stays a draft until you approve it; nothing is sent from this tool."
      />
      <QueryView query={q} skeleton={<PageSkeleton />}>
        {(drafts) => {
          const count = (s: DraftStatus | null) => drafts.filter((d) => s === null || d.status === s).length;
          const shown = drafts.filter((d) => active.status === null || d.status === active.status);
          return (
            <>
              <Tabs
                label="Filter drafts by status"
                active={active.id}
                onChange={(id) => setParams(id === "pending" ? {} : { show: id }, { replace: true, preventScrollReset: true })}
                tabs={FILTERS.map((f) => ({ id: f.id, label: f.label, count: count(f.status) }))}
              />
              <TabPanel id={active.id}>
                <Card flush={shown.length > 0}>
                  {shown.length
                    ? <div className="card__pad"><DraftList drafts={shown} /></div>
                    : <EmptyState icon="mail" title={active.empty} text="Drafts are prepared automatically when a conversation stalls or an action falls overdue." />}
                </Card>
              </TabPanel>
            </>
          );
        }}
      </QueryView>
    </>
  );
}

export function DraftPage() {
  const { id = "" } = useParams();
  const q = useQuery<Draft>(`/drafts/${encodeURIComponent(id)}`);
  return (
    <>
      <PageHeader
        title={q.data ? q.data.subject : "Draft"}
        docTitle={q.data ? `Draft: ${q.data.subject}` : "Draft"}
        back={{ to: "/drafts", label: "Drafts" }}
        subtitle={q.data ? `${draftKindLabel(q.data.kind)} for ${q.data.account_name}` : undefined}
      />
      <QueryView query={q} skeleton={<PageSkeleton />}>
        {(d) => (
          <>
            {d.kind === "EMAIL_FOLLOWUP" && d.status === "PENDING_REVIEW" ? (
              <Banner tone="info" icon="shield">
                This is a draft to a client. Read it as if you had written it: it goes nowhere until you approve it,
                and approving covers exactly the saved text.
              </Banner>
            ) : null}
            <DraftEditorFull draft={d} reload={q.reload} />
          </>
        )}
      </QueryView>
    </>
  );
}
