/**
 * Root AGENTS.md 7.6: the SDK's shared UI is drawn with Astryx. This reads the UI source as text
 * and fails when a raw form/table element (or an old plain `cw-*` class, or another UI library)
 * shows up outside the allowed list. Only the lead edits ALLOWED and PENDING.
 */
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const SRC = join(__dirname, "..", "src");
const RAW = ["button", "input", "select", "textarea", "table", "dialog", "progress", "meter", "details"];
const OTHER_UI_LIB =
  /from\s+['"](?:@mui\/|@chakra-ui\/|antd\b|@mantine\/|@radix-ui\/|@headlessui\/|react-bootstrap|@nextui-org\/|@heroui\/|@ark-ui\/|primereact|semantic-ui-react|@shadcn\/)/;

/**
 * Raw elements kept on purpose because Astryx cannot draw them under the research conditions.
 * PercentField's range input must start with no value (rule 7.5); Astryx Slider cannot.
 */
const ALLOWED = new Set(["ui/components.tsx: <input type=range>"]);

/**
 * Found today, to be replaced by Astryx before P1-P3 ship (plan P2: review bar).
 * When one is gone, the second test fails until it is removed here, so the list only shrinks.
 */
const PENDING = new Set<string>([]);

/**
 * Every source file, not only src/ui/: a raw element built elsewhere (the old review bar was
 * createElement + innerHTML in suggestion.ts) must be caught too. testing.ts is Playwright code
 * that only reads pages, so it is left out.
 */
function uiFiles(): string[] {
  const walk = (dir: string): string[] =>
    readdirSync(join(SRC, dir), { withFileTypes: true }).flatMap((e) => {
      const rel = dir ? `${dir}/${e.name}` : e.name;
      if (e.isDirectory()) return walk(rel);
      return /\.(tsx?|jsx?)$/.test(e.name) && rel !== "testing.ts" ? [rel] : [];
    });
  return walk("");
}

function findings(): string[] {
  const out = new Set<string>();
  for (const file of uiFiles()) {
    const src = readFileSync(join(SRC, file), "utf8");
    const code = src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
    for (const m of code.matchAll(new RegExp(`<(${RAW.join("|")})\\b`, "g"))) {
      // Props can hold arrow functions ("=>"), so read up to the self-closing "/>" for the type.
      const end = code.indexOf("/>", m.index);
      const tag = code.slice(m.index, end < 0 ? undefined : end + 2);
      const type = m[1] === "input" ? /\btype=\{?["'](\w+)["']/.exec(tag)?.[1] ?? "?" : null;
      out.add(`${file}: <${m[1]}${type ? ` type=${type}` : ""}>`);
    }
    for (const m of code.matchAll(new RegExp(`createElement\\(\\s*['"](${RAW.join("|")})['"]`, "g"))) {
      out.add(`${file}: createElement(${m[1]})`);
    }
    if (/\binnerHTML\s*=|dangerouslySetInnerHTML/.test(code)) out.add(`${file}: HTML string`);
    for (const m of code.matchAll(/\bcw-(btn|input|label)\b/g)) out.add(`${file}: class cw-${m[1]}`);
    if (OTHER_UI_LIB.test(code)) out.add(`${file}: other UI library`);
  }
  return [...out].sort();
}

describe("SDK UI is drawn with Astryx (AGENTS.md 7.6)", () => {
  it("has no raw form/table elements, old plain classes or other UI libraries outside the allowed list", () => {
    const bad = findings().filter((f) => !ALLOWED.has(f) && !PENDING.has(f));
    expect(bad, "Use Astryx components (Button, TextInput, Selector, ...) instead").toEqual([]);
  });

  it("keeps ALLOWED and PENDING up to date (remove entries that are gone)", () => {
    const found = new Set(findings());
    const stale = [...ALLOWED, ...PENDING].filter((f) => !found.has(f));
    expect(stale, "These are no longer in the source; remove them from the lists").toEqual([]);
  });
});
