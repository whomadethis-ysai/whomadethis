/** Mock-only comparison of trusted exports. Outputs outside the checkout. */
import { closeSync, fsyncSync, openSync, readFileSync, realpathSync, writeFileSync, writeSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { DIMENSIONS, type Judgment } from "../src/offline/judge-contract";
import { planJudges, runJudges, summarizeJudgeCosts, type AttemptRecord, type AuditRecord, type JudgeProvider, type JudgeUnit, type ProviderReply, type ProviderRequest } from "../src/offline/judge-runner";
import { buildBatchPackets, restoreBlindPackets, type BatchPacket } from "../src/offline/chapter-batch-packet";
import type { BlindPacket } from "../src/offline/chapter-packet";
import { runBatchJudges, type BatchAudit } from "../src/offline/chapter-batch-runner";
import { MockJudgeProvider, MOCK_USAGE } from "../src/offline/judge-providers";
import { packetsFromExport } from "./chapter-packet-export";
import { privateOutputPath } from "./private-output";

const PROMPTS = new URL("../../../scripts/experiments/issue15/", import.meta.url);
interface Row { unit: string; model: string; repeat: number; position: number; judgment: Judgment }
type Pair = [Row, Row];
type Failure = { invalid_calls: number; missing_units: number; valid_judgments: number; lost_judgments: number;
  citation_failures: number; citation_passes: number };
interface ComparisonSettings {
  concurrency: number; individualConcurrency?: number; max_tokens: number; timeout_ms: number; middleWidth?: 2 | 3; run_id: string;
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
    return [dimension, {matched_rows: pairs.length, numeric_pairs: values.length,
      exact_agreement: values.length ? values.filter(x => x === 0).length / values.length : null,
      mad: values.length ? values.reduce((n,x) => n+Math.abs(x),0) / values.length : null,
      signed_difference: values.length ? values.reduce((n,x) => n+x,0) / values.length : null}];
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
  limit: number, audit: (record: unknown) => void) {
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
      await runJudges([units[index++]], {run_id, prompt_source, provider:bounded, on_record: row => {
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
  const individualLimit = settings.individualConcurrency ?? 1;
  if (!Number.isSafeInteger(settings.concurrency) || settings.concurrency < 1
    || !Number.isSafeInteger(individualLimit) || individualLimit < 1) throw Error("invalid comparison concurrency");
  if (provider.mode !== "mock") throw Error("comparison is mock-only");
  const prompt_source = readFileSync(new URL("JUDGE_PROMPT_V1.md", PROMPTS), "utf8");
  const batch_prompt_source = readFileSync(new URL("JUDGE_BATCH_PROMPT_V1.md", PROMPTS), "utf8");
  const units: JudgeUnit[] = documents.flatMap(({packets, source, audit}) => packets.map(packet => ({
    packet, source, trust_digest: audit.source_sha256,
  })));
  const baselineStart = performance.now();
  const baselinePlan = planJudges(units, {run_id:settings.run_id + "-single", prompt_source});
  const baseline = await compareIndividual(units, baselinePlan.run_id, prompt_source, provider, individualLimit, audit);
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
  const runGroup = async (name: string, groupSize: "document" | 2 | 3, reverse = false) => {
    const result = await runBatchJudges(inputs, {run_id: settings.run_id + "-" + name, prompt_source, batch_prompt_source,
      concurrency: settings.concurrency, maxCalls: 4 * units.length, maxEstimatedUsd: "100", groupSize, reverse, provider,
      settings: {temperature: 0, max_tokens: settings.max_tokens, timeout_ms: settings.timeout_ms},
      audit: row => audit({arm: name, row})});
    if (result.auditFailed) throw Error("batch comparison audit failed");
    const starts = new Map(result.records.flatMap(row => row.event === "attempt_started" ? [[row.attempt_id, row] as const] : []));
    const attempts = result.records.filter((row): row is Extract<BatchAudit, {status: string}> => row.event === "attempt_finished");
    const rows = attempts.flatMap(row => {
      const start = starts.get(row.attempt_id)!;
      return row.validation?.units.flatMap((unit, position) => unit.judgment ? [{unit: unit.unit_id, model: start.input.model.key,
        repeat: start.input.repeat_index, position, judgment: unit.judgment}] : []) ?? [];
    });
    return {rows, summary: report(rows, {
      invalid_calls: attempts.filter(r => (r.validation !== null && r.validation.status !== "succeeded") || r.reason === "output_truncated").length,
      missing_units: result.plannedJudgments - attempts.reduce((n,r) => n+(r.validation?.units.filter(u => !u.errors.includes("missing_unit")).length ?? 0),0),
      valid_judgments: rows.length, lost_judgments: result.plannedJudgments - rows.length,
      citation_failures: attempts.flatMap(r => r.validation?.units ?? []).filter(u => u.errors.some(e => e.includes(":"))).length,
      citation_passes: rows.length}, result.plannedCalls, starts.size, attempts.map(r => r.duration_ms), result.wallClockMs, result.costs())};
  };
  const middle = await runGroup("middle", settings.middleWidth ?? 3);
  const document = await runGroup("document", "document");
  const reverse = await runGroup("reverse_order_probe", "document", true);
  const moved = align(document.rows, reverse.rows).filter(([a,b]) => a.position !== b.position);
  return {synthetic_mock: true, semantic_quality_and_provider_latency_verified: false,
    packet_bytes_by_document: packetBytes, single: baselineReport, middle: middle.summary, document: document.summary, reverse_order_probe: reverse.summary,
    exact_agreement_and_mad: {single_middle: pairedStats(align(individual, middle.rows)),
      single_document: pairedStats(align(individual, document.rows)), moved_position: pairedStats(moved)}};
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [root, hash, outDir, individualConcurrency = "1"] = process.argv.slice(2);
  if (!root || !hash || !outDir) throw Error("usage: tsx chapter-batch-compare.ts EXPORT MANIFEST_SHA PRIVATE_EXISTING_DIRECTORY [INDIVIDUAL_CONCURRENCY]");
  const output = privateOutputPath(join(outDir, "comparison.json"));
  const auditOutput = privateOutputPath(join(outDir, "comparison-audit.jsonl"));
  const source = realpathSync(root);
  if (output.startsWith(source + sep) || auditOutput.startsWith(source + sep)) throw Error("comparison output must be outside the source export");
  const documents = packetsFromExport(source, hash);
  if (process.argv.length > 6) throw Error("unexpected comparison arguments");
  // Open/close per audit write so a late response after comparison completion can still be recorded.
  closeSync(openSync(auditOutput, "wx", 0o600));
  const summary = await compareJudgeMethods(documents, {run_id: new Date().toISOString(),
    concurrency: 4, individualConcurrency:Number(individualConcurrency), max_tokens: 8192, timeout_ms: 120_000}, row => {
    const fd = openSync(auditOutput, "a");
    try { writeSync(fd, JSON.stringify(row) + "\n"); fsyncSync(fd); }
    finally { closeSync(fd); }
  });
  writeFileSync(output, JSON.stringify(summary, null, 2) + "\n", {flag: "wx", mode: 0o600});
}
