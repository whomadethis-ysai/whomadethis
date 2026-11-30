/** Offline research contract. Not exported from the participant SDK entry point. */
import {sha256Json, sha256Text} from "../hash";
import type {BlindPacket} from "./chapter-packet";

export const DIMENSIONS = ["content", "structure", "expression", "word"] as const;
export type Dimension = typeof DIMENSIONS[number];
export type Rating = "1" | "2" | "3" | "4" | "5" | "uncertain" | "not_applicable";
export const APPROVED_PROMPT_SHA256 = "4d5061285a8a3b03046e0f7bb6bd1827427f50f6655fe795f1b338a07fc5287d";
export const MODEL_DEFAULTS = [
  {key: "nova", model_id: "global.amazon.nova-2-lite-v1:0", provider: "aws-bedrock", region: "ap-northeast-2"},
  {key: "deepseek", model_id: "deepseek.v3.2", provider: "aws-bedrock", region: "us-east-1"},
] as const;
export interface JudgeModel {key: "nova" | "deepseek"; model_id: string; provider: "aws-bedrock"; region: string}
export interface InferenceSettings {temperature: number; max_tokens: number; timeout_ms: number; top_p?: number}
export const DEFAULT_SETTINGS: InferenceSettings = {temperature: 0, max_tokens: 2048, timeout_ms: 60_000};
export function validateModels(models: readonly JudgeModel[]): void {
  if (models.length !== 2 || new Set(models.map(m => m.key)).size !== 2) throw Error("exactly two approved models required");
  for (const m of models) {
    const approved = MODEL_DEFAULTS.find(a => a.key === m.key);
    if (Object.keys(m).sort().join("|") !== "key|model_id|provider|region" || !approved || m.model_id !== approved.model_id || m.provider !== approved.provider || m.region !== approved.region) throw Error("unapproved model or invalid region; no fallback");
  }
}
export interface JudgeInstructions {
  prompt_version: "chapter-judge-prompt-v1" | "chapter-judge-prompt-p-noexample-v1"; source_sha256: string;
  system: string; prompt_sha256: string;
  rubric_version: "chapter-contribution-v1"; rubric_sha256: string;
}
/** Reuse approved instructions byte-for-byte; old run-count prose is not a runtime setting. */
export function approvedInstructions(source: string): JudgeInstructions {
  if (sha256Text(source) !== APPROVED_PROMPT_SHA256) throw Error("approved prompt source hash mismatch");
  const system = source.slice(source.indexOf("You are evaluating"), source.indexOf("## Repeated-call capture"));
  const rubric = system.slice(system.indexOf("Judge four"), system.indexOf("## User payload"));
  return {prompt_version: "chapter-judge-prompt-v1", source_sha256: APPROVED_PROMPT_SHA256,
    system, prompt_sha256: sha256Text(system), rubric_version: "chapter-contribution-v1", rubric_sha256: sha256Text(rubric)};
}
/** One Judge method per JOB (judge_worker.json job.method). V1 stays the default everywhere. */
export const JUDGE_METHODS = {V1: "judge-v1-2x2", B6: "judge-b6-pnoexample-2x2"} as const;
export type JudgeMethod = typeof JUDGE_METHODS[keyof typeof JUDGE_METHODS];
export const isJudgeMethod = (value: unknown): value is JudgeMethod =>
  value === JUDGE_METHODS.V1 || value === JUDGE_METHODS.B6;
/** Both methods carry the same rubric text ("Judge four" up to "## User payload"). */
export const APPROVED_RUBRIC_SHA256 = "1bda0dd248ed6e7cd5449140e459b4eb1fbab465784e4aa5cfe73e56664aae0e";
/**
 * Approved system prompt per method. V1 slices JUDGE_PROMPT_V1.md exactly as approvedInstructions;
 * B6 sends the whole frozen P-noexample file (judge_worker/bottom_up/handoff/prompts, #106 11/29).
 */
export const PROMPTS = {
  [JUDGE_METHODS.V1]: {source_sha256: APPROVED_PROMPT_SHA256, system: "slice-v1", prompt_version: "chapter-judge-prompt-v1"},
  [JUDGE_METHODS.B6]: {source_sha256: "f07f7bdc02adf30bb16aaf4943463dd8190a27349af123acd8fa499aa1ff07b7", system: "whole-file",
    prompt_version: "chapter-judge-prompt-p-noexample-v1"},
} as const;
export function approvedInstructionsFor(method: JudgeMethod, source: string): JudgeInstructions {
  const entry = PROMPTS[method];
  if (!entry) throw Error("unknown_method");
  if (sha256Text(source) !== entry.source_sha256) throw Error("approved prompt source hash mismatch");
  const instructions = entry.system === "slice-v1" ? approvedInstructions(source) : (() => {
    const rubric = source.slice(source.indexOf("Judge four"), source.indexOf("## User payload"));
    return {prompt_version: entry.prompt_version, source_sha256: entry.source_sha256, system: source,
      prompt_sha256: sha256Text(source), rubric_version: "chapter-contribution-v1" as const, rubric_sha256: sha256Text(rubric)};
  })();
  if (instructions.rubric_sha256 !== APPROVED_RUBRIC_SHA256) throw Error("approved rubric hash mismatch");
  return instructions;
}
export function verifyInstructions(value: JudgeInstructions, approvedSource: string): void {
  const expected = approvedInstructions(approvedSource);
  if (JSON.stringify(value) !== JSON.stringify(expected)) throw Error("instructions differ from approved source");
}
export interface Judgment {
  ratings: Record<Dimension, Rating>;
  rationale: Record<Dimension, {evidence_id: string | null; quote: string | null; explanation: string}>;
}
export interface SealedJudgment extends Judgment {
  schema: "chapter-judge-rating-v1"; rubric_version: "chapter-contribution-v1";
  unit_id: string; packet_sha256: string; judge_id: string; repeat_index: 1 | 2; response_sha256: string;
}
export function sealJudgment(judgment: Judgment, packet: BlindPacket, judgeId: string, repeat: 1 | 2): SealedJudgment {
  const body = {schema: "chapter-judge-rating-v1" as const, rubric_version: "chapter-contribution-v1" as const,
    unit_id: packet.unit_id, packet_sha256: packet.packet_sha256, judge_id: judgeId, repeat_index: repeat,
    ratings: judgment.ratings, rationale: judgment.rationale};
  return {...body, response_sha256: sha256Json(body)};
}
export interface JudgmentValidation {
  json: "pass" | "fail";
  schema: "pass" | "fail" | "not_checked";
  citations: "pass" | "fail" | "not_checked";
  semantic_relevance: "not_verified";
  errors: string[];
}
const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const exact = (v: unknown, keys: readonly string[]) => object(v) && Object.keys(v).sort().join("|") === [...keys].sort().join("|");
/** No coercion, fence removal, JSON repair, invented quotes, or semantic certification. */
export function validateJudgment(raw: string, packet: BlindPacket) {
  let parsed: unknown = null;
  const validation: JudgmentValidation = {json: "fail", schema: "not_checked", citations: "not_checked", semantic_relevance: "not_verified", errors: []};
  try {parsed = JSON.parse(raw);} catch {validation.errors.push("invalid_json"); return {parsed, validation, judgment: null};}
  validation.json = "pass";
  const validShape = exact(parsed, ["ratings", "rationale"]) && object(parsed)
    && exact(parsed.ratings, DIMENSIONS) && exact(parsed.rationale, DIMENSIONS)
    && DIMENSIONS.every(d => {
      const rating = (parsed.ratings as Record<string, unknown>)[d];
      const r = (parsed.rationale as Record<string, unknown>)[d];
      return typeof rating === "string" && ["1", "2", "3", "4", "5", "uncertain", "not_applicable"].includes(rating)
        && exact(r, ["evidence_id", "quote", "explanation"]) && object(r)
        && typeof r.explanation === "string" && !!r.explanation.trim()
        && (r.evidence_id === null || typeof r.evidence_id === "string") && (r.quote === null || typeof r.quote === "string");
    });
  validation.schema = validShape ? "pass" : "fail";
  if (!validShape) {validation.errors.push("invalid_schema_or_rating"); return {parsed, validation, judgment: null};}
  const judgment = parsed as unknown as Judgment;
  for (const d of DIMENSIONS) {
    const r = judgment.rationale[d];
    if (/[%％]|percent(?:age)?|백분율|퍼센트/iu.test(r.explanation)) validation.errors.push(`${d}:percentage_output`);
    if (["uncertain", "not_applicable"].includes(judgment.ratings[d])) {
      if (r.evidence_id !== null || r.quote !== null) validation.errors.push(`${d}:abstention_must_not_assert_quote`);
    } else {
      const e = packet.evidence.find(e => e.id === r.evidence_id && ["direct", "candidate", "global"].includes(e.level));
      if (!e || !r.quote?.trim() || !e.text.includes(r.quote)) validation.errors.push(`${d}:missing_ineligible_or_fabricated_quote`);
    }
  }
  validation.citations = validation.errors.length ? "fail" : "pass";
  return {parsed, validation, judgment: validation.citations === "pass" ? judgment : null};
}
