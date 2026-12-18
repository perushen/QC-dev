/** Where to go after signing in: only ever a path inside this app. Anything else (another site, a
 * protocol-relative address, the sign-in page itself, something that is not text) becomes Home. */
export function returnPath(state: unknown): string {
  const from = (state as { from?: unknown } | null)?.from;
  const ok = typeof from === "string" && from.startsWith("/") && !from.startsWith("//") && !from.includes("\\")
    && !from.startsWith("/login");
  return ok ? from : "/";
}
