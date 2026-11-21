/**
 * Replay exported sessions and check that the records reproduce the documents (SPEC 5.9).
 *
 *   pnpm verify-sessions --input <export dir> --output <results dir>
 *
 * Input is the folder written by `server/backend/scripts/export.py`. For each session it
 * replays the events from the initial document, compares the document hash at every
 * snapshot seq and at the final seq, and writes <output>/<session_id>.json:
 *   {session_id, member_id, status: "verified" | "failed", first_mismatch_seq, checked_snapshots, reason}
 * Record the results on the server with `scripts/reconcile.py --apply-verification <output>`.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { auditSession, replayFailedAudit, type ProtocolAudit } from "../packages/editor-sdk/src/audit";
import type { CowriteEvent } from "../packages/editor-sdk/src/types";
import { verifyExportSession } from "./verify-export-session.mts";
import { manifestMismatches, sessionDirs, sessionReader } from "./export-dir.mts";

function arg(name: string): string {
  const i = process.argv.indexOf(`--${name}`);
  const v = i >= 0 ? process.argv[i + 1] : undefined;
  if (!v) {
    console.error("usage: pnpm verify-sessions --input <export dir> --output <results dir>");
    process.exit(2);
  }
  return v;
}

const input = arg("input");
const output = arg("output");
mkdirSync(output, { recursive: true });

// 1. The export must be exactly what the server wrote.
const badFiles = manifestMismatches(input);
if (badFiles.length) {
  console.error(`manifest mismatch: ${badFiles.join(", ")}`);
  process.exit(1);
}

function verify(dir: string, memberId: string, sessionId: string) {
  const meta = JSON.parse(readFileSync(join(dir, "meta.json"), "utf8"));
  if (!meta.final_doc_sha256) return null;
  const events: CowriteEvent[] = readFileSync(join(dir, "events.jsonl"), "utf8")
    .split("\n").filter(Boolean).map(line => JSON.parse(line));
  const snapDir = join(dir, "snapshots");
  const snapshots = new Map<number, unknown>();
  if (existsSync(snapDir)) {
    for (const file of readdirSync(snapDir)) {
      if (file.endsWith(".json")) snapshots.set(Number(file.slice(0, -5)), JSON.parse(readFileSync(join(snapDir, file), "utf8")));
    }
  }
  return verifyExportSession(meta, events, snapshots, memberId, sessionId);
}

let verified = 0;
let failed = 0;
const audits = { verified: 0, failed: 0, skipped: 0 };
for (const { member, sid, dir } of sessionDirs(input)) {
  const replay = verify(dir, member, sid);
  if (!replay) continue;
  const read = sessionReader(dir);
  const audit: ProtocolAudit | null =
    replay.status === "verified" ? auditSession(read, JSON.parse(read("meta.json")!)) : replayFailedAudit(read);
  const result = { ...replay, protocol_audit: audit };
  writeFileSync(join(output, `${sid}.json`), JSON.stringify(result, null, 2));
  if (replay.status === "verified") verified++;
  else failed++;
  if (audit) audits[audit.status]++;
  const auditNote = audit && audit.status !== "verified" ? `  [${audit.protocol} audit ${audit.status}${audit.reason ? `: ${audit.reason}` : ""}]` : "";
  console.log(`${replay.status.padEnd(8)} ${relative(input, dir)}${replay.reason ? `  (${replay.reason})` : ""}${auditNote}`);
}
console.log(
  `\nverified ${verified}, failed ${failed}; protocol audit verified ${audits.verified}, failed ${audits.failed}, skipped ${audits.skipped}`,
);
if (audits.failed) console.log("exit 1: a protocol audit failed (see protocol_audit in the result files)");
process.exit(failed || audits.failed ? 1 : 0);
