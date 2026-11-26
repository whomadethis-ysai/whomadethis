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
 *                                    exposure_uncertain (contract 2.27.0, SDK src/exposure.ts)
 * Both are UTF-8 with a BOM so spreadsheet apps read the Korean text. A session whose replay
 * does not reproduce its final document is left out and reported (exit code 1).
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { aiRecordFromExportRow } from "../packages/editor-sdk/src/ai-record";
import {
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
import { manifestMismatches, sessionDirs, sessionReader } from "./export-dir.mts";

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

const badFiles = manifestMismatches(input);
if (badFiles.length) {
  console.error(`manifest mismatch: ${badFiles.join(", ")}`);
  process.exit(1);
}

const jsonl = (text: string | null) => (text ?? "").split("\n").filter(Boolean).map((l) => JSON.parse(l));
const sessions: CopyrightSheetSession[] = [];
let failed = 0;
for (const { member, sid, dir } of sessionDirs(input)) {
  const read = sessionReader(dir);
  const meta = JSON.parse(read("meta.json")!);
  if (!isCopyrightVariant(meta.variant) || !meta.final_doc_sha256) continue;
  const events = jsonl(read("events.jsonl")) as CowriteEvent[];
  const replayed = replay(events, editorSchema());
  const doc = replayed.doc.toJSON();
  if (replayed.error || sha256Json(doc) !== meta.final_doc_sha256) {
    failed++;
    console.log(`skipped  ${relative(input, dir)}  (${replayed.error ?? "final document hash differs"})`);
    continue;
  }
  // ai.jsonl also holds the RES#n rows (raw model answers); only REQ rows are requests
  // (same as audit/chapter.ts). A RES row would replace its request without the selection.
  const rows = (jsonl(read("ai.jsonl")) as Record<string, unknown>[]).filter((row) => String(row.SK).endsWith("#REQ"));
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
  sessions.push({ member, session: sid, analysis, records, meta, surveys, instructionGuards, formProbes, soloInstructions, display });
  console.log(`ok       ${relative(input, dir)}  (${analysis.total} sentences)`);
}

mkdirSync(output, { recursive: true });
const csv = (rows: string[]) => "﻿" + rows.join("\r\n") + "\r\n";
writeFileSync(join(output, "copyright-sheet.csv"), csv(copyrightSheetRows(sessions)));
writeFileSync(join(output, "copyright-sessions.csv"), csv(copyrightSummaryRows(sessions)));
console.log(`\n${sessions.length} sessions written, ${failed} skipped (replay failed)`);
process.exit(failed ? 1 : 0);
