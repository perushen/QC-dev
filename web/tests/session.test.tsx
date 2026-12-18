// Who is signed in, for how long, and what the screen does when that ends.
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, get, post } from "../src/api";
import { SessionProvider, applyTheme, rememberedTheme, useSession } from "../src/store/session";
import { me, mockApi, networkDown } from "./helpers";

const outcome: { loginError?: unknown } = {};

function Probe() {
  const s = useSession();
  return (
    <div>
      <p data-testid="status">{s.status}</p>
      <p data-testid="who">{s.me?.name ?? "nobody"}</p>
      <p data-testid="theme">{s.me?.prefs.theme ?? ""}</p>
      <p data-testid="warning">{String(s.warning)}</p>
      <p data-testid="left">{s.expiresAt === null ? "" : Math.round((s.expiresAt - Date.now()) / 1000)}</p>
      <button onClick={() => void s.extend().catch(() => undefined)}>extend</button>
      <button onClick={s.retry}>retry</button>
      <button
        onClick={() => {
          outcome.loginError = undefined;
          s.login("demo.user@examplefirm.test", "correct horse battery").catch((e: unknown) => {
            outcome.loginError = e;
          });
        }}
      >
        login
      </button>
      <button onClick={() => void s.savePrefs({ theme: "dark" })}>dark</button>
    </div>
  );
}

const text = (id: string) => screen.getByTestId(id).textContent;
const press = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
const status = (expected: string) => waitFor(() => expect(text("status")).toBe(expected));
const signedInRoutes = (who = me()) => ({ "GET /session": { body: { authenticated: true } }, "GET /me": { body: who } });

function start(routes: Parameters<typeof mockApi>[0]) {
  const server = mockApi(routes);
  render(<SessionProvider><Probe /></SessionProvider>);
  return server;
}

afterEach(() => {
  outcome.loginError = undefined;
});

describe("arriving", () => {
  it("asks whether the visitor is signed in, and takes 'no' as an ordinary answer", async () => {
    const server = start({ "GET /session": { body: { authenticated: false } } });
    expect(text("status")).toBe("loading");
    await status("anonymous");
    expect(server.calls.map((c) => c.path)).toEqual(["/session"]); // no failed request for the profile
    expect(text("who")).toBe("nobody");
  });

  it("loads a signed-in user and starts using their CSRF token", async () => {
    const server = start({ ...signedInRoutes(), "POST /drafts/d1/approve": { body: {} } });
    await status("authenticated");
    expect(text("who")).toBe("Demo User");
    await post("/drafts/d1/approve", {});
    expect(server.of("POST", "/drafts/d1/approve")[0]!.headers["X-CSRF-Token"]).toBe("csrf-token-1");
  });

  it("tells an unreachable server apart from not being signed in, and can try again", async () => {
    let down = true;
    start({ "GET /session": () => (down ? networkDown() : { body: { authenticated: false } }) });
    await status("unreachable");
    down = false;
    press("retry");
    await status("anonymous");
  });

  it("treats a session that ended between the two requests as not signed in", async () => {
    start({ "GET /session": { body: { authenticated: true } }, "GET /me": { status: 401 } });
    await status("anonymous");
  });
});

describe("the user's theme", () => {
  it("is applied from their stored preference and remembered on this device", async () => {
    start(signedInRoutes(me({ prefs: { ...me().prefs, theme: "dark", density: "compact" } })));
    await status("authenticated");
    expect(document.documentElement.dataset.theme).toBe("dark");
    expect(document.documentElement.dataset.density).toBe("compact");
    expect(rememberedTheme()).toBe("dark");
  });

  it("follows the device when the preference is 'system'", async () => {
    document.documentElement.dataset.theme = "dark"; // left over from an earlier choice
    start(signedInRoutes());
    await status("authenticated");
    expect(document.documentElement.dataset.theme).toBeUndefined();
    expect(rememberedTheme()).toBe("system");
  });

  it("changes as soon as a new preference is saved", async () => {
    const server = start({
      ...signedInRoutes(), "PUT /settings": { body: { prefs: { ...me().prefs, theme: "dark" } } },
    });
    await status("authenticated");
    press("dark");
    await waitFor(() => expect(text("theme")).toBe("dark"));
    expect(server.of("PUT", "/settings")[0]!.body).toEqual({ prefs: { theme: "dark" } });
    expect(document.documentElement.dataset.theme).toBe("dark");
    expect(rememberedTheme()).toBe("dark");
  });

  it("ignores anything unexpected left in storage, and works without storage at all", () => {
    localStorage.setItem("rc-theme", "<script>");
    expect(rememberedTheme()).toBeNull();
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new DOMException("blocked", "SecurityError");
    });
    expect(rememberedTheme()).toBeNull();
    applyTheme("light", "comfortable");
    expect(document.documentElement.dataset.theme).toBe("light");
  });

  it("keeps nothing else on the device: no token, no name, no data", async () => {
    start(signedInRoutes());
    await status("authenticated");
    expect(Object.keys(localStorage)).toEqual(["rc-theme"]);
    expect(Object.keys(sessionStorage)).toEqual([]);
    expect(document.cookie).toBe(""); // the session cookie is HttpOnly: set and read by the server only
  });
});

describe("a session ending", () => {
  it("is noticed from any rejected request, and keeps the screen and the user in place", async () => {
    start({ ...signedInRoutes(), "GET /dashboard": { status: 401 } });
    await status("authenticated");
    await act(async () => {
      await get("/dashboard").catch(() => undefined);
    });
    expect(text("status")).toBe("expired"); // not "anonymous": the page stays, a sign-in is asked for on top
    expect(text("who")).toBe("Demo User");
  });

  it("is never declared for someone who was not signed in", async () => {
    start({ "GET /session": { body: { authenticated: false } }, "GET /dashboard": { status: 401 } });
    await status("anonymous");
    await act(async () => {
      await get("/dashboard").catch(() => undefined);
    });
    expect(text("status")).toBe("anonymous");
  });

  it("measures the time left as a duration, so a wrong clock on either side does not matter", async () => {
    // The server believes it is 2001; the browser does not. Ten minutes are still ten minutes.
    start(signedInRoutes(me({ session: { expires_at: 1_000_000_600, server_time: 1_000_000_000, warn_seconds: 120 } })));
    await status("authenticated");
    expect(Number(text("left"))).toBeGreaterThanOrEqual(599);
    expect(Number(text("left"))).toBeLessThanOrEqual(600);
  });

  it("warns two minutes before the end, then locks at the end", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    start(signedInRoutes()); // 600 seconds left, warning at 120
    await status("authenticated");
    act(() => void vi.advanceTimersByTime(470_000));
    expect(text("warning")).toBe("false");
    act(() => void vi.advanceTimersByTime(15_000)); // 485 s in: inside the last two minutes
    expect(text("warning")).toBe("true");
    expect(text("status")).toBe("authenticated");
    act(() => void vi.advanceTimersByTime(120_000)); // past the end
    expect(text("status")).toBe("expired");
  });

  it("can be put off by asking the server for more time", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const server = start({
      ...signedInRoutes(),
      "POST /session/refresh": { body: { expires_at: 2_000_600, server_time: 2_000_000, warn_seconds: 120 } },
    });
    await status("authenticated");
    act(() => void vi.advanceTimersByTime(500_000));
    expect(text("warning")).toBe("true");
    press("extend");
    await waitFor(() => expect(text("warning")).toBe("false"));
    expect(server.of("POST", "/session/refresh")).toHaveLength(1);
    act(() => void vi.advanceTimersByTime(300_000)); // 800 s after sign-in: the first deadline has long passed
    expect(text("status")).toBe("authenticated");
    act(() => void vi.advanceTimersByTime(400_000));
    expect(text("status")).toBe("expired");
  });
});

describe("signing in", () => {
  it("sends the credentials once, to this server, then loads the user", async () => {
    let signedIn = false;
    const server = start({
      "GET /session": { body: { authenticated: false } },
      "POST /login": () => {
        signedIn = true;
        return { body: { ok: true } };
      },
      "GET /me": () => (signedIn ? { body: me() } : { status: 401 }),
    });
    await status("anonymous");
    press("login");
    await status("authenticated");
    expect(server.of("POST", "/login").map((c) => c.body)).toEqual([
      { username: "demo.user@examplefirm.test", password: "correct horse battery" },
    ]);
    expect(text("who")).toBe("Demo User");
    expect(JSON.stringify([...Object.entries(localStorage)])).not.toContain("correct horse"); // never stored
  });

  it("reports a wrong password to the caller and stays signed out", async () => {
    start({ "GET /session": { body: { authenticated: false } }, "POST /login": { status: 401, body: { error: "invalid credentials" } } });
    await status("anonymous");
    press("login");
    await waitFor(() => expect(outcome.loginError).toBeInstanceOf(ApiError));
    expect((outcome.loginError as ApiError).status).toBe(401);
    expect(text("status")).toBe("anonymous");
  });

  it("brings the same person back to the same screen after their session ended", async () => {
    let alive = true;
    start({
      "GET /session": { body: { authenticated: true } },
      "GET /me": () => (alive ? { body: me() } : { status: 401 }),
      "GET /dashboard": () => (alive ? { body: {} } : { status: 401 }),
      "POST /login": () => {
        alive = true;
        return { body: { ok: true } };
      },
    });
    await status("authenticated");
    alive = false;
    await act(async () => {
      await get("/dashboard").catch(() => undefined);
    });
    expect(text("status")).toBe("expired");
    press("login");
    await status("authenticated");
    expect(text("who")).toBe("Demo User");
  });
});
