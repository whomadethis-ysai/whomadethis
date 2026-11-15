import { describe, expect, it } from "vitest";
import { editorSchema } from "../src/schema";
import { revisionHistory, textDiff, type Baseline } from "../src/review";
import { eventContentHash, sha256Json } from "../src/hash";
import type { CowriteEvent } from "../src/types";

const schema = editorSchema();
const initial = schema.node("doc", null, [schema.node("paragraph", null, schema.text("원래 주장"))]);
const baseline: Baseline = {seq: 1, doc: initial.toJSON(), doc_sha256: sha256Json(initial.toJSON()), intent: "의도", created_at: "now"};
const step = {stepType: "replace", from: 1, to: 1, slice: {content: [{type: "text", text: "새 "}]}};
const event = (seq: number, steps: unknown[] = [step], type: CowriteEvent["type"] = "human_input"): CowriteEvent => {
  const value = {seq, type, event_id: `event-${seq}`, session_id: "sid", ts: "now", payload: {steps}};
  return {...value, content_sha256: eventContentHash(value)};
};

describe("post-writing revision reconstruction", () => {
  it("compares each actual edit with the immediately preceding document", () => {
    const result = revisionHistory(baseline, [event(1, []), event(2), event(3)]);
    expect(result.map((r) => [r.before, r.after])).toEqual([["원래 주장", "새 원래 주장"], ["새 원래 주장", "새 새 원래 주장"]]);
    expect(result[0].eventId).toBe("event-2");
  });
  it("never silently displays a partial history on gaps, bad steps or baseline mismatch", () => {
    expect(() => revisionHistory(baseline, [event(3)])).toThrow("빠졌어요");
    expect(() => revisionHistory(baseline, [event(2, [{stepType: "unknown"}])])).toThrow();
    expect(() => revisionHistory({...baseline, doc_sha256: "wrong"}, [])).toThrow("해시");
    expect(() => revisionHistory(baseline, [{...event(2), content_sha256: "tampered"}])).toThrow("해시");
    expect(() => revisionHistory(baseline, [], {seq: 2, docSha256: baseline.doc_sha256})).toThrow("최종");
  });
  it("rejects a document edit whose steps are not a list, even if the final hash matches", () => {
    const corrupt = (() => {
      const value = {seq: 2, type: "human_input" as const, event_id: "event-2", session_id: "sid", ts: "now", payload: {steps: "corrupt"}};
      return {...value, content_sha256: eventContentHash(value)} as CowriteEvent;
    })();
    expect(() => revisionHistory(baseline, [corrupt], {seq: 2, docSha256: baseline.doc_sha256})).toThrow("형식");
    const noSteps = (() => {
      const value = {seq: 2, type: "human_input" as const, event_id: "event-2", session_id: "sid", ts: "now", payload: {}};
      return {...value, content_sha256: eventContentHash(value)} as CowriteEvent;
    })();
    expect(revisionHistory(baseline, [noSteps], {seq: 2, docSha256: baseline.doc_sha256})).toEqual([]);
  });
  it("keeps mark-only edits in the reconstruction without calling them text revisions", () => {
    const label = event(2, [{stepType: "addMark", from: 1, to: 3, mark: {type: "influence"}}], "label_mark");
    expect(revisionHistory(baseline, [label, event(3)])).toHaveLength(1);
    expect(revisionHistory(baseline, [label, event(3)])[0].seq).toBe(3);
  });
  it("preserves hard line breaks in the review text", () => {
    const doc = schema.node("doc", null, [schema.node("paragraph", null, [schema.text("첫 줄"), schema.node("hardBreak"), schema.text("둘째 줄")])]);
    const base = {...baseline, doc: doc.toJSON(), doc_sha256: sha256Json(doc.toJSON())};
    expect(revisionHistory(base, [event(2)])[0].before).toBe("첫 줄\n둘째 줄");
  });
  it("handles Korean and supplementary Unicode without splitting surrogate pairs", () => {
    expect(textDiff("가😀끝", "가🌊끝")).toEqual({prefix: "가", removed: "😀", inserted: "🌊", suffix: "끝"});
    expect(textDiff("같음", "같음").removed).toBe("");
    expect(textDiff("", "새 글").inserted).toBe("새 글");
  });
});

describe("shared ordinal change assessment", () => {
  it("requires the version and every dimension, without coercing numbers or missing data", async () => {
    const {isChangeAssessment, REVIEW_RUBRIC} = await import("../src/review");
    const ratings = Object.fromEntries(REVIEW_RUBRIC.map(({id}) => [id, "0"]));
    expect(isChangeAssessment({rubric_version: "change-v1", ratings})).toBe(true);
    expect(isChangeAssessment({rubric_version: "change-v1", ratings: {...ratings, tone: "uncertain", claim: "not_applicable"}})).toBe(true);
    for (const tone of [0, 1.5, null, "4", ""]) expect(isChangeAssessment({rubric_version:"change-v1", ratings:{...ratings,tone}})).toBe(false);
    expect(isChangeAssessment({rubric_version:"change-v2",ratings})).toBe(false);
    expect(isChangeAssessment({rubric_version:"change-v1",ratings:{tone:"0"}})).toBe(false);
    expect(isChangeAssessment({rubric_version:"change-v1",ratings:{...ratings,extra:"0"}})).toBe(false);
  });
});
