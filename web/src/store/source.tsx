// "Show me the source": any citation chip anywhere opens the same dialog with the record behind it.
// The server only resolves artifacts of accounts the signed-in user covers.
import { createContext, useContext, useState, type ReactNode } from "react";
import { Link } from "react-router";
import { DefList, Dialog, QueryView, Skeleton } from "../components/ui";
import { fmtDateTime, humanize } from "../lib/format";
import { useQuery } from "../lib/query";
import type { Artifact } from "../types";

const Ctx = createContext<(artifactId: string) => void>(() => undefined);

function SourceBody({ id, onNavigate }: { id: string; onNavigate: () => void }) {
  const q = useQuery<Artifact>(`/artifacts/${encodeURIComponent(id)}`);
  return (
    <QueryView query={q} skeleton={<Skeleton lines={4} />} compact>
      {(a) => (
        <div className="source">
          <p className="source__meta">{a.meta}</p>
          <h3 className="source__title">{a.title}</h3>
          {a.detail ? <p className="source__detail">{a.detail}</p> : null}
          <DefList
            items={[
              ["Account", <Link key="a" to={`/accounts/${a.account_id}`} onClick={onNavigate}>{a.account_name}</Link>],
              ["Date", a.date ? fmtDateTime(a.date) : "Not dated"],
              ["Record type", humanize(a.kind)],
              ["Record ID", <code key="id">{a.id}</code>],
            ]}
          />
        </div>
      )}
    </QueryView>
  );
}

export function SourceProvider({ children }: { children: ReactNode }) {
  const [id, setId] = useState<string | null>(null);
  return (
    <Ctx.Provider value={setId}>
      {children}
      <Dialog open={id !== null} onClose={() => setId(null)} title="Source record">
        {id ? <SourceBody id={id} onNavigate={() => setId(null)} /> : null}
      </Dialog>
    </Ctx.Provider>
  );
}

export function useSource(): (artifactId: string) => void {
  return useContext(Ctx);
}
