/** Batch comparison prototype. There is no production invocation or publication adapter. */
import canonicalize from "canonicalize";
import {sha256Json, sha256Text} from "../hash";
import {buildBatchPackets, restoreBlindPackets, type BatchGroupSize, type BatchOrder, type BatchPacket} from "./chapter-batch-packet";
import type {PacketSource} from "./chapter-packet";
import {approvedInstructions, MODEL_DEFAULTS, sealJudgment, validateJudgment, type InferenceSettings} from "./judge-contract";
import {aggregateCosts, estimateCost, sumUsd, UNKNOWN_USAGE} from "./judge-cost";
import type {JudgeProvider, ProviderReply, ProviderRequest} from "./judge-runner";

export const BATCH_METHOD = "chapter-judge-document-batch-v1";
export const BATCH_PROMPT_SHA256 = "fc2e4b7400df4b653b40aba8a77a97c05c7b12323a577450ddc9f4732eef82a9";

export function validateBatchResponse(text: string | null, packet: BatchPacket, judgeId: string, repeat: 1 | 2, truncated = false) {
  const packets = restoreBlindPackets(packet);
  const errors: string[] = [];
  let rows: unknown[] = [];
  if (truncated) errors.push("output_truncated");
  else {
    try {
      const parsed: unknown = JSON.parse(text ?? "");
      if (!isObject(parsed) || Object.keys(parsed).join() !== "judgments" || !Array.isArray(parsed.judgments)) {
        errors.push("invalid_batch_schema");
      } else {
        rows = parsed.judgments;
        const seen = new Set<string>();
        const expected = new Set(packets.map(unit => unit.unit_id));
        if (rows.length !== packets.length) errors.push("unit_count_mismatch");
        for (const [position, row] of rows.entries()) {
          if (!isObject(row) || typeof row.unit_id !== "string") { errors.push("invalid_unit"); continue; }
          if (seen.has(row.unit_id)) errors.push("duplicate_unit_id");
          if (!expected.has(row.unit_id)) errors.push("unknown_unit_id");
          if (row.unit_id !== packets[position]?.unit_id) errors.push("unit_order_mismatch");
          seen.add(row.unit_id);
        }
        if (packets.some(unit => !seen.has(unit.unit_id))) errors.push("missing_unit");
      }
    } catch {
      errors.push("invalid_json");
    }
  }
  const units = packets.map((unit, position) => {
    const identity = {unit_id: unit.unit_id, packet_sha256: unit.packet_sha256};
    if (errors.length) return {...identity, errors: ["batch_identity_or_format_failed"], judgment: null};
    const {unit_id: _, ...answer} = rows[position] as Record<string, unknown>;
    const result = validateJudgment(JSON.stringify(answer), unit);
    return {...identity, errors: result.validation.errors, judgment: result.judgment
      ? sealJudgment(result.judgment, unit, `mock:${BATCH_METHOD}:${judgeId}`, repeat) : null};
  });
  const valid = units.filter(unit => unit.judgment).length;
  return {status: (!errors.length && valid === units.length ? "succeeded" : valid ? "partial" : "failed") as "succeeded" | "partial" | "failed", errors, units};
}

function isObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

export interface BatchDocument {source: PacketSource; trust_digest: string}
interface BatchOptions {
  run_id: string;
  prompt_source: string;
  batch_prompt_source: string;
  settings: InferenceSettings;
  groupSize?: BatchGroupSize;
  order?: BatchOrder;
  concurrency: number;
  maxCalls: number;
  maxEstimatedUsd: string;
  provider: JudgeProvider;
  /** Must return only after persisting the record. Throws to stop the executor. */
  audit: (record: BatchAudit) => void;
}

/** Replace one approved Markdown section, keeping all preceding runtime bytes. */
export function batchSystemInstructions(source: string, replacement: string): string {
  const {system} = approvedInstructions(source);
  if (sha256Text(replacement) !== BATCH_PROMPT_SHA256) throw Error("batch prompt source hash mismatch");
  const headings = [...source.matchAll(/^## User payload$/gm)];
  if (headings.length !== 1 || !/^## User payload\n/.test(replacement)) throw Error("invalid User payload section");
  const start = system.indexOf(headings[0][0]);
  if (start < 0 || !system.startsWith("## User payload\n", start)) throw Error("missing runtime User payload section");
  const rest = system.slice(start + headings[0][0].length);
  const next = rest.search(/^## /m);
  return system.slice(0, start) + replacement + (next < 0 ? "" : rest.slice(next));
}

function buildPlan(documents: readonly BatchDocument[], options: BatchOptions) {
  const rubric = approvedInstructions(options.prompt_source);
  const system = batchSystemInstructions(options.prompt_source, options.batch_prompt_source);
  const prompt_sha256 = sha256Text(system);
  const settings = structuredClone(options.settings);
  if (Object.keys(settings).some(key => !["temperature", "max_tokens", "timeout_ms", "top_p"].includes(key))
    || !options.run_id.trim() || !Number.isSafeInteger(settings.timeout_ms) || settings.timeout_ms < 1
    || !Number.isSafeInteger(settings.max_tokens) || settings.max_tokens < 1
    || !Number.isFinite(settings.temperature) || settings.temperature < 0 || settings.temperature > 1
    || (settings.top_p !== undefined && (!Number.isFinite(settings.top_p) || settings.top_p < 0 || settings.top_p > 1))
    || !Number.isSafeInteger(options.concurrency) || options.concurrency < 1
    || !Number.isSafeInteger(options.maxCalls) || options.maxCalls < 1) throw Error("invalid batch limits or settings");
  const seen = new Set<string>();
  const calls = documents.flatMap(({source, trust_digest}) =>
    buildBatchPackets(source, trust_digest, options.groupSize, options.order).flatMap(packet => {
      const document_id = source.events[0].session_id;
      for (const unit of packet.units) {
        if (seen.has(unit.unit_id)) throw Error("duplicate document or unit");
        seen.add(unit.unit_id);
      }
      const packet_json = canonicalize(packet)!;
      return MODEL_DEFAULTS.flatMap(model => ([1, 2] as const).map(repeat_index => {
        const identity = {method: BATCH_METHOD, run_id: options.run_id, batch_sha256: packet.batch_sha256,
          grouping: options.groupSize ?? "document", order: options.order ?? "manifest",
          model: structuredClone(model), repeat_index, prompt_sha256, settings};
        const independent_call_id = sha256Json(identity);
        const attempt_id = sha256Json({independent_call_id, attempt: 1});
        const {evidence_schema, manifest_sha256, evidence_sha256} = source.frozen;
        return {identity, document_id, trust_digest, frozen: {evidence_schema, manifest_sha256, evidence_sha256}, packet, packet_json,
          independent_call_id, attempt_id};
      }));
    }));
  if (!calls.length) throw Error("no batch calls");
  const estimate = sumUsd(calls.map(call => estimateCost(call.identity.model, {...UNKNOWN_USAGE,
    input_tokens: new TextEncoder().encode(system + call.packet_json).length, output_tokens: settings.max_tokens,
    billing_details_complete: true}).estimated_usd!));
  return {calls, system, estimate, rubric_sha256: rubric.rubric_sha256};
}
type Call = ReturnType<typeof buildPlan>["calls"][number];
type Result = ReturnType<typeof validateBatchResponse>;
type Attempt = {event: "attempt_finished" | "late_response"; attempt_id: string;
  independent_call_id: string; batch_sha256: string; duration_ms: number; at: string;
  status: "succeeded" | "partial" | "failed" | "timeout" | "aborted";
  reason: string | null; raw_response_sha256: string | null; response: ProviderReply | null; validation: Result | null};
export type BatchAudit = {event: "plan"; method: typeof BATCH_METHOD; run_id: string; estimated_ceiling_usd: string;
  planned_calls: number; planned_judgments: number; approved_rubric_sha256: string; batch_prompt_source_sha256: string}
  | {event: "rejected"; run_id: string; reason: "budget_limit"}
  | {event: "attempt_started"; attempt_id: string; independent_call_id: string; at: string;
      document_id: string; trust_digest: string; frozen: Call["frozen"]; input: Call["identity"];
      unit_ids: string[]; request_sha256: string}
  | Attempt;

export async function runBatchJudges(documents: readonly BatchDocument[], options: BatchOptions) {
  if (options.provider.mode !== "mock") throw Error("batch execution requires the isolated mock provider");
  const plan = buildPlan(documents, options);
  const records: BatchAudit[] = [];
  const active = new Set<AbortController>();
  let halted = false;
  let auditFailed = false;
  const record = (row: BatchAudit) => {
    try {
      const completion: unknown = options.audit(structuredClone(row));
      if (completion instanceof Promise) {
        void completion.catch(() => {});
        throw Error("batch audit sink must acknowledge synchronously");
      }
      records.push(row);
      return true;
    } catch {
      auditFailed = halted = true;
      for (const controller of active) controller.abort();
      return false;
    }
  };
  const plannedJudgments = plan.calls.reduce((n, call) => n + call.packet.units.length, 0);
  const limit = sumUsd([options.maxEstimatedUsd]);
  const pico = (usd: string) => {
    const [whole, fraction = ""] = usd.split(".");
    return BigInt(whole + fraction.padEnd(12, "0"));
  };
  const exceeded = plan.calls.length > options.maxCalls || pico(plan.estimate) > pico(limit);
  record({event: "plan", method: BATCH_METHOD, run_id: options.run_id, estimated_ceiling_usd: plan.estimate,
    planned_calls: plan.calls.length, planned_judgments: plannedJudgments, approved_rubric_sha256: plan.rubric_sha256,
    batch_prompt_source_sha256: BATCH_PROMPT_SHA256});
  if (exceeded) {
    record({event: "rejected", run_id: options.run_id, reason: "budget_limit"});
    throw Error(auditFailed ? "batch audit failure" : "batch budget limit");
  }

  const startedAt = performance.now();
  let index = 0;
  const run = async (call: Call) => {
    const started = performance.now();
    const {independent_call_id, attempt_id} = call;
    const request: ProviderRequest = {attempt_id, independent_call_id, model: call.identity.model,
      settings: call.identity.settings, packet_json: call.packet_json, system: plan.system};
    if (!record({event: "attempt_started", attempt_id, independent_call_id, at: new Date().toISOString(),
      document_id: call.document_id, trust_digest: call.trust_digest, frozen: call.frozen, input: call.identity,
      unit_ids: call.packet.units.map(unit => unit.unit_id), request_sha256: sha256Json(request)})) return;
    const controller = new AbortController();
    active.add(controller);
    const response = Promise.resolve().then(() => options.provider.invoke(structuredClone(request), controller.signal))
      .then(reply => ({kind: "reply" as const, reply}), () => ({kind: "transport_error" as const}));
    let timer: ReturnType<typeof setTimeout>;
    const timeout = new Promise<{kind: "timeout"}>(resolve => {
      timer = setTimeout(() => resolve({kind: "timeout"}), request.settings.timeout_ms);
    });
    const aborted = new Promise<{kind: "aborted"}>(resolve => {
      controller.signal.addEventListener("abort", () => resolve({kind: "aborted"}), {once: true});
    });
    const result = await Promise.race([response, timeout, aborted]);
    clearTimeout(timer!);
    active.delete(controller);
    const base = {attempt_id, independent_call_id, batch_sha256: call.packet.batch_sha256};
    const stamp = () => ({at: new Date().toISOString(), duration_ms: Math.round(performance.now() - started)});
    if (result.kind === "timeout" || result.kind === "aborted") {
      // An aborted provider may still be running. Schedule no more calls and account
      // for a later receipt against this same attempt.
      halted = true;
      controller.abort();
      record({...base, ...stamp(), event: "attempt_finished", status: result.kind, reason: result.kind,
        response: null, raw_response_sha256: null, validation: null});
      void response.then(late => {
        if (late.kind === "reply") record({...base, ...stamp(), event: "late_response", status: result.kind,
          reason: result.kind, response: late.reply, raw_response_sha256: sha256Json(late.reply.raw_response ?? null), validation: null});
      });
      return;
    }
    const reply = result.kind === "reply" ? result.reply : null;
    const truncated = reply?.metadata.stopReason === "max_tokens";
    const validation = reply && (!reply.error || truncated)
      ? validateBatchResponse(reply.text, call.packet, independent_call_id, call.identity.repeat_index, truncated) : null;
    record({...base, ...stamp(), event: "attempt_finished", status: validation?.status ?? "failed",
      response: reply, raw_response_sha256: reply ? sha256Json(reply.raw_response ?? null) : null, validation, reason: truncated ? "output_truncated" : reply?.error?.type ?? (reply ? null : "transport_error")});
  };
  await Promise.all(Array.from({length: Math.min(options.concurrency, plan.calls.length)}, async () => {
    while (!halted && index < plan.calls.length) await run(plan.calls[index++]);
  }));

  function costs() {
    const finished = new Map(records.flatMap(row => row.event === "attempt_finished" || row.event === "late_response"
      ? [[row.attempt_id, row] as const] : []));
    return aggregateCosts(records.flatMap(row => {
      if (row.event !== "attempt_started") return [];
      const usage = finished.get(row.attempt_id)?.response?.usage ?? UNKNOWN_USAGE;
      return [{attempt_id: row.attempt_id, independent_call_id: row.independent_call_id, usage,
        cost: estimateCost(row.input.model, usage), model_key: row.input.model.key, unit_id: row.input.batch_sha256,
        document_id: row.document_id}];
    })).total;
  }
  const wallClockMs = performance.now() - startedAt;
  return {records, costs, get auditFailed() {return auditFailed;}, plannedCalls: plan.calls.length, plannedJudgments, wallClockMs};
}
