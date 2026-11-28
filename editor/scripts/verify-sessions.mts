/**
 * Replay exported sessions and check that the records reproduce the documents (SPEC 5.9).
 *
 *   pnpm verify-sessions --input <export dir> --output <results dir>
 *
 * Input is the folder written by `server/backend/scripts/export.py`. For each session it
 * replays the events from the initial document, compares the document hash at every
 * snapshot seq and at the final seq, and writes <output>/<session_id>.json:
 *   {session_id, member_id, status: "verified" | "failed", first_mismatch_seq, checked_snapshots, reason,
 *    protocol_audit, ai_audit, input_audit, provenance}
 * ai_audit (SDK audit/ai.ts, check S9) checks the AI records after a verified replay: REQ/RES
 * pairing, the stored answer hashes, each REQ's status against the event that resolved it, and
 * for every accept the real hash of the text that went in and of the AI-marked characters
 * right before and after it. It is not recorded on the server (reconcile leaves it out of
 * replay_checked) and never changes the replay status; a failure exits 1 like a protocol audit.
 * input_audit (SDK audit/input.ts, check S11) marks typing bursts faster than a person types
 * (net characters per second >= FAST_INPUT_CPS, over the burst or, as a lower bound, for its
 * first event since the event before it: seq 1 uses META created_at and event_times.jsonl, both
 * server time), IME-free Hangul events, and whether the session is a test session
 * (META is_test, a default test account in a study export, or a smoke topic). It only marks:
 * it is not recorded on the server and changes neither the replay status nor the exit code.
 * provenance ties the result to what was checked (export-dir.mts `resultProvenance`): the sha256 of
 * the export's manifest.json, the session state in meta.json (status, final_seq, last_seq,
 * final_doc_sha256) and the verifier (tool version, SDK version, git sha). reconcile writes a
 * result only while the session in the table still has that state.
 * Record the results on the server with `scripts/reconcile.py --apply-verification <output>`
 * (dry run; add --yes to write), or run the whole chain with `server/backend/scripts/verify_apply.py`.
 *
 * The input must be exactly one export (export-dir.mts `exportProblems`): every listed file
 * intact, nothing under it the manifest does not list, and each session's events.jsonl as many
 * lines as the manifest's per-session event_count (an export from before those counts gets the
 * first two checks and a warning). The output folder must be new or an empty folder and not
 * inside the input, so a results folder never mixes two runs.
 *
 * Exit codes: 0 every check passed; 1 a replay, protocol audit or AI audit failed (every result was
 * written); 2 usage (including a non-empty or misplaced --output); 3 the run stopped (the export
 * is not one intact export, or an unexpected error), so results may be missing or partial and
 * must not be recorded.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import {
  auditAiRecords, auditHumanInput, auditSession, receivedTimesFromExport, replayFailedAudit, skippedAiAudit, type AiAudit, type InputAudit, type ProtocolAudit,
} from "../packages/editor-sdk/src/audit";
import { eventContentHash, sha256Json } from "../packages/editor-sdk/src/hash";
import { applySteps } from "../packages/editor-sdk/src/replay";
import { INITIAL_DOC, editorSchema } from "../packages/editor-sdk/src/schema";
import { DOC_CHANGING, type CowriteEvent } from "../packages/editor-sdk/src/types";
import { exportProblems, manifestSha256, readManifest, resultProvenance, sessionDirs, sessionReader, verifierInfo } from "./export-dir.mts";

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

/** The real path of `path`, or of its nearest existing parent joined with the rest. */
function real(path: string): string {
  const full = resolve(path);
  if (existsSync(full)) return realpathSync(full);
  const parent = dirname(full);
  return parent === full ? full : join(real(parent), relative(parent, full));
}

// 0. A results folder holds one run only, and never sits inside the export it checks.
const inside = relative(real(input), real(output));
if (inside === "" || (inside !== ".." && !inside.startsWith(`..${sep}`) && !isAbsolute(inside))) {
  console.error("verify-sessions: --output must not be the export folder or inside it");
  process.exit(2);
}
if (existsSync(output) && (!statSync(output).isDirectory() || readdirSync(output).length)) {
  console.error(`verify-sessions: --output must be new or empty (a folder): ${output}`);
  process.exit(2);
}

// 1. The export must be exactly one export, as the server wrote it.
const problems = exportProblems(input, (warning) => console.warn(`warning: ${warning}`));
if (problems.length) {
  console.error(`not one intact export (${problems.length} problem(s)):\n  ${problems.slice(0, 20).join("\n  ")}`);
  if (problems.length > 20) console.error(`  ... and ${problems.length - 20} more`);
  process.exit(3);
}
mkdirSync(output, { recursive: true });
const anchor = manifestSha256(input);
const origin = readManifest(input);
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
const aiAudits = { verified: 0, failed: 0, skipped: 0 };
const inputMarks = { fast: 0, test: 0 };
for (const { member, sid, dir } of sessionDirs(input)) {
  const replay = verify(dir, member, sid);
  if (!replay) continue;
  const read = sessionReader(dir);
  const audit: ProtocolAudit | null =
    replay.status === "verified" ? auditSession(read, JSON.parse(read("meta.json")!)) : replayFailedAudit(read);
  const meta = JSON.parse(read("meta.json")!);
  // AI records (check S9): REQ/RES pairing, stored hashes, statuses against the events, and the
  // AI-marked text around every accept. Only after a verified replay.
  const ai: AiAudit = replay.status === "verified" ? auditAiRecords(read, meta) : skippedAiAudit();
  // Typing speed and test session (check S11): marks only, from the events whatever the replay.
  const events = read("events.jsonl")!.split("\n").filter(Boolean).map((l) => JSON.parse(l) as CowriteEvent);
  // event_times.jsonl (contract 2.27.0, server clock) gives seq 1 its window from META created_at.
  const received_at = receivedTimesFromExport(read("event_times.jsonl"));
  const typing: InputAudit = auditHumanInput(events, meta, { member_id: member, env: origin.env ?? null, received_at });
  const result = { ...replay, protocol_audit: audit, ai_audit: ai, input_audit: typing, provenance: resultProvenance(anchor, meta, verifier) };
  writeFileSync(join(output, `${sid}.json`), JSON.stringify(result, null, 2));
  if (replay.status === "verified") verified++;
  else failed++;
  if (audit) audits[audit.status]++;
  aiAudits[ai.status]++;
  if (typing.automatic_suspect) inputMarks.fast++;
  if (typing.is_test) inputMarks.test++;
  const auditNote = audit && audit.status !== "verified" ? `  [${audit.protocol} audit ${audit.status}${audit.reason ? `: ${audit.reason}` : ""}]` : "";
  const aiNote = ai.status === "failed" ? `  [AI audit failed: ${ai.reason}${ai.problems.length > 1 ? ` (+${ai.problems.length - 1})` : ""}]` : "";
  const inputNote =
    (typing.automatic_suspect
      ? `  [fast input: ${typing.fast_bursts} burst(s), max ${typing.max_chars_per_second ?? "-"} chars/s, ` +
        `first event >= ${typing.max_first_event_min_cps ?? "-"} chars/s, IME-free Hangul ${typing.ime_free_hangul_events}]`
      : "") +
    (typing.is_test ? `  [test session: ${typing.test_reasons.join(", ")}]` : "");
  console.log(`${replay.status.padEnd(8)} ${relative(input, dir)}${replay.reason ? `  (${replay.reason})` : ""}${auditNote}${aiNote}${inputNote}`);
}
console.log(`\nexport ${origin.env ?? "?"} at ${origin.exported_at ?? "?"} (server ${origin.git_sha ?? "unknown"}${origin.git_dirty ? ", uncommitted changes" : ""})`);
console.log(`export manifest sha256 ${anchor}; verifier ${verifier.tool}/${verifier.version} at ${verifier.git_sha ?? "unknown"}${verifier.git_dirty ? " (uncommitted changes)" : ""}`);
console.log(
  `verified ${verified}, failed ${failed}; protocol audit verified ${audits.verified}, failed ${audits.failed}, skipped ${audits.skipped}; ` +
    `AI audit verified ${aiAudits.verified}, failed ${aiAudits.failed}, skipped ${aiAudits.skipped}; ` +
    `marked fast input ${inputMarks.fast}, test session ${inputMarks.test}`,
);
if (audits.failed) console.log("exit 1: a protocol audit failed (see protocol_audit in the result files)");
if (aiAudits.failed) console.log("exit 1: an AI audit failed (see ai_audit in the result files)");
process.exit(failed || audits.failed || aiAudits.failed ? 1 : 0);
