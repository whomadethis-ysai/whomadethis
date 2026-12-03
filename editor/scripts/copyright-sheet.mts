/**
 * Coder sheet for the copyright-rubric study (COPYRIGHT_VARIANTS: rubric-copyright and
 * seungwoo-rubric-copyright, one sheet; the session sheet's `variant` column tells them apart, and
 * its `results_ui_version` tells rubric-copyright results v9, made from the preview, from v1–v8).
 *
 *   pnpm copyright-sheet --input <export dir> --output <dir>
 *
 * Input is the folder written by `server/backend/scripts/export.py`. For every submitted
 * session of the variant it replays the events (the final document must match
 * meta.final_doc_sha256), runs the SDK `copyrightAnalysis` and writes:
 *   <output>/copyright-sheet.csv     README row, header, one row per sentence with empty
 *                                    coder1_code / coder2_code columns (K1–K7) and, last, why an
 *                                    ai_edited sentence is edited (provisional_detail, analysis v4)
 *   <output>/copyright-sessions.csv  one row per session: counts, provisional range, K4 hint, prompts,
 *                                    the AI solo draft with its overlap scores and the form probe
 *                                    (solo_form, solo_pov, solo_form_probe: what {{form}} gave the
 *                                    solo prompt, contract 2.19.0), PRE/POST survey
 *                                    items with the provisional four cells, the study versions and,
 *                                    last, the solo draft's quote filter audit (solo_instructions_*:
 *                                    server quote-strip-v1, empty for drafts asked before it) and the
 *                                    contract 2.21.0 columns: variant, ai_pct / coauthor / reason_tags
 *                                    (space-separated) / reason_other PRE and POST, pct_sum_pre/post
 *                                    (self share + AI share; empty where the survey lacks them),
 *                                    is_test (contract 2.26.0) and, last, server_results_shown_at /
 *                                    server_post_opened_at (display.json, server time) and
 *                                    exposure_uncertain (contract 2.27.0, SDK src/exposure.ts), then
 *                                    the session state at export (check S10: status, channel,
 *                                    reopen_count, contract_version, sdk_tree_sha256, replay_status)
 *                                    and the provenance (export_manifest_sha256, export_git_sha,
 *                                    sheet_git_sha), then the typing audit (check S11, SDK
 *                                    audit/input.ts auditHumanInput, as verify-sessions:
 *                                    input_automatic_suspect, input_fast_bursts,
 *                                    input_ime_free_hangul)
 *   <output>/copyright-excluded.csv  every exported session not in the sheets, one row each:
 *                                    member, session, variant, status, replay_status, reason, detail
 *                                    (reasons EXCLUDE_REASONS below)
 *   <output>/copyright-run.json      the anchor (export manifest sha256), the export's origin
 *                                    (manifest env, exported_at, git_sha, git_dirty), the checkout
 *                                    that wrote the sheets (git sha, uncommitted changes, SDK and
 *                                    analysis versions), the session counts (exported, written,
 *                                    excluded by reason) and the excluded list
 * The input must be exactly one export (export-dir.mts `exportProblems`, as verify-sessions):
 * otherwise nothing is written (exit code 1), so a session folder copied in from another export
 * never gets this export's anchor.
 * The CSVs are UTF-8 with a BOM so spreadsheet apps read the Korean text. A session whose replay
 * does not reproduce its final document is left out and reported (exit code 1); the other
 * exclusions do not change the exit code. Nothing participants wrote is printed.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { aiRecordFromExportRow } from "../packages/editor-sdk/src/ai-record";
import { auditHumanInput, receivedTimesFromExport } from "../packages/editor-sdk/src/audit/input";
import {
  COPYRIGHT_ANALYSIS_VERSION,
  copyrightAnalysis,
  copyrightSheetRows,
  copyrightSummaryRows,
  formProbeFromExportRow,
  soloInstructionsFromExportRow,
  type CopyrightSheetSession,
  type SoloFormProbe,
  type SoloInstructionsAudit,
} from "../packages/editor-sdk/src/copyright-analysis";
import { displayRecordsFromExport } from "../packages/editor-sdk/src/exposure";
import { sha256Json } from "../packages/editor-sdk/src/hash";
import { isCopyrightVariant } from "../packages/editor-sdk/src/protocols";
import { replay } from "../packages/editor-sdk/src/replay";
import { editorSchema } from "../packages/editor-sdk/src/schema";
import type { CowriteEvent } from "../packages/editor-sdk/src/types";
import { checkoutInfo, exportProblems, manifestSha256, readManifest, sessionDirs, sessionReader } from "./export-dir.mts";

function arg(name: string): string {
  const i = process.argv.indexOf(`--${name}`);
  const v = i >= 0 ? process.argv[i + 1] : undefined;
  if (!v) {
    console.error("usage: pnpm copyright-sheet --input <export dir> --output <dir>");
    process.exit(2);
  }
  return v;
}

const input = arg("input");
const output = arg("output");

// Every row is stamped with this manifest's hash, so the folder must be exactly that export
// (export-dir.mts exportProblems, as verify-sessions): no session or file it does not list.
const problems = exportProblems(input, (warning) => console.warn(`warning: ${warning}`));
if (problems.length) {
  console.error(`not one intact export (${problems.length} problem(s)):\n  ${problems.slice(0, 20).join("\n  ")}`);
  if (problems.length > 20) console.error(`  ... and ${problems.length - 20} more`);
  process.exit(1);
}

const anchor = manifestSha256(input);
const origin = readManifest(input);
const checkout = checkoutInfo();
const provenance = { export_manifest_sha256: anchor, export_git_sha: origin.git_sha ?? null, sheet_git_sha: checkout.git_sha };

/** Why an exported session is not in the sheets (copyright-excluded.csv `reason`). */
const EXCLUDE_REASONS = {
  no_meta: "meta.json missing or unreadable",
  other_variant: "not a copyright variant (COPYRIGHT_VARIANTS)",
  not_submitted: "no final document (meta.json final_doc_sha256)",
  replay_failed: "the replay does not reproduce final_doc_sha256",
} as const;
type ExcludeReason = keyof typeof EXCLUDE_REASONS;
interface Excluded {
  member: string;
  session: string;
  variant: string;
  status: string;
  replay_status: string;
  reason: ExcludeReason;
  detail: string;
}

const jsonl = (text: string | null) => (text ?? "").split("\n").filter(Boolean).map((l) => JSON.parse(l));
const text = (v: unknown) => (typeof v === "string" ? v : "");
const sessions: CopyrightSheetSession[] = [];
const excluded: Excluded[] = [];
let exported = 0;
for (const { member, sid, dir } of sessionDirs(input)) {
  exported++;
  const read = sessionReader(dir);
  const exclude = (meta: Record<string, unknown>, reason: ExcludeReason, detail = "") =>
    excluded.push({
      member,
      session: sid,
      variant: text(meta.variant),
      status: text(meta.status),
      replay_status: text(meta.replay_status),
      reason,
      detail,
    });
  let meta: Record<string, unknown> | null = null;
  try {
    meta = JSON.parse(read("meta.json") ?? "null");
  } catch {
    // stays null: reported as no_meta
  }
  if (!meta || typeof meta !== "object" || Array.isArray(meta)) {
    exclude({}, "no_meta");
    continue;
  }
  if (!isCopyrightVariant(meta.variant)) {
    exclude(meta, "other_variant");
    continue;
  }
  if (!meta.final_doc_sha256) {
    exclude(meta, "not_submitted");
    continue;
  }
  const events = jsonl(read("events.jsonl")) as CowriteEvent[];
  const replayed = replay(events, editorSchema());
  const doc = replayed.doc.toJSON();
  if (replayed.error || sha256Json(doc) !== meta.final_doc_sha256) {
    const why = replayed.error ?? "final document hash differs";
    exclude(meta, "replay_failed", why);
    console.log(`skipped  ${relative(input, dir)}  (${why})`);
    continue;
  }
  // ai.jsonl also holds the RES#n rows (raw model answers); only REQ rows are requests
  // (same as audit/chapter.ts). A RES row would replace its request without the selection.
  // ai.jsonl is in SK (suggestion id) order, not in time order. k4Hint reads the order of the records as
  // the order the AI answered in, so sort by started_at like the server's GET /ai (routes/ai.py) does:
  // the results screen computed its K4 hint from that order (display.json results_shown.summary.k4).
  const rows = (jsonl(read("ai.jsonl")) as Record<string, unknown>[])
    .filter((row) => String(row.SK).endsWith("#REQ"))
    .map((row, index) => ({ row, index }))
    .sort((x, y) => {
      const a = String(x.row.started_at ?? "");
      const b = String(y.row.started_at ?? "");
      return a < b ? -1 : a > b ? 1 : x.index - y.index;
    })
    .map(({ row }) => row);
  const records = rows.map(aiRecordFromExportRow);
  const instructionGuards = rows.map((row) => row.instruction_guard).filter((g): g is string => typeof g === "string");
  // The solo draft's form probe audit (contract 2.19.0), by suggestion id (SK S#<sid>#AI#<id>#REQ).
  const formProbes: Record<string, SoloFormProbe> = {};
  for (const row of rows) {
    const probe = formProbeFromExportRow(row);
    if (probe) formProbes[String(row.SK).split("#")[3]] = probe;
  }
  // The solo draft's quote filter audit (server quote-strip-v1), by suggestion id.
  const soloInstructions: Record<string, SoloInstructionsAudit> = {};
  for (const row of rows) {
    const audit = soloInstructionsFromExportRow(row);
    if (audit) soloInstructions[String(row.SK).split("#")[3]] = audit;
  }
  const surveys = JSON.parse(read("surveys.json") ?? "{}") ?? {};
  // Server display records (contract 2.27.0); older exports have no display.json.
  const display = displayRecordsFromExport(JSON.parse(read("display.json") ?? "null"));
  const analysis = copyrightAnalysis(doc, events, records);
  // Typing audit (check S11): the same function as verify-sessions, from these events.
  const typing = auditHumanInput(events, meta, { member_id: member, env: origin.env ?? null, received_at: receivedTimesFromExport(read("event_times.jsonl")) });
  sessions.push({ member, session: sid, analysis, records, meta, surveys, instructionGuards, formProbes, soloInstructions, display, provenance, input: typing });
  console.log(`ok       ${relative(input, dir)}  (${analysis.total} sentences)`);
}

const byReason = Object.fromEntries(
  (Object.keys(EXCLUDE_REASONS) as ExcludeReason[]).map((r) => [r, excluded.filter((e) => e.reason === r).length]),
) as Record<ExcludeReason, number>;
const failed = byReason.replay_failed;

mkdirSync(output, { recursive: true });
const csv = (rows: string[]) => "\ufeff" + rows.join("\r\n") + "\r\n";
const cell = (v: string) => (/[",\r\n]/.test(v) ? `"${v.replaceAll('"', '""')}"` : v);
const EXCLUDED_COLUMNS = ["member", "session", "variant", "status", "replay_status", "reason", "detail"] as const;
writeFileSync(join(output, "copyright-sheet.csv"), csv(copyrightSheetRows(sessions)));
writeFileSync(join(output, "copyright-sessions.csv"), csv(copyrightSummaryRows(sessions)));
writeFileSync(
  join(output, "copyright-excluded.csv"),
  csv([EXCLUDED_COLUMNS.join(","), ...excluded.map((e) => EXCLUDED_COLUMNS.map((c) => cell(e[c])).join(","))]),
);
const run = {
  tool: "copyright-sheet",
  export_manifest_sha256: anchor,
  export: {
    env: origin.env ?? null,
    exported_at: origin.exported_at ?? null,
    git_sha: origin.git_sha ?? null,
    git_dirty: origin.git_dirty ?? null,
  },
  sheet: { ...checkout, analysis_version: COPYRIGHT_ANALYSIS_VERSION },
  counts: { exported, written: sessions.length, excluded: excluded.length, excluded_by_reason: byReason },
  exclude_reasons: EXCLUDE_REASONS,
  excluded,
};
writeFileSync(join(output, "copyright-run.json"), JSON.stringify(run, null, 2) + "\n");

console.log(`\nexport ${origin.env ?? "?"} at ${origin.exported_at ?? "?"} (server ${origin.git_sha ?? "unknown"}${origin.git_dirty ? ", uncommitted changes" : ""})`);
console.log(`export manifest sha256 ${anchor}; sheet at ${checkout.git_sha ?? "unknown"}${checkout.git_dirty ? " (uncommitted changes)" : ""}`);
console.log(
  `${exported} sessions exported: ${sessions.length} written, ${excluded.length} excluded (` +
    (Object.keys(byReason) as ExcludeReason[]).map((r) => `${r} ${byReason[r]}`).join(", ") +
    "; see copyright-excluded.csv)",
);
process.exit(failed ? 1 : 0);
