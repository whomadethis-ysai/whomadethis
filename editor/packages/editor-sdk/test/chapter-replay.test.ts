import { describe, expect, it } from "vitest";
import { type Node as PMNode } from "@tiptap/pm/model";
import { Transform } from "@tiptap/pm/transform";
import { buildChapterReplay, verifiedReplayCandidates, type ChapterReplayTurn } from "../src/chapter-replay";
import { chapterEvidence, chapterManifest } from "../src/chapter-analysis";
import { eventContentHash, sha256Json, sha256Text } from "../src/hash";
import { editorSchema, INITIAL_DOC } from "../src/schema";
import type { AiRecord, CowriteEvent } from "../src/types";

const schema = editorSchema();
const human = schema.marks.prov.create({ origin: "human" });
const ai = schema.marks.prov.create({ origin: "ai", suggestion_id: "ai-1", stage: "sentence" });
const text = (value: string, mark = human) => schema.text(value, [mark]);
const paragraph = (value: string) => schema.nodes.paragraph.create(null, value ? text(value) : null);
const blue = (turn: ChapterReplayTurn) => turn.parts.filter(p => p.ai).map(p => p.text);

function trace(initialDoc: unknown = INITIAL_DOC) {
  let doc = schema.nodeFromJSON(initialDoc);
  const events: CowriteEvent[] = [], requests: AiRecord[] = [];
  const change = (type: CowriteEvent["type"], fn: (tr: Transform) => Transform, payload = {}) => {
    const tr = fn(new Transform(doc));
    doc = tr.doc;
    const seq = events.length + 1;
    const data = {
      event_id: `e-${seq}`, session_id: "synthetic", seq, ts: "2026-11-21T00:00:00Z",
      type, payload: { ...payload, steps: tr.steps.map(step => step.toJSON()) },
    };
    events.push({ ...data, content_sha256: eventContentHash(data) });
  };
  const accept = (value: string, at: number, wrong = false) => {
    const id = "ai-1", baseSeq = events.length;
    const candidates = ["선택하지 않은 후보.", value].map(input => ({ text: input, sha256: sha256Text(input) }));
    const proposedSha = sha256Json(candidates.map(candidate => candidate.text));
    const payload = { suggestion_id: id, candidate_index: 1, base_seq: baseSeq, proposed_sha256: proposedSha,
      candidate_sha256: candidates[wrong ? 0 : 1].sha256, applied_sha256: sha256Text(value) };
    change("ai_accept", tr => tr.insert(at, text(value, ai)), payload);
    if (!requests.length) {
      requests.push({ suggestion_id: id, button_id: "continue", stage: "sentence", output: "continue",
        status: "accepted", base_seq: baseSeq, started_at: "2026-11-21T00:00:00Z", resolved_seq: events.length, context: "",
        suggestion: { suggestion_id: id, button_id: "continue", stage: "sentence", output: "continue",
          original: "", proposed: value, proposed_sha256: proposedSha, base_seq: baseSeq, candidates } });
    }
  };
  return {
    change, accept, events, requests, get doc() { return doc; },
    get manifest() { return chapterManifest(doc.toJSON(), events.length); },
    replay() { return Object.values(buildChapterReplay(events, initialDoc, requests, this.manifest)); },
  };
}

function multi(...values: string[]) {
  return schema.nodes.doc.create(null, values.map(paragraph)).toJSON();
}

function position(doc: PMNode, value: string) {
  let found = -1;
  doc.descendants((node, pos) => {
    const offset = node.text?.indexOf(value) ?? -1;
    if (offset >= 0 && found < 0) found = pos + offset;
  });
  expect(found).toBeGreaterThanOrEqual(0);
  return found;
}

describe("cumulative Chapter replay", () => {
  it("labels only byte-verified accepted candidates, independently of later edits", () => {
    const known = trace();
    known.accept("두 단어.", 1);
    known.change("human_input", tr => tr.delete(1, 2).insert(1, text("새")));
    expect([...verifiedReplayCandidates(known.events, known.requests)]).toEqual([["ai-1", 1]]);
    expect(verifiedReplayCandidates(known.events, []).size).toBe(0);
    const wrong = trace();
    wrong.accept("두 단어.", 1, true);
    expect(verifiedReplayCandidates(wrong.events, wrong.requests).size).toBe(0);
    const [event] = known.events;
    expect(verifiedReplayCandidates([{...event, content_sha256:"wrong"}],known.requests).size).toBe(0);
  });

  it("keeps verified neighbours playable after a Chapter final-text mismatch", () => {
    const initial = multi("가".repeat(136), "나".repeat(136), "다".repeat(136));
    const run = trace(initial);
    run.change("human_input", tr => tr.insert(3,text("추가")));
    const manifest = run.manifest;
    expect(manifest.chapters).toHaveLength(3);
    const [left, wrong, right] = manifest.chapters;
    wrong.text = "확인하지 못한 텍스트";
    const playback = buildChapterReplay(run.events, initial, run.requests, manifest);
    expect(playback[wrong.chapter_id]).toEqual({ turns:[], ambiguousSeq:1, failure:"final_text_mismatch" });
    for (const chapter of [left,right]) expect(playback[chapter.chapter_id].turns.at(-1)?.text).toBe(chapter.text);
  });

  it("starts blank and groups consecutive human edits around each AI turn", () => {
    const run = trace();
    run.change("human_input", tr => tr.insert(1, text("사람 ")));
    run.change("human_input", tr => tr.insert(4, text("작성 ")));
    run.accept("AI는 새 생각을 제시한다.", run.doc.content.size - 1);
    const offset = position(run.doc, "생각을");
    run.change("human_input", tr => tr.replaceWith(offset + 1, offset + 2, text("결")));
    const [{ turns, ambiguousSeq }] = run.replay();
    expect(ambiguousSeq).toBeNull();
    expect(turns.map(t => [t.kind, t.start_seq, t.end_seq, t.text])).toEqual([
      ["initial", 0, 0, ""], ["human", 1, 2, "사람 작성 "],
      ["ai", 3, 3, "사람 작성 AI는 새 생각을 제시한다."],
      ["human", 4, 4, "사람 작성 AI는 새 생결을 제시한다."],
    ]);
    expect(blue(turns[2])).toEqual(["AI는", "새", "생각을", "제시한다."]);
    expect(blue(turns[3])).toEqual(["AI는", "새", "제시한다."]);
  });

  it("does not infer provenance for the wrong candidate or a repeated acceptance of an old request", () => {
    const invalid = trace();
    invalid.accept("후보", 1, true);
    expect(blue(invalid.replay()[0].turns.at(-1)!)).toEqual([]);
    const repeat = trace();
    repeat.accept("후보", 1);
    repeat.accept(" 후보", repeat.doc.content.size - 1);
    expect(repeat.replay()[0].turns.map(t => [t.kind, t.text, blue(t)])).toEqual([
      ["initial", "", []], ["ai", "후보", ["후보"]], ["ai", "후보 후보", ["후보"]],
    ]);
  });

  it("keeps deleted AI text in its earlier frame but never recolors an identical re-entry or paste", () => {
    const run = trace(multi("시작 "));
    run.accept("같은 문장.", 4);
    run.change("human_input", tr => tr.delete(4, 10));
    expect(run.replay()[0].turns.map(t => t.text)).toEqual(["시작 ", "시작 같은 문장.", "시작 "]);
    run.change("human_input", tr => tr.insert(4, text("같은 문장.")));
    expect(blue(run.replay()[0].turns.at(-1)!)).toEqual([]);
    run.change("human_input", tr => tr.delete(4, 10));
    run.change("paste_internal", tr => tr.insert(4, text("같은 문장.", ai)));
    expect(blue(run.replay()[0].turns.at(-1)!)).toEqual([]);
  });

  it("keeps an edited word uncolored after removing the new letters", () => {
    const run = trace();
    run.accept("온전한 단어.", 1);
    const pos = position(run.doc, "단어.") + 1;
    run.change("human_input", tr => tr.insert(pos, text("서")));
    run.change("undo", tr => tr.delete(pos, pos + 1));
    expect(run.replay()[0].turns.at(-1)?.text).toBe("온전한 단어.");
    expect(blue(run.replay()[0].turns.at(-1)!)).toEqual(["온전한"]);
  });

  it("replays undo and redo with UTF-16 positions and never loses untouched Korean and emoji words", () => {
    const run = trace(multi("", "처음 ", ""));
    const at = position(run.doc, "처음 ") + "처음 ".length;
    run.accept("한글은 😀A12를 쓴다.", at);
    const emoji = position(run.doc, "😀");
    run.change("human_input", tr => tr.delete(emoji, emoji + "😀".length));
    run.change("undo", tr => tr.insert(emoji, text("😀", ai)));
    expect(blue(run.replay()[0].turns.at(-1)!)).toEqual(["한글은", "쓴다."]);
    run.change("redo", tr => tr.delete(emoji, emoji + "😀".length));
    const [{ turns }] = run.replay();
    expect(turns.at(-1)?.text).toBe("처음 한글은 A12를 쓴다.");
    expect(blue(turns.at(-1)!)).toEqual(["한글은", "쓴다."]);
  });

  it("projects separate paragraphs and ignores edits to another Chapter", () => {
    const a = "가".repeat(127) + "😀.", b = "나".repeat(130) + ".";
    const run = trace(multi("", a, b, ""));
    run.change("human_input", tr => tr.insert(position(run.doc, b), text("나아 ")));
    const first = run.replay()[0];
    expect(first.turns.map(t => t.text)).toEqual([a]);
    expect(run.replay()[1].turns.map(t => t.text)).toEqual([b, "나아 " + b]);
  });

  it("shows paragraph split and join in a Chapter without concatenating unrelated text", () => {
    const run = trace(multi("사람 처음 뒷글"));
    const pos = position(run.doc, "뒷글");
    run.change("human_input", tr => tr.split(pos));
    expect(run.replay()[0].turns.at(-1)?.text).toBe("사람 처음 \n뒷글");
    run.change("undo", tr => tr.join(pos + 1));
    expect(run.replay()[0].turns.at(-1)?.text).toBe("사람 처음 뒷글");
  });

  it("keeps an insertion at a shared boundary in only the final owning Chapter", () => {
    const a = "가".repeat(128) + ". ", b = "나".repeat(129) + ".";
    const run = trace(multi(a + b));
    const boundary = 1 + a.length;
    run.change("human_input", tr => tr.insert(boundary, text("이 ")));
    const [left, right] = run.replay();
    expect(left.turns.map(t => t.text)).toEqual([a]);
    expect(right.turns.map(t => t.text)).toEqual([b, "이 " + b]);
  });

  it.each([false, true])("plays a paragraph-end Backspace with continued writing = %s", continued => {
    const run = trace();
    const first = "가".repeat(137) + ". ";
    const second = "나".repeat(137) + ". ";
    const third = "다".repeat(137) + ".";
    const atEnd = () => run.doc.content.size - 1;
    run.change("human_input", tr => tr.insert(atEnd(), text(first + second)));
    // The recorder stores composition updates as ordinary ProseMirror ReplaceSteps.
    run.change("human_input", tr => tr.insert(atEnd(), text(third)));
    run.change("human_input", tr => tr.insert(atEnd(), text("ㅎ")));
    run.change("human_input", tr => tr.replaceWith(atEnd() - 1, atEnd(), text("한")));
    run.change("human_input", tr => tr.delete(atEnd() - 1, atEnd()), { chars: { inserted: 0, deleted: 1 } });
    expect(run.events.at(-1)?.payload.steps).toEqual([
      { stepType: "replace", from: atEnd(), to: atEnd() + 1 },
    ]);
    if (continued) {
      run.change("human_input", tr => tr.insert(atEnd(), text(" 이어 썼다.")));
      run.accept(" AI가 제안했다.", atEnd());
    }
    const manifest = run.manifest;
    expect(manifest.chapters).toHaveLength(3);
    const playback = run.replay();
    expect(playback.every(unit => unit.ambiguousSeq === null)).toBe(true);
    expect(playback.map(unit => unit.turns.at(-1)?.text)).toEqual(manifest.chapters.map(unit => unit.text));
    expect(playback.flatMap(unit => unit.turns).every(turn => !turn.text.includes("한"))).toBe(true);
    expect(playback.slice(0, 2).map(unit => unit.turns.map(turn => turn.text))).toEqual([["", first], ["", second]]);
    if (continued) expect(blue(playback[2].turns.at(-1)!)).toEqual(["AI가", "제안했다."]);
    const frozen = chapterEvidence(run.events, run.requests, run.doc.toJSON(), run.events.length);
    expect(frozen.manifest).toEqual(manifest);
    expect(frozen.coverage.missing_ids).toEqual([]);
    expect(run.replay()).toEqual(playback);
    expect(chapterEvidence(run.events, run.requests, run.doc.toJSON(), run.events.length)).toEqual(frozen);
  });

  it("keeps a deletion through two finished Chapters ambiguous and a third playable", () => {
    const a = "가".repeat(136) + ". ", b = "나".repeat(136) + ". ", c = "다".repeat(136) + ".";
    const run = trace(multi(a + "앞. 뒤" + b, c));
    const from = 1 + a.length;
    run.change("human_input", tr => tr.delete(from, from + "앞. 뒤".length));
    expect(run.manifest.chapters.map(chapter => chapter.text)).toEqual([a, b, c]);
    expect(run.replay().map(result => result.ambiguousSeq)).toEqual([1, 1, null]);
  });

  it("keeps a multi-character tail deletion ambiguous when it can erase an earlier boundary", () => {
    const a = "가".repeat(137) + ". ", b = "나".repeat(137) + ".", c = "다".repeat(137) + ".";
    const run = trace(multi(a + b, c));
    run.change("human_input", tr => tr.delete(1 + a.length - 1, 1 + a.length + b.length));
    expect(run.manifest.chapters).toHaveLength(2);
    expect(run.replay().map(unit => unit.ambiguousSeq)).toEqual([1, null]);
  });

  it("reports an ambiguous deletion touching a Chapter boundary instead of guessing an owner", () => {
    const a = "가".repeat(128) + ". ", b = "나".repeat(129) + ".";
    const run = trace(multi(a + "삭제" + b));
    run.change("human_input", tr => tr.delete(1 + a.length, 1 + a.length + "삭제".length));
    expect(run.replay()).toEqual([{ turns: [], ambiguousSeq: 1 }, { turns: [], ambiguousSeq: 1 }]);
  });

  it("keeps interior deletion text in its own Chapter and flags a compound cross-Chapter move", () => {
    const a = "가".repeat(134), b = "나".repeat(134);
    const run = trace(multi(a, b));
    run.change("human_input", tr => tr.delete(10, 12));
    expect(run.replay()[0].turns.map(t => t.text)).toEqual([a, a.slice(2)]);
    const dest = run.doc.content.size - 1;
    run.change("paste_internal", tr => tr.delete(10, 12).insert(dest - 2, text("가가")));
    expect(run.replay().map(t => t.ambiguousSeq)).toEqual([2, 2]);
  });

  it("recognizes the editor's two-event cross-Chapter drag as an ambiguous move", () => {
    const run = trace(multi("가".repeat(134), "나".repeat(134)));
    run.change("human_input", tr => tr.delete(10, 12));
    run.change("paste_internal", tr => tr.insert(run.doc.content.size - 1, text("가가")));
    expect(run.replay().map(t => t.ambiguousSeq)).toEqual([2, 2]);
  });

  it("rejects an altered manifest and missing events", () => {
    const run = trace();
    run.change("human_input", tr => tr.insert(1, text("글")));
    const manifest = run.manifest;
    expect(() => buildChapterReplay([], INITIAL_DOC, [], manifest)).toThrow(/frozen/);
    const validEvent = run.events[0];
    expect(() => buildChapterReplay([{ ...validEvent, content_sha256: "wrong" }], INITIAL_DOC, [], manifest)).toThrow(/seq 1/);
    manifest.chapters[0].spans[0].from_pm++;
    expect(() => buildChapterReplay(run.events, INITIAL_DOC, [], manifest)).toThrow(/frozen/);
  });
});
