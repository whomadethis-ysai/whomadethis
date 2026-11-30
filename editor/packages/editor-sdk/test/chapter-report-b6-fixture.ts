/**
 * Scripted B6 (judge-b6-pnoexample-2x2) Judge run for the local report. Never invokes a remote provider.
 *
 * The export is the synthetic v7 session of test/fixtures/judge-b6 (invented text). Wires, B0 and
 * every verdict come from the vendored Python adapter (`<server venv python> -I -B adapter.py`),
 * exactly as the worker gets them; records are finishJudgeAttemptB6 output in the judge-run layout
 * of chapter-report-fixture.ts (plan, instructions, attempts.jsonl, final, costs, prices, packets,
 * private-source-audit). The V1 fixture file stays as it is.
 */
import {cpSync, mkdirSync, readFileSync, writeFileSync} from "node:fs";
import {dirname, join} from "node:path";
import canonicalize from "canonicalize";
import {sha256Text} from "../src/hash";
import {approvedInstructionsFor, DEFAULT_SETTINGS, DIMENSIONS, JUDGE_METHODS} from "../src/offline/judge-contract";
import {finishJudgeAttemptB6} from "../src/offline/judge-b6";
import {MOCK_USAGE} from "../src/offline/judge-providers";
import {PROVISIONAL_PRICES} from "../src/offline/judge-cost";
import {judgeRequest, planJudges, summarizeJudgeCosts, type AuditRecord, type JudgeUnit} from "../src/offline/judge-runner";
import {buildB6Sync, localAdapterPaths, validateB6Sync} from "../tools/bottom-up-adapter";
import {packetsFromVerifiedFiles, readVerifiedExport} from "../tools/chapter-packet-source";

const SDK = new URL("..", import.meta.url).pathname;
export const B6_EXPORT = join(SDK, "test/fixtures/judge-b6/export");
export const B6_PROMPT_PATH = join(SDK, "../../../server/backend/judge_worker/bottom_up/handoff/prompts/P-noexample.system.txt");

/** A B6 answer citing alias D (the document) with the target chapter's first characters; optionally fenced or forged. */
export function b6Answer(wire: string, kind: "raw" | "fenced" | "forged" = "fenced") {
  const packet = JSON.parse(wire);
  const quote = kind === "forged" ? "합성 답변에 없는 인용" : String(packet.chapters[packet.target_chapter]).slice(0, 8);
  const text = JSON.stringify({ratings: Object.fromEntries(DIMENSIONS.map(d => [d, "3"])),
    rationale: Object.fromEntries(DIMENSIONS.map(d => [d, {evidence_id: "D", quote, explanation: "합성 답변의 근거."}]))});
  return kind === "fenced" ? "```json\n" + text + "\n```" : text;
}

/** Writes {exportDir, exportHash, judgeRun} under `root`; `answer` picks the reply per call (default: all fenced). */
export function writeB6ReportFixture(root: string,
  answer: (call: {unit_index: number; model_key: string; repeat_index: number}) => "raw" | "fenced" | "forged" = () => "fenced") {
  mkdirSync(root, {mode: 0o700});
  const exportDir = join(root, "export"), judgeRun = join(root, "judge-run");
  cpSync(B6_EXPORT, exportDir, {recursive: true});
  const exportHash = sha256Text(readFileSync(join(exportDir, "manifest.json"), "utf8"));
  const save = (name: string, text: string) => {
    mkdirSync(dirname(name), {recursive: true, mode: 0o700});
    writeFileSync(name, text, {flag: "wx", mode: 0o600});
  };
  const json = (v: unknown) => JSON.stringify(v) + "\n";
  const batch = packetsFromVerifiedFiles(readVerifiedExport(exportDir, exportHash), exportHash)[0];
  const [member, sid] = batch.audit.source_directory.split("/");
  const units: JudgeUnit[] = batch.packets.map(packet => ({packet, source: batch.source, trust_digest: batch.audit.source_sha256}));
  const paths = localAdapterPaths();
  const built = buildB6Sync({export_dir: exportDir, manifest_sha256: exportHash, member, sid,
    v1: units.map(u => ({unit_id: u.packet.unit_id, packet_json: canonicalize(u.packet)!, packet_sha256: u.packet.packet_sha256}))}, paths);
  units.forEach((u, i) => {u.b6 = built[i];});
  const prompt = readFileSync(B6_PROMPT_PATH, "utf8");
  const instructions = approvedInstructionsFor(JUDGE_METHODS.B6, prompt);
  const plan = planJudges(units, {run_id: "synthetic-report-b6", prompt_source: prompt, method: JUDGE_METHODS.B6,
    settings: {...DEFAULT_SETTINGS}, prices: PROVISIONAL_PRICES});
  const now = "2026-11-29T00:00:00Z";
  const records: AuditRecord[] = [];
  const final = [];
  for (const call of plan.calls) {
    const index = units.findIndex(u => u.packet.unit_id === call.unit_id);
    const unit = units[index];
    const attemptId = `${call.independent_call_id}:1`;
    const request = judgeRequest(call, unit.packet, instructions.system, plan.settings, attemptId, unit.b6!.wire);
    records.push({event: "attempt_started", call: structuredClone(call), attempt_id: attemptId, retry_index: 0,
      requested_at: now, request_sha256: sha256Text(canonicalize(request)!), prompt_sha256: plan.prompt_sha256,
      rubric_sha256: plan.rubric_sha256, settings: {...plan.settings}});
    const text = b6Answer(unit.b6!.wire, answer({unit_index: index, model_key: call.model.key, repeat_index: call.repeat_index}));
    const verdict = validateB6Sync(unit.b6!, text, paths);
    const record = finishJudgeAttemptB6(plan, call, unit, request,
      {text, raw_response: {text, scripted_mock_not_llm: true}, usage: MOCK_USAGE, metadata: {}},
      verdict, 1, "mock", 0, now, now, PROVISIONAL_PRICES);
    records.push(record);
    final.push({independent_call_id: call.independent_call_id, unit_id: call.unit_id, model_key: call.model.key,
      repeat_index: call.repeat_index, attempt_id: record.attempt_id, status: record.status});
  }
  for (const u of units) save(join(judgeRun, "packets", u.packet.unit_id.replaceAll(":", "-") + ".json"), json(u.packet));
  save(join(judgeRun, "private-source-audit", "0.json"), json(batch.audit));
  for (const [name, value] of Object.entries({plan, final, costs: summarizeJudgeCosts(records, plan), instructions,
    prices: PROVISIONAL_PRICES})) save(join(judgeRun, "judge", name + ".json"), json(value));
  save(join(judgeRun, "judge", "attempts.jsonl"), records.map(json).join(""));
  return {exportDir, exportHash, judgeRun, units: units.length};
}
