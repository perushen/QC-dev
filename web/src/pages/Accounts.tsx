import { useState } from "react";
import { useParams, useSearchParams } from "react-router";
import {
  AccountCardView, ActionItemList, DraftList, FlagBadges, GenerateBriefButton, RecommendationCard, SectionCount, Timeline,
} from "../components/domain";
import { Icon } from "../components/Icon";
import {
  Badge, Button, Card, DefList, EmptyState, LinkButton, PageHeader, PageSkeleton, QueryView, TabPanel, Tabs,
} from "../components/ui";
import { fmtDate, fmtDateTime, fmtMoney, fmtRelative, humanize, plural } from "../lib/format";
import { useQuery } from "../lib/query";
import { useAssistant } from "../store/assistant";
import { useMe } from "../store/session";
import type { AccountCard, AccountDetail } from "../types";

// ---------------------------------------------------------------- list
export function AccountsPage() {
  const me = useMe();
  const q = useQuery<AccountCard[]>("/accounts");
  const [filter, setFilter] = useState("");
  return (
    <>
      <PageHeader
        title="Accounts"
        subtitle={me.role === "admin" ? "Every account across the team." : "The accounts you own or cover. Other accounts are not visible to you."}
      />
      <QueryView query={q} skeleton={<PageSkeleton />}>
        {(accounts) => {
          const needle = filter.trim().toLowerCase();
          const shown = accounts.filter((a) => !needle || `${a.name} ${a.type} ${a.summary}`.toLowerCase().includes(needle));
          return (
            <>
              <div className="toolbar">
                <label className="filter">
                  <Icon name="search" size={15} />
                  <span className="sr-only">Filter accounts</span>
                  <input className="filter__input" type="search" placeholder="Filter by name or type" value={filter} onChange={(e) => setFilter(e.target.value)} />
                </label>
                <span className="muted" role="status">{plural(shown.length, "account")}</span>
              </div>
              {accounts.length === 0 ? (
                <Card><EmptyState icon="building" title="No accounts are assigned to you" text="Accounts appear here when the CRM lists you as owner or as part of the coverage team." /></Card>
              ) : shown.length === 0 ? (
                <Card><EmptyState icon="search" title="No accounts match" text={`Nothing matches “${filter}”.`} action={<Button size="sm" onClick={() => setFilter("")}>Clear filter</Button>} /></Card>
              ) : (
                <div className="acct-grid">
                  {shown.map((a) => <AccountCardView key={a.id} account={a} asOf={me.as_of} />)}
                </div>
              )}
            </>
          );
        }}
      </QueryView>
    </>
  );
}

// ---------------------------------------------------------------- detail
const TABS = ["overview", "timeline", "documents", "work"] as const;
type TabId = (typeof TABS)[number];

function AccountBody({ a }: { a: AccountDetail }) {
  const me = useMe();
  const assistant = useAssistant();
  const [params, setParams] = useSearchParams();
  const requested = params.get("tab") as TabId | null;
  const tab: TabId = requested && TABS.includes(requested) ? requested : "overview";
  const openActions = a.action_items.filter((i) => i.status === "open").length;

  return (
    <>
      <PageHeader
        title={a.name}
        back={{ to: "/accounts", label: "Accounts" }}
        subtitle={
          <>
            {humanize(a.type)} · {a.owner_is_me ? "You own this account" : `Owner: ${a.owner}`}
            <FlagBadges flags={a.flags} />
          </>
        }
        actions={
          <>
            <Button icon="sparkle" onClick={() => assistant.ask("Summarise this account")}>Summarise</Button>
            {a.has_brief
              ? <LinkButton to={`/briefs/${a.id}`} variant="primary" icon="file">Open brief</LinkButton>
              : <GenerateBriefButton accountId={a.id} accountName={a.name} hasBrief={false} variant="primary" />}
          </>
        }
      />

      <Tabs
        label="Account sections"
        active={tab}
        onChange={(id) => setParams(id === "overview" ? {} : { tab: id }, { replace: true, preventScrollReset: true })}
        tabs={[
          { id: "overview", label: "Overview" },
          { id: "timeline", label: "Timeline", count: a.timeline.length },
          { id: "documents", label: "Documents & notes", count: a.documents.length + a.market_notes.length },
          { id: "work", label: "Actions & drafts", count: openActions + a.drafts.filter((d) => d.status === "PENDING_REVIEW").length },
        ]}
      />

      {tab === "overview" ? (
        <TabPanel id="overview">
          <div className="detail-grid">
            <div className="stack">
              <Card title="Summary">
                <p className="prose">{a.summary}</p>
                <DefList
                  items={[
                    ["Next meeting", a.next_meeting ? `${fmtDateTime(a.next_meeting)} (${fmtRelative(a.next_meeting, me.as_of)})` : "None scheduled"],
                    ["Agenda", a.meeting_agenda ?? "Not recorded"],
                    ["Last heard from them", a.last_inbound ? `${fmtDate(a.last_inbound)} (${fmtRelative(a.last_inbound, me.as_of)})` : "No message on record"],
                    ["Open actions", a.overdue_actions ? `${a.open_actions}, ${a.overdue_actions} overdue` : String(a.open_actions)],
                  ]}
                />
              </Card>
              <Card title={<SectionCount n={a.recommendations.length}>Recommended next steps</SectionCount>}>
                {a.recommendations.length ? (
                  <div className="stack stack--tight">
                    {a.recommendations.map((r) => <RecommendationCard key={r.key} rec={r} />)}
                  </div>
                ) : (
                  <EmptyState icon="check-circle" title="Nothing needs attention" text="No stalled conversations, overdue actions or imminent meetings." />
                )}
              </Card>
              <Card title="Deals">
                {a.deals.length ? (
                  <div className="table-wrap">
                    <table className="table">
                      <thead>
                        <tr><th scope="col">Deal</th><th scope="col">Stage</th><th scope="col" className="num">Size</th><th scope="col">Last decision</th></tr>
                      </thead>
                      <tbody>
                        {a.deals.map((d) => (
                          <tr key={d.id}>
                            <th scope="row">{d.name}</th>
                            <td>{d.stage}</td>
                            <td className="num">{fmtMoney(d.amount_usd)}</td>
                            <td>{d.last_decision ? `${d.last_decision}${d.decision_date ? ` (${fmtDate(d.decision_date)})` : ""}` : "None recorded"}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : <p className="muted">No deals recorded in the CRM.</p>}
              </Card>
            </div>
            <div className="stack">
              <Card title={<SectionCount n={a.contacts.length}>Contacts</SectionCount>}>
                {a.contacts.length ? (
                  <ul className="rows">
                    {a.contacts.map((c) => (
                      <li key={c.id} className="row">
                        <span className="avatar avatar--soft" aria-hidden="true">{c.name.split(" ").map((p) => p[0]).slice(0, 2).join("")}</span>
                        <div className="row__main">
                          <p className="row__title">{c.name}</p>
                          <p className="row__sub">{c.role}</p>
                          <p className="row__sub">{c.email}</p>
                        </div>
                        {c.is_decision_maker ? <div className="row__end"><Badge tone="info">Decision-maker</Badge></div> : null}
                      </li>
                    ))}
                  </ul>
                ) : <p className="muted">No contacts recorded.</p>}
              </Card>
              <Card title="CRM notes">
                {a.notes.length ? <ul className="notes">{a.notes.map((n) => <li key={n}>{n}</li>)}</ul> : <p className="muted">No notes recorded.</p>}
              </Card>
            </div>
          </div>
        </TabPanel>
      ) : null}

      {tab === "timeline" ? (
        <TabPanel id="timeline">
          <Card title="Everything dated in the connected sources, newest first">
            <Timeline events={a.timeline} asOf={me.as_of} />
          </Card>
        </TabPanel>
      ) : null}

      {tab === "documents" ? (
        <TabPanel id="documents">
          <div className="stack">
            <Card title={<SectionCount n={a.documents.length}>Documents</SectionCount>}>
              {a.documents.length ? (
                <ul className="rows">
                  {a.documents.map((d) => (
                    <li key={d.id} className="row row--top">
                      <span className="row__icon" aria-hidden="true"><Icon name="file" size={16} /></span>
                      <div className="row__main">
                        <p className="row__title">{d.title}</p>
                        <p className="row__sub">
                          {humanize(d.kind)} · {d.shared_at ? `shared with the client ${fmtDate(d.shared_at)}` : "not shared"} · modified {fmtDate(d.modified)}
                        </p>
                        <p className="row__quote">{d.excerpt}</p>
                      </div>
                      <div className="row__end">
                        {d.shared_at ? <Badge tone={d.external_views ? "info" : "neutral"} icon="eye">{plural(d.external_views, "client view")}</Badge> : null}
                      </div>
                    </li>
                  ))}
                </ul>
              ) : <p className="muted">No documents found for this account.</p>}
            </Card>
            <Card title={<SectionCount n={a.market_notes.length}>Market & company notes</SectionCount>}>
              {a.market_notes.length ? (
                <ul className="rows">
                  {a.market_notes.map((n) => (
                    <li key={n.id} className="row row--top">
                      <span className="row__icon" aria-hidden="true"><Icon name="trending" size={16} /></span>
                      <div className="row__main">
                        <p className="row__title">{n.title}</p>
                        <p className="row__sub">{n.source} · {fmtDate(n.published)}</p>
                        <p className="row__quote">{n.excerpt}</p>
                      </div>
                    </li>
                  ))}
                </ul>
              ) : <p className="muted">No market notes are linked to this account.</p>}
            </Card>
          </div>
        </TabPanel>
      ) : null}

      {tab === "work" ? (
        <TabPanel id="work">
          <div className="stack">
            <Card title={<SectionCount n={a.action_items.length}>Action items</SectionCount>}>
              {a.action_items.length ? <ActionItemList items={a.action_items} showAccount={false} /> : <p className="muted">No action items recorded.</p>}
            </Card>
            <Card title={<SectionCount n={a.drafts.length}>Drafts</SectionCount>}>
              {a.drafts.length ? <DraftList drafts={a.drafts} showAccount={false} /> : <p className="muted">No drafts have been prepared for this account.</p>}
            </Card>
          </div>
        </TabPanel>
      ) : null}
    </>
  );
}

export function AccountPage() {
  const { id = "" } = useParams();
  const q = useQuery<AccountDetail>(`/accounts/${encodeURIComponent(id)}`);
  if (q.data === undefined) {
    return (
      <>
        <PageHeader title="Account" back={{ to: "/accounts", label: "Accounts" }} />
        <QueryView query={q} skeleton={<PageSkeleton />}>{() => null}</QueryView>
      </>
    );
  }
  return (
    <QueryView query={q}>
      {(a) => <AccountBody key={a.id} a={a} />}
    </QueryView>
  );
}
