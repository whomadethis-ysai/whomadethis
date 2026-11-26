/**
 * Reading a folder written by server/backend/scripts/export.py (Node only; the SDK audit code
 * in packages/editor-sdk/src/audit stays free of node:fs).
 */
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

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

/** sha256 of <root>/manifest.json: the anchor every result of one export carries. */
export function manifestSha256(root: string): string {
  return createHash("sha256").update(readFileSync(join(root, "manifest.json"))).digest("hex");
}

/**
 * Result format of verify-sessions. 2 added `provenance`; raise it when a result field changes
 * meaning (reconcile records the whole provenance with the result).
 */
export const VERIFY_TOOL_VERSION = 2;

export interface VerifierInfo {
  tool: "verify-sessions";
  version: number;
  sdk_version: string;
  git_sha: string | null;
  /** Uncommitted changes under editor/ when the check ran (null when git is unavailable). */
  git_dirty: boolean | null;
}

const EDITOR_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");

function git(args: string[]): string | null {
  try {
    return execFileSync("git", args, { cwd: EDITOR_DIR, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return null;
  }
}

export function verifierInfo(): VerifierInfo {
  const sdk = JSON.parse(readFileSync(join(EDITOR_DIR, "packages", "editor-sdk", "package.json"), "utf8")) as { version: string };
  const sha = git(["rev-parse", "HEAD"]);
  const status = sha === null ? null : git(["status", "--porcelain", "--", "."]);
  return {
    tool: "verify-sessions",
    version: VERIFY_TOOL_VERSION,
    sdk_version: sdk.version,
    git_sha: sha,
    git_dirty: status === null ? null : status !== "",
  };
}

export interface ResultProvenance {
  export_manifest_sha256: string;
  /** The session as exported (meta.json): reconcile writes only while the table still matches. */
  session: { status: string | null; final_seq: number | null; last_seq: number | null; final_doc_sha256: string | null };
  verifier: VerifierInfo;
}

export function resultProvenance(anchor: string, meta: Record<string, unknown>, verifier: VerifierInfo): ResultProvenance {
  const num = (v: unknown) => (typeof v === "number" ? v : null);
  const str = (v: unknown) => (typeof v === "string" ? v : null);
  return {
    export_manifest_sha256: anchor,
    session: {
      status: str(meta.status),
      final_seq: num(meta.final_seq),
      last_seq: num(meta.last_seq),
      final_doc_sha256: str(meta.final_doc_sha256),
    },
    verifier,
  };
}
