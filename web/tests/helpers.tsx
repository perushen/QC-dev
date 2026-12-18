// Shared test helpers: a scripted stand-in for the server, sample records, and the frame every
// signed-in screen is rendered in.
import { render } from "@testing-library/react";
import type { ReactElement, ReactNode } from "react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router";
import { vi } from "vitest";
import { AssistantProvider } from "../src/store/assistant";
import { SessionProvider, useSession } from "../src/store/session";
import { ToastProvider } from "../src/store/toast";
import type { Draft, Me } from "../src/types";

export interface Call {
  method: string;
  path: string;
  body: unknown;
  headers: Record<string, string>;
  credentials?: string;
}

type Reply = { status?: number; body?: unknown; text?: string } | (() => Promise<never>);
type Handler = Reply | ((call: Call) => Reply | Promise<Reply>);

/** Replace `fetch` with a routed fake. Routes are "METHOD /path" (the /api prefix is implied);
 * an unrouted request fails the test loudly rather than returning something plausible. */
export function mockApi(routes: Record<string, Handler>) {
  const calls: Call[] = [];
  const fn = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = String(input);
    const method = (init.method ?? "GET").toUpperCase();
    const path = url.replace(/^\/api/, "");
    const call: Call = {
      method, path, body: init.body ? JSON.parse(String(init.body)) : undefined,
      headers: (init.headers ?? {}) as Record<string, string>, credentials: init.credentials,
    };
    calls.push(call);
    const handler = routes[`${method} ${path}`];
    if (!handler) throw new Error(`unexpected request in test: ${method} ${path}`);
    const reply = typeof handler === "function" ? await handler(call) : handler;
    if (typeof reply === "function") return reply();
    const status = reply.status ?? 200;
    const text = reply.text ?? (reply.body === undefined ? "" : JSON.stringify(reply.body));
    return { ok: status >= 200 && status < 300, status, text: async () => text } as Response;
  });
  vi.stubGlobal("fetch", fn);
  return { calls, fn, of: (method: string, path: string) => calls.filter((c) => c.method === method && c.path === path) };
}

export const networkDown = (): Reply => () => Promise.reject(new TypeError("Failed to fetch"));

export function draft(over: Partial<Draft> = {}): Draft {
  return {
    id: "d1", kind: "EMAIL_FOLLOWUP", account_id: "acc_001", account_name: "Meridian Pension Fund",
    trigger_key: "email:views:doc_201", trigger_type: "REPEATED_VIEWS_NO_REPLY", to: "client@example.test",
    subject: "Following up", body: "Hi Sarah,\n\nA short note.\n\nBest regards", citations: [{ id: "doc_201", label: "Proposal v2" }],
    rationale: "Viewed four times with no reply.", status: "PENDING_REVIEW", created_at: "2026-11-30T09:00:00+00:00",
    updated_at: "2026-11-30T09:00:00+00:00", reviewer: null, edited: false, version: 1, released: false,
    versions: [{ version: 1, subject: "Following up", body: "Hi Sarah,\n\nA short note.\n\nBest regards", author: "system:web", source: "generated", created_at: "2026-11-30T09:00:00+00:00" }],
    ...over,
  };
}

export function me(over: Partial<Me> = {}): Me {
  return {
    username: "demo.user@examplefirm.test", name: "Demo User", role: "rm", csrf: "csrf-token-1",
    session: { expires_at: 1_000_600, server_time: 1_000_000, warn_seconds: 120 },
    as_of: "2026-11-30T09:00:00+00:00", clock_pinned: true, assistant: { provider: "mock", model_calls: false },
    brief_model_calls: false,
    prefs: { theme: "system", default_snooze_hours: 24, default_tone: "formal", density: "comfortable", shortcuts: true },
    snooze_choices_hours: [24, 72, 168],
    ...over,
  };
}

// ---------------------------------------------------------------- rendering
function SignedIn({ children }: { children: ReactNode }) {
  const { status } = useSession();
  return status === "authenticated" || status === "expired" ? <>{children}</> : <p data-testid="session-status">{status}</p>;
}

function WhereAmI() {
  const { pathname, search } = useLocation();
  return <output data-testid="location" hidden>{pathname + search}</output>;
}

/** Render one screen the way the app frames it: router, session, toasts and the assistant store.
 * The fake server must answer the three requests in `signedIn()`. */
export function renderSignedIn(ui: ReactElement, { at = "/", path = "/*" }: { at?: string; path?: string } = {}) {
  return render(
    <MemoryRouter initialEntries={[at]}>
      <SessionProvider>
        <SignedIn>
          <ToastProvider>
            <AssistantProvider>
              <Routes>
                <Route path={path} element={ui} />
                <Route path="*" element={<p data-testid="elsewhere">Another page</p>} />
              </Routes>
              <WhereAmI />
            </AssistantProvider>
          </ToastProvider>
        </SignedIn>
      </SessionProvider>
    </MemoryRouter>,
  );
}

export const signedIn = (who: Me = me(), history: unknown[] = []) => ({
  "GET /session": { body: { authenticated: true } },
  "GET /me": { body: who },
  "GET /assistant/history": { body: history },
});

// ---------------------------------------------------------------- a draft with a memory
const REVIEWER = "demo.user@examplefirm.test";

/** A stand-in for the draft endpoints that follows the server's rules closely enough to drive the
 * editor through real sequences. The rules themselves are tested against the real server
 * (tests/test_api.py and the browser tests); this only has to answer the way it does. */
export function draftServer(initial: Draft) {
  let current = initial;
  const refuse = (code: string, error: string) => ({ status: 409, body: { error, code } });
  const next = (subject: string, body: string, source: string): Draft => {
    const version = current.version + 1;
    return {
      ...current, subject, body, version, edited: true,
      versions: [...(current.versions ?? []), { version, subject, body, author: REVIEWER, source, created_at: "2026-11-30T09:05:00+00:00" }],
    };
  };
  const base = `/drafts/${initial.id}`;
  const routes = {
    [`GET ${base}`]: () => ({ body: current }),
    [`PUT ${base}`]: (call: Call) => {
      const b = call.body as { subject: string; body: string; base_version: number };
      if (current.status !== "PENDING_REVIEW") return refuse("invalid_state", `${current.id} is ${current.status}; only PENDING_REVIEW drafts can be edited`);
      if (b.base_version !== current.version) return refuse("stale", `${current.id} is now at version ${current.version}; reload before saving`);
      current = next(b.subject, b.body, "manual");
      return { body: current };
    },
    [`POST ${base}/approve`]: (call: Call) => {
      const b = call.body as { version: number; subject: string; body: string };
      if (current.status !== "PENDING_REVIEW") return refuse("invalid_state", `${current.id}: ${current.status} -> APPROVED is not allowed`);
      if (b.version !== current.version) return refuse("stale", `${current.id} changed since you opened it (now v${current.version})`);
      if (b.subject !== current.subject || b.body !== current.body) return refuse("stale", `${current.id}: the text on screen differs from the saved draft`);
      current = { ...current, status: "APPROVED", reviewer: REVIEWER };
      return { body: current };
    },
    [`POST ${base}/reject`]: (call: Call) => {
      const b = call.body as { version: number };
      if (current.status !== "PENDING_REVIEW") return refuse("invalid_state", `${current.id}: ${current.status} -> REJECTED is not allowed`);
      if (b.version !== current.version) return refuse("stale", `${current.id} changed since you opened it`);
      current = { ...current, status: "REJECTED", reviewer: REVIEWER };
      return { body: current };
    },
    [`POST ${base}/release`]: () => {
      if (current.status !== "APPROVED") return refuse("approval_required", `${current.id} is ${current.status}; explicit APPROVED state required`);
      if (current.released) return refuse("invalid_state", `${current.id} has already been released to the outbox`);
      current = { ...current, released: true };
      return { body: current };
    },
    [`POST ${base}/restore`]: (call: Call) => {
      const b = call.body as { version: number };
      const old = (current.versions ?? []).find((v) => v.version === b.version);
      if (!old) return { status: 404, body: { error: "that version does not exist" } };
      if (current.status !== "PENDING_REVIEW") return refuse("invalid_state", `${current.id} is ${current.status}`);
      current = next(old.subject, old.body, `restore:v${old.version}`);
      return { body: current };
    },
  };
  return {
    routes,
    get current() {
      return current;
    },
    /** Change the stored draft behind the editor's back (another tab, an applied suggestion). */
    replace(d: Draft) {
      current = d;
    },
    /** What a save made somewhere else would leave behind. */
    savedElsewhere(body: string, source = "manual"): Draft {
      current = next(current.subject, body, source);
      return current;
    },
  };
}
