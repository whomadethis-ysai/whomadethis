/**
 * Replay exported sessions and check that the records reproduce the documents (SPEC 5.9).
 *
 *   pnpm verify-sessions --input <export dir> --output <results dir>
 *
 * Input is the folder written by `server/backend/scripts/export.py`. For each session it
 * replays the events from the initial document, compares the document hash at every
 * snapshot seq and at the final seq, and writes <output>/<session_id>.json:
 *   {session_id, member_id, status: "verified" | "failed", first_mismatch_seq, checked_snapshots, reason,
 *    protocol_audit, provenance}
 * provenance ties the result to what was checked (export-dir.mts `resultProvenance`): the sha256 of
 * the export's manifest.json, the session state in meta.json (status, final_seq, last_seq,
 * final_doc_sha256) and the verifier (tool version, SDK version, git sha). reconcile writes a
 * result only while the session in the table still has that state.
 * Record the results on the server with `scripts/reconcile.py --apply-verification <output>`
 * (dry run; add --yes to write), or run the whole chain with `server/backend/scripts/verify_apply.py`.
 *
 * Exit codes: 0 every check passed; 1 a replay or protocol audit failed (every result was
 * written); 2 usage; 3 the run stopped (manifest mismatch or an unexpected error), so results
 * may be missing or partial and must not be recorded.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { auditSession, replayFailedAudit, type ProtocolAudit } from "../packages/editor-sdk/src/audit";
import { eventContentHash, sha256Json } from "../packages/editor-sdk/src/hash";
import { applySteps } from "../packages/editor-sdk/src/replay";
import { INITIAL_DOC, editorSchema } from "../packages/editor-sdk/src/schema";
import { DOC_CHANGING, type CowriteEvent } from "../packages/editor-sdk/src/types";
import { manifestMismatches, manifestSha256, resultProvenance, sessionDirs, sessionReader, verifierInfo } from "./export-dir.mts";

// Anything thrown is a stop (3), never the "a check failed" exit 1: callers record results on 1.
process.on("uncaughtException", (err) => {
  console.error(`verify-sessions stopped: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}`);
  process.exit(3);
});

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
  process.exit(3);
}
const anchor = manifestSha256(input);
const verifier = verifierInfo();

interface Result {
  session_id: string;
  member_id: string;
  status: "verified" | "failed";
  first_mismatch_seq: number | null;
  checked_snapshots: number[];
  reason: string | null;
}

function verify(dir: string, memberId: string, sessionId: string): Result | null {
  const meta = JSON.parse(readFileSync(join(dir, "meta.json"), "utf8"));
  if (!meta.final_doc_sha256) return null; // not submitted: nothing to verify yet
  const fail = (seq: number | null, reason: string, checked: number[]): Result => ({
    session_id: sessionId,
    member_id: memberId,
    status: "failed",
    first_mismatch_seq: seq,
    checked_snapshots: checked,
    reason,
  });

  const events: CowriteEvent[] = readFileSync(join(dir, "events.jsonl"), "utf8")
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l));
  const snapDir = join(dir, "snapshots");
  const snapshots = new Map<number, unknown>();
  if (existsSync(snapDir)) {
    for (const f of readdirSync(snapDir)) {
      if (f.endsWith(".json")) snapshots.set(Number(f.slice(0, -5)), JSON.parse(readFileSync(join(snapDir, f), "utf8")));
    }
  }

  const schema = editorSchema();
  let doc = schema.nodeFromJSON(INITIAL_DOC);
  const checked: number[] = [];
  const check = (seq: number): string | null => {
    const snap = snapshots.get(seq);
    if (snap === undefined) return null;
    checked.push(seq);
    return sha256Json(doc.toJSON()) === sha256Json(snap) ? null : `snapshot ${seq} hash differs`;
  };
  if (snapshots.has(0)) {
    const r = check(0);
    if (r) return fail(0, r, checked);
  }

  let expected = 1;
  const hasPostprocess = events.some((e) => e.type === "x_postprocess");
  for (const ev of events) {
    if (ev.seq !== expected) return fail(expected, `missing seq ${expected}`, checked);
    expected++;
    if (eventContentHash(ev) !== ev.content_sha256) return fail(ev.seq, "content_sha256 differs", checked);
    if (DOC_CHANGING.has(ev.type)) {
      const applied = applySteps(doc, schema, (ev.payload.steps as unknown[]) ?? []);
      if (applied.error) return fail(ev.seq, `step failed: ${applied.error}`, checked);
      doc = applied.doc;
    }
    if (ev.type === "ai_accept") {
      const p = ev.payload as { applied_sha256?: string; proposed_sha256?: string; candidate_sha256?: string };
      // Continue (CoAuthor): the applied text is the chosen candidate, not the whole set.
      const expected = p.candidate_sha256 ?? p.proposed_sha256;
      if (!hasPostprocess && p.applied_sha256 !== expected) {
        return fail(ev.seq, "applied_sha256 differs from the proposed (or chosen candidate) sha256", checked);
      }
    }
    const r = check(ev.seq);
    if (r) return fail(ev.seq, r, checked);
  }
  if (expected - 1 !== meta.final_seq) return fail(expected, `final_seq ${meta.final_seq} but events end at ${expected - 1}`, checked);
  if (sha256Json(doc.toJSON()) !== meta.final_doc_sha256) {
    return fail(meta.final_seq, "final document hash differs", checked);
  }
  return {
    session_id: sessionId,
    member_id: memberId,
    status: "verified",
    first_mismatch_seq: null,
    checked_snapshots: checked,
    reason: null,
  };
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
  const result = { ...replay, protocol_audit: audit, provenance: resultProvenance(anchor, JSON.parse(read("meta.json")!), verifier) };
  writeFileSync(join(output, `${sid}.json`), JSON.stringify(result, null, 2));
  if (replay.status === "verified") verified++;
  else failed++;
  if (audit) audits[audit.status]++;
  const auditNote = audit && audit.status !== "verified" ? `  [${audit.protocol} audit ${audit.status}${audit.reason ? `: ${audit.reason}` : ""}]` : "";
  console.log(`${replay.status.padEnd(8)} ${relative(input, dir)}${replay.reason ? `  (${replay.reason})` : ""}${auditNote}`);
}
console.log(`\nexport manifest sha256 ${anchor}; verifier ${verifier.tool}/${verifier.version} at ${verifier.git_sha ?? "unknown"}${verifier.git_dirty ? " (uncommitted changes)" : ""}`);
console.log(
  `verified ${verified}, failed ${failed}; protocol audit verified ${audits.verified}, failed ${audits.failed}, skipped ${audits.skipped}`,
);
if (audits.failed) console.log("exit 1: a protocol audit failed (see protocol_audit in the result files)");
process.exit(failed || audits.failed ? 1 : 0);
