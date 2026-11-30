/**
 * B6 (P-noexample) pipeline of the Judge worker Runner against the vendored Python adapter.
 *
 * The export is a synthetic v7 session with typing bursts and AI requests (invented text, made once
 * by server/backend/tests/judge_b6_sessions.b6_session). Each test copies it, rewrites
 * judge_worker.json for the JOB under test and re-anchors manifest.json. The adapter runs as the
 * worker image runs it: `<server venv python> -I -B adapter.py`. No network, no model calls.
 */
import { copyFileSync, cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import canonicalize from "canonicalize";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sha256Json, sha256Text } from "../src/hash";
import { verifyBlindChapterPacket } from "../src/offline/chapter-packet";
import { approvedInstructionsFor, DEFAULT_SETTINGS, DIMENSIONS, JUDGE_METHODS, validateJudgment,
  type JudgeMethod } from "../src/offline/judge-contract";
import { estimateCost, PROVISIONAL_PRICES } from "../src/offline/judge-cost";
import { B6_RECORD_FIELDS, finishJudgeAttemptB6, type AdapterVerdict } from "../src/offline/judge-b6";
import { decodeBedrockConverse, MOCK_USAGE } from "../src/offline/judge-providers";
import { judgeRequest, planJudges, type JudgeUnit } from "../src/offline/judge-runner";
import { ADAPTER_TIMEOUT_MS, buildB6, settle, validateB6 } from "../tools/bottom-up-adapter";
import { packetsFromVerifiedFiles, readVerifiedExport } from "../tools/chapter-packet-source";
import { runWorker, type WorkerPrompts } from "../tools/judge-worker-run";
import { slotId, WORKER_PROTOCOL, type CallRecord, type Invoke, type Start, type WorkerOutput } from "../tools/judge-worker-protocol";

const SDK = new URL("..", import.meta.url).pathname;
const BACKEND = join(SDK, "../../../server/backend");
const FIXTURE = join(SDK, "test/fixtures/judge-b6/export");
const prompts: WorkerPrompts = {
  v1:readFileSync(join(SDK, "../../scripts/experiments/issue15/JUDGE_PROMPT_V1.md"), "utf8"),
  b6:readFileSync(join(BACKEND, "judge_worker/bottom_up/handoff/prompts/P-noexample.system.txt"), "utf8"),
};
const scenarios: Record<string, unknown>[] =
  readFileSync(new URL("../../../../contract/judge-worker/scenarios.jsonl", import.meta.url), "utf8")
    .trim().split("\n").map(line => JSON.parse(line));
const manifestOf = (dir: string) => sha256Text(readFileSync(join(dir, "manifest.json"), "utf8"));
const sessionDir = () => {
  const manifest = JSON.parse(readFileSync(join(FIXTURE, "manifest.json"), "utf8"));
  const [member, sid] = Object.keys(manifest.sessions)[0].split("/");
  return {member, sid};
};
const {member, sid} = sessionDir();
const scratch: string[] = [];

beforeAll(() => {
  process.env.JUDGE_B6_PYTHON = join(BACKEND, ".venv/bin/python");
  process.env.JUDGE_B6_ADAPTER = join(BACKEND, "judge_worker/bottom_up/adapter.py");
});
afterAll(() => { for (const dir of scratch) rmSync(dir, {recursive:true, force:true}); });

/** A copy of the export whose JOB names `method` (job_key and run_id as the shell derives them). */
function stage(method: string, opts: {calls?: unknown[]; epoch?: number; keyMethod?: string} = {}) {
  const dir = mkdtempSync(join(tmpdir(), "judge-b6-"));
  scratch.push(dir);
  cpSync(FIXTURE, dir, {recursive:true});
  const name = `${member}/${sid}/judge_worker.json`;
  const worker = JSON.parse(readFileSync(join(dir, name), "utf8"));
  const job = worker.job;
  const jobKey = sha256Json({manifest_sha256:job.manifest_sha256, evidence_sha256:job.evidence_sha256,
    final_doc_sha256:job.final_doc_sha256, member, sid, method:opts.keyMethod ?? method});
  Object.assign(job, {method, job_key:jobKey, run_id:"jw-" + jobKey.slice(0, 24), state:"running",
    lease_epoch:opts.epoch ?? 1});
  worker.calls = opts.calls ?? [];
  writeFileSync(join(dir, name), JSON.stringify(worker, null, 2) + "\n");
  const manifest = JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8"));
  manifest.files[name] = sha256Text(readFileSync(join(dir, name), "utf8"));
  writeFileSync(join(dir, "manifest.json"), JSON.stringify(manifest, null, 2));
  return {dir, manifest_sha256:manifestOf(dir), run_id:job.run_id as string};
}

function start(staged: ReturnType<typeof stage>, extra: Partial<Start> = {}): Start {
  return {op:"start", protocol:WORKER_PROTOCOL, export_dir:staged.dir, manifest_sha256:staged.manifest_sha256,
    member, sid, run_id:staged.run_id, prior_calls:[], used_tries:{}, slot_max_tries:2, per_model_concurrency:2,
    settings:{...DEFAULT_SETTINGS}, prices:structuredClone([...PROVISIONAL_PRICES]), mode:"mock", ...extra};
}

const converse = (text: string) => ({output:{message:{role:"assistant", content:[{text}]}}, stopReason:"end_turn",
  usage:{inputTokens:1200, outputTokens:120}});

/** A valid B6 answer: alias D (the document) quoting the target chapter's first characters. */
function b6Answer(wire: string, fenced = false) {
  const packet = JSON.parse(wire);
  const quote = String(packet.chapters[packet.target_chapter]).slice(0, 8);
  const text = JSON.stringify({ratings:Object.fromEntries(DIMENSIONS.map(d => [d, "3"])),
    rationale:Object.fromEntries(DIMENSIONS.map(d => [d, {evidence_id:"D", quote, explanation:"합성 답변의 근거."}]))});
  return fenced ? "```json\n" + text + "\n```" : text;
}
/** A valid V1 answer citing the first citable excerpt, like transport.mock_converse. */
function v1Answer(wire: string) {
  const packet = JSON.parse(wire);
  const e = packet.evidence.find((row: {level: string}) => ["direct", "candidate", "global"].includes(row.level));
  return JSON.stringify({ratings:Object.fromEntries(DIMENSIONS.map(d => [d, "3"])),
    rationale:Object.fromEntries(DIMENSIONS.map(d => [d, {evidence_id:e.id, quote:e.text.slice(0, 20), explanation:"Synthetic."}]))});
}

async function drive(s: Start, answer: (invoke: Omit<Invoke, "op" | "id">) => string, limit = Infinity) {
  const invokes: Omit<Invoke, "op" | "id">[] = [], records: CallRecord[] = [];
  const controller = new AbortController();
  let id = 0;
  const result = await runWorker(s, prompts, {signal:controller.signal, stop:() => controller.abort(),
    invoke:async message => {
      invokes.push(message);
      // Past the limit no receipt comes back (unknown_billing, no record), as when a lease dies.
      if (invokes.length > limit) return null;
      return {op:"reply", id:++id, ok:true, receipt:converse(answer(message))};
    },
    record:message => { records.push(message.record); }});
  return {invokes, records, result: result as Extract<WorkerOutput, {op: "result"}>};
}
const wireOf = (invoke: Omit<Invoke, "op" | "id">) => invoke.request.body.messages[0].content[0].text;

/** The shell's CALL item for a finished record (judge_job.call_finish_items, the fields restoreHistory reads). */
function callRow(record: CallRecord, epoch = 1) {
  return {PK:`JW#${member}#${sid}`, SK:`CALL#${record.unit_id}#${record.model_key}#${record.repeat_index}#${record.try}`,
    unit_id:record.unit_id, model_key:record.model_key, repeat_index:record.repeat_index, try:record.try,
    round:record.round, attempt_epoch:epoch, status:record.status, attempt_id:record.attempt_id,
    independent_call_id:record.independent_call_id, packet_sha256:record.packet_sha256,
    ...(record.record_version ? {wire_sha256:record.wire_sha256} : {}),
    ...(record.judgment ? {judgment:JSON.stringify(record.judgment)} : {})};
}
const resumeFrom = (records: CallRecord[]) => ({
  prior_calls:records, used_tries:Object.fromEntries(records.map(r => [slotId(r), r.try])),
});

function v1Units(staged: ReturnType<typeof stage>): JudgeUnit[] {
  const batch = packetsFromVerifiedFiles(readVerifiedExport(staged.dir, staged.manifest_sha256), staged.manifest_sha256)[0];
  return batch.packets.map(packet => ({packet, source:batch.source, trust_digest:batch.audit.source_sha256}));
}
async function b6Units(staged: ReturnType<typeof stage>) {
  const units = v1Units(staged);
  const built = await buildB6({export_dir:staged.dir, manifest_sha256:staged.manifest_sha256, member, sid,
    v1:units.map(u => ({unit_id:u.packet.unit_id, packet_json:canonicalize(u.packet)!, packet_sha256:u.packet.packet_sha256}))});
  units.forEach((u, i) => { u.b6 = built[i]; });
  return units;
}

describe("Judge worker B6 pipeline (judge-b6-pnoexample-2x2)", {timeout:180_000}, () => {
  it("resumes a V1 JOB with stored V1 CALL rows under the B6-capable Runner, V1 bytes unchanged", async () => {
    const first = stage(JUDGE_METHODS.V1);
    const lease1 = await drive(start(first), i => v1Answer(wireOf(i)));
    expect(lease1.invokes).toHaveLength(16);
    expect(lease1.records.every(r => r.status === "succeeded" && r.record_version === undefined)).toBe(true);
    // V1 records keep the exact V1 key set: the v2 pin minus the B6 fields.
    const pin = scenarios.find(s => s.name === "b6_all_success")!.record_keys as string[];
    const v1Keys = pin.filter(k => !(B6_RECORD_FIELDS as readonly string[]).includes(k));
    for (const r of lease1.records) expect(Object.keys(r).sort()).toEqual(v1Keys);
    // The V1 call ID formula and request bytes, recomputed independently.
    const instructions = approvedInstructionsFor(JUDGE_METHODS.V1, prompts.v1);
    for (const invoke of lease1.invokes) {
      const unit = v1Units(first).find(u => u.packet.unit_id === invoke.slot.unit_id)!;
      const model = invoke.request.region === "us-east-1" ? "deepseek" : "nova";
      expect(model).toBe(invoke.slot.model_key);
      expect(wireOf(invoke)).toBe(canonicalize(unit.packet));
      expect(invoke.request.body.system[0].text).toBe(instructions.system);
    }
    const kept = lease1.records.slice(0, 6);
    const second = stage(JUDGE_METHODS.V1, {calls:kept.map(r => callRow(r)), epoch:2});
    const lease2 = await drive(start(second, resumeFrom(kept)), i => v1Answer(wireOf(i)));
    expect(lease2.invokes).toHaveLength(10);
    expect(lease2.result.slots.every(s => s.status === "succeeded")).toBe(true);
    const byAttempt = new Map(lease1.records.map(r => [r.attempt_id, r]));
    for (const r of lease2.records) {
      expect(r.request_sha256).toBe(byAttempt.get(r.attempt_id)!.request_sha256);
      expect(r.independent_call_id).toBe(byAttempt.get(r.attempt_id)!.independent_call_id);
    }
    expect(lease2.result.participant_import[0].projection).not.toHaveProperty("method");
    expect(lease2.result.import_sha256).toBe(lease1.result.import_sha256);
  });

  it("plans a B6 JOB on the exact wire, maps aliases to V1 EV: ids before sealing, and resumes across leases", async () => {
    const first = stage(JUDGE_METHODS.B6);
    const units = await b6Units(first);
    const wires = new Map(units.map(u => [u.packet.unit_id, u.b6!]));
    const lease1 = await drive(start(first), invoke => b6Answer(wireOf(invoke)));
    expect(lease1.invokes).toHaveLength(16);
    for (const invoke of lease1.invokes) {
      const b6 = wires.get(invoke.slot.unit_id)!;
      // The exact adapter wire and the whole 4,886-byte P-noexample file are the request.
      expect(wireOf(invoke)).toBe(b6.wire);
      expect(sha256Text(wireOf(invoke))).toBe(b6.wire_sha256);
      expect(invoke.request.body.system[0].text).toBe(prompts.b6);
      expect(Buffer.byteLength(invoke.request.body.system[0].text, "utf8")).toBe(4886);
      // The reservation is priced from the observed body bytes (+256 envelope, max_tokens output).
      const bodyBytes = Buffer.byteLength(JSON.stringify(invoke.request.body), "utf8");
      const model = (invoke.slot.model_key === "nova"
        ? {key:"nova", model_id:"global.amazon.nova-2-lite-v1:0", provider:"aws-bedrock", region:"ap-northeast-2"} as const
        : {key:"deepseek", model_id:"deepseek.v3.2", provider:"aws-bedrock", region:"us-east-1"} as const);
      expect(invoke.reserve_usd).toBe(estimateCost(model, {...MOCK_USAGE, input_tokens:bodyBytes + 256,
        output_tokens:DEFAULT_SETTINGS.max_tokens}).estimated_usd);
      expect(invoke.request.body.inferenceConfig.maxTokens).toBe(2048);
    }
    // B6 call IDs bind the method and the wire; the V1 packet hash stays the call's packet_sha256.
    const plan = planJudges(units, {run_id:first.run_id, prompt_source:prompts.b6, method:JUDGE_METHODS.B6});
    for (const call of plan.calls) {
      expect(call.independent_call_id).toBe(sha256Text(canonicalize({run:first.run_id, method:JUDGE_METHODS.B6,
        packet:call.packet_sha256, wire:wires.get(call.unit_id)!.wire_sha256, unit:call.unit_id, model:call.model,
        repeat:call.repeat_index, prompt:sha256Text(prompts.b6), settings:DEFAULT_SETTINGS})!));
    }
    const pin = scenarios.find(s => s.name === "b6_all_success")!;
    for (const r of lease1.records) {
      expect(r.status).toBe("succeeded");
      expect(Object.keys(r).sort()).toEqual(pin.record_keys);
      expect(r.record_version).toBe(pin.record_version);
      expect(r.verdict_mode).toBe("SINGLE_FENCE_NORMALIZED");
      expect(r.normalization?.applied).toBe(false);
      expect(r.dual_modes?.RAW_STRICT.strict_valid).toBe(true);
      expect(r.text_block_count).toBe(1);
      expect(r.wire_sha256).toBe(wires.get(r.unit_id)!.wire_sha256);
      expect(Object.values(r.judgment!.rationale).every(e => e.evidence_id === "EV:document")).toBe(true);
    }
    expect(lease1.result.participant_import[0].projection).toMatchObject({method:JUDGE_METHODS.B6});

    const kept = lease1.records.slice(0, 6);
    const second = stage(JUDGE_METHODS.B6, {calls:kept.map(r => callRow(r)), epoch:2});
    const lease2 = await drive(start(second, resumeFrom(kept)), invoke => b6Answer(wireOf(invoke)));
    expect(lease2.invokes).toHaveLength(10);
    expect(lease2.result.slots.every(s => s.status === "succeeded")).toBe(true);
    const byAttempt = new Map(lease1.records.map(r => [r.attempt_id, r]));
    for (const r of lease2.records) {
      expect(r.request_sha256).toBe(byAttempt.get(r.attempt_id)!.request_sha256);
      expect(r.independent_call_id).toBe(byAttempt.get(r.attempt_id)!.independent_call_id);
    }
    expect(lease2.result.import_sha256).toBe(lease1.result.import_sha256);
  });

  it("accepts a single fenced B6 answer, seals only EV: ids with the V1 packet, and V1 re-validates it", async () => {
    const staged = stage(JUDGE_METHODS.B6);
    const units = v1Units(staged);
    const run = await drive(start(staged), invoke => b6Answer(wireOf(invoke), true));
    expect(run.records).toHaveLength(16);
    for (const r of run.records) {
      expect(r.status).toBe("succeeded");
      expect(r.normalization?.applied).toBe(true);
      expect(r.dual_modes?.RAW_STRICT.strict_valid).toBe(false);
      expect(r.dual_modes?.SINGLE_FENCE_NORMALIZED.strict_valid).toBe(true);
      const unit = units.find(u => u.packet.unit_id === r.unit_id)!;
      verifyBlindChapterPacket(unit.packet, unit.source, unit.trust_digest);
      expect(r.judgment!.packet_sha256).toBe(unit.packet.packet_sha256);
      expect(Object.values(r.judgment!.rationale).every(e => e.evidence_id?.startsWith("EV:"))).toBe(true);
      const again = validateJudgment(JSON.stringify({ratings:r.judgment!.ratings, rationale:r.judgment!.rationale}), unit.packet);
      expect(again.judgment).not.toBeNull();
    }
  });

  it("refuses a resumed B6 CALL whose wire hash differs from the rebuilt wire (wire_drift)", async () => {
    const first = stage(JUDGE_METHODS.B6);
    const lease1 = await drive(start(first), invoke => b6Answer(wireOf(invoke)), 2);
    const kept = lease1.records.slice(0, 2);
    expect(kept).toHaveLength(2);
    const rows = kept.map(r => callRow(r));
    rows[0].wire_sha256 = "0".repeat(64);
    const second = stage(JUDGE_METHODS.B6, {calls:rows, epoch:2});
    await expect(drive(start(second, resumeFrom(kept)), invoke => b6Answer(wireOf(invoke)))).rejects.toThrow("wire_drift");
    // A drifted record (the wire it claims it was sent) is refused the same way.
    const forged = [{...kept[0], wire_sha256:"0".repeat(64)} as CallRecord, kept[1]];
    const third = stage(JUDGE_METHODS.B6, {calls:kept.map(r => callRow(r)), epoch:2});
    await expect(drive(start(third, resumeFrom(forged)), invoke => b6Answer(wireOf(invoke)))).rejects.toThrow("wire_drift");
  });

  it("binds the method into the JOB identity and refuses unknown methods", async () => {
    const mixed = stage(JUDGE_METHODS.B6, {keyMethod:JUDGE_METHODS.V1});
    await expect(drive(start(mixed), i => v1Answer(wireOf(i)))).rejects.toThrow("job_binding");
    const unknown = stage("judge-b7-2x2");
    await expect(drive(start(unknown), i => v1Answer(wireOf(i)))).rejects.toThrow("unknown_method");
    // V1 records cannot resume a B6 JOB and vice versa.
    const v1 = stage(JUDGE_METHODS.V1);
    const lease = await drive(start(v1), i => v1Answer(wireOf(i)), 1);
    const asB6 = stage(JUDGE_METHODS.B6, {calls:lease.records.map(r => ({...callRow(r), wire_sha256:"x"})), epoch:2});
    await expect(drive(start(asB6, resumeFrom(lease.records)), i => v1Answer(wireOf(i)))).rejects.toThrow(/wire_drift|call_history/);
  });

  it("records mapping_invariant as a terminal failed attempt when V1 rejects a dual-valid mapped judgment", async () => {
    const staged = stage(JUDGE_METHODS.B6);
    const units = await b6Units(staged);
    const plan = planJudges(units, {run_id:staged.run_id, prompt_source:prompts.b6, method:JUDGE_METHODS.B6});
    const call = plan.calls[0];
    const unit = units.find(u => u.packet.unit_id === call.unit_id)!;
    const request = judgeRequest(call, unit.packet, prompts.b6, plan.settings, `${call.independent_call_id}:1`, unit.b6!.wire);
    const text = b6Answer(unit.b6!.wire);
    const reply = decodeBedrockConverse(converse(text));
    const verdict = await validateB6(unit.b6!, text);
    expect(verdict.verdict).toBe(true);
    const forged: AdapterVerdict = structuredClone(verdict);
    forged.mapped!.rationale.content.quote = "INVENTED_QUOTE_NOT_IN_V1";
    const record = finishJudgeAttemptB6(plan, call, unit, request, reply, forged, 1, "mock", 0,
      "2026-11-29T00:00:00.000Z", "2026-11-29T00:00:01.000Z", PROVISIONAL_PRICES);
    expect(record.status).toBe("failed");
    expect(record.error).toEqual({type:"mapping_invariant", message:"mapping_invariant", retryable:false});
    expect(record.judgment).toBeNull();
    const ok = finishJudgeAttemptB6(plan, call, unit, request, reply, verdict, 1, "mock", 0,
      "2026-11-29T00:00:00.000Z", "2026-11-29T00:00:01.000Z", PROVISIONAL_PRICES);
    expect(ok.status).toBe("succeeded");
    expect(ok.judgment?.packet_sha256).toBe(unit.packet.packet_sha256);
  });

  it("keeps an invalid B6 answer invalid_response and V1 plans free of B6 fields", async () => {
    const staged = stage(JUDGE_METHODS.B6);
    const units = await b6Units(staged);
    const plan = planJudges(units, {run_id:staged.run_id, prompt_source:prompts.b6, method:JUDGE_METHODS.B6});
    const call = plan.calls[0];
    const unit = units.find(u => u.packet.unit_id === call.unit_id)!;
    const request = judgeRequest(call, unit.packet, prompts.b6, plan.settings, `${call.independent_call_id}:1`, unit.b6!.wire);
    const verdict = await validateB6(unit.b6!, "{invalid");
    const record = finishJudgeAttemptB6(plan, call, unit, request, decodeBedrockConverse(converse("{invalid")), verdict, 1,
      "mock", 0, "2026-11-29T00:00:00.000Z", "2026-11-29T00:00:01.000Z", PROVISIONAL_PRICES);
    expect(record.status).toBe("invalid_response");
    expect(record.validation.errors).toEqual(["invalid_json"]);
    expect(B6_RECORD_FIELDS.every(k => k in record)).toBe(true);
    // A V1 plan has no method key and refuses a B6 wire; a B6 plan needs one per unit.
    const v1 = v1Units(staged);
    expect(planJudges(v1, {run_id:"r", prompt_source:prompts.v1})).not.toHaveProperty("method");
    expect(() => planJudges(units, {run_id:"r", prompt_source:prompts.v1})).toThrow("wire_drift");
    expect(() => planJudges(v1, {run_id:"r", prompt_source:prompts.b6, method:JUDGE_METHODS.B6})).toThrow("wire_drift");
    const tampered = units.map(u => ({...u, b6:{...u.b6!, wire:u.b6!.wire + " "}}));
    expect(() => planJudges(tampered, {run_id:"r", prompt_source:prompts.b6, method:JUDGE_METHODS.B6})).toThrow("wire_drift");
    expect(() => planJudges(units, {run_id:"r", prompt_source:prompts.v1, method:"judge-b7" as JudgeMethod})).toThrow("unknown_method");
  });
});

/**
 * server/backend/tests/judge_b6_flaky_adapter.py in an empty folder: `<op>:<how>` fails
 * (exit1 | kill | sleep), with `once` only the first such call. Returns the JUDGE_B6_ADAPTER value.
 */
function flakyAdapter(mode: string, once = false) {
  const dir = mkdtempSync(join(tmpdir(), "judge-b6-flaky-"));
  scratch.push(dir);
  copyFileSync(join(BACKEND, "tests/judge_b6_flaky_adapter.py"), join(dir, "adapter.py"));
  writeFileSync(join(dir, "real"), join(BACKEND, "judge_worker/bottom_up/adapter.py"));
  writeFileSync(join(dir, "mode"), mode);
  if (once) writeFileSync(join(dir, "once"), "");
  return join(dir, "adapter.py");
}
async function withAdapter<T>(adapter: string, work: () => Promise<T>): Promise<T> {
  const saved = process.env.JUDGE_B6_ADAPTER;
  process.env.JUDGE_B6_ADAPTER = adapter;
  try { return await work(); } finally { process.env.JUDGE_B6_ADAPTER = saved; }
}
async function withTimeouts<T>(ms: Partial<typeof ADAPTER_TIMEOUT_MS>, work: () => Promise<T>): Promise<T> {
  const saved = {...ADAPTER_TIMEOUT_MS};
  Object.assign(ADAPTER_TIMEOUT_MS, ms);
  try { return await work(); } finally { Object.assign(ADAPTER_TIMEOUT_MS, saved); }
}
// session.py DETERMINISTIC (the shell closes job_failed at once); the transient codes are not in it.
const DETERMINISTIC = ["packet_drift", "prior_judgment", "missing_prior_success", "job_binding", "export_scope",
  "price_cards", "settings", "call_history", "b0_build", "b6_integrity", "wire_drift", "unknown_method"];

describe("B6 adapter child failures", {timeout:180_000}, () => {
  it("maps only the adapter's own {error} line to a deterministic code", () => {
    expect(() => settle('{"error":"b0_build"}\n', {code:3}, "b0_build")).toThrow("b0_build");
    expect(() => settle('{"error":"b6_integrity"}\n', {code:3}, "b0_build")).toThrow("b6_integrity");
    expect(() => settle("", {code:"ENOENT"}, "b0_build")).toThrow("unknown_method");
    // execFile's timeout kill, a spawnSync timeout, a signal or OOM kill, a crash with no line.
    expect(() => settle("", {code:null, killed:true, signal:"SIGTERM"}, "b0_build")).toThrow("adapter_timeout");
    expect(() => settle("", {code:"ETIMEDOUT", signal:"SIGTERM"}, "b6_integrity")).toThrow("adapter_timeout");
    expect(() => settle("", {code:null, signal:"SIGKILL"}, "b0_build")).toThrow("adapter_unavailable");
    expect(() => settle("", {code:1}, "b6_integrity")).toThrow("adapter_unavailable");
    expect(() => settle("", {code:"EAGAIN"}, "b6_integrity")).toThrow("adapter_unavailable");
    expect(() => settle('{"error":"b0_build"}', {code:null, killed:true, signal:"SIGTERM"}, "b0_build")).toThrow("adapter_timeout");
    // Exit 0 without a JSON object is still the adapter's own fault.
    expect(() => settle("", null, "b6_integrity")).toThrow("b6_integrity");
    expect(settle('{"ok":1}', null, "b0_build")).toEqual({ok:1});
  });

  it("reports a build that sleeps past the timeout as adapter_timeout, which is not deterministic", async () => {
    const staged = stage(JUDGE_METHODS.B6);
    const error = await withAdapter(flakyAdapter("build:sleep"), () => withTimeouts({build:1_500},
      () => drive(start(staged), invoke => b6Answer(wireOf(invoke))).then(() => null, (e: Error) => e)));
    expect(error?.message).toBe("adapter_timeout");
    expect(DETERMINISTIC).not.toContain(error?.message);
    const crashed = await withAdapter(flakyAdapter("build:exit1"),
      () => drive(start(staged), invoke => b6Answer(wireOf(invoke))).then(() => null, (e: Error) => e));
    expect(crashed?.message).toBe("adapter_unavailable");
    expect(DETERMINISTIC).not.toContain(crashed?.message);
  });

  for (const how of ["sleep", "exit1", "kill"]) {
    it(`records a paid answer whose validate child fails (${how}) as failed b6_validate_error, and the rest publish`, async () => {
      const staged = stage(JUDGE_METHODS.B6);
      const run = await withAdapter(flakyAdapter(`validate:${how}`, true), () => withTimeouts({validate:1_500},
        () => drive(start(staged), invoke => b6Answer(wireOf(invoke)))));
      expect(run.invokes).toHaveLength(16);
      expect(run.records).toHaveLength(16);
      const failed = run.records.filter(r => r.status !== "succeeded");
      expect(failed).toHaveLength(1);
      const [bad] = failed;
      expect(bad.status).toBe("failed");
      expect(bad.error).toEqual({type:"b6_validate_error", message:how === "sleep" ? "adapter_timeout" : "adapter_unavailable",
        retryable:false});
      expect(bad.judgment).toBeNull();
      // Known billing: the reply's usage and cost are on the record.
      expect(bad.usage.input_tokens).toBe(1200);
      expect(bad.cost.estimated_usd).not.toBeNull();
      expect(bad.normalization).toEqual({applied:false, normalized_text_sha256:null, normalized_text_bytes:null});
      for (const mode of [bad.dual_modes!.RAW_STRICT, bad.dual_modes!.SINGLE_FENCE_NORMALIZED]) {
        expect(mode).toMatchObject({json:"not_checked", format:"not_checked", strict_valid:null, issues:[], ratings:null});
      }
      expect(bad.response_text_sha256).toMatch(/^[0-9a-f]{64}$/);
      expect(run.result.slots.filter(s => s.status === "succeeded")).toHaveLength(15);
      expect(run.result.participant_import).toHaveLength(1);
    });
  }

  it("treats a reply too deeply nested for Python's json as invalid_response, not an adapter failure", async () => {
    const staged = stage(JUDGE_METHODS.B6);
    const deep = "[".repeat(40_000) + "]".repeat(40_000);
    const run = await drive(start(staged), invoke => invoke.slot.repeat_index === 1 && invoke.slot.model_key === "nova"
      ? deep : b6Answer(wireOf(invoke)));
    const bad = run.records.filter(r => r.status !== "succeeded");
    expect(bad.length).toBeGreaterThan(0);
    for (const r of bad) {
      expect(r.status).toBe("invalid_response");
      expect(r.dual_modes!.SINGLE_FENCE_NORMALIZED.issues).toEqual(["invalid_json", "reply_parse_limit"]);
    }
  });
});
