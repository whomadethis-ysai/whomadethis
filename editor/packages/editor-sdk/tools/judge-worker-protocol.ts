import type { InferenceSettings, JudgeModel } from "../src/offline/judge-contract";
import type { PriceCard } from "../src/offline/judge-cost";
import type { AttemptRecord } from "../src/offline/judge-runner";
import type { B6RecordFields } from "../src/offline/judge-b6";
import type { bedrockConverseRequest } from "../src/offline/judge-providers";
import type { judgePublication } from "./judge-publication";

export const WORKER_PROTOCOL = "judge-worker-ipc-v1";
export const MAX_MESSAGE_BYTES = 1_000_000;
export type SlotKey = { unit_id: string; model_key: JudgeModel["key"]; repeat_index: 1 | 2 };
export type Round = "initial" | "extra";

export type CallRecordV1 = Omit<AttemptRecord,
  "raw_response" | "parsed_response" | "provider_metadata" | "uncertainty"> & {
    try: 1 | 2;
    round: Round;
    reserved_usd: string;
    record_version?: undefined;
    method?: undefined;
    wire_sha256?: undefined;
  };
/** B6 JOBs only (judge-call-record-v2): the V1 keys plus hashes of the exact wire and dual() codes. */
export type CallRecordV2 = Omit<CallRecordV1, "record_version" | "method" | "wire_sha256"> & B6RecordFields;
export type CallRecord = CallRecordV1 | CallRecordV2;

export type SlotSummary = SlotKey & {
  status: AttemptRecord["status"] | "missing" | "unknown_billing";
  tries_used: number;
  attempt_id: string | null;
};

export interface Start {
  op: "start";
  protocol: typeof WORKER_PROTOCOL;
  export_dir: string;
  manifest_sha256: string;
  member: string;
  sid: string;
  run_id: string;
  prior_calls: CallRecord[];
  used_tries: Record<string, number>;
  slot_max_tries: 1 | 2;
  /** Converse lanes per model, an integer 1-8 (the shell's JUDGE_PER_MODEL_CONCURRENCY, default 2). */
  per_model_concurrency: number;
  settings: InferenceSettings;
  prices: PriceCard[];
  mode: "mock" | "bedrock";
}

export interface Invoke {
  op: "invoke";
  id: number;
  slot: SlotKey;
  try: 1 | 2;
  round: Round;
  attempt_id: string;
  independent_call_id: string;
  packet_sha256: string;
  request: ReturnType<typeof bedrockConverseRequest>;
  reserve_usd: string;
}

export const STOP_REASONS = ["lease_lost", "deadline", "paused", "cancel"] as const;
export const REPLY_REASONS = [...STOP_REASONS, "budget", "retry_later", "transport_error"] as const;
export type StopReason = typeof STOP_REASONS[number];
export type Reply =
  | { op: "reply"; id: number; ok: true; receipt: Record<string, unknown> }
  | { op: "reply"; id: number; ok: false; reason: typeof REPLY_REASONS[number]; detail?: string };

export type WorkerOutput = Invoke | { op: "record"; id: number; record: CallRecord } | {
  op: "result";
  participant_import: ReturnType<typeof judgePublication>;
  import_sha256: string;
  slots: SlotSummary[];
};

export function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export const isDigest = (value: unknown) => typeof value === "string" && /^[0-9a-f]{64}$/.test(value);
export const slotId = (slot: SlotKey) => `${slot.unit_id}#${slot.model_key}#${slot.repeat_index}`;

export function parseStart(value: Record<string, unknown>): Start {
  if (value.op !== "start" || value.protocol !== WORKER_PROTOCOL ||
      typeof value.export_dir !== "string" || !value.export_dir ||
      typeof value.member !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(value.member) ||
      typeof value.sid !== "string" || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(value.sid) ||
      typeof value.run_id !== "string" || !/^jw-[a-f0-9]{24}$/.test(value.run_id) ||
      !isDigest(value.manifest_sha256) || !Array.isArray(value.prior_calls) ||
      !object(value.used_tries) || !object(value.settings) || !Array.isArray(value.prices) ||
      (value.slot_max_tries !== 1 && value.slot_max_tries !== 2) ||
      !Number.isInteger(value.per_model_concurrency) || (value.per_model_concurrency as number) < 1 ||
      (value.per_model_concurrency as number) > 8 ||
      (value.mode !== "mock" && value.mode !== "bedrock")) throw Error("invalid_start");
  return value as unknown as Start;
}
