import { Link, useParams } from "react-router";
import { CiteChips, ClaimList, GapList, GenerateBriefButton } from "../components/domain";
import { Badge, Banner, Button, Card, EmptyState, LinkButton, PageHeader, PageSkeleton, QueryView } from "../components/ui";
import { fmtDate, fmtDateTime, fmtRelative, plural } from "../lib/format";
import { useQuery } from "../lib/query";
import { useAssistant } from "../store/assistant";
import { useMe } from "../store/session";
import type { AccountDetail, Brief, BriefSummary } from "../types";

// ---------------------------------------------------------------- list
export function BriefsPage() {
  const me = useMe();
  const q = useQuery<BriefSummary[]>("/briefs");
  return (
    <>
      <PageHeader title="Briefs" subtitle="One cited brief per account. Every point links to its source; what the sources don't say is listed as a gap." />
      <QueryView query={q} skeleton={<PageSkeleton />}>
        {(briefs) =>
          briefs.length === 0 ? (
            <Card><EmptyState icon="file" title="No accounts yet" text="Briefs are prepared for the accounts you cover." /></Card>
          ) : (
            <Card flush>
              <div className="table-wrap">
                <table className="table table--roomy">
                  <thead>
                    <tr>
                      <th scope="col">Account</th>
                      <th scope="col">Brief</th>
                      <th scope="col" className="num">Sourced points</th>
                      <th scope="col" className="num">Open gaps</th>
                      <th scope="col">Next meeting</th>
                      <th scope="col"><span className="sr-only">Actions</span></th>
                    </tr>
                  </thead>
                  <tbody>
                    {briefs.map((b) => (
                      <tr key={b.account_id}>
                        <th scope="row"><Link to={`/accounts/${b.account_id}`}>{b.account_name}</Link></th>
                        <td>
                          {b.has_brief
                            ? <><Badge tone="success" icon="check">Ready</Badge> <span className="muted">{fmtDate(b.generated_at)}</span></>
                            : <Badge tone="neutral">Not generated</Badge>}
                        </td>
                        <td className="num">{b.has_brief ? b.claims : "–"}</td>
                        <td className="num">{b.has_brief ? b.open_gaps : "–"}</td>
                        <td>{b.next_meeting ? `${fmtDate(b.next_meeting)} (${fmtRelative(b.next_meeting, me.as_of)})` : "None scheduled"}</td>
                        <td className="table__actions">
                          {b.has_brief
                            ? <LinkButton to={`/briefs/${b.account_id}`} size="sm" variant="primary">Open brief</LinkButton>
                            : <GenerateBriefButton accountId={b.account_id} accountName={b.account_name} hasBrief={false} size="sm" />}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Card>
          )
        }
      </QueryView>
    </>
  );
}

// ---------------------------------------------------------------- detail
function BriefBody({ b }: { b: Brief }) {
  const me = useMe();
  const assistant = useAssistant();
  const points = b.sections.reduce((n, s) => n + s.claims.length, 0);
  return (
    <div className="reading">
      <PageHeader
        title={`Brief: ${b.account_name}`}
        back={{ to: "/briefs", label: "Briefs" }}
        subtitle={
          <>
            Generated {fmtDateTime(b.generated_at)} · {plural(points, "sourced point")} · {plural(b.open_gaps.length, "open gap")}
            {b.next_meeting ? ` · meeting ${fmtDate(b.next_meeting)} (${fmtRelative(b.next_meeting, me.as_of)})` : ""}
          </>
        }
        actions={
          <>
            <Button icon="sparkle" onClick={() => assistant.ask("What's missing for this account?")}>Ask about gaps</Button>
            <LinkButton to={`/accounts/${b.account_id}`} icon="building">Account</LinkButton>
            <GenerateBriefButton accountId={b.account_id} accountName={b.account_name} hasBrief />
          </>
        }
      />
      <Banner tone="info">
        Each point is followed by the records it rests on. Select a source to read it. Anything the sources don't say
        is listed under Open gaps rather than inferred.
      </Banner>
      <div className="brief">
        {b.sections.map((s) => (
          <Card key={s.key} title={s.title}>
            {s.claims.length ? <ClaimList claims={s.claims} /> : <p className="muted">Nothing in the connected sources for this section.</p>}
          </Card>
        ))}
        {b.open_gaps.length ? <Card title="Open gaps"><GapList gaps={b.open_gaps} title="Not found in the sources" /></Card> : null}
        <Card title={`Sources used (${b.sources.length})`}>
          <CiteChips citations={b.sources} max={b.sources.length} />
          <p className="muted small">Run reference {b.run_id}. The run and every record it read are in the audit log.</p>
        </Card>
      </div>
    </div>
  );
}

function NoBrief({ accountId }: { accountId: string }) {
  const account = useQuery<AccountDetail>(`/accounts/${encodeURIComponent(accountId)}`);
  return (
    <QueryView query={account} skeleton={<PageSkeleton />}>
      {(a) => (
        <Card>
          <EmptyState
            icon="file"
            title={`No brief for ${a.name} yet`}
            text="Generate one to get a cited summary, talking points and the open gaps before your next conversation."
            action={<GenerateBriefButton accountId={a.id} accountName={a.name} hasBrief={false} variant="primary" />}
          />
        </Card>
      )}
    </QueryView>
  );
}

export function BriefPage() {
  const { id = "" } = useParams();
  const q = useQuery<Brief>(`/briefs/${encodeURIComponent(id)}`);
  if (q.data !== undefined) return <QueryView query={q}>{(b) => <BriefBody b={b} />}</QueryView>;
  return (
    <>
      <PageHeader title="Brief" back={{ to: "/briefs", label: "Briefs" }} />
      {/* 404 covers both "no brief yet" and "not your account"; the account lookup tells them apart. */}
      {q.error?.status === 404 ? <NoBrief accountId={id} /> : <QueryView query={q} skeleton={<PageSkeleton />}>{() => null}</QueryView>}
    </>
  );
}
