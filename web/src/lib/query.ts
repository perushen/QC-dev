// A deliberately small read cache: one entry per GET path, shared by every component that asks for
// it. Keeps the previous data on screen while refetching, and can be invalidated by path prefix
// after a change. Everything is dropped on sign-out so one user's data never outlives their session.
import { useCallback, useSyncExternalStore } from "react";
import { ApiError, get } from "../api";

export interface QueryState<T> {
  data: T | undefined;
  error: ApiError | undefined;
  /** No data yet and a request is in flight. */
  loading: boolean;
  /** Data is on screen and a newer copy is being fetched. */
  refreshing: boolean;
}

interface Entry {
  state: QueryState<unknown>;
  subscribers: Set<() => void>;
  inFlight: AbortController | null;
  fetchedAt: number;
}

const FRESH_MS = 10_000;
const cache = new Map<string, Entry>();
const IDLE: QueryState<unknown> = { data: undefined, error: undefined, loading: false, refreshing: false };

function entryFor(path: string): Entry {
  let e = cache.get(path);
  if (!e) {
    e = { state: { ...IDLE, loading: true }, subscribers: new Set(), inFlight: null, fetchedAt: 0 };
    cache.set(path, e);
  }
  return e;
}

function publish(e: Entry, next: QueryState<unknown>): void {
  e.state = next;
  e.subscribers.forEach((fn) => fn());
}

function load(path: string): void {
  const e = entryFor(path);
  if (e.inFlight) return;
  const ctl = new AbortController();
  e.inFlight = ctl;
  const hadData = e.state.data !== undefined;
  publish(e, { data: e.state.data, error: undefined, loading: !hadData, refreshing: hadData });
  get<unknown>(path, ctl.signal).then(
    (data) => {
      if (e.inFlight !== ctl) return;
      e.inFlight = null;
      e.fetchedAt = Date.now();
      publish(e, { data, error: undefined, loading: false, refreshing: false });
    },
    (err: unknown) => {
      if (e.inFlight !== ctl) return;
      e.inFlight = null;
      if (err instanceof DOMException && err.name === "AbortError") return;
      const error = err instanceof ApiError ? err : new ApiError(0, "Something unexpected happened.");
      // A record that has gone (404) must not stay on screen; a network blip keeps the last good copy.
      const keep = error.status === 404 || error.status === 403 ? undefined : e.state.data;
      publish(e, { data: keep, error, loading: false, refreshing: false });
    },
  );
}

/** Refetch every cached path starting with one of the prefixes (drop those nobody is showing). */
export function invalidate(...prefixes: string[]): void {
  for (const [path, e] of cache) {
    if (!prefixes.some((p) => path.startsWith(p))) continue;
    if (e.subscribers.size) {
      e.inFlight?.abort();
      e.inFlight = null;
      load(path);
    } else {
      cache.delete(path);
    }
  }
}

export function invalidateAll(): void {
  invalidate("/");
}

/** Forget everything (sign-out, or a different person signing in). */
export function clearCache(): void {
  for (const e of cache.values()) e.inFlight?.abort();
  const live = [...cache.entries()].filter(([, e]) => e.subscribers.size);
  cache.clear();
  for (const [path, old] of live) {
    const e = entryFor(path);
    e.subscribers = old.subscribers;
    publish(e, { ...IDLE });
  }
}

/** Put a value the server just returned straight into the cache (saves a round trip after a write). */
export function prime<T>(path: string, data: T): void {
  const e = entryFor(path);
  e.inFlight?.abort();
  e.inFlight = null;
  e.fetchedAt = Date.now();
  publish(e, { data, error: undefined, loading: false, refreshing: false });
}

export function useQuery<T>(path: string | null): QueryState<T> & { reload: () => void } {
  const subscribe = useCallback(
    (onChange: () => void) => {
      if (!path) return () => undefined;
      const e = entryFor(path);
      e.subscribers.add(onChange);
      if (!e.inFlight && (e.state.data === undefined || Date.now() - e.fetchedAt > FRESH_MS)) load(path);
      return () => {
        e.subscribers.delete(onChange);
      };
    },
    [path],
  );
  const snapshot = useCallback(() => (path ? entryFor(path).state : IDLE), [path]);
  const state = useSyncExternalStore(subscribe, snapshot) as QueryState<T>;
  const reload = useCallback(() => {
    if (path) load(path);
  }, [path]);
  return { ...state, reload };
}
