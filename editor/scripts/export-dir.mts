/**
 * Reading a folder written by server/backend/scripts/export.py (Node only; the SDK audit code
 * in packages/editor-sdk/src/audit stays free of node:fs).
 */
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, lstatSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/** Files whose sha256 differs from <root>/manifest.json (an empty list = the export is intact). */
export function manifestMismatches(root: string): string[] {
  const manifest = JSON.parse(readFileSync(join(root, "manifest.json"), "utf8")) as { files: Record<string, string> };
  return Object.entries(manifest.files)
    .filter(([path, sha]) => createHash("sha256").update(readFileSync(join(root, path))).digest("hex") !== sha)
    .map(([path]) => path);
}

/**
 * <root>/manifest.json as export.py writes it. `files` is all older readers use; the rest came with
 * the one-manifest checks (server export.py docstring) and is missing in older exports.
 */
export interface ExportManifest {
  files: Record<string, string>;
  /** "<member>/<sid>" -> lines of its events.jsonl when exported. */
  sessions?: Record<string, { event_count: number }>;
  exported_at?: string;
  env?: string;
  table?: string;
  git_sha?: string | null;
  git_dirty?: boolean | null;
}

export function readManifest(root: string): ExportManifest {
  return JSON.parse(readFileSync(join(root, "manifest.json"), "utf8")) as ExportManifest;
}

/** Finder writes these into any folder it shows; they are never read. */
const IGNORED = new Set([".DS_Store"]);

const lineCount = (path: string) => readFileSync(path, "utf8").split("\n").filter(Boolean).length;

/**
 * Why an export folder cannot be verified as one export (empty = it can), checked before any
 * session is read (verify-sessions exit 3):
 * - a manifest path that is not a plain relative path, a listed file that is missing or whose
 *   sha256 differs;
 * - a file, folder or symbolic link under root that the manifest does not list (a session folder
 *   copied in from another export, or a file added after the export);
 * - per-session event counts: the manifest's `sessions` must list exactly the <member>/<sid>
 *   folders, and each events.jsonl (and event_times.jsonl) must have that many lines.
 * An export written before `sessions` existed (OLD_MANIFEST_WARNING) still gets the first two
 * checks, which already tie every file to its hash; the count cross-check is skipped and
 * `onWarning` (if given) is told, so an archived export stays verifiable.
 */
export const OLD_MANIFEST_WARNING =
  "manifest.json has no per-session event counts (sessions, an export from before them): checked the file hashes and unlisted paths only";

export function exportProblems(root: string, onWarning?: (message: string) => void): string[] {
  const manifest = readManifest(root);
  const problems: string[] = [];
  const files = manifest.files ?? {};
  const listedDirs = new Set<string>();
  for (const [path, sha] of Object.entries(files)) {
    const parts = path.split("/");
    if (path.includes("\\") || parts.some((p) => p === "" || p === "." || p === "..") || path === "manifest.json") {
      problems.push(`${path}: not a plain relative path`);
      continue;
    }
    for (let i = 1; i < parts.length; i++) listedDirs.add(parts.slice(0, i).join("/"));
    const full = join(root, path);
    if (!existsSync(full) || lstatSync(full).isSymbolicLink() || !lstatSync(full).isFile()) problems.push(`${path}: missing`);
    else if (createHash("sha256").update(readFileSync(full)).digest("hex") !== sha) problems.push(`${path}: sha256 differs`);
  }
  const walk = (rel: string) => {
    for (const entry of readdirSync(join(root, rel), { withFileTypes: true })) {
      const path = rel ? `${rel}/${entry.name}` : entry.name;
      if (IGNORED.has(entry.name) || path === "manifest.json") continue;
      if (entry.isSymbolicLink()) problems.push(`${path}: symbolic link`);
      else if (entry.isDirectory()) {
        if (listedDirs.has(path)) walk(path);
        else problems.push(`${path}/: not in the manifest`);
      } else if (!(path in files)) problems.push(`${path}: not in the manifest`);
    }
  };
  walk("");
  if (problems.length) return problems;

  if (!manifest.sessions) {
    onWarning?.(OLD_MANIFEST_WARNING);
    return [];
  }
  const onDisk = new Set(sessionDirs(root).map(({ member, sid }) => `${member}/${sid}`));
  for (const key of onDisk) if (!(key in manifest.sessions)) problems.push(`${key}: no event count in the manifest`);
  for (const [key, entry] of Object.entries(manifest.sessions)) {
    if (!onDisk.has(key)) {
      problems.push(`${key}: in the manifest but not exported`);
      continue;
    }
    const count = entry?.event_count;
    if (!Number.isInteger(count) || count < 0) {
      problems.push(`${key}: event_count is not a count`);
      continue;
    }
    for (const name of ["events.jsonl", "event_times.jsonl"]) {
      const path = join(root, key, name);
      if (name === "events.jsonl" || existsSync(path)) {
        const lines = existsSync(path) ? lineCount(path) : 0;
        if (lines !== count) problems.push(`${key}/${name}: ${lines} line(s), manifest event_count ${count}`);
      }
    }
  }
  return problems;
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

/** The editor checkout a tool runs from: SDK version, git commit, uncommitted changes under editor/. */
export function checkoutInfo(): { sdk_version: string; git_sha: string | null; git_dirty: boolean | null } {
  const sdk = JSON.parse(readFileSync(join(EDITOR_DIR, "packages", "editor-sdk", "package.json"), "utf8")) as { version: string };
  const sha = git(["rev-parse", "HEAD"]);
  const status = sha === null ? null : git(["status", "--porcelain", "--", "."]);
  return { sdk_version: sdk.version, git_sha: sha, git_dirty: status === null ? null : status !== "" };
}

export function verifierInfo(): VerifierInfo {
  return { tool: "verify-sessions", version: VERIFY_TOOL_VERSION, ...checkoutInfo() };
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
