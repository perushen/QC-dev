// The one place the interface talks to the server.
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, api, del, get, messageOf, post, put, setCsrf, setUnauthorizedHandler } from "../src/api";
import { mockApi, networkDown } from "./helpers";

afterEach(() => {
  setCsrf("");
  setUnauthorizedHandler(null);
});

async function failure(promise: Promise<unknown>): Promise<ApiError> {
  try {
    await promise;
  } catch (err) {
    expect(err).toBeInstanceOf(ApiError);
    return err as ApiError;
  }
  throw new Error("expected the request to fail");
}

describe("requests", () => {
  it("only ever calls this application's own /api, with the session cookie", async () => {
    const server = mockApi({ "GET /dashboard": { body: { ok: true } } });
    await expect(get("/dashboard")).resolves.toEqual({ ok: true });
    expect(server.fn).toHaveBeenCalledTimes(1);
    expect(server.fn.mock.calls[0]![0]).toBe("/api/dashboard");
    expect(server.calls[0]!.credentials).toBe("same-origin");
  });

  it("sends the CSRF token on every change and never on a read", async () => {
    const server = mockApi({
      "GET /drafts": { body: [] },
      "POST /drafts/d1/approve": { body: {} },
      "PUT /drafts/d1": { body: {} },
      "DELETE /assistant/history": { status: 204 },
    });
    setCsrf("token-123");
    await get("/drafts");
    await post("/drafts/d1/approve", { version: 1 });
    await put("/drafts/d1", { subject: "s" });
    await del("/assistant/history");
    const [read, ...writes] = server.calls;
    expect(read!.headers).not.toHaveProperty("X-CSRF-Token");
    for (const call of writes) expect(call.headers["X-CSRF-Token"], call.method).toBe("token-123");
  });

  it("sends JSON bodies, and an empty object when a POST has nothing to say", async () => {
    const server = mockApi({ "POST /a": { body: {} }, "POST /b": { body: {} } });
    await post("/a", { version: 3, note: "why" });
    await post("/b");
    expect(server.calls[0]!.body).toEqual({ version: 3, note: "why" });
    expect(server.calls[0]!.headers["Content-Type"]).toBe("application/json");
    expect(server.calls[1]!.body).toEqual({});
  });

  it("carries no credentials of its own: no Authorization header, no key", async () => {
    const server = mockApi({ "POST /assistant/messages": { body: {} } });
    setCsrf("token-123");
    await post("/assistant/messages", { message: "hello" });
    expect(Object.keys(server.calls[0]!.headers).sort()).toEqual(["Accept", "Content-Type", "X-CSRF-Token"]);
  });

  it("returns null for an empty reply", async () => {
    mockApi({ "DELETE /assistant/history": { status: 204 } });
    await expect(del("/assistant/history")).resolves.toBeNull();
  });
});

describe("failures", () => {
  it("uses the server's own explanation when there is one", async () => {
    mockApi({
      "PUT /drafts/d1": { status: 409, body: { error: "This draft has a newer version (3).", code: "version_conflict" } },
    });
    const err = await failure(put("/drafts/d1", {}));
    expect(err.status).toBe(409);
    expect(err.message).toBe("This draft has a newer version (3).");
    expect(err.code).toBe("version_conflict");
    expect(err.retryable).toBe(false);
  });

  it("passes field-level problems through", async () => {
    mockApi({ "PUT /settings": { status: 422, body: { error: "Check the highlighted fields.", fields: { theme: "Unknown theme." } } } });
    const err = await failure(put("/settings", {}));
    expect(err.fields).toEqual({ theme: "Unknown theme." });
  });

  it.each([
    [403, "You do not have permission to do that."],
    [404, "That item could not be found. It may have been removed, or you may not have access to it."],
    [429, "Too many attempts. Wait a few minutes and try again."],
    [500, "Something went wrong on the server. Try again."],
    [503, "The service is temporarily unavailable. Try again shortly."],
    [418, "Request failed (418)."],
  ])("explains a bare %i in plain words", async (status, message) => {
    mockApi({ "GET /x": { status } });
    expect((await failure(get("/x"))).message).toBe(message);
  });

  it("never repeats the server's wording for a record that is missing or off limits", async () => {
    // "Not found" has to read the same whether the record does not exist or belongs to someone else.
    mockApi({
      "GET /drafts/nope": { status: 404, body: { error: "draft not found" } },
      "GET /accounts/theirs": { status: 404, body: { error: "account not found" } },
      "GET /admin/users": { status: 403, body: { error: "administrator role required" } },
    });
    const missing = await failure(get("/drafts/nope"));
    const theirs = await failure(get("/accounts/theirs"));
    expect(missing.message).toBe("That item could not be found. It may have been removed, or you may not have access to it.");
    expect(theirs.message).toBe(missing.message);
    expect((await failure(get("/admin/users"))).message).toBe("You do not have permission to do that.");
  });

  it("turns a terse server message into a sentence", async () => {
    mockApi({ "POST /account/password": { status: 400, body: { error: "the new password must be different from the current one" } } });
    expect((await failure(post("/account/password", {}))).message).toBe("The new password must be different from the current one.");
  });

  it("copes with an error page that is not JSON", async () => {
    mockApi({ "GET /x": { status: 502, text: "<html><body>Bad gateway</body></html>" } });
    const err = await failure(get("/x"));
    expect(err.status).toBe(502);
    expect(err.message).toBe("Request failed (502).");
    expect(err.retryable).toBe(true);
  });

  it("reports a lost connection as something worth retrying", async () => {
    mockApi({ "GET /x": networkDown() });
    const err = await failure(get("/x"));
    expect(err.status).toBe(0);
    expect(err.message).toBe("Can't reach the server. Check your connection and try again.");
    expect(err.retryable).toBe(true);
  });

  it("lets a cancelled request stay cancelled", async () => {
    vi.stubGlobal("fetch", vi.fn(() => Promise.reject(new DOMException("Aborted", "AbortError"))));
    await expect(get("/x")).rejects.toMatchObject({ name: "AbortError" });
  });

  it("puts any error into words", () => {
    expect(messageOf(new ApiError(404, "Gone."))).toBe("Gone.");
    expect(messageOf(new Error("Plain."))).toBe("Plain.");
    expect(messageOf("???")).toBe("Something unexpected happened.");
  });
});

describe("an ended session", () => {
  it("is reported once per rejected request, so the app can ask for a new sign-in", async () => {
    mockApi({ "GET /dashboard": { status: 401, body: { error: "Sign in to continue." } } });
    const ended = vi.fn();
    setUnauthorizedHandler(ended);
    const err = await failure(get("/dashboard"));
    expect(err.status).toBe(401);
    expect(ended).toHaveBeenCalledTimes(1);
  });

  it("is not reported for the calls where 'not signed in' is an ordinary answer", async () => {
    mockApi({ "POST /login": { status: 401 }, "GET /me": { status: 401 } });
    const ended = vi.fn();
    setUnauthorizedHandler(ended);
    await failure(api("/login", { method: "POST", body: { username: "a", password: "b" }, quiet401: true }));
    await failure(api("/me", { quiet401: true }));
    expect(ended).not.toHaveBeenCalled();
  });

  it("only treats 401 that way: a refusal is not an expiry", async () => {
    mockApi({ "GET /admin/users": { status: 403 } });
    const ended = vi.fn();
    setUnauthorizedHandler(ended);
    await failure(get("/admin/users"));
    expect(ended).not.toHaveBeenCalled();
  });
});
