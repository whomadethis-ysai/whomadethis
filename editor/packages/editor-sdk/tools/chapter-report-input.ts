import {readFileSync, realpathSync} from "node:fs";
import {join} from "node:path";
import {createHash} from "node:crypto";
import {sha256Json} from "../src/hash";
import canonicalize from "canonicalize";
import {approvedInstructions, sealJudgment, validateJudgment} from "../src/offline/judge-contract";
import {estimateCost, validatePriceCards, type PriceCard} from "../src/offline/judge-cost";
import {planJudges, summarizeJudgeCosts, type AuditRecord, type AttemptRecord, type RunPlan, type runJudges} from "../src/offline/judge-runner";
import {packetsFromVerifiedFiles} from "./chapter-packet-export";

type Batch = ReturnType<typeof packetsFromVerifiedFiles>[number];
type Final = Awaited<ReturnType<typeof runJudges>>["final"][number];
const same = (a: unknown, b: unknown) => sha256Json(a) === sha256Json(b);
function requireMatch(condition: unknown, message: string): asserts condition {
  if (!condition) throw Error(message);
}

export function loadJudgeRun(directory: string, batches: Batch[]) {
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
  const approvedPrompt = readFileSync(new URL("../../../scripts/experiments/issue15/JUDGE_PROMPT_V1.md", import.meta.url), "utf8");
  const instructions = approvedInstructions(approvedPrompt);
  requireMatch(same(json("judge/instructions.json"), instructions), "Prompt/rubric instructions mismatch");
  const prices = json<PriceCard[]>("judge/prices.json");
  validatePriceCards(prices);
  const packetByUnit = new Map(batches.flatMap(b => b.packets.map(packet => [packet.unit_id, {packet, batch: b}] as const)));
  requireMatch(packetByUnit.size === batches.flatMap(b => b.packets).length, "duplicate export unit ID");
  const selected = [...new Set(plan.calls.map(c => c.unit_id))];
  const models = [...new Map(plan.calls.map(c => [c.model.key, c.model])).values()];
  const units = selected.map(id => {
    const found = packetByUnit.get(id);
    requireMatch(found, "Judge unit absent from verified export");
    const packetName = id.replaceAll(":", "-");
    requireMatch(same(json(`packets/${packetName}.json`), found.packet), "Judge packet hash mismatch");
    return {packet: found.packet, source: found.batch.source, trust_digest: found.batch.audit.source_sha256};
  });
  const selectedBatches = batches.filter(b => b.packets.some(p => selected.includes(p.unit_id)));
  selectedBatches.forEach((b, i) => requireMatch(same(json(`private-source-audit/${i}.json`), b.audit), "Private Audit mismatch"));
  const rebuilt = planJudges(units, {run_id: plan.run_id, prompt_source: approvedPrompt, models, settings: plan.settings, prices});
  requireMatch(same(rebuilt, plan), "Judge plan identity, model, Prompt or Rubric mismatch");

  const calls = new Map(plan.calls.map(c => [c.independent_call_id, c]));
  const starts = new Map<string, Extract<AuditRecord, {event: "attempt_started"}>>();
  const finished = new Map<string, AttemptRecord>();
  const late = new Set<string>();
  const latest = new Map<string, string>();
  const records: AuditRecord[] = read("judge/attempts.jsonl").split(/\r?\n/).filter(Boolean).map(line => JSON.parse(line));
  for (const r of records) {
    if (r.event === "attempt_started") {
      const call = calls.get(r.call.independent_call_id);
      requireMatch(call && same(call, r.call), "unplanned attempt");
      const packet = packetByUnit.get(call.unit_id)!.packet;
      // Canonicalize the packet exactly as the runner did for the request envelope.
      const packetJson = canonicalize(packet)!;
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
  return {plan, executionMode, models, records, final, provenance, costs, costSnapshotMatches, fileHashes,
    priceProvenance: prices.map(p => ({model_id: p.model_id, region: p.region, version: p.version,
      status: p.status, sha256: sha256Json(p)}))};
}
