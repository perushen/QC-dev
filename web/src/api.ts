// The only place the interface talks to the server. Same-origin requests with the session cookie
// (HttpOnly: this code cannot read it) plus the CSRF token for anything that changes state.
// There are no API keys here and no calls to anything but our own /api.

export class ApiError extends Error {
  readonly status: number;
  readonly code?: string;
  readonly fields?: Record<string, string>;

  constructor(status: number, message: string, code?: string, fields?: Record<string, string>) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.fields = fields;
  }

  /** True when retrying the same request could succeed (network trouble or a server fault). */
  get retryable(): boolean {
    return this.status === 0 || this.status >= 500;
  }
}

const FALLBACK: Record<number, string> = {
  400: "That request could not be processed.",
  401: "Your session has ended. Sign in again to continue.",
  403: "You do not have permission to do that.",
  404: "That item could not be found. It may have been removed, or you may not have access to it.",
  409: "This changed while you were working. Reload to see the latest version.",
  422: "Some of the information sent was missing or invalid.",
  429: "Too many attempts. Wait a few minutes and try again.",
  500: "Something went wrong on the server. Try again.",
  503: "The service is temporarily unavailable. Try again shortly.",
};

// For these the wording never comes from the server: "not found" must read the same whether the
// record does not exist or belongs to someone else, and the server's own text is written for logs.
const PLAIN_ONLY = new Set([401, 403, 404]);

/** Server messages are terse ("password must be at least 12 characters"); show them as sentences. */
function sentence(text: unknown): string {
  if (typeof text !== "string" || !text.trim()) return "";
  const t = text.trim();
  const s = t.charAt(0).toUpperCase() + t.slice(1);
  return /[.!?]$/.test(s) ? s : `${s}.`;
}

let csrfToken = "";
let onUnauthorized: (() => void) | null = null;

export function setCsrf(token: string): void {
  csrfToken = token;
}

/** Called once by the session store: any 401 after sign-in means the session ended. */
export function setUnauthorizedHandler(fn: (() => void) | null): void {
  onUnauthorized = fn;
}

export interface RequestOptions {
  method?: "GET" | "POST" | "PUT" | "DELETE";
  body?: unknown;
  signal?: AbortSignal;
  /** Set for the calls that are expected to return 401 (sign-in, the first session probe). */
  quiet401?: boolean;
}

export async function api<T>(path: string, opts: RequestOptions = {}): Promise<T> {
  const method = opts.method ?? "GET";
  const headers: Record<string, string> = { Accept: "application/json" };
  if (opts.body !== undefined) headers["Content-Type"] = "application/json";
  if (method !== "GET") headers["X-CSRF-Token"] = csrfToken;

  let res: Response;
  try {
    res = await fetch(`/api${path}`, {
      method,
      headers,
      body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
      credentials: "same-origin",
      signal: opts.signal,
    });
  } catch (cause) {
    if (cause instanceof DOMException && cause.name === "AbortError") throw cause;
    throw new ApiError(0, "Can't reach the server. Check your connection and try again.");
  }

  let data: unknown = null;
  const text = await res.text();
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = null; // a proxy or gateway error page, not our API
    }
  }

  if (!res.ok) {
    const info = (data ?? {}) as { error?: string; code?: string; fields?: Record<string, string> };
    if (res.status === 401 && !opts.quiet401) onUnauthorized?.();
    const said = PLAIN_ONLY.has(res.status) ? "" : sentence(info.error);
    throw new ApiError(res.status, said || FALLBACK[res.status] || `Request failed (${res.status}).`, info.code, info.fields);
  }
  return data as T;
}

export const get = <T,>(path: string, signal?: AbortSignal) => api<T>(path, { signal });
export const post = <T,>(path: string, body?: unknown) => api<T>(path, { method: "POST", body: body ?? {} });
export const put = <T,>(path: string, body: unknown) => api<T>(path, { method: "PUT", body });
export const del = <T,>(path: string) => api<T>(path, { method: "DELETE" });

export function messageOf(error: unknown): string {
  if (error instanceof ApiError) return error.message;
  if (error instanceof Error) return error.message;
  return "Something unexpected happened.";
}
