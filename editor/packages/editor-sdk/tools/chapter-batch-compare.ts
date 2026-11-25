/** Mock-only comparison of trusted exports. Outputs outside the checkout. */
import { closeSync, fsyncSync, openSync, readFileSync, realpathSync, writeFileSync, writeSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { approvedInstructions, DIMENSIONS, MODEL_DEFAULTS, type InferenceSettings, type Judgment } from "../src/offline/judge-contract";
import { planJudges, runJudges, summarizeJudgeCosts, type AttemptRecord, type AuditRecord, type JudgeProvider, type JudgeUnit, type ProviderReply, type ProviderRequest } from "../src/offline/judge-runner";
import { buildBatchPackets, restoreBlindPackets, type BatchPacket, type BatchOrder } from "../src/offline/chapter-batch-packet";
import type { BlindPacket } from "../src/offline/chapter-packet";
import { batchSystemInstructions, runBatchJudges, type BatchAudit } from "../src/offline/chapter-batch-runner";
import { MockJudgeProvider, MOCK_USAGE } from "../src/offline/judge-providers";
import { packetsFromExport } from "./chapter-packet-export";
import { estimateCost, sumUsd, UNKNOWN_USAGE } from "../src/offline/judge-cost";
import { privateOutputPath } from "./private-output";

const BATCH_PROMPT = new URL("../../../variants/junhyun-review/JUDGE_BATCH_PROMPT_V1.md", import.meta.url);
const PROMPTS = new URL("../../../scripts/experiments/issue15/", import.meta.url);
interface Row { unit: string; model: string; repeat: number; position: number; judgment: Judgment }
type Pair = [Row, Row];
type Failure = { invalid_calls: number; missing_units: number; valid_judgments: number; lost_judgments: number;
  citation_failures: number; citation_passes: number };
interface ComparisonSettings {
  concurrency: number; max_tokens: number; timeout_ms: number; middleWidth?: 2 | 3; run_id: string;
  profile?: "controlled" | "operational";
}
function groupPlans(middleWidth: 2 | 3): {name: string; size: "document" | 2 | 3; order: BatchOrder}[] {
  return [
    {name: "middle", size: middleWidth, order: "manifest"},
    {name: "document", size: "document", order: "manifest"},
    {name: "reverse_order_probe", size: "document", order: "reversed"},
    {name: "rotated_order_probe", size: "document", order: "rotated"},
    {name: "seeded_order_probe", size: "document", order: {seed: 83}},
  ];
}

function comparisonSettings(input: ComparisonSettings) {
  const batch = {temperature: 0, max_tokens: input.max_tokens, timeout_ms: input.timeout_ms};
  return {batch, single: input.profile === "operational" ? {...batch, max_tokens: 2048, timeout_ms: 60_000} : batch};
}

/** No provider is constructed or called. Byte counts intentionally overestimate input tokens. */
export function planComparison(documents: ReturnType<typeof packetsFromExport>, input: ComparisonSettings) {
  const settings = comparisonSettings(input);
  const v1 = readFileSync(new URL("JUDGE_PROMPT_V1.md", PROMPTS), "utf8");
  const batchSystem = batchSystemInstructions(v1, readFileSync(BATCH_PROMPT, "utf8"));
  const summarize = (system: string, packets: (BlindPacket | BatchPacket)[], config: InferenceSettings) => {
    const inputBytes = packets.map(packet => Buffer.byteLength(system + JSON.stringify(packet)));
    return {calls: 4 * packets.length, input_byte_ceiling_per_call: Math.max(0, ...inputBytes), settings: config,
      estimated_usd: sumUsd(inputBytes.flatMap(input_tokens => MODEL_DEFAULTS.flatMap(model =>
        Array.from({length: 2}, () => estimateCost(model, {...UNKNOWN_USAGE, input_tokens,
          output_tokens: config.max_tokens, billing_details_complete: true}).estimated_usd!))))};
  };
  const stages = {
    single: summarize(approvedInstructions(v1).system, documents.flatMap(doc => doc.packets), settings.single),
    ...Object.fromEntries(groupPlans(input.middleWidth ?? 3).map(({name, size, order}) => [name,
      summarize(batchSystem, documents.flatMap(doc => buildBatchPackets(doc.source, doc.audit.source_sha256, size, order)), settings.batch)])),
  };
  return {profile: input.profile ?? "controlled", concurrency: input.concurrency, automatic_retries: 0,
    calls: Object.values(stages).reduce((sum, stage) => sum + stage.calls, 0),
    estimated_usd: sumUsd(Object.values(stages).map(stage => stage.estimated_usd)), stages};
}

function score(packet: BlindPacket): Judgment {
  const evidence = packet.evidence.find(row => row.level === "global")!;
  return {
    ratings: Object.fromEntries(DIMENSIONS.map(d => [d, "3"])) as Judgment["ratings"],
    rationale: Object.fromEntries(DIMENSIONS.map(d => [d, {evidence_id: evidence.id,
      quote: evidence.text.slice(0, 20), explanation: "Synthetic example for wire and citation checks only."}])) as Judgment["rationale"],
  };
}

export function scriptedComparisonReply(request: ProviderRequest): ProviderReply {
  const packet: BlindPacket | BatchPacket = JSON.parse(request.packet_json);
  const value = packet.schema === "chapter-judge-packet-v1" ? score(packet) : {
    judgments: restoreBlindPackets(packet).map(unit => ({unit_id: unit.unit_id, ...score(unit)})),
  };
  return {text: JSON.stringify(value), raw_response: value, usage: structuredClone(MOCK_USAGE),
    metadata: {synthetic: true, stopReason: "end_turn"}};
}

const key = (row: Row) => JSON.stringify([row.unit, row.model, row.repeat]);
function align(left: Row[], right: Row[], index = key): Pair[] {
  const other = new Map(right.map(row => [index(row), row]));
  return left.flatMap(row => {
    const match = other.get(index(row));
    return match ? [[row, match] as Pair] : [];
  });
}
function pairedStats(pairs: Pair[]) {
  return Object.fromEntries(DIMENSIONS.map(dimension => {
    const values = pairs.flatMap(([a,b]) => /^[1-5]$/.test(a.judgment.ratings[dimension]) && /^[1-5]$/.test(b.judgment.ratings[dimension])
      ? [Number(b.judgment.ratings[dimension]) - Number(a.judgment.ratings[dimension])] : []);
    const nonNumeric = pairs.filter(([a,b]) => !/^[1-5]$/.test(a.judgment.ratings[dimension]) || !/^[1-5]$/.test(b.judgment.ratings[dimension]));
    return [dimension, {matched_rows: pairs.length, numeric_pairs: values.length, non_numeric_pairs: nonNumeric.length,
      non_numeric_exact: nonNumeric.filter(([a,b]) => a.judgment.ratings[dimension] === b.judgment.ratings[dimension]).length,
      exact_agreement: values.length ? values.filter(x => x === 0).length / values.length : null,
      mad: values.length ? values.reduce((n,x) => n+Math.abs(x),0) / values.length : null,
      signed_difference: values.length ? values.reduce((n,x) => n+x,0) / values.length : null}];
  }));
}

export function pairedEquivalence(single: Row[], batch: Row[]) {
  const batchRows = new Map(batch.map(row => [key(row), row]));
  const repeatPairs = align(single.filter(r => r.repeat === 1), single.filter(r => r.repeat === 2),
    r => JSON.stringify([r.unit, r.model]));
  return Object.fromEntries(DIMENSIONS.map(dimension => {
    const complete = repeatPairs.flatMap(([first, second]) => {
      const a = batchRows.get(key(first))?.judgment.ratings[dimension];
      const b = batchRows.get(key(second))?.judgment.ratings[dimension];
      const x = first.judgment.ratings[dimension], y = second.judgment.ratings[dimension];
      if (![a,b,x,y].every(value => value !== undefined && /^[1-5]$/.test(value))) return [];
      return [{baseline: Math.abs(Number(x)-Number(y)), cross: (Math.abs(Number(x)-Number(a))+Math.abs(Number(y)-Number(b)))/2}];
    });
    const mean = (field: "baseline" | "cross") => complete.length
      ? complete.reduce((total,row) => total + row[field], 0) / complete.length : null;
    const baseline_mad = mean("baseline"), cross_mad = mean("cross");
    return [dimension, {complete_unit_model_pairs: complete.length, baseline_mad, cross_mad,
      meets_descriptive_threshold: cross_mad === null || baseline_mad === null ? null : cross_mad <= baseline_mad}];
  }));
}

function report(rows: Row[], failures: Failure, planned: number, attempts: number, latencies: number[], wall: number, usage: unknown) {
  return {calls_planned: planned, attempts, findings: {...failures,
    invalid_response_rate: attempts ? failures.invalid_calls / attempts : null,
    citation_pass_rate: failures.citation_passes + failures.citation_failures
      ? failures.citation_passes / (failures.citation_passes + failures.citation_failures) : null},
    latency_ms: {attempts: latencies, wall_clock: wall}, usage,
    within_model: Object.fromEntries(["nova", "deepseek"].map(model => [model,
      pairedStats(align(rows.filter(r => r.model === model && r.repeat === 1),
        rows.filter(r => r.model === model && r.repeat === 2), r => r.unit))])),
    between_models: pairedStats(align(rows.filter(r => r.model === "nova"), rows.filter(r => r.model === "deepseek"), r => JSON.stringify([r.unit, r.repeat])))};
}

// Use the V1 Runner unchanged. A lane evaluates one chapter's four calls in order.
async function compareIndividual(units: JudgeUnit[], run_id: string, prompt_source: string, provider: JudgeProvider,
  limit: number, settings: InferenceSettings, audit: (record: unknown) => void) {
  const records: AuditRecord[] = [];
  const started = new Set<string>();
  const stop = new AbortController();
  let index = 0;
  const bounded: JudgeProvider = {mode:"mock", invoke: (request, signal) => {
    if (stop.signal.aborted) return Promise.reject(Error("comparison halted"));
    return provider.invoke(request, AbortSignal.any([signal, stop.signal]));
  }};
  const lane = async () => {
    while (!stop.signal.aborted && index < units.length) {
      await runJudges([units[index++]], {run_id, prompt_source, settings, provider:bounded, on_record: row => {
        if (stop.signal.aborted && (row.event === "attempt_started" || !started.has(row.attempt_id))) return;
        try {
          audit({arm:"single", row});
          records.push(row);
          if (row.event === "attempt_started") started.add(row.attempt_id);
        } catch {
          stop.abort();
        }
        // Do not refill a lane while a timed-out provider might still be active.
        if (row.event === "attempt_finished" && row.status === "timeout") stop.abort();
      }});
    }
  };
  await Promise.all(Array.from({length:Math.min(limit, units.length)}, lane));
  if (stop.signal.aborted) throw Error("individual comparison halted by timeout or durable audit failure; inspect audit JSONL");
  return records;
}

export async function compareJudgeMethods(documents: ReturnType<typeof packetsFromExport>, settings: ComparisonSettings,
  audit: (record: unknown) => void, provider = new MockJudgeProvider(scriptedComparisonReply)) {
  if (!Number.isSafeInteger(settings.concurrency) || settings.concurrency < 1) throw Error("invalid comparison concurrency");
  if (provider.mode !== "mock") throw Error("comparison is mock-only");
  const inference = comparisonSettings(settings);
  const prompt_source = readFileSync(new URL("JUDGE_PROMPT_V1.md", PROMPTS), "utf8");
  const batch_prompt_source = readFileSync(BATCH_PROMPT, "utf8");
  const units: JudgeUnit[] = documents.flatMap(({packets, source, audit}) => packets.map(packet => ({
    packet, source, trust_digest: audit.source_sha256,
  })));
  const baselineStart = performance.now();
  const baselinePlan = planJudges(units, {run_id:settings.run_id + "-single", prompt_source, settings: inference.single});
  const baseline = await compareIndividual(units, baselinePlan.run_id, prompt_source, provider, settings.concurrency, inference.single, audit);
  const actual = baseline.filter((r): r is AttemptRecord => r.event === "attempt_finished");
  const individual = actual.flatMap(r => r.judgment ? [{unit: r.unit_id, model: r.model_key,
    repeat: r.repeat_index, position: 0, judgment: r.judgment}] : []);
  const baselineReport = report(individual, {invalid_calls: actual.filter(r => r.status === "invalid_response").length,
    missing_units: baselinePlan.calls.length - actual.length, valid_judgments: individual.length,
    lost_judgments: baselinePlan.calls.length - individual.length,
    citation_failures: actual.filter(r => r.validation.citations === "fail").length,
    citation_passes: actual.filter(r => r.validation.citations === "pass").length}, baselinePlan.calls.length, actual.length,
    actual.map(r => Date.parse(r.responded_at) - Date.parse(r.requested_at)), performance.now() - baselineStart,
    summarizeJudgeCosts(baseline, baselinePlan).total);
  const bytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value), "utf8");
  const packetBytes = documents.map(doc => {
    const batch = buildBatchPackets(doc.source, doc.audit.source_sha256)[0];
    const original = doc.packets.reduce((total, packet) => total + bytes(packet), 0);
    return {chapters:doc.packets.length, shared_excerpts:batch.evidence.length, original_packet_bytes:original,
      batch_packet_bytes:bytes(batch)};
  });
  const inputs = documents.map(doc => ({source: doc.source, trust_digest: doc.audit.source_sha256}));
  const runGroup = async (name: string, groupSize: "document" | 2 | 3, order: BatchOrder) => {
    const result = await runBatchJudges(inputs, {run_id: settings.run_id + "-" + name, prompt_source, batch_prompt_source,
      concurrency: settings.concurrency, maxCalls: 4 * units.length, maxEstimatedUsd: "100", groupSize, order, provider,
      settings: inference.batch,
      audit: row => audit({arm: name, row})});
    if (result.auditFailed) throw Error("batch comparison audit failed");
    const starts = new Map(result.records.flatMap(row => row.event === "attempt_started" ? [[row.attempt_id, row] as const] : []));
    const attempts = result.records.filter((row): row is Extract<BatchAudit, {status: string}> => row.event === "attempt_finished");
    const rows = attempts.flatMap(row => {
      const start = starts.get(row.attempt_id)!;
      return row.validation?.status === "succeeded" ? row.validation.units.flatMap((unit, position) => unit.judgment ? [{unit: unit.unit_id, model: start.input.model.key,
        repeat: start.input.repeat_index, position, judgment: unit.judgment}] : []) : [];
    });
    return {rows, summary: report(rows, {
      invalid_calls: attempts.filter(r => (r.validation !== null && r.validation.status !== "succeeded") || r.reason === "output_truncated").length,
      missing_units: result.plannedJudgments - attempts.reduce((n,r) => n+(r.validation?.units.filter(u => !u.errors.includes("missing_unit")).length ?? 0),0),
      valid_judgments: rows.length, lost_judgments: result.plannedJudgments - rows.length,
      citation_failures: attempts.flatMap(r => r.validation?.units ?? []).filter(u => u.errors.some(e => e.includes(":"))).length,
      citation_passes: rows.length}, result.plannedCalls, starts.size, attempts.map(r => r.duration_ms), result.wallClockMs, result.costs())};
  };
  const runs = [];
  for (const {name, size, order} of groupPlans(settings.middleWidth ?? 3)) runs.push(await runGroup(name, size, order));
  const [middle, document, reverse, rotated, seeded] = runs;
  const probes = {reversed: reverse, rotated, seeded};
  const reordered = Object.fromEntries(Object.entries(probes).map(([name, probe]) =>
    [name, pairedStats(align(document.rows, probe.rows).filter(([a,b]) => a.position !== b.position))]));
  return {synthetic_mock: true, semantic_quality_and_provider_latency_verified: false,
    profile: settings.profile ?? "controlled", inference, concurrency: settings.concurrency,
    packet_bytes_by_document: packetBytes, single: baselineReport, middle: middle.summary,
    document: document.summary, reverse_order_probe: reverse.summary, rotated_order_probe: rotated.summary, seeded_order_probe: seeded.summary,
    equivalence: {single_middle: pairedEquivalence(individual, middle.rows), single_document: pairedEquivalence(individual, document.rows)},
    exact_agreement_and_mad: {single_middle: pairedStats(align(individual, middle.rows)),
      single_document: pairedStats(align(individual, document.rows)), moved_position: reordered}};

}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [root, hash, outDir, mode = "controlled", ...flags] = process.argv.slice(2);
  if (!root || !hash || !outDir) throw Error("usage: tsx chapter-batch-compare.ts EXPORT MANIFEST_SHA PRIVATE_EXISTING_DIRECTORY [controlled|operational] [--dry-run]");
  const output = privateOutputPath(join(outDir, "comparison.json"));
  const auditOutput = privateOutputPath(join(outDir, "comparison-audit.jsonl"));
  const source = realpathSync(root);
  if (output.startsWith(source + sep) || auditOutput.startsWith(source + sep)) throw Error("comparison output must be outside the source export");
  const documents = packetsFromExport(source, hash);
  if ((mode !== "controlled" && mode !== "operational") || flags.length > 1 ||
    (flags.length && flags[0] !== "--dry-run")) throw Error("unexpected comparison arguments");
  const settings = {run_id: new Date().toISOString(), concurrency: 4, profile: mode,
    max_tokens: mode === "controlled" ? 2048 : 8192, timeout_ms: mode === "controlled" ? 60_000 : 120_000} as const;
  if (flags[0] === "--dry-run") {
    writeFileSync(output, JSON.stringify(planComparison(documents, settings), null, 2) + "\n", {flag: "wx", mode: 0o600});
    process.exit(0);
  }
  // Open/close per audit write so a late response after comparison completion can still be recorded.
  closeSync(openSync(auditOutput, "wx", 0o600));
  const summary = await compareJudgeMethods(documents, settings, row => {
    const fd = openSync(auditOutput, "a");
    try { writeSync(fd, JSON.stringify(row) + "\n"); fsyncSync(fd); }
    finally { closeSync(fd); }
  });
  writeFileSync(output, JSON.stringify(summary, null, 2) + "\n", {flag: "wx", mode: 0o600});
}
