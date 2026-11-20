/**
 * Reading a folder written by server/backend/scripts/export.py (Node only; the SDK audit code
 * in packages/editor-sdk/src/audit stays free of node:fs).
 */
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

/** Files whose sha256 differs from <root>/manifest.json (an empty list = the export is intact). */
export function manifestMismatches(root: string): string[] {
  const manifest = JSON.parse(readFileSync(join(root, "manifest.json"), "utf8")) as { files: Record<string, string> };
  return Object.entries(manifest.files)
    .filter(([path, sha]) => createHash("sha256").update(readFileSync(join(root, path))).digest("hex") !== sha)
    .map(([path]) => path);
}

/** Every <member>/<sid> folder. */
export function sessionDirs(root: string): { member: string; sid: string; dir: string }[] {
  return readdirSync(root, { withFileTypes: true })
    .filter((m) => m.isDirectory())
    .flatMap((m) =>
      readdirSync(join(root, m.name), { withFileTypes: true })
        .filter((s) => s.isDirectory())
        .map((s) => ({ member: m.name, sid: s.name, dir: join(root, m.name, s.name) })),
    );
}

/** `read(rel)` for the SDK audits: file text, or null when it does not exist. */
export function sessionReader(dir: string): (rel: string) => string | null {
  return (rel) => (existsSync(join(dir, rel)) ? readFileSync(join(dir, rel), "utf8") : null);
}
