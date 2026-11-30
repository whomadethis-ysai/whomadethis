import {readFileSync, realpathSync} from "node:fs";
import {join} from "node:path";
import {createHash} from "node:crypto";
import {sha256Json} from "../src/hash";
import canonicalize from "canonicalize";
import {approvedInstructions, approvedInstructionsFor, isJudgeMethod, JUDGE_METHODS, sealJudgment, validateJudgment,
  type JudgeMethod} from "../src/offline/judge-contract";
import {B6_RECORD_FIELDS, B6_RECORD_VERSION, B6_VALIDATOR_VERSION, B6_VENDOR_PACKAGE_FILES_SHA256, B6_WIRE_SCHEMA,
  b6Validation, type B6RecordFields} from "../src/offline/judge-b6";
import {estimateCost, validatePriceCards, type PriceCard} from "../src/offline/judge-cost";
import {planJudges, summarizeJudgeCosts, type AuditRecord, type AttemptRecord, type JudgeUnit, type RunPlan, type runJudges} from "../src/offline/judge-runner";
import {buildB6Sync, localAdapterPaths, validateB6Sync, type AdapterPaths} from "./bottom-up-adapter";
import {packetsFromVerifiedFiles} from "./chapter-packet-export";

type Batch = ReturnType<typeof packetsFromVerifiedFiles>[number];
type Final = Awaited<ReturnType<typeof runJudges>>["final"][number];
const same = (a: unknown, b: unknown) => sha256Json(a) === sha256Json(b);
function requireMatch(condition: unknown, message: string): asserts condition {
  if (!condition) throw Error(message);
}

/**
 * B6 runs only: the verified export the B6 wires are rebuilt from (the same bytes the worker used)
 * and the interpreter that runs the vendored adapter (--python / JUDGE_B6_PYTHON, default server venv).
 */
export interface B6Source {exportDir: string; exportHash: string; python?: string}
const B6_PROMPT = new URL("../../../../server/backend/judge_worker/bottom_up/handoff/prompts/P-noexample.system.txt", import.meta.url);

/**
 * The plan names the method; a plan without `method` is V1 and takes the V1 path unchanged. B6 runs
 * rebuild every wire through the adapter, require v2 records bound to that wire and re-run the
 * adapter's dual() on each final reply. Unknown methods or record versions throw.
 */
export function loadJudgeRun(directory: string, batches: Batch[], b6Source?: B6Source) {
  const root = realpathSync(directory);
  const fileHashes: Record<string, string> = {};
  function read(path: string) {
    const full = join(root, path);
    requireMatch(realpathSync(full) === full, "unsafe Judge input path");
    const bytes = readFileSync(full);
    fileHashes[path] = createHash("sha256").update(bytes).digest("hex");
    return bytes.toString("utf8");
  }
  const json = <T>(name: string): T => JSON.parse(read(name));
  const plan = json<RunPlan>("judge/plan.json");
  const method: JudgeMethod = Object.hasOwn(plan, "method") ? plan.method as JudgeMethod : JUDGE_METHODS.V1;
  requireMatch(isJudgeMethod(method), "unknown Judge method");
  const b6 = method === JUDGE_METHODS.B6;
  const approvedPrompt = b6 ? readFileSync(B6_PROMPT, "utf8")
    : readFileSync(new URL("../../../scripts/experiments/issue15/JUDGE_PROMPT_V1.md", import.meta.url), "utf8");
  const instructions = b6 ? approvedInstructionsFor(method, approvedPrompt) : approvedInstructions(approvedPrompt);
  requireMatch(same(json("judge/instructions.json"), instructions), "Prompt/rubric instructions mismatch");
  const prices = json<PriceCard[]>("judge/prices.json");
  validatePriceCards(prices);
  const packetByUnit = new Map(batches.flatMap(b => b.packets.map(packet => [packet.unit_id, {packet, batch: b}] as const)));
  requireMatch(packetByUnit.size === batches.flatMap(b => b.packets).length, "duplicate export unit ID");
  const selected = [...new Set(plan.calls.map(c => c.unit_id))];
  const models = [...new Map(plan.calls.map(c => [c.model.key, c.model])).values()];
  const units: JudgeUnit[] = selected.map(id => {
    const found = packetByUnit.get(id);
    requireMatch(found, "Judge unit absent from verified export");
    const packetName = id.replaceAll(":", "-");
    requireMatch(same(json(`packets/${packetName}.json`), found.packet), "Judge packet hash mismatch");
    return {packet: found.packet, source: found.batch.source, trust_digest: found.batch.audit.source_sha256};
  });
  const selectedBatches = batches.filter(b => b.packets.some(p => selected.includes(p.unit_id)));
  selectedBatches.forEach((b, i) => requireMatch(same(json(`private-source-audit/${i}.json`), b.audit), "Private Audit mismatch"));
  const adapter = b6 ? localAdapterPaths(b6Source?.python) : null;
  if (b6) attachB6Wires(units, selectedBatches, b6Source, adapter!);
  const rebuilt = planJudges(units, {run_id: plan.run_id, prompt_source: approvedPrompt, models, settings: plan.settings, prices,
    ...(b6 ? {method} : {})});
  requireMatch(same(rebuilt, plan), "Judge plan identity, model, Prompt or Rubric mismatch");

  const calls = new Map(plan.calls.map(c => [c.independent_call_id, c]));
  const starts = new Map<string, Extract<AuditRecord, {event: "attempt_started"}>>();
  const finished = new Map<string, AttemptRecord>();
  const late = new Set<string>();
  const latest = new Map<string, string>();
  const records: AuditRecord[] = read("judge/attempts.jsonl").split(/\r?\n/).filter(Boolean).map(line => JSON.parse(line));
  const unitById = new Map(units.map(u => [u.packet.unit_id, u]));
  for (const r of records) {
    if (r.event === "attempt_started") {
      requireMatch(!Object.hasOwn(r, "record_version") && !Object.hasOwn(r, "method"), "unknown Judge record version");
      const call = calls.get(r.call.independent_call_id);
      requireMatch(call && same(call, r.call), "unplanned attempt");
      const packet = packetByUnit.get(call.unit_id)!.packet;
      // Canonicalize the packet exactly as the runner did for the request envelope; B6 sent the adapter's wire.
      const packetJson = b6 ? unitById.get(call.unit_id)!.b6!.wire : canonicalize(packet)!;
      const requestHash = sha256Json({independent_call_id: call.independent_call_id, attempt_id: r.attempt_id,
        model: call.model, system: instructions.system, packet_json: packetJson, settings: plan.settings});
      const previousId = latest.get(call.independent_call_id);
      const previous = previousId ? finished.get(previousId) : undefined;
      requireMatch(!starts.has(r.attempt_id) && Number.isInteger(r.retry_index) && r.retry_index >= 0 && r.retry_index <= 10
        && r.attempt_id === `${call.independent_call_id}:${r.retry_index + 1}`
        && (r.retry_index === 0 ? !previousId : previous?.error?.retryable && previous.retry_index === r.retry_index - 1
          && (previous.status === "timeout" || previous.status === "failed"))
        && r.request_sha256 === requestHash && r.prompt_sha256 === plan.prompt_sha256
        && r.rubric_sha256 === plan.rubric_sha256 && same(r.settings, plan.settings), "invalid attempt start or retry lineage");
      starts.set(r.attempt_id, r);
      latest.set(call.independent_call_id, r.attempt_id);
      continue;
    }
    requireMatch(r.event === "attempt_finished" || r.event === "late_response", "unexpected audit event");
    const start = starts.get(r.attempt_id);
    requireMatch(start, "attempt lacks start");
    const c = start.call;
    // V1 records carry no version key; B6 records are exactly v2 and bound to the rebuilt wire.
    if (b6) requireB6Record(r as AttemptRecord & Partial<B6RecordFields>, unitById.get(c.unit_id)!);
    else requireMatch(!Object.hasOwn(r, "record_version") && !Object.hasOwn(r, "method"), "unknown Judge record version");
    requireMatch(r.run_id === plan.run_id && r.unit_id === c.unit_id && r.document_id === c.document_id
      && r.chapter_id === c.chapter_id && r.packet_sha256 === c.packet_sha256 && r.independent_call_id === c.independent_call_id
      && r.model_key === c.model.key && r.model_id === c.model.model_id && r.region === c.model.region
      && r.target_provider === c.model.provider && r.repeat_index === c.repeat_index && r.retry_index === start.retry_index
      && r.request_sha256 === start.request_sha256 && r.requested_at === start.requested_at
      && r.prompt_version === plan.prompt_version && r.prompt_sha256 === plan.prompt_sha256
      && r.prompt_source_sha256 === plan.prompt_source_sha256 && r.rubric_version === plan.rubric_version
      && r.rubric_sha256 === plan.rubric_sha256 && same(r.settings, plan.settings)
      && r.runner_version === "chapter-judge-runner-v1" && r.expected_response_schema === "chapter-judge-rating-v1",
    "attempt identity, model or Prompt/Rubric mismatch");
    requireMatch(r.raw_response_sha256 === sha256Json(r.raw_response) && same(r.cost, estimateCost(c.model, r.usage, prices)),
      "attempt raw hash or cost mismatch");
    requireMatch(r.actual_model_id === null && (
      (r.execution_mode === "mock" && r.provider === "scripted-mock" && r.usage.source !== "provider") ||
      (r.execution_mode === "bedrock-unconnected" && r.provider === c.model.provider && r.status !== "succeeded" && r.usage.source === "unknown")
    ), "unsupported Judge execution provenance");
    if (r.event === "late_response") {
      requireMatch(finished.get(r.attempt_id)?.status === "timeout" && !late.has(r.attempt_id) &&
        r.status === "late_not_accepted" && !r.judgment, "invalid late response");
      late.add(r.attempt_id);
      continue;
    }
    const expectedStatus = !r.error ? "succeeded" : r.error.type === "timeout" ? "timeout"
      : r.error.type === "invalid_response" ? "invalid_response" : "failed";
    requireMatch(!finished.has(r.attempt_id) && r.status === expectedStatus &&
      (r.status === "succeeded" || r.judgment === null), "duplicate or invalid finished attempt");
    finished.set(r.attempt_id, r);
  }
  const modeSet = new Set(records.flatMap(r => r.event === "attempt_started" ? [] : [r.execution_mode]));
  requireMatch(modeSet.size <= 1, "mixed Judge execution modes");
  const executionMode = [...modeSet][0] ?? "unknown";
  const final = new Map<string, AttemptRecord>();
  for (const f of json<Final[]>("judge/final.json")) {
    const r = finished.get(f.attempt_id);
    requireMatch(r && !final.has(f.independent_call_id) && latest.get(f.independent_call_id) === f.attempt_id
      && f.independent_call_id === r.independent_call_id && f.unit_id === r.unit_id && f.model_key === r.model_key
      && f.repeat_index === r.repeat_index && f.status === r.status, "final does not select the last finished attempt");
    final.set(f.independent_call_id, r);
  }

  const provenance = new Map<string, {
    ratings: NonNullable<AttemptRecord["judgment"]>["ratings"] | null;
    rationale: NonNullable<AttemptRecord["judgment"]>["rationale"] | null;
    status: string; validation: AttemptRecord["validation"]; raw_response_sha256: string; response_sha256: string | null;
  }>();
  for (const [id, r] of final) {
    const packet = packetByUnit.get(r.unit_id)!.packet;
    const result = {ratings: null, rationale: null, status: r.status as string, validation: r.validation,
      raw_response_sha256: r.raw_response_sha256, response_sha256: null};
    if (b6) {provenance.set(id, b6Provenance(r as AttemptRecord & B6RecordFields, unitById.get(r.unit_id)!, adapter!, result)); continue;}
    if (r.status !== "succeeded") {provenance.set(id, result); continue;}
    const raw = r.raw_response as {text?: unknown} | null;
    const responseText = typeof raw === "string" ? raw : raw?.text;
    const checked = validateJudgment(typeof responseText === "string" ? responseText : "", packet);
    const sealed = checked.judgment && sealJudgment(checked.judgment, packet,
      `${r.execution_mode}:${r.model_id}:${r.region}`, r.repeat_index);
    const valid = sealed && same(sealed, r.judgment) && same(checked.parsed, r.parsed_response)
      && same(checked.validation, r.validation);
    provenance.set(id, {...result, status: valid ? "succeeded" : checked.validation.citations === "fail" ? "citation_failure" : "judge_invalid",
      validation: checked.validation, ratings: valid ? sealed.ratings : null, rationale: valid ? sealed.rationale : null,
      response_sha256: valid ? sealed.response_sha256 : null});
  }
  const costs = summarizeJudgeCosts(records, plan);
  const stored = json("judge/costs.json");
  // A late receipt can make the saved snapshot stale. The journal is authoritative for cost.
  const costSnapshotMatches = same(costs, stored);
  return {plan, method, executionMode, models, records, final, provenance, costs, costSnapshotMatches, fileHashes,
    packetFormat: b6 ? "B6" as const : "V1" as const, validatorVersion: b6 ? B6_VALIDATOR_VERSION : null,
    priceProvenance: prices.map(p => ({model_id: p.model_id, region: p.region, version: p.version,
      status: p.status, sha256: sha256Json(p)}))};
}

type Provenance = {
  ratings: NonNullable<AttemptRecord["judgment"]>["ratings"] | null;
  rationale: NonNullable<AttemptRecord["judgment"]>["rationale"] | null;
  status: string; validation: AttemptRecord["validation"]; raw_response_sha256: string; response_sha256: string | null;
};

/** One adapter build per session: B0 and the exact wire from the same verified export and V1 packets. */
function attachB6Wires(units: JudgeUnit[], batches: Batch[], source: B6Source | undefined,
  paths: AdapterPaths) {
  requireMatch(source, "B6 Judge run needs its verified export");
  const byId = new Map(units.map(u => [u.packet.unit_id, u]));
  for (const batch of batches) {
    const [member, sid] = batch.audit.source_directory.split("/");
    const v1 = batch.packets.map(packet => ({unit_id: packet.unit_id, packet_json: canonicalize(packet)!, packet_sha256: packet.packet_sha256}));
    const built = buildB6Sync({export_dir: source.exportDir, manifest_sha256: source.exportHash, member, sid, v1}, paths);
    built.forEach(b => {const unit = byId.get(b.unit_id); if (unit) unit.b6 = b;});
  }
  requireMatch(units.every(u => u.b6), "B6 wire absent for a Judge unit");
}

/** Exactly the v2 key set the worker writes (judge-b6.ts), bound to this unit's rebuilt wire and B0. */
function requireB6Record(r: AttemptRecord & Partial<B6RecordFields>, unit: JudgeUnit) {
  requireMatch(r.record_version === B6_RECORD_VERSION, "unknown Judge record version");
  const b6 = unit.b6!;
  requireMatch(B6_RECORD_FIELDS.every(k => Object.hasOwn(r, k)) && r.method === JUDGE_METHODS.B6 && r.packet_format === "B6"
    && r.wire_schema === B6_WIRE_SCHEMA && r.validator_version === B6_VALIDATOR_VERSION
    && r.vendor_package_files_sha256 === B6_VENDOR_PACKAGE_FILES_SHA256 && r.verdict_mode === "SINGLE_FENCE_NORMALIZED",
  "B6 record method or validator mismatch");
  requireMatch(r.wire_sha256 === b6.wire_sha256 && r.wire_bytes === b6.wire_bytes && r.b0_sha256 === b6.b0_sha256, "B6 wire drift");
}

/**
 * dual() again on the stored reply text: both modes, the normalization, the verdict, the alias
 * mapping, the V1 re-validation of the mapped judgment and its V1 seal must all match the record.
 * A recorded success that does not survive this is not counted (V1: citation_failure / judge_invalid).
 */
function b6Provenance(r: AttemptRecord & B6RecordFields, unit: JudgeUnit, paths: AdapterPaths,
  result: Provenance): Provenance {
  const raw = r.raw_response as {text?: unknown} | string | null;
  const text = typeof raw === "string" ? raw : typeof raw?.text === "string" ? raw.text : null;
  if (r.status !== "succeeded" && r.status !== "invalid_response") return result;
  const verdict = validateB6Sync(unit.b6!, text, paths);
  const dualMatches = same(verdict.dual.RAW_STRICT, r.dual_modes.RAW_STRICT)
    && same(verdict.dual.SINGLE_FENCE_NORMALIZED, r.dual_modes.SINGLE_FENCE_NORMALIZED)
    && same(verdict.dual.normalization, r.normalization) && verdict.raw_text_sha256 === r.response_text_sha256
    && verdict.raw_text_bytes === r.response_text_bytes && same(b6Validation(verdict), r.validation);
  if (r.status !== "succeeded") {
    // A recorded rejection must be what dual() says now; a verdict that holds is never invalid_response.
    requireMatch(dualMatches && !verdict.verdict, "B6 validation record mismatch");
    return result;
  }
  const checked = verdict.verdict && verdict.mapped ? validateJudgment(JSON.stringify(verdict.mapped), unit.packet) : null;
  const sealed = checked?.judgment && sealJudgment(checked.judgment, unit.packet,
    `${r.execution_mode}:${r.model_id}:${r.region}`, r.repeat_index);
  const valid = dualMatches && sealed && same(sealed, r.judgment) && same(verdict.mapped, r.parsed_response);
  return {...result, status: valid ? "succeeded" : checked?.validation.citations === "fail" ? "citation_failure" : "judge_invalid",
    validation: r.validation, ratings: valid ? sealed.ratings : null, rationale: valid ? sealed.rationale : null,
    response_sha256: valid ? sealed.response_sha256 : null};
}
