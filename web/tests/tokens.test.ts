// The stylesheet's own rules, checked: both dark blocks say the same thing, every custom property
// that is used is defined, and text is readable on the surfaces it sits on in both themes.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const SRC = join(process.cwd(), "src");
const read = (...parts: string[]) => readFileSync(join(SRC, ...parts), "utf8");
const tokens = read("styles", "tokens.css");

function filesUnder(dir: string, ext: RegExp): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? filesUnder(join(dir, e.name), ext) : ext.test(e.name) ? [join(dir, e.name)] : []);
}

function declarations(body: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of body.matchAll(/(--[a-z0-9-]+|color-scheme)\s*:\s*([^;]+);/g)) out[m[1]!] = m[2]!.trim();
  return out;
}

function block(pattern: RegExp): Record<string, string> {
  const m = pattern.exec(tokens);
  if (!m) throw new Error(`tokens.css: block not found for ${pattern}`);
  return declarations(m[1]!);
}

const light = block(/(?:^|\n):root\s*\{([^}]*)\}/);
const darkBySetting = block(/@media \(prefers-color-scheme: dark\)\s*\{\s*:root:where\(:not\(\[data-theme="light"\]\)\)\s*\{([^}]*)\}/);
const darkByChoice = block(/:root\[data-theme="dark"\]\s*\{([^}]*)\}/);

describe("themes", () => {
  it("defines dark the same way whether the device or the user asked for it", () => {
    expect(Object.keys(darkByChoice).length).toBeGreaterThan(30);
    expect(darkBySetting).toEqual(darkByChoice);
  });

  it("only overrides tokens that the light theme defines", () => {
    for (const name of Object.keys(darkByChoice)) expect(light, name).toHaveProperty(name);
  });

  it("gives the light and dark themes their own value for every colour that carries text", () => {
    for (const name of ["--bg", "--surface", "--text", "--text-2", "--text-3", "--accent-text", "--border"]) {
      expect(darkByChoice[name], name).toBeDefined();
      expect(darkByChoice[name], name).not.toBe(light[name]);
    }
  });
});

describe("custom properties", () => {
  it("are all defined somewhere before they are used", () => {
    const css = filesUnder(join(SRC, "styles"), /\.css$/).map((f) => readFileSync(f, "utf8")).join("\n");
    const tsx = filesUnder(SRC, /\.tsx?$/).map((f) => readFileSync(f, "utf8")).join("\n");
    const defined = new Set<string>();
    for (const m of css.matchAll(/(--[a-z0-9-]+)\s*:/g)) defined.add(m[1]!);
    for (const m of tsx.matchAll(/"(--[a-z0-9-]+)"\s*:/g)) defined.add(m[1]!); // set inline, e.g. a bar's width
    const used = new Set<string>();
    for (const m of `${css}\n${tsx}`.matchAll(/var\(\s*(--[a-z0-9-]+)/g)) used.add(m[1]!);
    expect(used.size).toBeGreaterThan(40);
    expect([...used].filter((name) => !defined.has(name))).toEqual([]);
  });

  it("are never left unused in the token file", () => {
    const everything = filesUnder(SRC, /\.(css|tsx?)$/).map((f) => readFileSync(f, "utf8")).join("\n");
    const unused = Object.keys(light).filter((name) => name.startsWith("--") && !everything.includes(`var(${name}`));
    expect(unused).toEqual([]);
  });
});

// ---------------------------------------------------------------- contrast (WCAG 2.x)
function luminance(hex: string): number {
  const m = /^#([0-9a-f]{6})$/i.exec(hex);
  if (!m) throw new Error(`not a 6-digit hex colour: ${hex}`);
  const n = parseInt(m[1]!, 16);
  const [r, g, b] = [n >> 16, (n >> 8) & 255, n & 255].map((v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}

function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
}

const TEXT_ON: [string, string][] = [
  ...["--text", "--text-2", "--text-3"].flatMap((t) =>
    ["--bg", "--surface", "--surface-2", "--surface-3"].map((s): [string, string] => [t, s])),
  ["--accent-text", "--surface"], ["--accent-text", "--bg"], ["--accent-text", "--surface-2"], ["--accent-text", "--accent-soft"],
  ["--text-3", "--accent-soft"],
  ["--info-text", "--info-soft"], ["--success-text", "--success-soft"], ["--warning-text", "--warning-soft"],
  ["--danger-text", "--danger-soft"], ["--danger-text", "--surface"],
  ["--ins-text", "--ins-bg"], ["--del-text", "--del-bg"],
  ["#ffffff", "--accent"], ["#ffffff", "--accent-hover"], ["#ffffff", "--danger"],
  ["--side-text", "--side-bg"], ["--side-muted", "--side-bg"], ["--side-accent", "--side-bg"],
  ["--tip-text", "--tip-bg"],
];

// Things that are not text but must still be seen: the edge of a form field, the focus ring.
const UI_ON: [string, string][] = [
  ["--field-border", "--surface"], ["--field-border", "--bg"], ["--field-border", "--surface-2"],
  ["--focus", "--surface"], ["--focus", "--bg"],
];

describe.each([
  ["light", light],
  ["dark", { ...light, ...darkByChoice }],
])("contrast in the %s theme", (_name, theme) => {
  const colour = (token: string) => (token.startsWith("#") ? token : theme[token]!);

  it.each(TEXT_ON)("%s is readable on %s (at least 4.5:1)", (text, surface) => {
    expect(contrast(colour(text), colour(surface))).toBeGreaterThanOrEqual(4.5);
  });

  it.each(UI_ON)("%s can be seen against %s (at least 3:1)", (mark, surface) => {
    expect(contrast(colour(mark), colour(surface))).toBeGreaterThanOrEqual(3);
  });
});
