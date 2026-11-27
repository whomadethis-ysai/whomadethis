import { judgeTransportDiagnostic } from "../tools/judge-bedrock";
import {describe, expect, it, vi} from "vitest";
import {readFileSync, mkdtempSync, mkdirSync, writeFileSync, rmSync} from "node:fs";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {Slice} from "@tiptap/pm/model";
import {AddMarkStep, ReplaceStep} from "@tiptap/pm/transform";
import {chapterEvidence} from "../src/chapter-analysis";
import {editorSchema, INITIAL_DOC} from "../src/schema";
import {eventContentHash, sha256Json, sha256Text} from "../src/hash";
import type {CowriteEvent} from "../src/types";
import {buildBlindChapterPackets, packetSourceDigest, type PacketSource} from "../src/offline/chapter-packet";
import {approvedInstructions, DEFAULT_SETTINGS, DIMENSIONS, MODEL_DEFAULTS, validateJudgment, type Judgment} from "../src/offline/judge-contract";
import {aggregateCosts, estimateCost, isPriceDate, PROVISIONAL_PRICES, UNKNOWN_USAGE, sumUsd, validatePriceCards, type PriceCard, type Usage} from "../src/offline/judge-cost";
import {BedrockJudgeProvider, MockJudgeProvider, UnconnectedBedrockProvider, bedrockConverseRequest, decodeBedrockConverse, MOCK_USAGE} from "../src/offline/judge-providers";
import {estimateJudgePlan, estimateManifestJudgeCost, planJudges, runJudges, summarizeJudgeCosts, type JudgeUnit, type ProviderReply, type ProviderRequest, type AttemptRecord, type AuditRecord} from "../src/offline/judge-runner";
import {budgetJudgeCalls, verifiedJudgeExport} from "../tools/chapter-judge-runner";

const prompt = readFileSync(new URL("../../../scripts/experiments/issue15/JUDGE_PROMPT_V1.md", import.meta.url), "utf8");
const options = () => ({run_id: "synthetic-reproducible-run", prompt_source: prompt,
  now: () => "2026-11-18T00:00:00.000Z"});
function documentUnits(id = "d1", paragraphs = 4): JudgeUnit[] {
  const schema = editorSchema();
  const final = schema.nodeFromJSON({type: "doc", content: Array.from({length: paragraphs}, (_, i) => ({type: "paragraph",
    content: [{type: "text", text: `${id} 문단 ${i + 1}: ` + "기록을 검증하는 합성 문장입니다. ".repeat(6)}]}))});
  const step = new ReplaceStep(0, schema.nodeFromJSON(INITIAL_DOC).content.size, new Slice(final.content, 0, 0));
  const base = {event_id: `${id}-e1`, session_id: id, seq: 1, ts: "2026-11-18T00:00:00Z", type: "human_input" as const, payload: {steps: [step.toJSON()]}};
  const events: CowriteEvent[] = [{...base, content_sha256: eventContentHash(base)}];
  const e = chapterEvidence(events, [], final.toJSON(), 1);
  const source: PacketSource = {events, requests: [], final_document: final.toJSON(), manifest: e.manifest,
    frozen: {evidence_schema: "chapter-evidence-v2", manifest_sha256: e.manifest_sha256, evidence_sha256: sha256Json(e)}};
  return buildBlindChapterPackets(source, packetSourceDigest(source)).packets.map(packet => ({packet, source, trust_digest: packetSourceDigest(source)}));
}
async function reply(): Promise<ProviderReply> {return new MockJudgeProvider().invoke({} as never, new AbortController().signal);}
function scored(packet: JudgeUnit["packet"], score: "1" | "2" | "3" | "4" | "5" = "3"): Judgment {
  const e = packet.evidence.find(e => ["direct", "candidate", "global"].includes(e.level))!;
  return {ratings: Object.fromEntries(DIMENSIONS.map(d => [d, score])) as Judgment["ratings"],
    rationale: Object.fromEntries(DIMENSIONS.map(d => [d, {evidence_id: e.id, quote: e.text.slice(0, 20), explanation: "Synthetic citation syntax test; not semantic certification."}])) as Judgment["rationale"]};
}
const attempts = (records: AuditRecord[]) => records.filter((r): r is AttemptRecord => r.event === "attempt_finished");

describe("32-B1 independent execution", () => {
  it("plans and executes exactly two independent repeats per approved model, 12 Chapters and 48 calls", async () => {
    const units = ["d1", "d2", "d3"].flatMap(id => documentUnits(id));
    expect(units).toHaveLength(12);
    const plan = planJudges(units, options());
    expect(plan.calls).toHaveLength(48);
    expect(new Set(plan.calls.map(c => c.independent_call_id)).size).toBe(48);
    for (const u of units) for (const model of MODEL_DEFAULTS) {
      expect(plan.calls.filter(c => c.unit_id === u.packet.unit_id && c.model.key === model.key).map(c => c.repeat_index)).toEqual([1, 2]);
    }
    expect(Object.values(plan.documents).every(d => d.complete && d.chapter_ids.length === 4)).toBe(true);
    expect(planJudges(units, options())).toEqual(plan);
    const execution = await runJudges(units, {...options(), provider: new MockJudgeProvider()});
    expect(execution.final).toHaveLength(48);
    expect(execution.final.every(r => r.status === "succeeded")).toBe(true);
    expect(attempts(execution.records)).toHaveLength(48);
  });

  it("sends identical approved instructions and Packet bytes without prior outputs, and binds separate results", async () => {
    const unit = documentUnits()[0]; const requests: ProviderRequest[] = [];
    const provider = new MockJudgeProvider(async r => {
      requests.push(structuredClone(r));
      const score = r.model.key === "nova" ? r.independent_call_id === requests[0].independent_call_id ? "1" : "2" : requests.length === 3 ? "3" : "4";
      const text = JSON.stringify(scored(unit.packet, score));
      return {...await reply(), text, raw_response: {text, marker: r.attempt_id}};
    });
    const result = await runJudges([unit], {...options(), provider});
    expect(new Set(requests.map(r => r.system)).size).toBe(1);
    expect(requests[0].system).toBe(approvedInstructions(prompt).system);
    expect(new Set(requests.map(r => r.packet_json)).size).toBe(1);
    expect(JSON.parse(requests[0].packet_json)).toEqual(unit.packet);
    expect(requests.map(r => r.model.region)).toEqual(["ap-northeast-2", "ap-northeast-2", "us-east-1", "us-east-1"]);
    expect(attempts(result.records).map(r => r.judgment?.ratings.content)).toEqual(["1", "2", "3", "4"]);
    for (const r of attempts(result.records)) {
      expect(r.validation.citations).toBe("pass"); expect(r.validation.semantic_relevance).toBe("not_verified");
      expect(r.actual_model_id).toBeNull(); expect(r.provider).toBe("scripted-mock");
      expect(r.raw_response).toEqual({text: JSON.stringify(r.parsed_response), marker: r.attempt_id});
      expect(r.raw_response_sha256).toBe(sha256Json(r.raw_response));
      expect(r.uncertainty?.content.state).toBe("rated_without_numeric_confidence");
      const {response_sha256, ...bound} = r.judgment!;
      expect(r.judgment!.schema).toBe("chapter-judge-rating-v1");
      expect(response_sha256).toBe(sha256Json(bound));
      expect(r.judgment!.judge_id).toContain("mock:");
    }
    for (const r of requests) expect(Object.keys(r).sort()).toEqual(["independent_call_id", "attempt_id", "model", "system", "packet_json", "settings"].sort());
    expect(JSON.stringify(result.records)).not.toContain('"final_document"');
    expect(JSON.stringify(result.records)).not.toContain('"evidence":');
  });

  it("blocks forged/resealed Packets and source verification failures before any provider call", async () => {
    const invoke = vi.fn();
    for (const sourceTamper of [false, true]) {
      const units = documentUnits();
      if (sourceTamper) units[1].source.events[0].payload.secret = "tampered";
      else {units[1].packet.chapter_text = "tampered"; const {packet_sha256: _, ...body} = units[1].packet; units[1].packet.packet_sha256 = sha256Json(body);}
      await expect(runJudges(units, {...options(), provider: {mode: "mock", invoke}})).rejects.toThrow();
    }
    expect(invoke).not.toHaveBeenCalled();
  });

  it("isolates self-report inputs and recomputes the same packet when influence labels are added", async () => {
    const unit = documentUnits()[0]; const source = structuredClone(unit.source);
    Object.assign(source, {self_pct: 99, ownership: 5, author_claim: "SECRET", study_role: "SECRET", judge_results: "SECRET"});
    const schema = editorSchema(), mark = schema.marks.influence.create({suggestion_id: null});
    const step = new AddMarkStep(1, 8, mark);
    const doc = step.apply(schema.nodeFromJSON(source.final_document)).doc!;
    const base = {event_id: "self-label", session_id: source.events[0].session_id, seq: 2, ts: "2026-11-18T00:00:01Z", type: "label_mark" as const,
      payload: {steps: [step.toJSON()], self_pct: 99, study_role: "SECRET"}};
    source.events = [...source.events, {...base, content_sha256: eventContentHash(base)}]; source.final_document = doc.toJSON();
    const e = chapterEvidence(source.events, source.requests, source.final_document, 2);
    source.manifest = e.manifest; source.frozen = {evidence_schema: "chapter-evidence-v2", manifest_sha256: e.manifest_sha256, evidence_sha256: sha256Json(e)};
    const packet = buildBlindChapterPackets(source, packetSourceDigest(source)).packets[0];
    expect(packet).toEqual(unit.packet);
    const requests: ProviderRequest[] = [];
    await runJudges([{packet, source, trust_digest: packetSourceDigest(source)}], {...options(), provider: new MockJudgeProvider(async r => {requests.push(r); return reply();})});
    for (const r of requests) {
      expect(r.packet_json).not.toContain("SECRET");
      expect(r.packet_json).not.toContain('"type":"influence"');
      expect(Object.keys(JSON.parse(r.packet_json)).sort()).toEqual(["schema", "unit_id", "chapter_text", "evidence", "packet_sha256"].sort());
    }
  });

  it("freezes verified payloads against callback/provider mutations and reproduces complete mock outcomes", async () => {
    const unit = documentUnits()[0]; const before = structuredClone(unit);
    const a = await runJudges([unit], {...options(), provider: new MockJudgeProvider(), on_record: () => {unit.packet.chapter_text = "MUTATED";}});
    const b = await runJudges([before], {...options(), provider: new MockJudgeProvider()});
    expect(a).toEqual(b);
    expect(a.records.filter(r => r.event === "attempt_started")).toHaveLength(4);
    expect(a.final).toHaveLength(4);
  });

  it("rejects unapproved models, changed prompts, duplicate units, malformed settings and prices", async () => {
    const unit = documentUnits()[0], invoke = vi.fn();
    for (const invalid of [
      {models: [MODEL_DEFAULTS[0]]}, {models: [{...MODEL_DEFAULTS[0], model_id: "gpt-oss-120b"}, MODEL_DEFAULTS[1]]},
      {prompt_source: prompt + "changed"}, {settings: {...DEFAULT_SETTINGS, self_pct: 50}},
      {prices: [{...PROVISIONAL_PRICES[0], input_usd_per_million: "-1"}]},
    ]) await expect(runJudges([unit], {...options(), ...invalid, provider: {mode: "mock", invoke}})).rejects.toThrow();
    expect(() => planJudges([unit, unit], options())).toThrow("duplicate");
    expect(invoke).not.toHaveBeenCalled();
  });

  it("checks price card dates as YYYY-MM-DD, the same rule as the worker shell's check_prices", () => {
    const verified: PriceCard[] = JSON.parse(readFileSync(
      new URL("../../../../server/backend/judge_worker/prices.verified.json", import.meta.url), "utf8"));
    validatePriceCards(verified);
    validatePriceCards(PROVISIONAL_PRICES);
    for (const change of [
      {verified_on: "2026/11/27"}, {verified_on: "2026-02-30"}, {verified_on: null},
      {official_effective_date: null}, {official_effective_date: "25 Nov 2026"},
      {configured_on: "2026-11-27T00:00:00Z"}, {input_usd_per_million: "-0.36"},
    ]) expect(() => validatePriceCards([{...verified[0], ...change} as PriceCard, verified[1]])).toThrow();
    expect([isPriceDate("2026-11-25"), isPriceDate("2026-13-01"), isPriceDate("20261125"), isPriceDate(null)])
      .toEqual([true, false, false, false]);
  });

  it("preserves thrown errors and transient retry attempts, never inflates the repeat count", async () => {
    const unit = documentUnits()[0]; let n = 0;
    const r = await runJudges([unit], {...options(), max_retries: 1, provider: new MockJudgeProvider(async () => {
      n++; if (n === 1) return {...await reply(), error: {type: "throttled", message: "raw failure", retryable: true}};
      if (n === 3) throw Error("connection failed");
      return reply();
    })});
    const rows = attempts(r.records);
    expect(rows).toHaveLength(5); expect(r.final).toHaveLength(4);
    expect(rows[0].error?.type).toBe("throttled"); expect(rows[0].judgment).toBeNull();
    expect(rows[0].independent_call_id).toBe(rows[1].independent_call_id);
    expect(rows[0].repeat_index).toBe(rows[1].repeat_index); expect(rows[1].retry_index).toBe(1);
    expect(rows[2].error?.type).toBe("provider_exception");
    expect(r.costs.total.estimated_usd).toBeNull(); expect(r.costs.total.unknown_attempts).toBe(1);
    expect(r.costs.total.retry_attempts).toBe(1);
  });

  it("enforces deadlines and preserves late raw responses/usage without accepting late judgments or double charging", async () => {
    vi.useFakeTimers();
    try {
      const unit = documentUnits()[0]; let first = true; const normal = await reply();
      const pending = runJudges([unit], {...options(), settings: {...DEFAULT_SETTINGS, timeout_ms: 10}, max_retries: 1,
        provider: new MockJudgeProvider(async () => {
          if (first) {first = false; return new Promise(resolve => setTimeout(() => resolve(normal), 100));}
          return normal;
        })});
      await vi.advanceTimersByTimeAsync(11);
      const result = await pending;
      expect(attempts(result.records)).toHaveLength(5);
      expect(attempts(result.records)[0].status).toBe("timeout");
      expect(result.costs.total.estimated_usd).toBeNull();
      await vi.advanceTimersByTimeAsync(100);
      const late = result.records.find((r): r is AttemptRecord => r.event === "late_response")!;
      expect(late.raw_response).toEqual(normal.raw_response); expect(late.judgment).toBeNull();
      expect(late.status).toBe("late_not_accepted");
      const cost = summarizeJudgeCosts(result.records, result.plan);
      expect(cost.total.attempts).toBe(5); expect(cost.total.independent_calls).toBe(4);
      expect(cost.total.estimated_usd).toBe("0.0326");
      expect(result.costs.total.estimated_usd).toBe("0.0326");
    } finally {vi.useRealTimers();}
  });

  it("durably emits start before provider invocation and stops if the audit sink fails", async () => {
    const seen: AuditRecord[] = [], invoke = vi.fn(async () => {expect(seen.at(-1)?.event).toBe("attempt_started"); return reply();});
    await runJudges([documentUnits()[0]], {...options(), provider: {mode: "mock", invoke}, on_record: r => seen.push(r)});
    expect(invoke).toHaveBeenCalledTimes(4);
    const blocked = vi.fn();
    await expect(runJudges([documentUnits()[0]], {...options(), provider: {mode: "mock", invoke: blocked}, on_record: () => {throw Error("disk full");}})).rejects.toThrow("disk full");
    expect(blocked).not.toHaveBeenCalled();
  });
});

describe("strict response validation", () => {
  it.each(["score", "numeric_score", "missing_dimension", "extra_field", "evidence_id", "quote", "operational", "fenced_json", "uncertain_quote"])("rejects %s without repairing the raw output", async kind => {
    const unit = documentUnits()[0], value = scored(unit.packet);
    if (kind === "score") value.ratings.content = "6" as never;
    if (kind === "numeric_score") value.ratings.content = 3 as never;
    if (kind === "missing_dimension") delete (value.ratings as Partial<Judgment["ratings"]>).word;
    if (kind === "extra_field") Object.assign(value, {human_pct: 90});
    if (kind === "evidence_id") value.rationale.content.evidence_id = "INVENTED";
    if (kind === "quote") value.rationale.content.quote = "INVENTED_QUOTE";
    if (kind === "operational") {
      const copy = structuredClone(unit.packet); copy.evidence.forEach(e => e.level = "operational");
      expect(validateJudgment(JSON.stringify(value), copy).validation.citations).toBe("fail"); return;
    }
    if (kind === "uncertain_quote") value.ratings.content = "uncertain";
    let text = JSON.stringify(value);
    if (kind === "fenced_json") text = "```json\n" + text + "\n```";
    const result = await runJudges([unit], {...options(), provider: new MockJudgeProvider(async () => ({...await reply(), text, raw_response: text}))});
    for (const r of attempts(result.records)) {
      expect(r.status).toBe("invalid_response"); expect(r.judgment).toBeNull(); expect(r.raw_response).toBe(text);
      expect(r.raw_response_sha256).toBe(sha256Json(text)); expect(r.validation.errors.length).toBeGreaterThan(0);
      expect(r.cost.estimated_usd).not.toBeNull(); // Invalid judgments can still incur tokens.
    }
  });

  it("records uncertain/not_applicable distinctly without inventing confidence or citations", () => {
    const unit = documentUnits()[0], value = scored(unit.packet);
    for (const d of DIMENSIONS) {value.ratings[d] = d === "word" ? "not_applicable" : "uncertain"; value.rationale[d].quote = null; value.rationale[d].evidence_id = null;}
    const result = validateJudgment(JSON.stringify(value), unit.packet);
    expect(result.judgment).toEqual(value); expect(result.validation.semantic_relevance).toBe("not_verified");
  });
});

describe("USD cost accounting", () => {
  it("calculates exact model/call/repeat/Chapter/document/12-Chapter estimates", () => {
    expect(estimateCost(MODEL_DEFAULTS[0], MOCK_USAGE).estimated_usd).toBe("0.0055");
    expect(estimateCost(MODEL_DEFAULTS[1], MOCK_USAGE).estimated_usd).toBe("0.00805");
    const units = ["d1", "d2", "d3"].flatMap(id => documentUnits(id));
    const estimate = estimateJudgePlan(planJudges(units, options()), MOCK_USAGE);
    expect(estimate.costs.total.estimated_usd).toBe("0.3252");
    expect(estimate.costs.total.attempts).toBe(48);
    expect(estimate.costs.total.input_tokens).toBe(480_000); expect(estimate.costs.total.output_tokens).toBe(48_000);
    expect(Object.values(estimate.costs.by_chapter).every(c => c.estimated_usd === "0.0271")).toBe(true);
    expect(Object.values(estimate.costs.by_document).every(c => c.estimated_usd === "0.1084")).toBe(true);
    expect(estimate.costs.by_chapter_model[`${units[0].packet.unit_id}/nova`].estimated_usd).toBe("0.011");
    expect(estimate.costs.by_chapter_model[`${units[0].packet.unit_id}/deepseek`].estimated_usd).toBe("0.0161");
    expect(estimateManifestJudgeCost(units[0].source.manifest, MOCK_USAGE).costs.total.estimated_usd).toBe("0.1084");
    expect(sumUsd(["0.000000000001", "0.000000000001"])).toBe("0.000000000002");
  });

  it("uses actual Manifest lengths and marks partial document coverage", async () => {
    const units = documentUnits();
    const partial = await runJudges([units[0]], {...options(), provider: new MockJudgeProvider()});
    const document = Object.values(partial.costs.documents)[0];
    expect(document.complete).toBe(false); expect(document.chapter_ids).toHaveLength(4);
    expect(document.full_document_estimated_usd).toBeNull();
    const one = documentUnits("short", 1)[0].source.manifest;
    expect(estimateManifestJudgeCost(one, MOCK_USAGE).costs.total.estimated_usd).toBe("0.0271");
  });

  it.each([null, -1, NaN, Infinity, 1.5, Number.MAX_SAFE_INTEGER + 1])("keeps invalid/missing token usage %s unknown", value => {
    const cost = estimateCost(MODEL_DEFAULTS[0], {...MOCK_USAGE, input_tokens: value});
    expect(cost.estimated_usd).toBeNull(); expect(cost.status).toBe("unknown"); expect(cost.known_subtotal_usd).toBe("0.0025");
  });

  it("retains unpriced reasoning/cache/fees and never applies another region's rates", () => {
    const cost = estimateCost(MODEL_DEFAULTS[0], {...MOCK_USAGE, billing_details_complete: false, details: {reasoning_tokens: 200},
      additional_charges: [{name: "reasoning", usd: null, source: "unverified provider charge"}]});
    expect(cost.estimated_usd).toBeNull(); expect(cost.unknown_reasons).toContain("unpriced_charge:reasoning");
    expect(estimateCost({...MODEL_DEFAULTS[0], region: "us-east-1"}, MOCK_USAGE).estimated_usd).toBeNull();
    expect(estimateCost(MODEL_DEFAULTS[0], {...MOCK_USAGE, additional_charges: [{name: "fee", usd: "0.001", source: "provider"}]}).estimated_usd).toBe("0.0065");
    expect(estimateCost(MODEL_DEFAULTS[0], {...MOCK_USAGE, additional_charges: [{name: "fee", usd: "invalid", source: "provider"}]}).estimated_usd).toBeNull();
  });

  it("does not report missing receipt/unfinished attempt usage as zero cost", async () => {
    const result = await runJudges([documentUnits()[0]], {...options(), provider: new MockJudgeProvider(async () => ({...await reply(), usage: UNKNOWN_USAGE}))});
    expect(result.costs.total.estimated_usd).toBeNull(); expect(result.costs.total.input_tokens).toBeNull();
    const onlyStart = result.records.filter(r => r.event === "attempt_started").slice(0, 1);
    expect(summarizeJudgeCosts(onlyStart, result.plan).total.unknown_attempts).toBe(1);
    expect(summarizeJudgeCosts(onlyStart, result.plan).total.estimated_usd).toBeNull();
  });
});

describe("Bedrock adapter design, no network", () => {
  it("maps both explicit models/regions to a fresh Converse conversation with identical content", async () => {
    const captured: ProviderRequest[] = [];
    await runJudges([documentUnits()[0]], {...options(), provider: new MockJudgeProvider(async r => {captured.push(r); return reply();})});
    const mapped = captured.map(bedrockConverseRequest);
    expect(mapped.map(r => r.region)).toEqual(["ap-northeast-2", "ap-northeast-2", "us-east-1", "us-east-1"]);
    expect(new Set(mapped.map(r => JSON.stringify(r.body.messages))).size).toBe(1);
    expect(new Set(mapped.map(r => JSON.stringify(r.body.system))).size).toBe(1);
    expect(mapped.every(r => r.body.messages.length === 1 && r.body.messages[0].role === "user")).toBe(true);
    const offline = await runJudges([documentUnits()[0]], {...options(), provider: new UnconnectedBedrockProvider()});
    expect(attempts(offline.records).every(r => r.error?.type === "bedrock_not_connected")).toBe(true);
    expect(attempts(offline.records).every(r => r.provider_metadata.network_calls === 0)).toBe(true);
  });

  it("runs four independent Stub transports and retains invalid percentage output", async () => {
    const unit = documentUnits()[0];
    const transport = vi.fn(async () => {
      const result = scored(unit.packet);
      if (transport.mock.calls.length === 2) result.rationale.word.explanation = "50%";
      return {output: {message: {content: [{text: JSON.stringify(result)}]}}, stopReason: "end_turn",
        usage: {inputTokens: 20, outputTokens: 30, totalTokens: 50}};
    });
    const run = await runJudges([unit], {...options(), provider: new BedrockJudgeProvider(transport)});
    expect(transport).toHaveBeenCalledTimes(4);
    expect(run.final.map(row => row.status)).toEqual(["succeeded","invalid_response","succeeded","succeeded"]);
    expect(new Set(run.final.map(row => row.attempt_id)).size).toBe(4);
    expect(attempts(run.records)[1].validation.errors).toContain("word:percentage_output");
  });

  it("preserves full receipts, token/reasoning/billing metadata and rejects incomplete responses", () => {
    const raw = {output: {message: {role: "assistant", content: [{text: "{}"}, {reasoningContent: {text: "opaque reasoning"}}]}}, stopReason: "end_turn",
      usage: {inputTokens: 10, outputTokens: 20, totalTokens: 30, cacheReadInputTokens: 5, reasoningTokens: 7},
      additionalModelResponseFields: {billing: {unverifiedFee: "0.001"}}, $metadata: {requestId: "aws-request-id"}};
    const parsed = decodeBedrockConverse(raw);
    expect(parsed.raw_response).toEqual(raw); expect(parsed.usage.input_tokens).toBe(10);
    expect(parsed.usage.details.usage).toEqual(raw.usage);
    expect(parsed.usage.billing_details_complete).toBe(false);
    expect(estimateCost(MODEL_DEFAULTS[0], parsed.usage).estimated_usd).toBeNull();
    expect(decodeBedrockConverse({...raw, stopReason: "max_tokens"}).error?.type).toBe("provider_incomplete_response");
    expect(decodeBedrockConverse({}).usage.input_tokens).toBeNull();
    const standard = {...raw, usage: {inputTokens: 10, outputTokens: 20, totalTokens: 30}, additionalModelResponseFields: {}};
    expect(decodeBedrockConverse(standard).usage.billing_details_complete).toBe(true);
    expect(decodeBedrockConverse({...standard, serviceTier: {type: "priority"}}).usage.billing_details_complete).toBe(false);
    expect(decodeBedrockConverse({...standard, $metadata: {attempts: 2}}).metadata.untracked_sdk_retries).toBe(true);
  });
});

describe("verified export handoff", () => {
  it("requires a trusted export and explicit selection; leaves original packets and data unchanged", () => {
    const root = mkdtempSync(join(tmpdir(), "judge-export-test-"));
    try {
      const units = documentUnits(), s = units[0].source, dir = "member1/d1/";
      mkdirSync(join(root, dir, "snapshots"), {recursive: true});
      const files: Record<string, string> = {
        [`${dir}chapter_manifest.json`]: JSON.stringify({...s.frozen, manifest: s.manifest}),
        [`${dir}meta.json`]: JSON.stringify({final_seq: s.manifest.final_seq, final_doc_sha256: s.manifest.final_doc_sha256}),
        [`${dir}snapshots/1.json`]: JSON.stringify(s.final_document), [`${dir}ai.jsonl`]: "",
        [`${dir}events.jsonl`]: s.events.map(e => JSON.stringify(e)).join("\n"),
        [`${dir}surveys.json`]: JSON.stringify({self_pct: 99, study_role: "SECRET"}),
      };
      for (const [p, text] of Object.entries(files)) writeFileSync(join(root, p), text);
      const manifest = JSON.stringify({files: Object.fromEntries(Object.entries(files).map(([p, text]) => [p, sha256Text(text)]))});
      writeFileSync(join(root, "manifest.json"), manifest);
      const result = verifiedJudgeExport(root, sha256Text(manifest), units.map(u => u.packet.unit_id));
      const expectedSource = {...s, frozen: {...s.frozen, manifest: s.manifest}};
      expect(result.units).toEqual(units.map(u => ({...u, source: expectedSource, trust_digest: packetSourceDigest(expectedSource)})));
      expect(() => verifiedJudgeExport(root, sha256Text(manifest), ["INVENTED"])).toThrow();
      expect(() => verifiedJudgeExport(root, "0".repeat(64), units.map(u => u.packet.unit_id))).toThrow();
      expect(() => verifiedJudgeExport(root, sha256Text(manifest), [units[0].packet.unit_id, units[0].packet.unit_id])).toThrow();
      for (const [p, text] of Object.entries(files)) expect(readFileSync(join(root, p), "utf8")).toBe(text);
      const duplicate = Object.fromEntries(Object.entries(files).map(([p, text]) => [p.replace("member1/", "member2/"), text]));
      mkdirSync(join(root, "member2/d1/snapshots"), {recursive: true});
      for (const [p, text] of Object.entries(duplicate)) writeFileSync(join(root, p), text);
      const duplicateManifest = JSON.stringify({files: Object.fromEntries(Object.entries({...files, ...duplicate}).map(([p, text]) => [p, sha256Text(text)]))});
      writeFileSync(join(root, "manifest.json"), duplicateManifest);
      expect(() => verifiedJudgeExport(root, sha256Text(duplicateManifest), units.map(u => u.packet.unit_id))).toThrow("ambiguous unit ID");
    } finally {rmSync(root, {recursive: true});} // Only this test's new synthetic fixture.
  });
});

it("reserves from the exact UTF-8 transport payloads for each planned call", async () => {
  const units = documentUnits().slice(0, 1);
  const plan = planJudges(units, options());
  const verifiedPrices = PROVISIONAL_PRICES.map(card => ({...card, status:"verified" as const,
    source:"synthetic price-card fixture", verified_on:"2026-11-22", official_effective_date:"2026-11-22"}));
  const budget = budgetJudgeCalls(plan, units, prompt, verifiedPrices);
  const observed = new Map<string, number>();
  const provider = new MockJudgeProvider(async request => {
    observed.set(request.independent_call_id, Buffer.byteLength(JSON.stringify(bedrockConverseRequest(request).body), "utf8"));
    return reply();
  });
  await runJudges(units, {...options(),provider});
  expect(budget.calls).toHaveLength(4);
  expect(Number(budget.reserved_usd)).toBeGreaterThan(0);
  for (const call of budget.calls) {
    expect(call.payload_bytes).toBe(observed.get(call.call_id));
    expect(call.input_token_reserve).toBeGreaterThan(call.payload_bytes);
  }
  expect(budgetJudgeCalls(plan, units, prompt).reserved_usd).toBeNull();
});


it("classifies stderr failures without copying free-form text to an attempt", () => {
  expect(judgeTransportDiagnostic("judge_converse_error:NoCredentialsError")).toBe("NoCredentialsError");
  expect(judgeTransportDiagnostic("Traceback:\nValueError: unapproved Judge model or region")).toBe("unapproved_model_or_region");
  expect(judgeTransportDiagnostic("ModuleNotFoundError: private-workspace-text")).toBe("python_import_failed");
  expect(judgeTransportDiagnostic("error: shell output with a credential")).toBe("uv_startup_failed");
  expect(judgeTransportDiagnostic("billable Judge transport is disabled")).toBe("billable_transport_disabled");
  expect(judgeTransportDiagnostic("other stderr with unclassified content")).toBe("unclassified");
  expect(judgeTransportDiagnostic("traceback with private path\nRuntimeError: private value")).toBe("unclassified:RuntimeError");
  expect(judgeTransportDiagnostic("SecretLookingClass: /private/path")).toBe("unclassified");
});
