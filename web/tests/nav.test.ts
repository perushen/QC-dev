import { describe, expect, it } from "vitest";
import { returnPath } from "../src/lib/nav";
import { routeContext } from "../src/store/assistant";

describe("where to go after signing in", () => {
  it("returns to the page the person was sent away from", () => {
    expect(returnPath({ from: "/drafts/d1" })).toBe("/drafts/d1");
    expect(returnPath({ from: "/accounts/acc_001?tab=timeline" })).toBe("/accounts/acc_001?tab=timeline");
  });

  it.each([
    ["another site", "https://evil.example/login"],
    ["a protocol-relative address", "//evil.example"],
    ["a backslash trick", "/\\evil.example"],
    ["a script address", "javascript:alert(1)"],
    ["a relative path", "drafts"],
    ["the sign-in page itself", "/login"],
    ["the sign-in page with a query", "/login?next=/"],
    ["something that is not text", { pathname: "/drafts" }],
    ["nothing", undefined],
  ])("goes Home instead of following %s", (_name, from) => {
    expect(returnPath({ from })).toBe("/");
  });

  it("goes Home when there is no remembered page at all", () => {
    expect(returnPath(null)).toBe("/");
    expect(returnPath(undefined)).toBe("/");
    expect(returnPath("/drafts")).toBe("/");
  });
});

describe("what the assistant is told about the current page", () => {
  it("names the account or draft being looked at", () => {
    expect(routeContext("/accounts/acc_001")).toEqual({ route: "/accounts/acc_001", account_id: "acc_001" });
    expect(routeContext("/briefs/acc_002")).toEqual({ route: "/briefs/acc_002", account_id: "acc_002" });
    expect(routeContext("/drafts/abc123")).toEqual({ route: "/drafts/abc123", draft_id: "abc123" });
  });

  it("names nothing on pages that are not about one record", () => {
    expect(routeContext("/")).toEqual({ route: "/" });
    expect(routeContext("/accounts")).toEqual({ route: "/accounts" });
    expect(routeContext("/drafts")).toEqual({ route: "/drafts" });
    expect(routeContext("/settings")).toEqual({ route: "/settings" });
  });

  it("decodes an identifier taken from the address", () => {
    expect(routeContext("/accounts/acc%20001").account_id).toBe("acc 001");
  });

  it("survives a mistyped address", () => {
    expect(routeContext("/accounts/100%").account_id).toBe("100%");
    expect(routeContext("/drafts/%E0%A4%A").draft_id).toBe("%E0%A4%A");
  });
});
