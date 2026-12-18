// The read cache every screen shares.
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { clearCache, invalidate, prime, useQuery } from "../src/lib/query";
import { mockApi, networkDown } from "./helpers";

afterEach(() => {
  clearCache();
});

describe("useQuery", () => {
  it("loads, then holds the data", async () => {
    const server = mockApi({ "GET /q/one": { body: { n: 1 } } });
    const { result } = renderHook(() => useQuery<{ n: number }>("/q/one"));
    expect(result.current.loading).toBe(true);
    expect(result.current.data).toBeUndefined();
    await waitFor(() => expect(result.current.data).toEqual({ n: 1 }));
    expect(result.current.loading).toBe(false);
    expect(result.current.error).toBeUndefined();
    expect(server.calls).toHaveLength(1);
  });

  it("makes one request however many components ask for the same thing", async () => {
    const server = mockApi({ "GET /q/shared": { body: { n: 1 } } });
    const a = renderHook(() => useQuery("/q/shared"));
    const b = renderHook(() => useQuery("/q/shared"));
    await waitFor(() => expect(b.result.current.data).toEqual({ n: 1 }));
    expect(a.result.current.data).toEqual({ n: 1 });
    expect(server.calls).toHaveLength(1);
  });

  it("asks for nothing when there is nothing to ask for", () => {
    const server = mockApi({});
    const { result } = renderHook(() => useQuery(null));
    expect(result.current).toMatchObject({ data: undefined, loading: false, refreshing: false });
    expect(server.calls).toHaveLength(0);
  });

  it("reports a failed first load", async () => {
    mockApi({ "GET /q/broken": { status: 500 } });
    const { result } = renderHook(() => useQuery("/q/broken"));
    await waitFor(() => expect(result.current.error?.status).toBe(500));
    expect(result.current.data).toBeUndefined();
    expect(result.current.loading).toBe(false);
  });

  it("keeps the last good copy on screen through a network blip", async () => {
    let down = false;
    mockApi({ "GET /q/flaky": () => (down ? networkDown() : { body: { n: 1 } }) });
    const { result } = renderHook(() => useQuery<{ n: number }>("/q/flaky"));
    await waitFor(() => expect(result.current.data).toEqual({ n: 1 }));
    down = true;
    act(() => result.current.reload());
    expect(result.current.refreshing).toBe(true);
    await waitFor(() => expect(result.current.error?.status).toBe(0));
    expect(result.current.data).toEqual({ n: 1 });
    expect(result.current.refreshing).toBe(false);
  });

  it.each([404, 403])("stops showing a record once the server answers %i for it", async (status) => {
    let gone = false;
    mockApi({ "GET /q/record": () => (gone ? { status } : { body: { secret: "details" } }) });
    const { result } = renderHook(() => useQuery("/q/record"));
    await waitFor(() => expect(result.current.data).toEqual({ secret: "details" }));
    gone = true;
    act(() => result.current.reload());
    await waitFor(() => expect(result.current.error?.status).toBe(status));
    expect(result.current.data).toBeUndefined();
  });
});

describe("after a change", () => {
  it("refetches what is on screen and forgets what is not", async () => {
    let version = 1;
    const server = mockApi({
      "GET /drafts": () => ({ body: { version } }),
      "GET /drafts/d1": () => ({ body: { version } }),
      "GET /analytics": () => ({ body: { version } }),
    });
    const list = renderHook(() => useQuery<{ version: number }>("/drafts"));
    const detail = renderHook(() => useQuery<{ version: number }>("/drafts/d1"));
    const other = renderHook(() => useQuery<{ version: number }>("/analytics"));
    await waitFor(() => expect(other.result.current.data).toEqual({ version: 1 }));
    await waitFor(() => expect(detail.result.current.data).toEqual({ version: 1 }));
    detail.unmount(); // nobody is showing the detail any more

    version = 2;
    act(() => invalidate("/drafts"));
    await waitFor(() => expect(list.result.current.data).toEqual({ version: 2 }));
    expect(other.result.current.data).toEqual({ version: 1 }); // a different prefix: untouched
    expect(server.of("GET", "/drafts/d1")).toHaveLength(1); // dropped, not refetched...

    const again = renderHook(() => useQuery<{ version: number }>("/drafts/d1"));
    expect(again.result.current.data).toBeUndefined(); // ...so the stale copy can never be shown
    await waitFor(() => expect(again.result.current.data).toEqual({ version: 2 }));
  });

  it("can take a value the server just returned, without another request", async () => {
    const server = mockApi({ "GET /drafts/d2": { body: { version: 1 } } });
    const { result } = renderHook(() => useQuery<{ version: number }>("/drafts/d2"));
    await waitFor(() => expect(result.current.data).toEqual({ version: 1 }));
    act(() => prime("/drafts/d2", { version: 2 }));
    expect(result.current.data).toEqual({ version: 2 });
    expect(server.calls).toHaveLength(1);
  });

  it("ignores a slow reply that was overtaken by a newer value", async () => {
    const slow: { finish?: () => void } = {};
    mockApi({
      "GET /drafts/d3": async () => {
        await new Promise<void>((resolve) => { slow.finish = resolve; });
        return { body: { version: 1 } };
      },
    });
    const { result } = renderHook(() => useQuery<{ version: number }>("/drafts/d3"));
    await waitFor(() => expect(slow.finish).toBeDefined());
    act(() => prime("/drafts/d3", { version: 2 })); // e.g. the reply to a save
    await act(async () => {
      slow.finish?.();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(result.current.data).toEqual({ version: 2 });
  });
});

describe("signing out", () => {
  it("leaves nothing of one person's data behind", async () => {
    const server = mockApi({ "GET /dashboard": { body: { user: "first person" } } });
    const first = renderHook(() => useQuery("/dashboard"));
    await waitFor(() => expect(first.result.current.data).toEqual({ user: "first person" }));

    act(() => clearCache());
    expect(first.result.current.data).toBeUndefined(); // gone from the screen that was showing it
    first.unmount();

    const second = renderHook(() => useQuery("/dashboard"));
    expect(second.result.current.data).toBeUndefined(); // and never handed to the next screen
    await waitFor(() => expect(server.calls).toHaveLength(2));
  });
});
