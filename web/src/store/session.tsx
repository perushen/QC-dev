// Who is signed in, and for how long. The session itself lives in an HttpOnly cookie this code
// cannot read; here we only track what the server tells us about it.
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ApiError, api, post, put, setCsrf, setUnauthorizedHandler } from "../api";
import { clearCache, invalidateAll } from "../lib/query";
import type { Me, Prefs, SessionInfo } from "../types";

export type SessionStatus = "loading" | "anonymous" | "authenticated" | "expired" | "unreachable";

interface SessionValue {
  status: SessionStatus;
  me: Me | null;
  /** Browser-clock time (ms) at which the session ends. */
  expiresAt: number | null;
  /** True once the session is inside its final warning window. */
  warning: boolean;
  login: (username: string, password: string) => Promise<void>;
  logout: () => Promise<void>;
  extend: () => Promise<void>;
  retry: () => void;
  savePrefs: (changes: Partial<Prefs>) => Promise<void>;
}

const Ctx = createContext<SessionValue | null>(null);
const THEME_KEY = "rc-theme";

/** Applied before the first paint from the last choice on this device, then again from the
 * server-stored preference once the user is known. */
export function applyTheme(theme: Prefs["theme"] | null, density?: Prefs["density"]): void {
  const root = document.documentElement;
  if (theme && theme !== "system") root.dataset.theme = theme;
  else delete root.dataset.theme;
  if (density) root.dataset.density = density;
}

export function rememberedTheme(): Prefs["theme"] | null {
  try {
    const v = localStorage.getItem(THEME_KEY);
    return v === "light" || v === "dark" || v === "system" ? v : null;
  } catch {
    return null; // storage can be blocked; the page must still work
  }
}

function rememberTheme(theme: Prefs["theme"]): void {
  try {
    localStorage.setItem(THEME_KEY, theme);
  } catch {
    /* a convenience only */
  }
}

export function SessionProvider({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<SessionStatus>("loading");
  const [me, setMe] = useState<Me | null>(null);
  const [expiresAt, setExpiresAt] = useState<number | null>(null);
  const [warnSeconds, setWarnSeconds] = useState(120);
  const [warning, setWarning] = useState(false);
  const lastUser = useRef<string | null>(null);

  const applySession = useCallback((s: SessionInfo) => {
    // The server's clock and the browser's can differ: keep only the remaining duration.
    setExpiresAt(Date.now() + (s.expires_at - s.server_time) * 1000);
    setWarnSeconds(s.warn_seconds);
    setWarning(false);
  }, []);

  const applyMe = useCallback((next: Me) => {
    setCsrf(next.csrf);
    setMe(next);
    applySession(next.session);
    lastUser.current = next.username;
    applyTheme(next.prefs.theme, next.prefs.density);
    rememberTheme(next.prefs.theme);
    setStatus("authenticated");
  }, [applySession]);

  const boot = useCallback(() => {
    setStatus("loading");
    // Ask first, so a visitor who is not signed in gets a plain answer and not a failed request.
    api<{ authenticated: boolean }>("/session")
      .then((s) => (s.authenticated ? api<Me>("/me", { quiet401: true }).then(applyMe) : setStatus("anonymous")))
      .catch((err: unknown) => {
        setStatus(err instanceof ApiError && err.status === 401 ? "anonymous" : "unreachable");
      });
  }, [applyMe]);

  useEffect(() => {
    boot();
  }, [boot]);

  // Any 401 after sign-in means the session ended on the server (expiry, sign-out elsewhere).
  useEffect(() => {
    setUnauthorizedHandler(() => setStatus((s) => (s === "authenticated" ? "expired" : s)));
    return () => setUnauthorizedHandler(null);
  }, []);

  // Warn shortly before the session ends, then lock the screen when it does.
  useEffect(() => {
    if (status !== "authenticated" || expiresAt === null) return;
    const now = Date.now();
    const timers = [
      window.setTimeout(() => setWarning(true), Math.max(0, expiresAt - warnSeconds * 1000 - now)),
      window.setTimeout(() => setStatus((s) => (s === "authenticated" ? "expired" : s)), Math.max(0, expiresAt - now)),
    ];
    return () => timers.forEach((t) => window.clearTimeout(t));
  }, [status, expiresAt, warnSeconds]);

  const login = useCallback(async (username: string, password: string) => {
    const previous = lastUser.current;
    await api("/login", { method: "POST", body: { username, password }, quiet401: true });
    const next = await api<Me>("/me", { quiet401: true });
    if (previous && previous !== next.username) {
      // A different person signed in on a screen that still holds the previous person's work:
      // start from a clean page so nothing of theirs (cached data, unsaved text) is shown.
      window.location.assign("/");
      return;
    }
    applyMe(next);
    if (previous) invalidateAll();
  }, [applyMe]);

  const logout = useCallback(async () => {
    try {
      await post("/logout");
    } catch {
      /* the session may already be gone; leaving is still the right outcome */
    }
    setCsrf("");
    clearCache();
    window.location.assign("/login"); // a full reload drops every in-memory trace of the session
  }, []);

  const extend = useCallback(async () => {
    applySession(await post<SessionInfo>("/session/refresh"));
  }, [applySession]);

  const savePrefs = useCallback(async (changes: Partial<Prefs>) => {
    const out = await put<{ prefs: Prefs }>("/settings", { prefs: changes });
    setMe((m) => (m ? { ...m, prefs: out.prefs } : m));
    applyTheme(out.prefs.theme, out.prefs.density);
    rememberTheme(out.prefs.theme);
  }, []);

  const value = useMemo<SessionValue>(
    () => ({ status, me, expiresAt, warning, login, logout, extend, retry: boot, savePrefs }),
    [status, me, expiresAt, warning, login, logout, extend, boot, savePrefs],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useSession(): SessionValue {
  const v = useContext(Ctx);
  if (!v) throw new Error("useSession must be used inside SessionProvider");
  return v;
}

/** The signed-in user. Only call from screens rendered behind the sign-in gate. */
export function useMe(): Me {
  const { me } = useSession();
  if (!me) throw new Error("no signed-in user");
  return me;
}
