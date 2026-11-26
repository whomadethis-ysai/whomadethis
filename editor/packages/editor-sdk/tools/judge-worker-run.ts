import { setTimeout as delay } from "node:timers/promises";
import { sha256Json } from "../src/hash";
import { INDEPENDENT_JUDGE_UI_VERSION_V7 } from "../src/chapter-review";
import { approvedInstructions, DEFAULT_SETTINGS, MODEL_DEFAULTS, sealJudgment, validateJudgment } from "../src/offline/judge-contract";
import { UNKNOWN_USAGE, validatePriceCards } from "../src/offline/judge-cost";
import { bedrockConverseRequest, decodeBedrockConverse, reserveJudgeRequest } from "../src/offline/judge-providers";
import { finishJudgeAttempt, judgeRequest, planJudges, type CallPlan, type JudgeUnit, type ProviderReply } from "../src/offline/judge-runner";
import { packetsFromVerifiedFiles, readVerifiedExport } from "./chapter-packet-source";
import { judgePublication } from "./judge-publication";
import { isDigest, object, slotId, STOP_REASONS, type CallRecord, type Invoke, type Reply, type Round, type SlotKey,
  type SlotSummary, type Start, type WorkerOutput } from "./judge-worker-protocol";

type Port = {
  signal: AbortSignal;
  stop: () => void;
  invoke: (message: Omit<Invoke, "op" | "id">) => Promise<Reply | null>;
  record: (message: Extract<WorkerOutput, {op: "record"}>) => void;
};

const retryTypes = ["throttled", "throttle", "timeout", "5xx", "unknown_billing"];
const REUSE_STATUSES = ["succeeded", "invalid_response", "failed", "timeout"];
const STORED_STATUSES = [...REUSE_STATUSES, "started", "unknown_billing", "late_after_lease_loss"];

function loadSession(start: Start) {
  const files = readVerifiedExport(start.export_dir, start.manifest_sha256);
  const prefix = `${start.member}/${start.sid}/`;
  if ([...files.keys()].some(path => !path.startsWith(prefix))) throw Error("export_scope");
  const meta = JSON.parse(files.get(prefix + "meta.json") ?? "null");
  const worker = JSON.parse(files.get(prefix + "judge_worker.json") ?? "null");
  let batches: ReturnType<typeof packetsFromVerifiedFiles>;
  try {
    batches = packetsFromVerifiedFiles(files, start.manifest_sha256);
  } catch {
    // The export bytes were verified above, but the frozen source did not replay.
    throw Error("packet_drift");
  }
  const batch = batches[0];
  if (batches.length !== 1 || batch.audit.source_directory !== prefix ||
      meta?.member_id !== start.member || meta?.session_id !== start.sid ||
      meta.results_ui_version !== INDEPENDENT_JUDGE_UI_VERSION_V7 ||
      batch.source.events.some(event => event.session_id !== start.sid) ||
      batch.packets.length < 1 || batch.packets.length > 5) throw Error("export_scope");
  const hashes = {
    manifest_sha256: batch.source.frozen.manifest_sha256,
    evidence_sha256: batch.source.frozen.evidence_sha256,
    final_doc_sha256: batch.source.manifest.final_doc_sha256,
  };
  const job = worker?.job;
  const jobKey = sha256Json({...hashes, member:start.member, sid:start.sid, method:"judge-v1-2x2"});
  if (!job || job.PK !== `JW#${start.member}#${start.sid}` || job.SK !== "JOB" ||
      job.job_key !== jobKey || job.method !== "judge-v1-2x2" || job.run_id !== start.run_id ||
      start.run_id !== "jw-" + jobKey.slice(0, 24) || Number(job.chapters) !== batch.packets.length ||
      Object.entries(hashes).some(([key, digest]) => job[key] !== digest) ||
      !Number.isSafeInteger(Number(job.lease_epoch)) || Number(job.lease_epoch) < 0 ||
      !Array.isArray(worker.calls) ||
      (start.mode === "bedrock" && (job.state !== "running" || job.worker_expected !== true))) throw Error("job_binding");
  const units: JudgeUnit[] = batch.packets.map(packet => ({
    packet, source:batch.source, trust_digest:batch.audit.source_sha256,
  }));
  return {units, calls:worker.calls as unknown[], epoch:Number(job.lease_epoch)};
}

interface Slot {
  call: CallPlan;
  key: SlotKey;
  tries: number;
  ended: boolean;
  stopped?: boolean;
  last?: CallRecord;
  status: SlotSummary["status"];
  lastId: string | null;
  lastRound?: Round;
  retryable?: boolean;
}

/** The shell owns the underlying CALLs. Validate the scoped snapshot before using its start hints. */
function restoreHistory(
  slots: Slot[], units: Map<string, JudgeUnit>, plan: ReturnType<typeof planJudges>, start: Start,
  rows: unknown[], epoch: number, system: string,
) {
  const bySlot = new Map(slots.map(slot => [slotId(slot.key), slot]));
  const byAttempt = new Map<string, {slot: Slot; row: Record<string, unknown>}>();
  for (const row of rows) {
    if (!object(row)) throw Error("call_history");
    const slot = bySlot.get(`${row.unit_id}#${row.model_key}#${row.repeat_index}`);
    if (!slot || row.packet_sha256 !== slot.call.packet_sha256) throw Error("packet_drift");
    const attempt = Number(row.try);
    const id = `${slot.call.independent_call_id}:${attempt}`;
    const rowEpoch = Number(row.attempt_epoch);
    if ((attempt !== 1 && attempt !== 2) || attempt > start.slot_max_tries ||
        row.independent_call_id !== slot.call.independent_call_id || row.attempt_id !== id ||
        row.PK !== `JW#${start.member}#${start.sid}` || row.SK !== `CALL#${slotId(slot.key)}#${attempt}` ||
        byAttempt.has(id) || !Number.isSafeInteger(rowEpoch) || rowEpoch < 1 || rowEpoch > epoch ||
        (row.status === "started" && rowEpoch === epoch) || !STORED_STATUSES.includes(String(row.status)) ||
        (row.round !== "initial" && (row.round !== "extra" || attempt !== 2))) throw Error("call_history");
    byAttempt.set(id, {slot, row});
    if (attempt > slot.tries) {
      slot.tries = attempt;
      slot.lastId = id;
      slot.lastRound = row.round;
      slot.ended = true;
      slot.status = REUSE_STATUSES.includes(String(row.status)) ? row.status as CallRecord["status"] : "unknown_billing";
      slot.retryable = row.status === "started" || row.status === "unknown_billing" || row.status === "late_after_lease_loss";
    }
  }
  for (const [key, tries] of Object.entries(start.used_tries)) {
    if (!bySlot.has(key) || !Number.isSafeInteger(tries) || tries !== bySlot.get(key)!.tries) throw Error("used_tries");
  }
  for (const slot of slots) {
    if ((start.used_tries[slotId(slot.key)] ?? 0) !== slot.tries ||
        (slot.tries === 2 && (!byAttempt.has(`${slot.call.independent_call_id}:1`) ||
          byAttempt.get(`${slot.call.independent_call_id}:1`)?.row.status === "succeeded"))) throw Error("used_tries");
  }
  const seen = new Set<string>();
  for (const record of start.prior_calls) {
    const entry = record && byAttempt.get(record.attempt_id);
    if (!entry || seen.has(record.attempt_id)) throw Error("prior_call");
    seen.add(record.attempt_id);
    const {slot, row} = entry;
    const call = slot.call;
    const packet = units.get(call.unit_id)!.packet;
    const request = judgeRequest(call, packet, system, plan.settings, record.attempt_id);
    if (record.packet_sha256 !== call.packet_sha256 || record.request_sha256 !== sha256Json(request)) throw Error("packet_drift");
    if (record.event !== "attempt_finished" || record.run_id !== start.run_id ||
        record.unit_id !== call.unit_id || record.chapter_id !== call.chapter_id || record.document_id !== call.document_id ||
        record.model_key !== call.model.key || record.model_id !== call.model.model_id || record.region !== call.model.region ||
        record.repeat_index !== call.repeat_index || record.independent_call_id !== call.independent_call_id ||
        record.try !== Number(row.try) || record.round !== row.round || record.status !== row.status ||
        record.execution_mode !== start.mode || record.prompt_sha256 !== plan.prompt_sha256 ||
        record.rubric_sha256 !== plan.rubric_sha256 || !isDigest(record.raw_response_sha256) ||
        !record.usage || !record.cost) throw Error("prior_call");
    if (record.status === "succeeded") {
      const judgment = record.judgment;
      const stored = typeof row.judgment === "string" ? JSON.parse(row.judgment) : row.judgment;
      if (!stored || sha256Json(stored) !== sha256Json(judgment)) throw Error("prior_judgment");
      if (!judgment || record.error || record.validation?.json !== "pass" ||
          record.validation.schema !== "pass" || record.validation.citations !== "pass") throw Error("prior_judgment");
      const checked = validateJudgment(JSON.stringify({ratings:judgment.ratings, rationale:judgment.rationale}), packet);
      const expected = checked.judgment && sealJudgment(checked.judgment, packet,
        `${start.mode}:${call.model.model_id}:${call.model.region}`, call.repeat_index);
      if (!expected || sha256Json(expected) !== sha256Json(judgment)) throw Error("prior_judgment");
    } else if (record.judgment !== null) throw Error("prior_judgment");
    if (record.try === slot.tries) {
      slot.last = record;
      slot.retryable = record.error?.retryable === true && retryTypes.includes(record.error.type);
    }
  }
  if (slots.some(slot => slot.status === "succeeded" && !slot.last)) throw Error("missing_prior_success");
}

const missingUsage = (code: string, retryable: boolean): ProviderReply => ({
  raw_response:null, text:null, usage:UNKNOWN_USAGE, metadata:{},
  error:{type:code, message:code, retryable},
});

export async function runWorker(start: Start, prompt: string, port: Port): Promise<WorkerOutput> {
  if (sha256Json(start.settings) !== sha256Json(DEFAULT_SETTINGS)) throw Error("settings");
  validatePriceCards(start.prices);
  if (start.prices.length !== MODEL_DEFAULTS.length || MODEL_DEFAULTS.some(model => !start.prices.some(price =>
    price.model_id === model.model_id && price.region === model.region &&
      (start.mode === "mock" || price.status === "verified")))) throw Error("price_cards");

  const session = loadSession(start);
  const units = new Map(session.units.map(unit => [unit.packet.unit_id, unit]));
  const system = approvedInstructions(prompt).system;
  const plan = planJudges(session.units, {...start, prompt_source:prompt});
  const slots: Slot[] = plan.calls.map(call => ({call, key:{unit_id:call.unit_id, model_key:call.model.key, repeat_index:call.repeat_index},
    tries:0, ended:false, status:"missing", lastId:null}));
  const requests = new Map(plan.calls.map(call => {
    const request = judgeRequest(call, units.get(call.unit_id)!.packet, system, plan.settings, `${call.independent_call_id}:1`);
    const reservation = reserveJudgeRequest(request, start.prices);
    if (reservation.cost.estimated_usd === null) throw Error("reservation");
    return [call.independent_call_id, reservation.cost.estimated_usd];
  }));
  restoreHistory(slots, units, plan, start, session.calls, session.epoch, system);

  async function attempt(slot: Slot, round: Round, retryIndex: number) {
    const call = slot.call;
    const packet = units.get(call.unit_id)!.packet;
    const next = (slot.tries + 1) as 1 | 2;
    const request = judgeRequest(call, packet, system, plan.settings, `${call.independent_call_id}:${next}`);
    const requested = new Date().toISOString();
    const reserved = requests.get(call.independent_call_id)!;
    const invocation: Omit<Invoke, "id" | "op"> = {
      slot:slot.key, try:next, round, attempt_id:request.attempt_id, independent_call_id:call.independent_call_id,
      packet_sha256:call.packet_sha256, request:bedrockConverseRequest(request), reserve_usd:reserved,
    };
    let reply: Reply | null;
    for (let conflict = 0; ; conflict++) {
      port.signal.throwIfAborted();
      reply = await port.invoke(invocation);
      if (port.signal.aborted) break;
      if (!reply || reply.ok || reply.reason !== "retry_later") break;
      if (conflict === 2) { slot.stopped = true; return; }
      await delay(1_500, undefined, {signal:port.signal});
    }
    if (!reply || (port.signal.aborted && (reply.ok || reply.reason === "transport_error"))) {
      // The invocation may have been billed, but no terminal record will be emitted.
      // Keep its ID for the shell to reconcile without incrementing confirmed tries.
      slot.status = "unknown_billing";
      slot.lastId = request.attempt_id;
      slot.last = undefined;
      slot.stopped = true;
      slot.ended = false;
      return;
    }
    // Explicit pre-call denials do not supersede the last recorded attempt.
    if (port.signal.aborted) return;
    if (!reply.ok && reply.reason !== "transport_error") {
      if ((STOP_REASONS as readonly string[]).includes(reply.reason)) port.stop();
      // Budget denial precedes CALL Put, so it cannot replace the latest recorded attempt.
      else slot.stopped = true;
      return;
    }
    let decoded: ProviderReply;
    if (reply.ok) {
      decoded = decodeBedrockConverse(reply.receipt);
      if (decoded.error) decoded.error = {...decoded.error, message:decoded.error.type};
      if (start.mode === "mock") decoded.usage = {...decoded.usage, source:"mock_assumption"};
    } else {
      const reason = reply.detail === "throttle" ? "throttled" : reply.detail;
      decoded = missingUsage(reason && retryTypes.includes(reason) ? reason : "transport_error",
        reason !== undefined && retryTypes.includes(reason));
    }
    const checked = finishJudgeAttempt(plan, call, packet, request, decoded, start.mode, retryIndex,
      requested, new Date().toISOString(), start.prices);
    const {raw_response: _raw, parsed_response: _parsed, provider_metadata: _provider, uncertainty: _uncertainty, ...audit} = checked;
    const record: CallRecord = {...audit, round, try:next, reserved_usd:reserved};
    port.record({op:"record", id:reply.id, record});
    Object.assign(slot, {tries:next, ended:true, last:record, status:record.status,
      lastId:record.attempt_id, lastRound:round, retryable:record.error?.retryable === true});
  }

  async function schedule(queue: Slot[], work: (slot:Slot) => Promise<void>) {
    async function lane(pending: Slot[]) {
      for (let slot = pending.shift(); slot && !port.signal.aborted; slot = pending.shift()) {
        try { await work(slot); } catch (error) {
          if (!port.signal.aborted) throw error;
        }
      }
    }
    await Promise.all(MODEL_DEFAULTS.flatMap(model => {
      const pending = queue.filter(slot => slot.key.model_key === model.key);
      return Array.from({length:start.per_model_concurrency}, () => lane(pending));
    }));
  }

  await schedule(slots, async slot => {
    if (slot.status === "succeeded" || slot.lastRound === "extra" || slot.tries >= start.slot_max_tries) return;
    if (slot.tries === 0) await attempt(slot, "initial", 0);
    if (slot.tries === 1 && !slot.stopped && slot.retryable && start.slot_max_tries === 2 && !port.signal.aborted) {
      await delay(2_000, undefined, {signal:port.signal});
      await attempt(slot, "initial", 1);
    }
  });
  // The shell grants the eligible snapshot using #92 extra_round_slots; repeat this after takeover.
  const retry = start.slot_max_tries === 2 ? [...units.keys()].flatMap(id => {
    const group = slots.filter(slot => slot.key.unit_id === id);
    return group.every(slot => slot.ended && slot.status !== "succeeded")
      ? group.filter(slot => slot.tries === 1 && !slot.stopped) : [];
  }) : [];
  await schedule(retry, slot => attempt(slot, "extra", 0));

  // A missing wire receipt remains unknown_billing in the shell summary. With no
  // terminal record for that attempt, the V1 publication represents it as missing.
  const records = slots.flatMap(slot => slot.last && slot.last.status === slot.status ? [slot.last] : []);
  const scope = session.units.map(unit => ({unit_id:unit.packet.unit_id, member:start.member, session:start.sid}));
  const participant_import = records.some(record => record.status === "succeeded")
    ? judgePublication({plan, records, final:records}, session.units, scope, start.mode) : [];
  return {op:"result", participant_import, import_sha256:sha256Json(participant_import), slots:slots.map(slot => ({
    ...slot.key, status:slot.status, tries_used:slot.tries, attempt_id:slot.lastId,
  }))};
}
