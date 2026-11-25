import {readFileSync} from "node:fs";
import {Slice} from "@tiptap/pm/model";
import {ReplaceStep} from "@tiptap/pm/transform";
import {describe, expect, it, vi} from "vitest";
import {chapterEvidence} from "../src/chapter-analysis";
import {eventContentHash, sha256Json} from "../src/hash";
import {editorSchema, INITIAL_DOC} from "../src/schema";
import {buildBlindChapterPackets, packetSourceDigest, type PacketSource} from "../src/offline/chapter-packet";
import {buildBatchPackets, restoreBlindPackets, type BatchPacket} from "../src/offline/chapter-batch-packet";
import {runBatchJudges, validateBatchResponse, type BatchAudit} from "../src/offline/chapter-batch-runner";
import {MockJudgeProvider} from "../src/offline/judge-providers";
import type {ProviderRequest} from "../src/offline/judge-runner";
import {compareJudgeMethods, scriptedComparisonReply} from "../tools/chapter-batch-compare";

const prompt = (name: string) => readFileSync(new URL("../../../scripts/experiments/issue15/" + name, import.meta.url), "utf8");
const options = () => ({run_id: "batch-synthetic", prompt_source: prompt("JUDGE_PROMPT_V1.md"),
  batch_prompt_source: prompt("JUDGE_BATCH_PROMPT_V1.md"), concurrency: 4, maxCalls: 40, maxEstimatedUsd: "10",
  settings: {temperature: 0, max_tokens: 8192, timeout_ms: 1000}, provider: new MockJudgeProvider(scriptedComparisonReply), audit: vi.fn()});

function makeDoc(session_id = "s1", count = 5) {
  const schema = editorSchema();
  const final = schema.nodeFromJSON({type: "doc", content: Array.from({length: count}, (_, i) => ({
    type: "paragraph", content: [{type: "text", text: `문단 ${i + 1}: ` + "배를 타고 정원으로 돌아오는 합성 문장입니다. ".repeat(5)}],
  }))});
  const event = {event_id: session_id + "-edit", session_id, seq: 1, ts: "2026-11-18T00:00:00Z",
    type: "human_input" as const, payload: {steps: [new ReplaceStep(0, schema.nodeFromJSON(INITIAL_DOC).content.size,
      new Slice(final.content, 0, 0)).toJSON()]}};
  const events = [{...event, content_sha256: eventContentHash(event)}];
  const evidence = chapterEvidence(events, [], final.toJSON(), 1);
  const source: PacketSource = {events, requests: [], final_document: final.toJSON(), manifest: evidence.manifest,
    frozen: {evidence_schema: "chapter-evidence-v2", manifest_sha256: evidence.manifest_sha256, evidence_sha256: sha256Json(evidence)}};
  return {source, trust_digest: packetSourceDigest(source)};
}
const packetFor = ({source, trust_digest} = makeDoc()) => buildBatchPackets(source, trust_digest)[0];
const responseFor = (packet: BatchPacket) => JSON.parse(scriptedComparisonReply({packet_json: JSON.stringify(packet)} as ProviderRequest).text!);
const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

describe("document Batch Judge", () => {
  it.each([1,2,3,4,5])("restores %i original packets from shared evidence", count => {
    const doc = makeDoc("synthetic-document", count);
    const batch = packetFor(doc);
    const original = buildBlindChapterPackets(doc.source, doc.trust_digest).packets;
    expect(batch.units).toHaveLength(count);
    expect(restoreBlindPackets(batch)).toEqual(original);
    expect(batch.evidence.length).toBe(original[0].evidence.length);
    if (count > 1) expect(JSON.stringify(batch).length).toBeLessThan(JSON.stringify(original).length);
    expect(JSON.stringify(batch)).not.toContain("synthetic-document");
    expect(JSON.stringify(batch)).not.toMatch(/original_id|source_directory|judge_arm|author_claim|survey\/pre/);
    const forged = structuredClone(batch);
    forged.units[0].chapter_text += "변조";
    const {batch_sha256: _, ...body} = forged;
    forged.batch_sha256 = sha256Json(body);
    expect(() => restoreBlindPackets(forged)).toThrow(/reconstructed packet hash/);
    const badSource = structuredClone(doc);
    badSource.source.frozen.evidence_sha256 = "0".repeat(64);
    expect(() => packetFor(badSource)).toThrow();
    expect(() => packetFor({...badSource, trust_digest:packetSourceDigest(badSource.source)})).toThrow();
  });

  it("cannot restore a resealed batch containing a unit from a different document", () => {
    const {batch_sha256: _, ...body} = packetFor(makeDoc("left"));
    body.units.push(packetFor(makeDoc("right")).units[0]);
    expect(() => restoreBlindPackets({...body, batch_sha256:sha256Json(body)})).toThrow(/mixed batch document/);
  });

  it("rejects truncation, malformed JSON, missing/duplicated/unknown units, malformed scores and fabricated citations", () => {
    const packet = packetFor();
    const check = (value: unknown, truncated = false) => validateBatchResponse(JSON.stringify(value), packet, "attempt", 2, truncated);
    const valid = responseFor(packet);
    expect(check(valid)).toMatchObject({status:"succeeded"});
    expect(check(valid, true)).toMatchObject({status:"failed", errors:["output_truncated"]});
    expect(validateBatchResponse("{", packet, "attempt", 1)).toMatchObject({status:"failed", errors:["invalid_json"]});
    const changed = structuredClone(valid);
    changed.judgments[0].ratings.word = 2;
    changed.judgments[1].rationale.content.quote = "a made-up quote";
    const result = check({judgments:[...changed.judgments.slice(0,4), changed.judgments[2], {...changed.judgments[3],unit_id:"UNKNOWN"}]});
    expect(result).toMatchObject({status:"partial", errors:["unknown_unit_id"]});
    expect(result.units.map(u => u.errors)).toEqual([["invalid_schema_or_rating"],
      ["content:missing_ineligible_or_fabricated_quote"],["duplicate_unit_id"],[],["missing_unit"]]);
  });

  it("uses each target's evidence eligibility even when the same quote is visible in another unit", () => {
    const original = packetFor();
    const packets = restoreBlindPackets(original);
    const ineligible = original.evidence.find(item => packets.some(p => p.evidence.some(e => e.id === item.id && e.level === "unattributed")));
    // The trust-preserving packer also checks lossless restoration. This test isolates
    // unit-specific citation validation using a self-consistent altered mapping.
    const entry = ineligible ?? original.evidence.find(item => item.id !== "EV:document")!;
    const batch = structuredClone(original);
    batch.units[0].links.find(link => link.id === entry.id)!.level = "unattributed";
    batch.units[1].links.find(link => link.id === entry.id)!.level = "direct";
    for (const [i,unit] of batch.units.entries()) {
      const {packet_sha256: _, ...body} = packets[i];
      body.evidence.find(item => item.id === entry.id)!.level = unit.links.find(link => link.id === entry.id)!.level;
      unit.packet_sha256 = sha256Json(body);
    }
    const {batch_sha256: _, ...body} = batch;
    batch.batch_sha256 = sha256Json(body);
    const value = responseFor(batch);
    for (const row of value.judgments.slice(0,2)) Object.assign(row.rationale.content, {evidence_id:entry.id, quote:entry.text.slice(0,20)});
    expect(validateBatchResponse(JSON.stringify(value), batch, "call", 1).units.map(row => Boolean(row.judgment))).toEqual([false,true,true,true,true]);
  });

  it("plans four fresh requests per unmerged document, freezes inputs and accounts once per attempt", async () => {
    const documents = [makeDoc("first"), makeDoc("second")];
    const requests: ProviderRequest[] = [];
    let active = 0, peak = 0;
    const provider = new MockJudgeProvider(async request => {
      requests.push(request);
      peak = Math.max(peak, ++active);
      await pause(5);
      --active;
      return scriptedComparisonReply(request);
    });
    const result = await runBatchJudges(documents, {...options(), provider, concurrency:3, audit: row => {
      if (row.event === "plan") documents[1].source.events = [];
    }});
    expect(peak).toBe(3);
    expect(result).toMatchObject({plannedCalls:8, plannedJudgments:40, auditFailed:false});
    expect(new Set(requests.map(r => r.independent_call_id)).size).toBe(8);
    expect(new Set(requests.map(r => r.packet_json)).size).toBe(2);
    expect(requests.filter(r => r.model.key === "nova")).toHaveLength(4);
    expect(result.records.filter(r => r.event === "attempt_finished" && r.status === "succeeded")).toHaveLength(8);
    expect(result.costs()).toMatchObject({attempts:8, input_tokens:80_000, output_tokens:8_000, unknown_attempts:0});
  });

  it("checks input-byte budgets and disallows live providers before any invocation", async () => {
    const invoke = vi.fn();
    const audit = vi.fn();
    await expect(runBatchJudges([makeDoc()], {...options(), maxEstimatedUsd:"0", audit,
      provider:{mode:"mock", invoke}})).rejects.toThrow(/budget/);
    expect(audit.mock.calls.map(([row]) => row.event)).toEqual(["plan","rejected"]);
    await expect(runBatchJudges([makeDoc()], {...options(), provider:{mode:"bedrock", invoke}})).rejects.toThrow(/isolated mock/);
    expect(invoke).not.toHaveBeenCalled();
  });

  it("does not run if an async audit sink cannot acknowledge a persisted start", async () => {
    const invoke = vi.fn();
    const execution = await runBatchJudges([makeDoc()], {...options(), provider:{mode:"mock", invoke},
      audit: async () => {throw Error("asynchronous disk failure");}});
    expect(execution.auditFailed).toBe(true);
    expect(invoke).not.toHaveBeenCalled();
  });

  it("halts on timeout and accounts a late receipt without accepting or billing it twice", async () => {
    const result = await runBatchJudges([makeDoc()], {...options(), concurrency:1,
      settings:{max_tokens:8192, temperature:0, timeout_ms:10}, provider: new MockJudgeProvider(async request => {
        await pause(45);
        return scriptedComparisonReply(request);
      })});
    expect(result.records).toContainEqual(expect.objectContaining({event:"attempt_finished", status:"timeout", validation:null}));
    expect(result.costs()).toMatchObject({attempts:1, unknown_attempts:1, estimated_usd:null});
    await pause(70);
    expect(result.records).toContainEqual(expect.objectContaining({event:"late_response", status:"timeout", validation:null}));
    expect(result.costs()).toMatchObject({attempts:1, unknown_attempts:0,input_tokens:10_000});
  });

  it("stops queued calls on durable audit failure and aborts outstanding work", async () => {
    const signals: AbortSignal[] = [];
    const audit = (row: BatchAudit) => {if (row.event === "attempt_finished" && row.status === "succeeded") throw Error("disk full");};
    const runner = await runBatchJudges([makeDoc()], {...options(), concurrency:2, audit,
      provider: new MockJudgeProvider(async (request, signal) => {
        signals.push(signal);
        await pause(signals.length === 1 ? 1 : 30);
        return scriptedComparisonReply(request);
      })});
    expect(signals).toHaveLength(2);
    expect(signals[1].aborted).toBe(true);
    expect(runner.auditFailed).toBe(true);
    expect(runner.costs()).toMatchObject({attempts:2, unknown_attempts:2});
  });

  it("compares 20/8/4 calls and a four-call reverse order probe without model quality claims", async () => {
    const doc = makeDoc();
    const data = buildBlindChapterPackets(doc.source, doc.trust_digest);
    const comparison = await compareJudgeMethods([{source:doc.source, packets:data.packets,
      audit:{...data.audit, export_manifest_sha256:"synthetic",source_directory:"synthetic/"}}],
      {run_id:"test-compare", concurrency:4, individualConcurrency:2, max_tokens:8192, timeout_ms:1_000}, () => {});
    expect([comparison.single, comparison.middle, comparison.document, comparison.reverse_order_probe].map(x => x.calls_planned)).toEqual([20,8,4,4]);
    expect(comparison.document.findings).toMatchObject({valid_judgments:20, lost_judgments:0});
    expect(comparison.exact_agreement_and_mad.single_document.word).toMatchObject({numeric_pairs:20, exact_agreement:1, mad:0});
    expect(comparison.exact_agreement_and_mad.moved_position.word).toMatchObject({numeric_pairs:16});
    expect(comparison.semantic_quality_and_provider_latency_verified).toBe(false);
  });
});
