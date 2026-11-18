import {describe, expect, it} from "vitest";
import {mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync} from "node:fs";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {Fragment, Slice} from "@tiptap/pm/model";
import {AddMarkStep, RemoveMarkStep, ReplaceStep, type Step} from "@tiptap/pm/transform";
import {chapterEvidence} from "../src/chapter-analysis";
import {eventContentHash, sha256Json, sha256Text} from "../src/hash";
import {buildBlindChapterPackets, packetSourceDigest, verifyBlindChapterPacket, type PacketSource} from "../src/offline/chapter-packet";
import {editorSchema, INITIAL_DOC} from "../src/schema";
import type {AiRecord, CowriteEvent} from "../src/types";
import {packetsFromExport} from "../tools/chapter-packet-export";

const schema = editorSchema();
function fixture(label = false, schemaVersion = "chapter-evidence-v2" as "chapter-evidence-v1" | "chapter-evidence-v2") {
  let doc = schema.nodeFromJSON(INITIAL_DOC);
  const events: CowriteEvent[] = [];
  const text = " AI가 제안한 문장입니다.";
  const request: AiRecord = {suggestion_id: "s1", button_id: "continue", stage: "sentence", output: "continue",
    status: "accepted", base_seq: 1, started_at: "time", resolved_seq: null, context: "", model_id: "mock",
    suggestion: {suggestion_id: "s1", button_id: "continue", stage: "sentence", output: "continue", base_seq: 1,
      original: "", proposed: text, proposed_sha256: sha256Text(text), candidates: [{text, sha256: sha256Text(text)}]}};
  function event(type: CowriteEvent["type"], steps: Step[] = [], payload = {}) {
    const base = {event_id: `original-${events.length}`, session_id: "synthetic", seq: events.length + 1,
      ts: "2026-01-01T00:00:00Z", type, payload: {...payload, ...(steps.length ? {steps: steps.map(s => s.toJSON())} : {})}};
    events.push({...base, content_sha256: eventContentHash(base)});
    for (const step of steps) doc = step.apply(doc).doc!;
  }
  event("human_input", [new ReplaceStep(1, 1, new Slice(Fragment.from(schema.text("인간이 쓴 첫 문장입니다. ".repeat(13))), 0, 0))]);
  if (label) event("label_mark", [new AddMarkStep(1, 8, schema.marks.influence.create({suggestion_id: "s1"}))]);
  const pos = doc.content.size - 1;
  event("ai_accept", [new ReplaceStep(pos, pos, new Slice(Fragment.from(schema.text(text,
    [schema.marks.prov.create({origin: "ai", suggestion_id: "s1", stage: "sentence"})])), 0, 0))],
  {suggestion_id: "s1", candidate_index: 0, candidate_sha256: sha256Text(text)});
  event("human_input", [new ReplaceStep(pos + 3, pos + 4, new Slice(Fragment.from(schema.text("수정")), 0, 0))]);
  event("human_input", [new ReplaceStep(pos + 1, pos + 3, Slice.empty)]);
  event("ai_reject", [], {suggestion_id: "s1"});
  function source(): PacketSource {
    const e = chapterEvidence(events, [request], doc.toJSON(), events.length, schemaVersion);
    return {events, requests: [request], final_document: doc.toJSON(), manifest: e.manifest,
      frozen: {evidence_schema: schemaVersion, manifest_sha256: e.manifest_sha256, evidence_sha256: sha256Json(e)}};
  }
  return {source, event, doc: () => doc};
}
const build = (source: PacketSource) => buildBlindChapterPackets(source, packetSourceDigest(source));

describe("offline blind Chapter packets", () => {
  it("produces exact v1 fields, stable hashes, unique citeable excerpts, full structural context and model IDs", () => {
    const source = fixture().source();
    const built = build(source);
    expect(built.packets.length).toBeGreaterThan(1);
    for (const packet of built.packets) {
      expect(Object.keys(packet).sort()).toEqual(["schema", "unit_id", "chapter_text", "evidence", "packet_sha256"].sort());
      const {packet_sha256, ...body} = packet;
      expect(packet_sha256).toBe(sha256Json(body));
      expect(new Set(packet.evidence.map(e => e.id)).size).toBe(packet.evidence.length);
      for (const e of packet.evidence) expect(e.excerpt_sha256).toBe(sha256Text(e.text));
      expect(packet.evidence.find(e => e.kind === "snapshot")?.level).toBe("global");
      expect(packet.evidence.find(e => e.kind === "ai_request")?.text).toContain('"model_id":"mock"');
      verifyBlindChapterPacket(packet, source, packetSourceDigest(source));
    }
    expect(build(source)).toEqual(built);
  });

  it("is identical when an influence-only event changes seq, hashes, final marks and self-derived rejected-request links", () => {
    const a = fixture().source(), b = fixture(true).source();
    // Event identities after a newly added label differ too, and must stay outside the packet.
    expect(a.manifest.final_doc_sha256).not.toBe(b.manifest.final_doc_sha256);
    expect(build(a).packets).toEqual(build(b).packets);
    expect(build(a).audit).not.toEqual(build(b).audit);
  });

  it("does not mistake label-shifted request base_seq for a different writing history", () => {
    const a = fixture().source(), b = fixture(true).source();
    b.requests[0].base_seq = 2; b.requests[0].suggestion!.base_seq = 2;
    const e = chapterEvidence(b.events, b.requests, b.final_document, b.events.length);
    b.frozen.evidence_sha256 = sha256Json(e);
    expect(build(a).packets).toEqual(build(b).packets);
  });

  it("does not expose direct/candidate evidence from another Chapter as eligible for this Chapter", () => {
    for (const packet of build(fixture().source()).packets) {
      const chapter = packet.unit_id.split(":").at(-1);
      for (const excerpt of packet.evidence.filter(e => ["direct", "candidate"].includes(e.level))) {
        expect(JSON.parse(excerpt.text).chapter_ids).toContain(chapter);
      }
    }
  });

  it("removes influence undo/redo and arbitrary extensions rather than leaking derived reasons", () => {
    const f = fixture();
    const mark = schema.marks.influence.create({suggestion_id: "s1"});
    const before = build(f.source()).packets;
    f.event("label_mark", [new AddMarkStep(1, 8, mark)]);
    f.event("undo", [new RemoveMarkStep(1, 8, mark)]);
    f.event("redo", [new AddMarkStep(1, 8, mark)]);
    f.event("x_self_rating", [], {self_pct: 99, author_claim: "yes", study_role: "free", human_pct: 90});
    expect(build(f.source()).packets).toEqual(before);
  });

  it("accounts for non-label no-op edits and operational events without exposing their payloads", () => {
    const f = fixture();
    f.event("human_input", [], {steps: []});
    f.event("focus", [], {self_pct: 90, reason: "SELF_SECRET"});
    const built = build(f.source());
    expect(built.audit.excluded_event_ids).toEqual([]);
    expect(built.packets[0].evidence.filter(e => e.kind === "event")).toHaveLength(f.source().events.length);
    expect(built.packets[0].evidence.filter(e => e.level === "operational")).toHaveLength(1);
    expect(JSON.stringify(built.packets)).not.toContain("SELF_SECRET");
  });

  it("uses allowlists for unexpected self-report fields at every input boundary", () => {
    const source = fixture().source();
    const expected = build(source).packets;
    Object.assign(source, {self_pct: 99, ownership: 5, judge_results: {human_pct: 95}});
    Object.assign(source.requests[0], {study_role: "free", self_pct: 80, rationale: "SELF_SECRET"});
    Object.assign(source.events[0].payload, {influence: "SELF_SECRET", self_pct: 80});
    source.events[0].content_sha256 = eventContentHash(source.events[0]);
    const e = chapterEvidence(source.events, source.requests, source.final_document, source.events.length);
    source.frozen.evidence_sha256 = sha256Json(e);
    expect(build(source).packets).toEqual(expected);
    expect(JSON.stringify(build(source).packets)).not.toContain("SELF_SECRET");
  });

  it("preserves acceptance, subsequent revision/deletion and rejected proposals without semantic claims", () => {
    const packet = build(fixture().source()).packets[0];
    const texts = packet.evidence.map(e => e.text).join("\n");
    expect(texts).toContain('"type":"ai_accept"');
    expect(texts).toContain('"type":"ai_reject"');
    expect(texts).toContain('"text_before":');
    expect(texts).toContain('"text_after":');
    expect(texts).toContain("수정");
    expect(texts).not.toContain("writer labeled");
    expect(texts).not.toContain('"type":"influence"');
  });

  it.each(["chapter-evidence-v1", "chapter-evidence-v2"] as const)("audits historical %s without modifying originals", version => {
    const source = fixture(false, version).source();
    if (version === "chapter-evidence-v1") delete source.frozen.evidence_schema;
    const before = structuredClone(source);
    expect(build(source).packets.length).toBeGreaterThan(0);
    expect(source).toEqual(before);
  });

  it("rejects tampered raw events, including when an attacker reseals the event", () => {
    const source = fixture().source(), anchor = packetSourceDigest(source);
    source.events[0].payload.self_pct = 20;
    expect(() => buildBlindChapterPackets(source, anchor)).toThrow("anchor mismatch");
    source.events[0].content_sha256 = eventContentHash(source.events[0]);
    expect(() => buildBlindChapterPackets(source, anchor)).toThrow("anchor mismatch");
  });

  it("rejects bad event hashes even if the outer anchor was incorrectly recomputed", () => {
    const source = fixture().source(); source.events[0].content_sha256 = "0".repeat(64);
    expect(() => build(source)).toThrow("event hash mismatch");
  });

  it.each(["candidate", "document", "manifest", "omission"])("rejects %s source tampering", which => {
    const source = fixture().source();
    if (which === "candidate") source.requests[0].suggestion!.candidates![0].text = "forged";
    if (which === "document") source.final_document = INITIAL_DOC;
    if (which === "manifest") source.manifest.chapters[0].text = "forged";
    if (which === "omission") source.requests = [];
    expect(() => build(source)).toThrow();
  });

  it("rejects forged excerpts even if excerpt and packet hashes are recomputed", () => {
    const source = fixture().source(), packet = structuredClone(build(source).packets[0]);
    packet.evidence[0].text = "forged";
    packet.evidence[0].excerpt_sha256 = sha256Text("forged");
    const {packet_sha256: _, ...body} = packet;
    packet.packet_sha256 = sha256Json(body);
    expect(() => verifyBlindChapterPacket(packet, source, packetSourceDigest(source))).toThrow("differs");
  });

  it("rejects in-progress AI and mismatched acceptance candidate identities", () => {
    for (const processing of [true, false]) {
      const source = fixture().source();
      if (processing) source.requests[0].status = "processing";
      else {
        const event = source.events.find(e => e.type === "ai_accept")!;
        event.payload.candidate_sha256 = "0".repeat(64);
        event.content_sha256 = eventContentHash(event);
      }
      const e = chapterEvidence(source.events, source.requests, source.final_document, source.events.length);
      source.frozen.evidence_sha256 = sha256Json(e);
      expect(() => build(source)).toThrow(processing ? "ai_in_progress" : "candidate mismatch");
    }
  });

  it("rejects response aggregate hash tampering and unknown evidence versions", () => {
    const source = fixture().source();
    source.requests[0].suggestion!.proposed_sha256 = "0".repeat(64);
    const e = chapterEvidence(source.events, source.requests, source.final_document, source.events.length);
    source.frozen.evidence_sha256 = sha256Json(e);
    expect(() => build(source)).toThrow("response hash mismatch");
    source.frozen.evidence_schema = "unknown" as never;
    expect(() => build(source)).toThrow("unsupported evidence schema");
  });

  it("keeps unknown model metadata null instead of guessing", () => {
    const source = fixture().source(); delete source.requests[0].model_id;
    const e = chapterEvidence(source.events, source.requests, source.final_document, source.events.length);
    source.frozen.evidence_sha256 = sha256Json(e);
    expect(build(source).packets[0].evidence.find(e => e.kind === "ai_request")?.text).toContain('"model_id":null');
  });

  it("checks private citation mappings against untouched original event/request hashes", () => {
    const source = fixture(true).source(), built = build(source);
    for (const cite of built.audit.citations) {
      if (cite.original_id.startsWith("E:")) expect(cite.original_sha256).toBe(source.events.find(e => `E:${e.event_id}` === cite.original_id)!.content_sha256);
      if (cite.original_id.startsWith("R:")) expect(cite.original_sha256).toBe(sha256Json(source.requests.find(r => `R:${r.suggestion_id}` === cite.original_id)));
      expect(built.packets[0].evidence.find(e => e.id === cite.id)!.source_sha256).toBe(cite.blind_source_sha256);
    }
    expect(built.audit.excluded_event_ids).toHaveLength(1);
  });

  it("verifies the export trust anchor/checksums, excludes surveys/prompts/roles and detects file tampering", () => {
    const root = mkdtempSync(join(tmpdir(), "packet-export-test-"));
    try {
      const source = fixture().source();
      const dir = "member1/synthetic/";
      mkdirSync(join(root, dir, "snapshots"), {recursive: true});
      const req = source.requests[0];
      const contents: Record<string, string> = {
        [`${dir}chapter_manifest.json`]: JSON.stringify({...source.frozen, manifest: source.manifest}),
        [`${dir}meta.json`]: JSON.stringify({final_seq: source.events.length, final_doc_sha256: source.manifest.final_doc_sha256, human_pct: 90}),
        [`${dir}events.jsonl`]: source.events.map(e => JSON.stringify(e)).join("\n"),
        [`${dir}ai.jsonl`]: JSON.stringify({SK: "S#synthetic#AI#s1#REQ", ...req, selection: "null", response: JSON.stringify(req.suggestion), rendered_prompt: "ROLE_SECRET"}),
        [`${dir}snapshots/${source.events.length}.json`]: JSON.stringify(source.final_document),
        [`${dir}surveys.json`]: JSON.stringify({self_pct: 90, ownership: 5, author_claim: "ROLE_SECRET"}),
        [`${dir}seed.json`]: JSON.stringify({protocol: "keyword-chapter-v2", study_role: "free"}),
        [`${dir}chapter_reviews.json`]: JSON.stringify([{human_pct: 90, ownership: 5, judge_result: "ROLE_SECRET"}]),
      };
      for (const [path, text] of Object.entries(contents)) writeFileSync(join(root, path), text);
      const manifest = JSON.stringify({files: Object.fromEntries(Object.entries(contents).map(([path, text]) => [path, sha256Text(text)]))});
      writeFileSync(join(root, "manifest.json"), manifest);
      const result = packetsFromExport(root, sha256Text(manifest));
      expect(result[0].packets).toEqual(build(source).packets);
      expect(JSON.stringify(result[0].packets)).not.toContain("ROLE_SECRET");
      // Legitimate self-report changes produce a different trusted export, identical blind packets.
      contents[`${dir}surveys.json`] = JSON.stringify({self_pct: 0, ownership: 1, author_claim: "no"});
      contents[`${dir}seed.json`] = JSON.stringify({protocol: "keyword-chapter-v2", study_role: "human_ideas_ai_writes"});
      contents[`${dir}chapter_reviews.json`] = JSON.stringify([{human_pct: 0, ownership: 1, judge_result: "opposite"}]);
      for (const [path, text] of Object.entries(contents)) writeFileSync(join(root, path), text);
      const changedManifest = JSON.stringify({files: Object.fromEntries(Object.entries(contents).map(([path, text]) => [path, sha256Text(text)]))});
      writeFileSync(join(root, "manifest.json"), changedManifest);
      expect(packetsFromExport(root, sha256Text(changedManifest))[0].packets).toEqual(result[0].packets);
      expect(() => packetsFromExport(root, "0".repeat(64))).toThrow("anchor mismatch");
      writeFileSync(join(root, dir, "events.jsonl"), "tampered");
      expect(() => packetsFromExport(root, sha256Text(changedManifest))).toThrow("checksum mismatch");
      expect(readFileSync(join(root, "manifest.json"), "utf8")).toBe(changedManifest);
    } finally {rmSync(root, {recursive: true});} // Only this test's newly generated synthetic fixture.
  });
});
