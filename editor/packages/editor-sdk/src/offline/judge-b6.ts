/**
 * B6 (P-noexample) Judge records. Pure: no Node imports, no model calls.
 *
 * The B6 wire, its B0 base and the reduced receipt come from the vendored Python handoff
 * (server/backend/judge_worker/bottom_up/adapter.py `build`); every reply goes through the same
 * adapter's `validate`, which runs phase1_validation.dual() unchanged. Here the verdict
 * (SINGLE_FENCE_NORMALIZED.strict_valid) is turned into a V1-shaped attempt: the mapped judgment
 * (B6 aliases already replaced by V1 EV: ids) must also pass the V1 validateJudgment against the
 * V1 packet, and is sealed with that V1 packet, so publication and reports keep V1 semantics.
 */
import {sha256Text} from "../hash";
import {DIMENSIONS, JUDGE_METHODS, type Judgment, type JudgmentValidation} from "./judge-contract";
import type {PriceCard} from "./judge-cost";
import {finishJudgeAttempt, type AttemptRecord, type CallPlan, type JudgeProvider, type JudgeUnit, type ProviderReply,
  type ProviderRequest, type RunPlan} from "./judge-runner";

export const B6_RECORD_VERSION = "judge-call-record-v2";
export const B6_WIRE_SCHEMA = "chapter-bottom-up-optimization-v1";
export const B6_VALIDATOR_VERSION = "chapter-judge-validator-b6-fence1-v1";
/** package-files.json of the vendored handoff (judge_worker/bottom_up/VENDOR.json). */
export const B6_VENDOR_PACKAGE_FILES_SHA256 = "762f18bcbf4e6638b96332ad6de731e8568df2d6d6d4f59ab44c15e534ff353f";

/** One Chapter as the adapter built it. b0 and receipt stay in memory; records keep hashes only. */
export interface B6Unit {
  unit_id: string; unit: string;
  wire: string; wire_sha256: string; wire_bytes: number;
  b0: string; b0_sha256: string;
  receipt: unknown;
}

/** One dual() mode: codes, flags and ratings only (phase1_validation.mode). */
export interface DualMode {
  json: "pass" | "fail" | "not_checked";
  format: "pass" | "fail" | "not_checked";
  strict_valid: boolean | null;
  issues: string[];
  citation_by_dimension: Record<string, string>;
  ratings: Record<string, unknown> | null;
}
export interface Normalization {applied: boolean; normalized_text_sha256: string | null; normalized_text_bytes: number | null}
export interface AdapterVerdict {
  validator_version: string;
  raw_text_sha256: string | null; raw_text_bytes: number | null;
  dual: {RAW_STRICT: DualMode; SINGLE_FENCE_NORMALIZED: DualMode; normalization: Normalization};
  verdict: boolean;
  mapped: Judgment | null;
}

export interface B6RecordFields {
  record_version: typeof B6_RECORD_VERSION;
  method: typeof JUDGE_METHODS.B6;
  packet_format: "B6";
  wire_schema: typeof B6_WIRE_SCHEMA;
  wire_sha256: string; wire_bytes: number; b0_sha256: string;
  vendor_package_files_sha256: string;
  response_text_sha256: string | null; response_text_bytes: number | null; text_block_count: number;
  validator_version: string;
  normalization: Normalization;
  dual_modes: {RAW_STRICT: DualMode; SINGLE_FENCE_NORMALIZED: DualMode};
  verdict_mode: "SINGLE_FENCE_NORMALIZED";
}
export type B6AttemptRecord = AttemptRecord & B6RecordFields;
/** The v2 fields a B6 CallRecord adds to the V1 key set (contract/judge-worker/scenarios.jsonl pins it). */
export const B6_RECORD_FIELDS = ["record_version", "method", "packet_format", "wire_schema", "wire_sha256", "wire_bytes",
  "b0_sha256", "vendor_package_files_sha256", "response_text_sha256", "response_text_bytes", "text_block_count",
  "validator_version", "normalization", "dual_modes", "verdict_mode"] as const;

/** A B6 attempt whose reply never reached a verdict because the validate child failed (judge-worker-run). */
export const B6_VALIDATE_ERROR = "b6_validate_error";

/** phase1_validation.empty_mode(): nothing checked. */
const emptyMode = (): DualMode => ({json: "not_checked", format: "not_checked", strict_valid: null, issues: [],
  citation_by_dimension: Object.fromEntries(DIMENSIONS.map(d => [d, "not_checked"])), ratings: null});

/**
 * The verdict recorded when the adapter could not validate a reply: dual() with nothing checked
 * (empty_mode, normalization not applied), verdict false, no mapping. The raw text hash is the
 * UTF-8 bytes as Node has them (the adapter's surrogatepass bytes differ only for lone surrogates).
 */
export function uncheckedVerdict(rawText: string | null): AdapterVerdict {
  const bytes = rawText === null ? null : new TextEncoder().encode(rawText).length;
  return {validator_version: B6_VALIDATOR_VERSION,
    raw_text_sha256: rawText === null ? null : sha256Text(rawText), raw_text_bytes: bytes,
    dual: {RAW_STRICT: emptyMode(), SINGLE_FENCE_NORMALIZED: emptyMode(),
      normalization: {applied: false, normalized_text_sha256: null, normalized_text_bytes: null}},
    verdict: false, mapped: null};
}

const MODE_KEYS = ["citation_by_dimension", "format", "issues", "json", "ratings", "strict_valid"];
const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const digest = (v: unknown) => typeof v === "string" && /^[0-9a-f]{64}$/.test(v);

/** Shape check of the adapter's validate output; anything else is an integrity failure. */
export function parseAdapterVerdict(value: unknown): AdapterVerdict {
  const mode = (m: unknown) => object(m) && Object.keys(m).sort().join("|") === MODE_KEYS.join("|")
    && ["pass", "fail", "not_checked"].includes(String(m.json)) && ["pass", "fail", "not_checked"].includes(String(m.format))
    && (m.strict_valid === null || typeof m.strict_valid === "boolean")
    && Array.isArray(m.issues) && m.issues.every(i => typeof i === "string") && object(m.citation_by_dimension)
    && Object.values(m.citation_by_dimension).every(f => typeof f === "string") && (m.ratings === null || object(m.ratings));
  const v = value as AdapterVerdict;
  const n = object(value) && object(v.dual) ? v.dual.normalization : null;
  if (!object(value) || v.validator_version !== B6_VALIDATOR_VERSION || typeof v.verdict !== "boolean"
    || !object(v.dual) || !mode(v.dual.RAW_STRICT) || !mode(v.dual.SINGLE_FENCE_NORMALIZED)
    || !object(n) || typeof n.applied !== "boolean"
    || !(n.normalized_text_sha256 === null || digest(n.normalized_text_sha256))
    || !(n.normalized_text_bytes === null || Number.isSafeInteger(n.normalized_text_bytes))
    || !(v.raw_text_sha256 === null || digest(v.raw_text_sha256))
    || !(v.raw_text_bytes === null || Number.isSafeInteger(v.raw_text_bytes))
    || v.verdict !== (v.dual.SINGLE_FENCE_NORMALIZED.strict_valid === true)
    || (v.verdict ? !object(v.mapped) : v.mapped !== null)) throw Error("b6_integrity");
  return v;
}

/** The V1-shaped validation of the verdict mode, so status semantics stay those of V1. */
export function b6Validation(verdict: AdapterVerdict): JudgmentValidation {
  const m = verdict.dual.SINGLE_FENCE_NORMALIZED;
  if (verdict.raw_text_sha256 === null) return {json: "fail", schema: "not_checked", citations: "not_checked",
    semantic_relevance: "not_verified", errors: ["no_response_text"]};
  return {json: m.json === "pass" ? "pass" : "fail", schema: m.format,
    citations: m.format === "pass" ? (m.strict_valid ? "pass" : "fail") : "not_checked",
    semantic_relevance: "not_verified", errors: [...m.issues]};
}

/**
 * Finish one B6 attempt. succeeded only when the verdict holds, the adapter mapped the judgment and
 * that mapped judgment passes V1 validateJudgment against the V1 packet; the seal is V1's. A verdict
 * that the V1 check rejects is a terminal `failed` attempt (error mapping_invariant, not retryable).
 */
export function finishJudgeAttemptB6(
  plan: RunPlan, call: CallPlan, unit: JudgeUnit, request: ProviderRequest, reply: ProviderReply, verdict: AdapterVerdict,
  textBlockCount: number, mode: JudgeProvider["mode"], retry: number, requested: string, responded: string,
  prices: readonly PriceCard[], late = false,
): B6AttemptRecord {
  const b6 = unit.b6;
  if (!b6 || plan.method !== JUDGE_METHODS.B6 || request.packet_json !== b6.wire || sha256Text(b6.wire) !== b6.wire_sha256) throw Error("wire_drift");
  const mappedText = verdict.verdict && verdict.mapped ? JSON.stringify(verdict.mapped) : null;
  // V1 runs on the mapped judgment with the V1 packet: the same checks, seal and uncertainty as V1.
  const v1 = finishJudgeAttempt(plan, call, unit.packet, request, {...reply, text: mappedText}, mode, retry,
    requested, responded, prices, late);
  const mappedOk = mappedText !== null && v1.validation.citations === "pass" && v1.validation.errors.length === 0;
  const validation = b6Validation(verdict);
  const error = reply.error ?? (mappedOk ? null : mappedText !== null
    ? {type: "mapping_invariant", message: "mapping_invariant", retryable: false}
    : {type: "invalid_response", message: validation.errors.join(","), retryable: false});
  const accepted = !late && !error;
  const record: AttemptRecord = {...v1, parsed_response: verdict.mapped, validation, error,
    judgment: accepted ? v1.judgment : null, uncertainty: accepted ? v1.uncertainty : null,
    status: late ? "late_not_accepted" : error?.type === "timeout" ? "timeout" : error?.type === "invalid_response" ? "invalid_response" : error ? "failed" : "succeeded"};
  if (accepted && !record.judgment) throw Error("mapping_invariant");
  const {RAW_STRICT, SINGLE_FENCE_NORMALIZED, normalization} = verdict.dual;
  return {...record, record_version: B6_RECORD_VERSION, method: JUDGE_METHODS.B6, packet_format: "B6", wire_schema: B6_WIRE_SCHEMA,
    wire_sha256: b6.wire_sha256, wire_bytes: b6.wire_bytes, b0_sha256: b6.b0_sha256,
    vendor_package_files_sha256: B6_VENDOR_PACKAGE_FILES_SHA256,
    response_text_sha256: verdict.raw_text_sha256, response_text_bytes: verdict.raw_text_bytes, text_block_count: textBlockCount,
    validator_version: verdict.validator_version, normalization: {...normalization},
    dual_modes: {RAW_STRICT, SINGLE_FENCE_NORMALIZED}, verdict_mode: "SINGLE_FENCE_NORMALIZED"};
}

/** Number of text blocks in a Converse receipt (decodeBedrockConverse joins them with ""). */
export function textBlockCount(receipt: unknown): number {
  const message = object(receipt) && object(receipt.output) && object(receipt.output.message) ? receipt.output.message : {};
  const blocks = Array.isArray(message.content) ? message.content : [];
  return blocks.filter(b => object(b) && typeof b.text === "string").length;
}

export const B6_DIMENSIONS = DIMENSIONS;
