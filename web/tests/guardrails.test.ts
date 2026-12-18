// Things the interface must never do, checked against the source and against the bundle that ships:
// hold a secret, call anything but its own server, or run text from data as code.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const WEB = process.cwd();
const SRC = join(WEB, "src");
const DIST = join(WEB, "..", "app", "web", "dist");

function filesUnder(dir: string, ext: RegExp): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? filesUnder(join(dir, e.name), ext) : ext.test(e.name) ? [join(dir, e.name)] : []);
}

const sources = filesUnder(SRC, /\.(tsx?|css)$/).map((file) => ({ file: file.slice(WEB.length + 1), text: readFileSync(file, "utf8") }));
const shipped = existsSync(DIST)
  ? filesUnder(DIST, /\.(js|css|html)$/).map((file) => ({ file: file.slice(DIST.length + 1), text: readFileSync(file, "utf8") }))
  : [];

const offenders = (files: { file: string; text: string }[], pattern: RegExp) =>
  files.filter((f) => pattern.test(f.text)).map((f) => f.file);

// What a credential looks like, wherever it might be pasted.
const SECRET = /sk-ant-|ANTHROPIC_API_KEY|x-api-key|api[_-]?key\s*[:=]|Bearer\s+[A-Za-z0-9._-]{16,}|-----BEGIN [A-Z ]*PRIVATE KEY/i;

describe("the source", () => {
  it("has been found", () => {
    expect(sources.length).toBeGreaterThan(25);
  });

  it("holds no API key and no way to send one", () => {
    expect(offenders(sources, SECRET)).toEqual([]);
    expect(offenders(sources, /import\.meta\.env\.(?!DEV|PROD|MODE|BASE_URL|SSR)/)).toEqual([]);
  });

  it("talks to the server through one module only", () => {
    const callers = sources.filter((f) => /\bfetch\(|XMLHttpRequest|WebSocket|EventSource|sendBeacon/.test(f.text)).map((f) => f.file);
    expect(callers).toEqual(["src/api.ts"]);
  });

  it("names no other host", () => {
    // The only absolute addresses allowed are XML namespaces inside inline icons.
    const urls = sources.flatMap((f) => [...f.text.matchAll(/(?:https?:)?\/\/[a-z0-9.-]+\.[a-z]{2,}[^\s"'`)]*/gi)].map((m) => `${f.file}: ${m[0]}`));
    expect(urls.filter((u) => !/www\.w3\.org\/(2000\/svg|1999\/xlink)/.test(u))).toEqual([]);
  });

  it("never turns text from data into markup or code", () => {
    expect(offenders(sources, /dangerouslySetInnerHTML|\.innerHTML\s*=|\.outerHTML\s*=|insertAdjacentHTML|document\.write|\beval\(|new Function\(/)).toEqual([]);
  });

  it("keeps nothing about the session in browser storage", () => {
    // The theme choice is the one thing remembered on the device.
    const storage = sources.filter((f) => /localStorage|sessionStorage|indexedDB|document\.cookie/.test(f.text)).map((f) => f.file);
    expect(storage).toEqual(["src/store/session.tsx"]);
    const session = sources.find((f) => f.file === "src/store/session.tsx")!.text;
    expect([...session.matchAll(/localStorage\.(?:set|get)Item\(([A-Z_a-z"-]+)/g)].map((m) => m[1])).toEqual(["THEME_KEY", "THEME_KEY"]);
    expect(session).not.toMatch(/document\.cookie/);
  });

  it("has no send-email or external-write action anywhere", () => {
    expect(offenders(sources, /mailto:|smtp|sendmail/i)).toEqual([]);
  });
});

describe.skipIf(shipped.length === 0)("the bundle that ships", () => {
  it("holds no API key", () => {
    expect(offenders(shipped, SECRET)).toEqual([]);
  });

  it("loads scripts and styles from its own origin only", () => {
    const html = shipped.find((f) => f.file === "index.html")!.text;
    const refs = [...html.matchAll(/(?:src|href)="([^"]+)"/g)].map((m) => m[1]!);
    expect(refs.length).toBeGreaterThan(1);
    expect(refs.filter((r) => !r.startsWith("/"))).toEqual([]);
    expect(refs.filter((r) => r.startsWith("//"))).toEqual([]);
    expect(html).not.toMatch(/<script(?![^>]*\bsrc=)[^>]*>/); // no inline script: the policy forbids them
  });

  it("was built without source maps or a development server address", () => {
    expect(readdirSync(join(DIST, "assets")).filter((f) => f.endsWith(".map"))).toEqual([]);
    expect(offenders(shipped, /127\.0\.0\.1|localhost:\d+/)).toEqual([]);
  });
});
