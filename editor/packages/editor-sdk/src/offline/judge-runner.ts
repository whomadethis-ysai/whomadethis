/** 32-B1: independent mock-executable Judge runner; no participant imports or AWS SDK. */
import canonicalize from "canonicalize";
import {sha256Json, sha256Text} from "../hash";
import {verifyBlindChapterPacket, type BlindPacket, type PacketSource} from "./chapter-packet";
import type {ChapterManifest} from "../chapter-analysis";
import {approvedInstructions, approvedInstructionsFor, DEFAULT_SETTINGS, JUDGE_METHODS, DIMENSIONS, MODEL_DEFAULTS, validateJudgment, validateModels, sealJudgment,
  type InferenceSettings, type JudgeMethod, type JudgeModel, type SealedJudgment, type JudgmentValidation} from "./judge-contract";
import type {B6Unit} from "./judge-b6";
import {aggregateCosts, estimateCost, validatePriceCards, PROVISIONAL_PRICES, UNKNOWN_USAGE, type CostEstimate, type PriceCard, type Usage} from "./judge-cost";

/** `b6` (B6 JOBs only): the exact model wire built by the vendored adapter; `packet` stays the V1 packet. */
export interface JudgeUnit {packet: BlindPacket; source: PacketSource; trust_digest: string; b6?: B6Unit}
export interface CallPlan {
  run_id: string; unit_id: string; chapter_id: string; document_id: string; packet_sha256: string;
  model: JudgeModel; repeat_index: 1 | 2; independent_call_id: string;
}
export interface RunPlan {
  schema: "chapter-judge-run-plan-v1"; run_id: string; calls: CallPlan[];
  documents: Record<string, {chapter_ids: string[]; selected_chapter_ids: string[]; complete: boolean}>;
  prompt_version: string; prompt_sha256: string; prompt_source_sha256: string;
  rubric_version: string; rubric_sha256: string; settings: InferenceSettings;
  /** Present only for a non-V1 method, so V1 plans keep their exact shape. */
  method?: JudgeMethod;
}
export interface ProviderRequest {
  independent_call_id: string; attempt_id: string; model: JudgeModel;
  system: string; packet_json: string; settings: InferenceSettings;
}
export interface ProviderReply {
  raw_response: unknown; text: string | null; usage: Usage; metadata: Record<string, unknown>;
  error?: {type: string; message: string; retryable: boolean};
}
export interface JudgeProvider {
  mode: "mock" | "bedrock-unconnected" | "bedrock";
  invoke(request: ProviderRequest, signal: AbortSignal): Promise<ProviderReply>;
}
export interface AttemptRecord {
  event: "attempt_finished" | "late_response"; runner_version: "chapter-judge-runner-v1";
  run_id: string; unit_id: string; chapter_id: string; document_id: string; packet_sha256: string;
  model_key: string; model_id: string; provider: string; target_provider: string; actual_model_id: string | null;
  region: string; execution_mode: JudgeProvider["mode"];
  independent_call_id: string; attempt_id: string; repeat_index: 1 | 2; retry_index: number;
  prompt_version: string; prompt_sha256: string; prompt_source_sha256: string; rubric_version: string; rubric_sha256: string;
  settings: InferenceSettings; request_sha256: string; requested_at: string; responded_at: string;
  raw_response: unknown; raw_response_sha256: string; parsed_response: unknown;
  expected_response_schema: "chapter-judge-rating-v1";
  validation: JudgmentValidation; judgment: SealedJudgment | null;
  uncertainty: Record<string, {state: string; explanation: string}> | null;
  usage: Usage; provider_metadata: Record<string, unknown>; cost: CostEstimate;
  error: {type: string; message: string; retryable: boolean} | null;
  status: "succeeded" | "invalid_response" | "failed" | "timeout" | "late_not_accepted";
}
export type AuditRecord = AttemptRecord | {event: "attempt_started"; call: CallPlan; attempt_id: string; retry_index: number;
  requested_at: string; request_sha256: string; prompt_sha256: string; rubric_sha256: string; settings: InferenceSettings};
interface RunOptions {
  run_id: string; prompt_source: string; models?: readonly JudgeModel[]; settings?: InferenceSettings;
  prices?: readonly PriceCard[]; max_retries?: number;
  /** Omitted or V1: the unchanged V1 plan. B6 needs every unit's `b6` wire. */
  method?: JudgeMethod;
}
const encode = (value: unknown) => {
  const text = canonicalize(value); if (text === undefined) throw Error("non-JSON research record"); return text;
};
export function planJudges(units: readonly JudgeUnit[], options: RunOptions): RunPlan {
  if (!options.run_id.trim() || !units.length) throw Error("run ID and verified units required");
  const models = options.models ?? MODEL_DEFAULTS;
  validateModels(models);
  validatePriceCards(options.prices ?? PROVISIONAL_PRICES);
  const settings = {...(options.settings ?? DEFAULT_SETTINGS)};
  if (Object.keys(settings).some(k => !["temperature", "max_tokens", "timeout_ms", "top_p"].includes(k))
    || !Number.isFinite(settings.temperature) || settings.temperature < 0 || settings.temperature > 1
    || !Number.isSafeInteger(settings.max_tokens) || settings.max_tokens < 1
    || !Number.isSafeInteger(settings.timeout_ms) || settings.timeout_ms < 1
    || (settings.top_p !== undefined && (!Number.isFinite(settings.top_p) || settings.top_p < 0 || settings.top_p > 1))) throw Error("invalid inference settings");
  const b6 = options.method === JUDGE_METHODS.B6;
  if (options.method !== undefined && options.method !== JUDGE_METHODS.V1 && !b6) throw Error("unknown_method");
  const instructions = b6 ? approvedInstructionsFor(JUDGE_METHODS.B6, options.prompt_source) : approvedInstructions(options.prompt_source);
  const documents: RunPlan["documents"] = {};
  const calls: CallPlan[] = []; const seen = new Set<string>();
  for (const unit of units) {
    verifyBlindChapterPacket(unit.packet, unit.source, unit.trust_digest);
    const p = unit.packet;
    if (seen.has(p.unit_id)) throw Error("duplicate Chapter unit"); seen.add(p.unit_id);
    // The B6 wire must be the adapter's bytes for this V1 packet; a V1 plan never carries one.
    if (b6 ? !unit.b6 || unit.b6.unit_id !== p.unit_id || sha256Text(unit.b6.wire) !== unit.b6.wire_sha256 : unit.b6 !== undefined) throw Error("wire_drift");
    const split = p.unit_id.lastIndexOf(":"); const document = p.unit_id.slice(0, split), chapter = p.unit_id.slice(split + 1);
    const allIds = unit.source.manifest.chapters.map(c => c.chapter_id);
    const d = documents[document] ??= {chapter_ids: allIds, selected_chapter_ids: [], complete: false};
    if (encode(d.chapter_ids) !== encode(allIds)) throw Error("inconsistent document Manifest");
    d.selected_chapter_ids.push(chapter); d.complete = d.selected_chapter_ids.length === allIds.length;
    for (const model of models) for (const repeat of [1, 2] as const) {
      calls.push({run_id: options.run_id, unit_id: p.unit_id, chapter_id: chapter, document_id: document,
        packet_sha256: p.packet_sha256, model: {...model}, repeat_index: repeat,
        independent_call_id: b6
          ? sha256Text(encode({run: options.run_id, method: JUDGE_METHODS.B6, packet: p.packet_sha256, wire: unit.b6!.wire_sha256,
            unit: p.unit_id, model, repeat, prompt: instructions.prompt_sha256, settings}))
          : sha256Text(encode({run: options.run_id, packet: p.packet_sha256, unit: p.unit_id,
            model, repeat, prompt: instructions.prompt_sha256, settings}))});
    }
  }
  return {schema: "chapter-judge-run-plan-v1", run_id: options.run_id, calls, documents,
    prompt_version: instructions.prompt_version, prompt_sha256: instructions.prompt_sha256, prompt_source_sha256: instructions.source_sha256,
    rubric_version: instructions.rubric_version, rubric_sha256: instructions.rubric_sha256, settings,
    ...(b6 ? {method: JUDGE_METHODS.B6} : {})};
}

/** Includes retries and failures; a late provider receipt replaces usage for the SAME attempt, never a repeat. */
export function summarizeJudgeCosts(records: readonly AuditRecord[], plan: RunPlan) {
  const latest = new Map<string, AttemptRecord>();
  const starts = new Map<string, Extract<AuditRecord, {event: "attempt_started"}>>();
  for (const r of records) {
    if (r.event === "attempt_started") starts.set(r.attempt_id, r);
    else if (r.event === "late_response" || latest.get(r.attempt_id)?.event !== "late_response") latest.set(r.attempt_id, r);
  }
  const unfinished = [...starts.values()].filter(s => !latest.has(s.attempt_id)).map(s => ({
    ...s.call, model_key: s.call.model.key, attempt_id: s.attempt_id, usage: UNKNOWN_USAGE, cost: estimateCost(s.call.model, UNKNOWN_USAGE),
  }));
  const summary = aggregateCosts([...latest.values(), ...unfinished]);
  return {...summary, documents: Object.fromEntries(Object.entries(plan.documents).map(([id, d]) => [id, {
    ...d, full_document_estimated_usd: d.complete ? summary.by_document[id]?.estimated_usd ?? null : null,
    selected_chapters: summary.by_document[id] ?? null,
  }]))};
}
export function estimateJudgePlan(plan: RunPlan, assumedUsage: Usage, prices: readonly PriceCard[] = PROVISIONAL_PRICES) {
  const rows = plan.calls.map(c => ({independent_call_id: c.independent_call_id, attempt_id: `${c.independent_call_id}:assumed`,
    unit_id: c.unit_id, document_id: c.document_id, model_key: c.model.key, usage: assumedUsage, cost: estimateCost(c.model, assumedUsage, prices)}));
  return {assumptions: assumedUsage, costs: aggregateCosts(rows), documents: plan.documents,
    interpretation: "hypothetical token assumptions; no API call or invoice"};
}
/** Pre-call estimate for every actual Manifest Chapter, even if a pilot selected only some. */
export function estimateManifestJudgeCost(manifest: ChapterManifest, usage: Usage, models: readonly JudgeModel[] = MODEL_DEFAULTS,
  prices: readonly PriceCard[] = PROVISIONAL_PRICES) {
  validateModels(models);
  const rows = manifest.chapters.flatMap(ch => models.flatMap(model => [1, 2].map(repeat => ({
    unit_id: ch.chapter_id, document_id: "manifest", model_key: model.key, independent_call_id: `${ch.chapter_id}/${model.key}/${repeat}`,
    attempt_id: `${ch.chapter_id}/${model.key}/${repeat}`, usage, cost: estimateCost(model, usage, prices),
  }))));
  return {manifest_chapters: manifest.chapters.length, assumptions: usage, costs: aggregateCosts(rows), hypothetical: true};
}

/** `wire` (B6 only) is sent byte for byte instead of the canonical V1 packet encoding. */
export function judgeRequest(call: CallPlan, packet: BlindPacket, system: string, settings: InferenceSettings, attemptId: string,
  wire?: string): ProviderRequest {
  return {independent_call_id: call.independent_call_id, attempt_id: attemptId,
    model: {...call.model}, system, packet_json: wire ?? encode(packet), settings: {...settings}};
}

export function finishJudgeAttempt(
  plan: RunPlan, call: CallPlan, packet: BlindPacket, request: ProviderRequest, reply: ProviderReply,
  mode: JudgeProvider["mode"], retry: number, requested: string, responded: string,
  prices: readonly PriceCard[], late = false,
): AttemptRecord {
  const attemptId = request.attempt_id;
  const requestHash = sha256Text(encode(request));
  const checked = reply.text === null ? {parsed: null, judgment: null, validation: {
    json: "fail" as const, schema: "not_checked" as const, citations: "not_checked" as const,
    semantic_relevance: "not_verified" as const, errors: ["no_response_text"],
  }} : validateJudgment(reply.text, packet);
  const error = reply.error ?? (checked.judgment ? null : {type: "invalid_response", message: checked.validation.errors.join(","), retryable: false});
  return {event: late ? "late_response" : "attempt_finished", runner_version: "chapter-judge-runner-v1",
    run_id: call.run_id, unit_id: call.unit_id, chapter_id: call.chapter_id, document_id: call.document_id, packet_sha256: call.packet_sha256,
    model_key: call.model.key, model_id: call.model.model_id, provider: mode === "mock" ? "scripted-mock" : call.model.provider,
    target_provider: call.model.provider, actual_model_id: null, region: call.model.region, execution_mode: mode,
    independent_call_id: call.independent_call_id, attempt_id: attemptId, repeat_index: call.repeat_index, retry_index: retry,
    prompt_version: plan.prompt_version, prompt_sha256: plan.prompt_sha256, prompt_source_sha256: plan.prompt_source_sha256,
    rubric_version: plan.rubric_version, rubric_sha256: plan.rubric_sha256, settings: {...plan.settings}, request_sha256: requestHash,
    requested_at: requested, responded_at: responded, raw_response: reply.raw_response,
    raw_response_sha256: sha256Text(encode(reply.raw_response)), parsed_response: checked.parsed, validation: checked.validation,
    expected_response_schema: "chapter-judge-rating-v1",
    judgment: !late && !error && checked.judgment ? sealJudgment(checked.judgment, packet,
      `${mode}:${call.model.model_id}:${call.model.region}`, call.repeat_index) : null,
    uncertainty: !late && !error && checked.judgment ? Object.fromEntries(DIMENSIONS.map(d => [d, {
      state: checked.judgment!.ratings[d] === "uncertain" ? "uncertain" : checked.judgment!.ratings[d] === "not_applicable" ? "not_applicable" : "rated_without_numeric_confidence",
      explanation: checked.judgment!.rationale[d].explanation,
    }])) : null,
    usage: reply.usage, provider_metadata: reply.metadata, cost: estimateCost(call.model, reply.usage, prices), error,
    status: late ? "late_not_accepted" : error?.type === "timeout" ? "timeout" : error?.type === "invalid_response" ? "invalid_response" : error ? "failed" : "succeeded"};
}

export async function runJudges(input: readonly JudgeUnit[], options: RunOptions & {
  provider: JudgeProvider; now?: () => string; on_record?: (record: AuditRecord) => void;
}) {
  // Freeze the actual payload before callbacks/providers can mutate caller-owned objects.
  const units = structuredClone(input);
  const plan = planJudges(units, options);
  const instructions = approvedInstructions(options.prompt_source);
  const prices = structuredClone(options.prices ?? PROVISIONAL_PRICES);
  const retryLimit = options.max_retries ?? 0;
  if (!Number.isSafeInteger(retryLimit) || retryLimit < 0 || retryLimit > 10) throw Error("invalid retry limit");
  const now = options.now ?? (() => new Date().toISOString());
  const records: AuditRecord[] = [];
  const emit = (r: AuditRecord) => {options.on_record?.(structuredClone(r)); records.push(structuredClone(r));};
  const final = [];
  const packets = new Map(units.map(u => [u.packet.unit_id, u.packet]));
  for (const call of plan.calls) {
    const packet = packets.get(call.unit_id)!;
    let last: AttemptRecord | null = null;
    for (let retry = 0; retry <= retryLimit; retry++) {
      const attemptId = `${call.independent_call_id}:${retry + 1}`;
      const request = judgeRequest(call, packet, instructions.system, plan.settings, attemptId);
      const requested = now(), requestHash = sha256Text(encode(request));
      emit({event: "attempt_started", call: structuredClone(call), attempt_id: attemptId, retry_index: retry,
        requested_at: requested, request_sha256: requestHash, prompt_sha256: plan.prompt_sha256, rubric_sha256: plan.rubric_sha256, settings: {...plan.settings}});
      const controller = new AbortController();
      let timedOut = false;
      const finish = (reply: ProviderReply, late: boolean) => finishJudgeAttempt(
        plan, call, packet, request, reply, options.provider.mode, retry, requested, now(), prices, late);
      const failure = (e: unknown): ProviderReply => ({raw_response: {error: e instanceof Error ? e.message : String(e)}, text: null,
        usage: structuredClone(UNKNOWN_USAGE), metadata: {}, error: {type: "provider_exception", message: e instanceof Error ? e.message : String(e), retryable: false}});
      let timer: ReturnType<typeof setTimeout> | undefined;
      const operation = Promise.resolve().then(() => options.provider.invoke(structuredClone(request), controller.signal)).catch(failure);
      const timeout = new Promise<ProviderReply>(resolve => {timer = setTimeout(() => {
        timedOut = true; controller.abort(); resolve({raw_response: null, text: null, usage: structuredClone(UNKNOWN_USAGE), metadata: {},
          error: {type: "timeout", message: "provider deadline exceeded; usage may still be billable", retryable: true}});
      }, plan.settings.timeout_ms);});
      operation.then(reply => {if (timedOut) emit(finish(reply, true));});
      const reply = await Promise.race([operation, timeout]);
      clearTimeout(timer);
      last = finish(reply, false); emit(last);
      if (!last.error?.retryable || retry === retryLimit) break;
    }
    final.push({independent_call_id: call.independent_call_id, unit_id: call.unit_id, model_key: call.model.key,
      repeat_index: call.repeat_index, attempt_id: last!.attempt_id, status: last!.status});
  }
  // A late receipt can arrive after the deadline/return. Never leave a stale cost snapshot.
  return {plan, records, final, get costs() {return summarizeJudgeCosts(records, plan);}};
}
