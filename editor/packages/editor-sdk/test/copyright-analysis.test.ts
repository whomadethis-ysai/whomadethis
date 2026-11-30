/**
 * Copyright-rubric analysis (variant rubric-copyright): sentence categories from prov marks,
 * the provisional range, the K4 hint, prompt stats, the coder sheet and its script.
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EditorState, TextSelection, type Transaction } from "@tiptap/pm/state";
import { describe, expect, it } from "vitest";
import { INSTRUCTION_REFUSAL, answerPartRanges, splitAnswerParts } from "../src/answer-parts";
import { commonEnds } from "../src/common-ends";
import {
  COPYRIGHT_ANALYSIS_VERSION,
  COPYRIGHT_GUIDE,
  COPYRIGHT_SHEET_COLUMNS,
  COPYRIGHT_SUMMARY_COLUMNS,
  COPYRIGHT_STUDY_VERSIONS,
  GUIDE_HIGH_MIDPOINT,
  OWNERSHIP_HIGH_MIN,
  POLISH_RETENTION_METHOD,
  TEXT_OVERLAP_METHOD,
  copyrightAnalysis,
  ownershipCell,
  OWNERSHIP_CELLS,
  copyrightSurveyCells,
  soloDraftOf,
  textOverlap,
  copyrightSheetRows,
  copyrightSummaryRows,
  formProbeFromExportRow,
  soloInstructionsFromExportRow,
} from "../src/copyright-analysis";
import { outlineInsert } from "../src/editor";
import { eventContentHash, sha256Json, sha256Text } from "../src/hash";
import { COWRITE_META, HUMAN, type ProvAttrs } from "../src/prov";
import { INITIAL_DOC, editorSchema } from "../src/schema";
import type { AiRecord, CowriteEvent } from "../src/types";

const schema = editorSchema();
const prov = (attrs: Partial<ProvAttrs>) => schema.marks.prov.create({ ...HUMAN, ...attrs });

function record(
  id: string,
  output: "panel" | "replace",
  proposed: string,
  opts: { context?: string; instruction?: string; button?: string } = {},
): AiRecord {
  return {
    suggestion_id: id,
    model_id: "mock",
    button_id: opts.button ?? (output === "panel" ? "ask" : "polish"),
    stage: output === "panel" ? "idea" : "revision",
    output,
    status: output === "panel" ? "panel" : "accepted",
    base_seq: 0,
    started_at: "2026-01-01T00:00:00Z",
    resolved_seq: null,
    context: opts.context ?? "",
    suggestion: {
      suggestion_id: id,
      button_id: opts.button ?? (output === "panel" ? "ask" : "polish"),
      stage: output === "panel" ? "idea" : "revision",
      output,
      original: opts.context ?? "",
      proposed,
      proposed_sha256: sha256Text(proposed),
      base_seq: 0,
    },
    ...(opts.instruction !== undefined ? { instruction: opts.instruction } : {}),
  };
}

/** A synthetic session: real ProseMirror steps, marks set as the SDK would set them. */
class Session {
  state = EditorState.create({ schema, doc: schema.nodeFromJSON(INITIAL_DOC) });
  events: CowriteEvent[] = [];
  records: AiRecord[] = [];

  private push(type: CowriteEvent["type"], payload: Record<string, unknown>, tr?: Transaction) {
    const full = tr ? { ...payload, steps: tr.steps.map((s) => s.toJSON()) } : payload;
    const base = {
      event_id: `e${this.events.length + 1}`,
      session_id: "s1",
      seq: this.events.length + 1,
      ts: "2026-01-01T00:00:00Z",
      type,
      payload: full,
    };
    this.events.push({ ...base, content_sha256: eventContentHash(base) });
    if (tr) this.state = this.state.apply(tr);
    return this;
  }
  get end() {
    return this.state.doc.content.size - 1;
  }
  /** Doc position of `text` (first match; paragraphs hold text only). */
  find(text: string): number {
    let found = -1;
    this.state.doc.forEach((p, offset) => {
      const i = p.textContent.indexOf(text);
      if (found < 0 && i >= 0) found = offset + 1 + i;
    });
    if (found < 0) throw new Error(`not found: ${text}`);
    return found;
  }
  type(text: string, at = this.end, afterAi = false) {
    return this.push("human_input", {}, this.state.tr.insert(at, schema.text(text, [prov({ after_ai: afterAi })])));
  }
  paragraph() {
    return this.push("human_input", {}, this.state.tr.split(this.end));
  }
  ask(r: AiRecord) {
    this.records.push(r);
    return this;
  }
  /** "본문에 넣기": one card (partIndex) or the whole answer at `at`. */
  insert(r: AiRecord, partIndex?: number, at = this.end) {
    const state = this.state.apply(this.state.tr.setSelection(TextSelection.create(this.state.doc, at)));
    const ins = outlineInsert(state, r.suggestion!, partIndex)!;
    this.state = state;
    const meta = ins.tr.getMeta(COWRITE_META) as { payload: Record<string, unknown> };
    return this.push("outline_copy", { ...meta.payload, steps: undefined, chars: { inserted: ins.text.length, deleted: 0 } }, ins.tr);
  }
  /** Accept a replace suggestion on `selection` like acceptSuggestion: only the middle changes. */
  accept(r: AiRecord) {
    this.records.push(r);
    const from = this.find(r.context);
    const proposed = r.suggestion!.proposed;
    const { pre, suf } = commonEnds(r.context, proposed);
    const middle = proposed.slice(pre, proposed.length - suf);
    const mark = prov({ origin: "ai", suggestion_id: r.suggestion_id, stage: r.stage });
    const tr = this.state.tr.replaceWith(from + pre, from + r.context.length - suf, schema.text(middle, [mark]));
    return this.push("ai_accept", { suggestion_id: r.suggestion_id, base_seq: 0 }, tr);
  }
  /** The writer types inside AI text: human + after_ai, the AI span becomes edited. */
  editAi(at: string, text: string, suggestionId: string) {
    const pos = this.find(at);
    const tr = this.state.tr.insert(pos, schema.text(text, [prov({ after_ai: true })]));
    tr.doc.descendants((node, p) => {
      const m = node.isText ? node.marks.find((x) => x.type.name === "prov") : undefined;
      if (m?.attrs.origin === "ai" && m.attrs.suggestion_id === suggestionId) {
        tr.addMark(p, p + node.nodeSize, prov({ ...(m.attrs as ProvAttrs), edited: true }));
      }
    });
    return this.push("human_input", {}, tr);
  }
  /** The writer deletes `text` (first match): a human step. */
  remove(text: string) {
    const from = this.find(text);
    return this.push("human_input", {}, this.state.tr.delete(from, from + text.length));
  }
  analysis() {
    return copyrightAnalysis(this.state.doc.toJSON(), this.events, this.records);
  }
}

const cats = (s: Session) => s.analysis().sentences.map((x) => [x.text, x.category]);

describe("answerPartRanges", () => {
  it("gives the trimmed places of splitAnswerParts", () => {
    for (const text of ["첫 문장이에요. 둘째는요? 셋째!  넷째…", "한 줄\n\n  다음 줄. ", '"안녕." 그는 말했다.', "", " \n "]) {
      expect(answerPartRanges(text).map(({ start, end }) => text.slice(start, end))).toEqual(splitAnswerParts(text));
    }
  });
});

describe("copyrightAnalysis categories", () => {
  it("empty document: no sentences, no range", () => {
    const a = new Session().analysis();
    expect(a.total).toBe(0);
    expect(a.sentences).toEqual([]);
    expect(a.range).toBeNull();
    expect(a.counts).toEqual({ human: 0, ai_verbatim: 0, ai_edited: 0, human_polished: 0 });
    expect(a.k4).toMatchObject({ offered: 0, inserted: 0, k4_candidate: false });
    expect(a.replay_error).toBeNull();
  });

  it("human text, Korean punctuation and paragraph breaks end sentences", () => {
    const s = new Session().type("정말요?! 그래요… 끝").paragraph().type("다음 문단이에요。마지막！");
    expect(cats(s)).toEqual([
      ["정말요?!", "human"],
      ["그래요…", "human"],
      ["끝", "human"],
      ["다음 문단이에요。", "human"],
      ["마지막！", "human"],
    ]);
    const a = s.analysis();
    expect(a.sentences.map((x) => x.paragraph_index)).toEqual([0, 0, 0, 1, 1]);
    expect(a.range).toEqual({ min_ratio: 1, max_ratio: 1 });
    expect(a.sentences[0].chars).toEqual({ human: 5, ai: 0, ai_edited: 0, polished: 0 });
  });

  it("a whole answer inserted unedited is AI 그대로, with its suggestion id", () => {
    const r = record("p1", "panel", "바다는 넓다. 하늘은 높다.", { instruction: "바다 이야기 해 줘" });
    const s = new Session().ask(r).insert(r);
    const a = s.analysis();
    expect(cats(s)).toEqual([["바다는 넓다.", "ai_verbatim"], ["하늘은 높다.", "ai_verbatim"]]);
    expect(a.sentences.every((x) => x.suggestion_ids.join() === "p1")).toBe(true);
    expect(a.range).toEqual({ min_ratio: 0, max_ratio: 0 });
    expect(a.k4).toMatchObject({ offered: 2, inserted: 2, strict_subset: false, order_changed: false, k4_candidate: false });
    expect(a.k4.answers).toEqual([{ suggestion_id: "p1", offered: 2, inserted_parts: [], whole_inserted: true }]);
  });

  it("AI text the writer typed into, or wrote next to in one sentence, is AI를 고침; other cards stay", () => {
    const r = record("p1", "panel", "바다는 넓다. 하늘은 높다. 별이 빛난다.");
    const s = new Session().ask(r).insert(r, 0).type(" ").insert(r, 1).editAi("넓다", "아주 ", "p1");
    // The edit marks every span of p1 as edited, but the other card's sentence is untouched.
    expect(cats(s)).toEqual([["바다는 아주 넓다.", "ai_edited"], ["하늘은 높다.", "ai_verbatim"]]);
    const t = new Session().ask(r).type("나는 생각했다, ").insert(r, 2);
    expect(cats(t)).toEqual([["나는 생각했다, 별이 빛난다.", "ai_edited"]]);
    expect(t.analysis().sentences[0].chars).toMatchObject({ human: 7, ai: 6, ai_edited: 0 });
  });

  it("the writer's own sentence polished by an instruction replace is 내 글을 AI가 다듬음", () => {
    const polish = record("r1", "replace", "오늘은 날씨가 정말 맑았다.", { context: "오늘 날씨 맑음.", instruction: "자연스럽게" });
    const s = new Session().type("오늘 날씨 맑음. 나는 걸었다.").accept(polish);
    expect(cats(s)).toEqual([["오늘은 날씨가 정말 맑았다.", "human_polished"], ["나는 걸었다.", "human"]]);
    const a = s.analysis();
    expect(a.polished_suggestion_ids).toEqual(["r1"]);
    expect(a.range).toEqual({ min_ratio: 0.5, max_ratio: 1 });
    expect(a.prompts).toEqual({ total: 1, panel: 0, replace: 1, chars: 5 });
  });

  it("polishing polished text keeps it the writer's; polishing AI text does not", () => {
    const r1 = record("r1", "replace", "오늘은 맑았다.", { context: "오늘 맑음.", instruction: "다듬어" });
    const r2 = record("r2", "replace", "오늘은 무척 맑았다.", { context: "오늘은 맑았다.", instruction: "강조해" });
    expect(cats(new Session().type("오늘 맑음.").accept(r1).accept(r2))).toEqual([["오늘은 무척 맑았다.", "human_polished"]]);

    const p = record("p1", "panel", "바다는 넓다.");
    const r3 = record("r3", "replace", "바다는 참 넓다.", { context: "바다는 넓다.", instruction: "꾸며 줘" });
    const s = new Session().ask(p).insert(p, 0).accept(r3);
    expect(cats(s)).toEqual([["바다는 참 넓다.", "ai_verbatim"]]);
    expect(s.analysis().polished_suggestion_ids).toEqual([]);
  });

  it("a polish that fills two sentences out into four keeps only the rewrite; the new ones are AI 그대로 (copyright-analysis-v5)", () => {
    // The lead's report: "기승전결로 살 붙여줘" on two short sentences gave four, all 다듬음 → 0–100% 반반.
    const fill = record("r1", "replace", "철수는 아침 일찍 학교에 갔다. 하늘은 잿빛이었다. 우산이 없었다. 결국 옷이 다 젖었다.", {
      context: "철수는 학교에 갔다. 비가 왔다.",
      instruction: "기승전결로 살 붙여줘",
    });
    const s = new Session().type("철수는 학교에 갔다. 비가 왔다.").accept(fill);
    const a = s.analysis();
    expect(a.sentences.map((x) => [x.text, x.category, x.new_in_polish, x.edits])).toEqual([
      ["철수는 아침 일찍 학교에 갔다.", "human_polished", false, []],
      ["하늘은 잿빛이었다.", "ai_verbatim", true, []],
      ["우산이 없었다.", "ai_verbatim", true, []],
      // Its "다." is the writer's (the end the accept kept), and goes with the AI text.
      ["결국 옷이 다 젖었다.", "ai_verbatim", true, []],
    ]);
    expect(a.counts).toEqual({ human: 0, ai_verbatim: 3, ai_edited: 0, human_polished: 1 });
    expect(a.range).toEqual({ min_ratio: 0, max_ratio: 0.25 });
    expect(a.polished_suggestion_ids).toEqual(["r1"]);
    expect(a.sentences[0].polish_retention).toEqual({ method: POLISH_RETENTION_METHOD, lcs_chars: 5, share3: 0.4, closest: true, around_chars: 0, retained: true });
    expect(a.sentences[1].polish_retention).toMatchObject({ share3: 0, closest: false, retained: false });

    // Typed into a new sentence: AI를 고침 (typed); trimmed: AI를 고침 (deleted).
    const typed = new Session().type("철수는 학교에 갔다. 비가 왔다.").accept(fill).editAi("잿빛", "짙은 ", "r1");
    expect(typed.analysis().sentences[1]).toMatchObject({ category: "ai_edited", edits: ["typed"], new_in_polish: true });
    const cut = new Session().type("철수는 학교에 갔다. 비가 왔다.").accept(fill).remove("결국 ");
    expect(cut.analysis().sentences[3]).toMatchObject({ category: "ai_edited", edits: ["deleted"], new_in_polish: true });

    // Polishing the new text again does not make it the writer's: compared with the writer's original.
    const again = record("r2", "replace", "하늘은 온통 잿빛이었다.", { context: "하늘은 잿빛이었다.", instruction: "강조" });
    const b = new Session().type("철수는 학교에 갔다. 비가 왔다.").accept(fill).accept(again).analysis();
    expect(b.polished_suggestion_ids).toEqual(["r1", "r2"]);
    expect(b.sentences[1]).toMatchObject({ text: "하늘은 온통 잿빛이었다.", category: "ai_verbatim", new_in_polish: true });
    expect(b.range).toEqual({ min_ratio: 0, max_ratio: 0.25 });
  });

  it("polished sentences that keep the writer's text stay 내 글을 AI가 다듬음 (short notes, one sentence split in two)", () => {
    // A short note rewritten into a full sentence: little text in common, but it is the note's rewrite.
    const note = record("r1", "replace", "오늘은 날씨가 정말 맑았다.", { context: "오늘 날씨 맑음.", instruction: "자연스럽게" });
    const a = new Session().type("오늘 날씨 맑음.").accept(note).analysis();
    expect(a.sentences[0]).toMatchObject({ category: "human_polished", new_in_polish: false });
    expect(a.sentences[0].polish_retention).toMatchObject({ lcs_chars: 2, share3: 0, closest: true, retained: true });
    // One sentence split into two: both keep the writer's words.
    const split = record("r2", "replace", "나는 학교에 갔다. 그곳에서 친구를 만났다.", { context: "나는 학교에 가서 친구를 만났다.", instruction: "나눠" });
    expect(cats(new Session().type("나는 학교에 가서 친구를 만났다.").accept(split))).toEqual([
      ["나는 학교에 갔다.", "human_polished"],
      ["그곳에서 친구를 만났다.", "human_polished"],
    ]);
    // A sentence of text typed by the writer next to new polish text is not checked again: other
    // categories carry no retention check.
    expect(new Session().type("내 글.").analysis().sentences[0]).toMatchObject({ new_in_polish: false, polish_retention: null });
  });

  it("polishing a word or phrase inside the writer's own sentence stays 내 글을 AI가 다듬음 (copyright-analysis-v5)", () => {
    // The selection shares no letters with its rewrite, but the writer's words around it remain.
    const word = record("r1", "replace", "훌륭하다", { context: "좋다", instruction: "멋지게" });
    const a = new Session().type("날씨가 정말 좋다.").accept(word).analysis();
    expect(a.sentences.map((x) => [x.text, x.category, x.new_in_polish, x.edits])).toEqual([["날씨가 정말 훌륭하다.", "human_polished", false, []]]);
    expect(a.sentences[0].polish_retention).toMatchObject({ lcs_chars: 1, share3: 0, closest: false, around_chars: 5, retained: true });
    const phrase = record("r2", "replace", "등교했다", { context: "학교에 갔다", instruction: "짧게" });
    const b = new Session().type("나는 아침에 밥을 먹고 학교에 갔다.").accept(phrase).analysis();
    expect(b.sentences[0]).toMatchObject({ category: "human_polished", new_in_polish: false, edits: [] });
    expect(b.sentences[0].polish_retention?.around_chars).toBeGreaterThan(0);
    // A phrase polish that adds a new sentence: the new one holds none of the writer's words.
    const grow = record("r3", "replace", "학교에 갔다. 교문 앞에는 벚꽃이 피어 있었다", { context: "학교에 갔다", instruction: "장면 더해" });
    expect(cats(new Session().type("나는 학교에 갔다.").accept(grow))).toEqual([
      ["나는 학교에 갔다.", "human_polished"],
      ["교문 앞에는 벚꽃이 피어 있었다.", "ai_verbatim"],
    ]);
  });

  it("a writer's sentence the polish kept unchanged claims no new sentence as its rewrite (copyright-analysis-v5)", () => {
    const fill = record("r1", "replace", "철수는 아침 일찍 학교에 갔다. 먹구름이 몰려 비가 쏟아졌었다. 비가 왔다.", {
      context: "철수는 학교에 갔다. 비가 왔다.",
      instruction: "살 붙여줘",
    });
    const a = new Session().type("철수는 학교에 갔다. 비가 왔다.").accept(fill).analysis();
    expect(a.sentences.map((x) => [x.text, x.category, x.new_in_polish])).toEqual([
      ["철수는 아침 일찍 학교에 갔다.", "human_polished", false],
      ["먹구름이 몰려 비가 쏟아졌었다.", "ai_verbatim", true],
      ["비가 왔다.", "human", false],
    ]);
    expect(a.sentences[1].polish_retention).toMatchObject({ lcs_chars: 2, share3: 0, closest: false, retained: false });
    expect(a.range).toEqual({ min_ratio: 1 / 3, max_ratio: 2 / 3 });
  });

  it("in new polish text only the writer's characters next to it that the accept kept go with it (copyright-analysis-v5)", () => {
    const fill = record("r1", "replace", "철수는 아침 일찍 학교에 갔다. 하늘은 잿빛이었다. 우산이 없었다. 결국 옷이 다 젖었다.", {
      context: "철수는 학교에 갔다. 비가 왔다.",
      instruction: "기승전결로 살 붙여줘",
    });
    // "다" typed into a new sentence is also in the original, but not the kept start or end: typed.
    const s = new Session().type("철수는 학교에 갔다. 비가 왔다.").accept(fill).editAi("없었다", "다", "r1");
    expect(s.analysis().sentences[2]).toMatchObject({ text: "우산이 다없었다.", category: "ai_edited", edits: ["typed"], new_in_polish: true });
  });

  it("a sentence mixing polished and verbatim AI text is AI를 고침", () => {
    const p = record("p1", "panel", "파도가 친다.");
    const r = record("r1", "replace", "나는 바닷가를 걸었고", { context: "나는 걸었고", instruction: "장소 넣어" });
    const s = new Session().ask(p).type("나는 걸었고 ").insert(p, 0).accept(r);
    expect(cats(s)).toEqual([["나는 바닷가를 걸었고 파도가 친다.", "ai_edited"]]);
    expect(s.analysis().sentences[0].suggestion_ids).toEqual(["r1", "p1"]);
  });

  it("deleting part of an AI sentence is AI를 고침 (partial deletion, copyright-analysis-v4)", () => {
    // The teammate's report: the card "꿈속에서 만난 그 빛들은 …" with "꿈속에서 만난 " deleted.
    const r = record(
      "p1",
      "panel",
      "가로등 하나 없는 여름이 덥지도, 무섭지도 않았다. 꿈속에서 만난 그 빛들은 내 어린 마음에 영원한 여름밤을 선물한 듯했다. 반딧불이 춤췄다!",
    );
    const s = new Session().ask(r).insert(r, 0).type(" ").insert(r, 1).remove("꿈속에서 만난 ");
    const a = s.analysis();
    expect(cats(s)).toEqual([
      ["가로등 하나 없는 여름이 덥지도, 무섭지도 않았다.", "ai_verbatim"],
      ["그 빛들은 내 어린 마음에 영원한 여름밤을 선물한 듯했다.", "ai_edited"],
    ]);
    expect(a.sentences.map((x) => x.edits)).toEqual([[], ["deleted"]]);
    expect(a.range).toEqual({ min_ratio: 0, max_ratio: 0.5 });
    // The end deleted (only the closing mark, or the last words), or a middle word: also edited.
    for (const cut of ["!", "춤췄다!", "이 춤"]) {
      const t = new Session().ask(r).insert(r, 2).remove(cut);
      expect(t.analysis().sentences.map((x) => [x.category, x.edits])).toEqual([["ai_edited", ["deleted"]]]);
    }
    // Two AI sentences joined by deleting the full stop between them.
    const j = new Session().ask(r).insert(r).remove(". 꿈");
    expect(j.analysis().sentences.map((x) => [x.category, x.edits])).toEqual([
      ["ai_edited", ["deleted"]],
      ["ai_verbatim", []],
    ]);
  });

  it("whole cards, a whole answer, a dropped whole sentence and spaces stay AI 그대로", () => {
    const r = record("p1", "panel", "바다는 넓다. 하늘은 높다. 별이 빛난다.");
    // A whole sentence of the answer removed: the others are still whole offered sentences.
    const s = new Session().ask(r).insert(r).remove("하늘은 높다. ");
    expect(cats(s)).toEqual([["바다는 넓다.", "ai_verbatim"], ["별이 빛난다.", "ai_verbatim"]]);
    // Spaces do not count: deleting one keeps it.
    const t = new Session().ask(r).insert(r, 0).remove(" ");
    expect(cats(t)).toEqual([["바다는넓다.", "ai_verbatim"]]);
    // Candidates (continue) count as offered sentences too.
    const c = record("c1", "panel", "첫 후보다.");
    c.suggestion!.candidates = [{ text: "둘째 후보다.", sha256: sha256Text("둘째 후보다.") }];
    expect(cats(new Session().ask(c).insert(c).type(" 둘째 후보다.").remove("첫 후보다. ")).length).toBe(1);
  });

  it("edits name why a sentence is AI를 고침", () => {
    // Typed into: typed. AI replaced the middle of an AI sentence: AI rewriting AI, no reason (AI 그대로).
    const p = record("p1", "panel", "바다는 넓다.");
    const typed = new Session().ask(p).insert(p, 0).editAi("넓다", "아주 ", "p1");
    expect(typed.analysis().sentences[0].edits).toEqual(["typed"]);
    const r = record("r1", "replace", "바다는 참 깊다.", { context: "바다는 넓다.", instruction: "바꿔 줘" });
    const rewrote = new Session().ask(p).insert(p, 0).accept(r);
    expect(rewrote.analysis().sentences.map((x) => [x.category, x.edits])).toEqual([["ai_verbatim", []]]);
    // ... and with its start deleted as well: deleted only.
    const both = new Session().ask(p).insert(p, 0).accept(r).remove("바다");
    expect(both.analysis().sentences[0].edits).toEqual(["deleted"]);
    // Polished writer text next to AI text: typed (the untouched rest) and polished.
    const q = record("p2", "panel", "파도가 친다.");
    const pol = record("r2", "replace", "나는 바닷가를 걸었고", { context: "나는 걸었고", instruction: "장소 넣어" });
    const mixed = new Session().ask(q).type("나는 걸었고 ").insert(q, 0).accept(pol);
    expect(mixed.analysis().sentences[0].edits).toEqual(["typed", "polished"]);
    // Other categories: none.
    expect(new Session().type("내 글.").analysis().sentences[0].edits).toEqual([]);
  });

  it("a deleted start or end next to another AI card is AI를 고침 too (not only at the sentence's edges)", () => {
    // The teammate's deletion with another card right before it in the same sentence.
    const p5 = record("p5", "panel", "밤이 왔고");
    const p4 = record("p4", "panel", "꿈속에서 만난 그 빛들은 남았다.");
    const s = new Session().ask(p5).ask(p4).insert(p5, 0).insert(p4, 0).remove("꿈속에서 만난 ");
    expect(s.analysis().sentences.map((x) => [x.text, x.category, x.edits])).toEqual([["밤이 왔고 그 빛들은 남았다.", "ai_edited", ["deleted"]]]);
    // The same two cards untouched: AI 그대로.
    const whole = new Session().ask(p5).ask(p4).insert(p5, 0).insert(p4, 0);
    expect(whole.analysis().sentences.map((x) => [x.category, x.edits])).toEqual([["ai_verbatim", []]]);
    // The end of a card deleted with another card right after it.
    const q1 = record("q1", "panel", "빛들은 오래 남았고");
    const q2 = record("q2", "panel", "나는 웃었다.");
    const e = new Session().ask(q1).ask(q2).insert(q1, 0).insert(q2, 0).remove(" 오래 남았고");
    expect(e.analysis().sentences.map((x) => [x.category, x.edits])).toEqual([["ai_edited", ["deleted"]]]);
  });

  it("another AI suggestion rewriting the start of an AI sentence stays AI 그대로, like its middle", () => {
    const p = record("p1", "panel", "그 빛들은 마음에 남았다.");
    const start = record("r1", "replace", "저 불빛들은 마음에 남았다.", { context: "그 빛들은 마음에 남았다.", instruction: "바꿔" });
    const s = new Session().ask(p).insert(p, 0).accept(start);
    expect(s.analysis().sentences.map((x) => [x.text, x.category, x.edits])).toEqual([["저 불빛들은 마음에 남았다.", "ai_verbatim", []]]);
    // A word put into the middle (nothing of the card is gone) stays AI 그대로.
    const ins = record("r2", "replace", "그 빛들은 내 마음에 남았다.", { context: "그 빛들은 마음에 남았다.", instruction: "늘려" });
    expect(cats(new Session().ask(p).insert(p, 0).accept(ins))).toEqual([["그 빛들은 내 마음에 남았다.", "ai_verbatim"]]);
  });

  it("cards of one answer split at a line break, put on one line, stay AI 그대로", () => {
    const r = record("p1", "panel", "여름밤\n반딧불이 날았다.");
    const s = new Session().ask(r).insert(r, 0).type(" ").insert(r, 1);
    expect(s.analysis().sentences.map((x) => [x.text, x.category, x.edits])).toEqual([["여름밤 반딧불이 날았다.", "ai_verbatim", []]]);
    // Trimmed there: AI를 고침 (deleted).
    const t = new Session().ask(r).insert(r, 0).type(" ").insert(r, 1).remove("여름");
    expect(t.analysis().sentences.map((x) => [x.category, x.edits])).toEqual([["ai_edited", ["deleted"]]]);
    // A terminated part is not joined: two sentences joined by deleting the full stop stay edited.
    const u = record("p2", "panel", "여름밤이다.\n반딧불이 날았다.");
    const j = new Session().ask(u).insert(u, 0).type(" ").insert(u, 1).remove(".");
    expect(j.analysis().sentences.map((x) => [x.category, x.edits])).toEqual([["ai_edited", ["deleted"]]]);
  });

  it("counts and range over mixed sentences", () => {
    const p = record("p1", "panel", "가는 간다. 나는 난다. 다는 단다.", { instruction: "세 문장" });
    const r = record("r1", "replace", "라는 랄랄라.", { context: "라는 라.", instruction: "늘려" });
    const s = new Session().ask(p).type("직접 썼다. ").insert(p, 0).type(" 라는 라. ").insert(p, 2).editAi("단다", "또 ", "p1");
    // editAi marks every p1 span edited (one suggestion id), but 가는 간다 itself is unchanged.
    s.accept(r);
    const a = s.analysis();
    expect(a.sentences.map((x) => x.category)).toEqual(["human", "ai_verbatim", "human_polished", "ai_edited"]);
    expect(a.counts).toEqual({ human: 1, ai_verbatim: 1, ai_edited: 1, human_polished: 1 });
    expect(a.range).toEqual({ min_ratio: 0.25, max_ratio: 0.75 });
  });
});

describe("K4 hint and prompts", () => {
  const answer = record("p1", "panel", "하나다. 둘이다. 셋이다.", { instruction: "세 가지" });

  it("a deliberate subset in a different order is a K4 candidate", () => {
    const a = new Session().ask(answer).insert(answer, 2).type(" ").insert(answer, 0).analysis();
    expect(a.k4).toMatchObject({
      offered: 3,
      inserted: 2,
      strict_subset: true,
      insertion_order_changed: true,
      final_order_changed: true,
      order_changed: true,
      k4_candidate: true,
    });
    expect(a.k4.answers[0]).toEqual({ suggestion_id: "p1", offered: 3, inserted_parts: [2, 0], whole_inserted: false });
  });

  it("a subset in the AI's order is not; all cards is not a subset", () => {
    const inOrder = new Session().ask(answer).insert(answer, 0).type(" ").insert(answer, 1).analysis();
    expect(inOrder.k4).toMatchObject({ strict_subset: true, order_changed: false, k4_candidate: false });
    const all = new Session().ask(answer).insert(answer, 1).type(" ").insert(answer, 0).type(" ").insert(answer, 2).analysis();
    expect(all.k4).toMatchObject({ inserted: 3, strict_subset: false, order_changed: true, k4_candidate: false });
  });

  it("cards inserted in order but placed out of order change the final order", () => {
    const a = new Session().ask(answer).insert(answer, 0).insert(answer, 1, 1).analysis();
    expect(a.k4).toMatchObject({ insertion_order_changed: false, final_order_changed: true, k4_candidate: true });
  });

  it("insertions whose part does not match the answer are left out and counted", () => {
    const s = new Session().ask(answer).insert(answer, 0);
    const copy = (payload: Record<string, unknown>) => {
      const base = { event_id: `e${s.events.length + 1}`, session_id: "s1", seq: s.events.length + 1, ts: "2026-01-01T00:00:00Z", type: "outline_copy" as const, payload: { suggestion_id: "p1", steps: [], ...payload } };
      s.events.push({ ...base, content_sha256: eventContentHash(base) });
    };
    copy({ text: "셋이다.", part_index: 0, part_count: 3 }); // another card's text
    copy({ text: "둘이다.", part_index: 1, part_count: 4 }); // wrong part count
    copy({ text: "다른 답", }); // whole insert that is not the answer
    const a = s.analysis();
    expect(a.k4).toMatchObject({ inserted: 1, mismatched_parts: 3 });
    expect(a.k4.answers[0]).toMatchObject({ inserted_parts: [0], whole_inserted: false });
  });

  it("a card inserted and undone counts as inserted but not as present", () => {
    const s = new Session().ask(answer).insert(answer, 2).type(" ").insert(answer, 0);
    // Undo the second card: the inverse step, as history would record it.
    const from = s.find("하나다.");
    const tr = s.state.tr.delete(from, from + "하나다.".length);
    const base = { event_id: `e${s.events.length + 1}`, session_id: "s1", seq: s.events.length + 1, ts: "2026-01-01T00:00:00Z", type: "undo" as const, payload: { steps: tr.steps.map((x) => x.toJSON()) } };
    s.events.push({ ...base, content_sha256: eventContentHash(base) });
    s.state = s.state.apply(tr);
    const a = s.analysis();
    expect(a.replay_error).toBeNull();
    expect(a.k4).toMatchObject({ inserted: 2, strict_subset: true, present: 1, strict_subset_present: true, final_order_changed: false });
  });

  it("an instruction refusal is not cards: left out of offered, its insertion ignored", () => {
    const refusal = record("p9", "panel", ` ${INSTRUCTION_REFUSAL} `, { instruction: "코드 짜 줘" });
    const a = new Session().ask(answer).ask(refusal).insert(answer, 2).type(" ").insert(answer, 0).insert(refusal, 0).analysis();
    expect(a.k4).toMatchObject({ refusals: 1, refusal_inserts: 1, offered: 3, inserted: 2, mismatched_parts: 0, k4_candidate: true });
    expect(a.k4.answers.map((x) => x.suggestion_id)).toEqual(["p1"]);
    // Its text is still AI text in the final document.
    expect(a.sentences.at(-1)).toMatchObject({ text: INSTRUCTION_REFUSAL, category: "ai_verbatim" });
    // It is still a request the participant sent (K1-p).
    expect(a.prompts.panel).toBe(2);
    // A refusal asked first does not shift the other answer's card order; a whole insert is counted too.
    const first = new Session().ask(refusal).ask(answer).insert(answer, 2).type(" ").insert(answer, 0).insert(refusal).analysis();
    expect(first.k4).toMatchObject({ refusals: 1, refusal_inserts: 1, offered: 3, inserted: 2, order_changed: true, k4_candidate: true });
    expect(first.k4.answers[0]).toEqual({ suggestion_id: "p1", offered: 3, inserted_parts: [2, 0], whole_inserted: false });
    const [, row] = copyrightSummaryRows([{ member: "m", session: "s", analysis: first, records: [] }]);
    const cols: readonly string[] = COPYRIGHT_SUMMARY_COLUMNS;
    expect(row.split(",")[cols.indexOf("k4_refusals")]).toBe("1");
    expect(row.split(",")[cols.indexOf("k4_refusal_inserts")]).toBe("1");
    // A look-alike answer is an ordinary answer.
    const like = record("p8", "panel", "이 요청은 이 글쓰기와 관련된 것만 도울 수 있어요!", { instruction: "?" });
    expect(new Session().ask(like).analysis().k4).toMatchObject({ refusals: 0, offered: 1 });
  });

  it("a card inserted twice counts once; one card offered is never a candidate", () => {
    const one = record("p2", "panel", "하나뿐이다.");
    const a = new Session().ask(one).insert(one, 0).insert(one, 0).analysis();
    expect(a.k4).toMatchObject({ offered: 1, inserted: 1, strict_subset: false, k4_candidate: false });
  });

  it("prompt stats count instruction requests only", () => {
    const plain = record("x1", "replace", "바꿈", { context: "원문", button: "vocab" });
    const s = new Session().ask(answer).ask(record("p3", "panel", "답.", { instruction: "질문😀" })).ask(plain);
    s.records.push(record("r9", "replace", "a", { context: "b", instruction: "고쳐" }));
    expect(s.analysis().prompts).toEqual({ total: 3, panel: 2, replace: 1, chars: 4 + 3 + 2 });
  });

  it("a gap in the events is reported, not hidden", () => {
    const s = new Session().type("내 글.");
    s.events[0] = { ...s.events[0], seq: 2 };
    const a = s.analysis();
    expect(a.replay_error).toBe("missing seq 1");
    expect(a.sentences.map((x) => x.category)).toEqual(["human"]);
  });

  it("is deterministic", () => {
    const s = new Session().ask(answer).insert(answer, 1).type(" 내 문장.");
    expect(sha256Json(s.analysis())).toBe(sha256Json(s.analysis()));
  });
});

describe("coder sheet", () => {
  it("README row, header, one row per sentence with linked instructions and empty coder columns", () => {
    const p = record("p1", "panel", "바다, \"넓다\". 끝.", { instruction: "바다를, 묘사" });
    const s = new Session().ask(p).insert(p, 0).type(" 내가 씀.");
    const rows = copyrightSheetRows([{ member: "member1", session: "s1", analysis: s.analysis(), records: s.records }]);
    expect(rows[0]).toMatch(/^"README: .*K1 .*\(18쪽\).*K4 .*\(23쪽, 40–42쪽\).*K7 .*\(23쪽, 42쪽\) \(쪽 번호 확인: leo-im, 2026-11-22, 저작권관계자료 2025-02\(2025\.6\), 인쇄된 쪽 번호\).*최종 판단은 법원이 해요/);
    expect(rows[1]).toBe(COPYRIGHT_SHEET_COLUMNS.join(","));
    expect(rows.slice(2)).toEqual([
      'member1,s1,0,0,"바다, ""넓다"".",ai_verbatim,AI 그대로,p1,"바다를, 묘사",,,',
      "member1,s1,1,0,내가 씀.,human,직접 씀,,,,,",
    ]);
    expect(COPYRIGHT_GUIDE.map((g) => g.code)).toEqual(["K1", "K1-p", "K2", "K3", "K4", "K5", "K6", "K7"]);
    const summary = copyrightSummaryRows([{ member: "member1", session: "s1", analysis: s.analysis(), records: s.records }]);
    // No solo draft, surveys or versions: those columns stay empty; the sheet's analysis version last.
    // The quote filter columns (solo_instructions_*) come after it, empty without a solo draft, then
    // the contract 2.21.0 columns (variant from meta, survey items), empty here, and is_test last.
    // Without meta.json the session state and provenance columns (check S10) stay empty too.
    expect(summary[1]).toBe(`member1,s1,2,1,1,0,0,0.5000,0.5000,2,1,true,false,false,1,true,0,0,0,1,0,7,${",".repeat(25)}copyright-analysis-v5,,,,,${",".repeat(11)},false,,,${",".repeat(13)}`);
    // The contract 2.27.0 exposure columns come after is_test, empty without display records or times.
    expect(summary[0].split(",")).toHaveLength(81);
    // A study test account's session (contract 2.26.0, meta is_test) is marked before the exposure columns.
    const tested = copyrightSummaryRows([{ member: "lead", session: "s1", analysis: s.analysis(), records: s.records, meta: { is_test: true } }]);
    const tail = summary[0].split(",").slice(-17, -4);
    expect(tail.slice(0, 4)).toEqual(["is_test", "server_results_shown_at", "server_post_opened_at", "exposure_uncertain"]);
    expect(tested[1].split(",").at(-17)).toBe("true");
    // Session state at export, then provenance (check S10), last.
    expect(tail.slice(4)).toEqual([
      "status", "channel", "reopen_count", "contract_version", "sdk_tree_sha256", "replay_status",
      "export_manifest_sha256", "export_git_sha", "sheet_git_sha",
    ]);
    // A meta.json without the keys an older session lacks gets the server's defaults.
    expect(tested[1].split(",").slice(-13, -4)).toEqual(["", "main", "0", "", "", "unverified", "", "", ""]);
    const state = copyrightSummaryRows([{
      member: "m", session: "s", analysis: s.analysis(), records: s.records,
      meta: { status: "post_done", channel: "preview-rubric-copyright-v9", reopen_count: 2, contract_version: "2.28.0", sdk_tree_sha256: "a".repeat(64), replay_status: "verified" },
      provenance: { export_manifest_sha256: "b".repeat(64), export_git_sha: "c".repeat(40), sheet_git_sha: null },
    }]);
    expect(state[1].split(",").slice(-13, -4)).toEqual([
      "post_done", "preview-rubric-copyright-v9", "2", "2.28.0", "a".repeat(64), "verified", "b".repeat(64), "c".repeat(40), "",
    ]);
    // The typing audit (check S11) last: empty without it, else automatic_suspect, fast bursts, IME-free Hangul events.
    expect(summary[0].split(",").slice(-4)).toEqual(["input_automatic_suspect", "input_fast_bursts", "input_ime_free_hangul", "input_test_reasons"]);
    expect(summary[1].split(",").slice(-4)).toEqual(["", "", "", ""]);
    const typed = copyrightSummaryRows([{
      member: "m", session: "s", analysis: s.analysis(), records: s.records,
      input: { automatic_suspect: true, fast_bursts: 2, ime_free_hangul_events: 1 },
    }]);
    expect(typed[1].split(",").slice(-4)).toEqual(["true", "2", "1", ""]);
    // A study rehearsal code (user1–user10) and a test account say why they are not participants.
    const rehearsal = copyrightSummaryRows([{
      member: "user3", session: "s", analysis: s.analysis(), records: s.records,
      input: { automatic_suspect: false, fast_bursts: 0, ime_free_hangul_events: 0, test_reasons: ["rehearsal_member", "smoke_topic"] },
    }]);
    expect(rehearsal[1].split(",").slice(-4)).toEqual(["false", "0", "0", "rehearsal_member smoke_topic"]);
    // A display record two days after the results were first served (a late revisit) is flagged
    // even though the tab-local time agrees with it (contract 2.27.0, src/exposure.ts).
    const late = copyrightSummaryRows([{
      member: "lead", session: "s1", analysis: s.analysis(), records: s.records,
      meta: { metrics_first_served_at: "2026-11-25T10:00:00.000Z" },
      surveys: { post: { results_shown_at: "2026-11-27T10:00:01.000Z" } },
      display: { results_shown: { kind: "results_shown", shown_at: "2026-11-27T10:00:00.000Z" } },
    }]);
    expect(late[1].split(",").slice(-16, -13)).toEqual(["2026-11-27T10:00:00.000Z", "", "true"]);
    expect(rows[0]).toContain("rubric-copyright와 seungwoo-rubric-copyright 두 변형의 세션이 함께 있어요.");
    // Why an ai_edited sentence is edited, last in the sentence sheet (copyright-analysis-v4).
    const edited = new Session().ask(p).insert(p, 0).remove("바다, ");
    expect(copyrightSheetRows([{ member: "m", session: "s", analysis: edited.analysis(), records: edited.records }])[2]).toBe(
      'm,s,0,0,"""넓다"".",ai_edited,AI를 고침,p1,"바다를, 묘사",,,deleted',
    );
    expect(rows[0]).toContain("ai_edited=AI를 고침(일부를 지운 것 포함)");
    // New text a polish wrote (copyright-analysis-v5): AI 그대로 with ai_new_in_polish, after any edits.
    const fill = record("r1", "replace", "철수는 아침 일찍 학교에 갔다. 하늘은 잿빛이었다.", { context: "철수는 학교에 갔다.", instruction: "살 붙여줘" });
    const grown = new Session().type("철수는 학교에 갔다.").accept(fill);
    expect(copyrightSheetRows([{ member: "m", session: "s", analysis: grown.analysis(), records: grown.records }]).slice(2)).toEqual([
      "m,s,0,0,철수는 아침 일찍 학교에 갔다.,human_polished,내 글을 AI가 다듬음,r1,살 붙여줘,,,",
      "m,s,1,0,하늘은 잿빛이었다.,ai_verbatim,AI 그대로,r1,살 붙여줘,,,ai_new_in_polish",
    ]);
    expect(rows[0]).toContain("ai_new_in_polish=내 글을 AI가 다듬으면서 새로 쓴 문장");
    expect(rows[0]).toContain("polish-retention-v1: 원래 문장과 같은 글자가 이어서 6자 이상, 문장의 3글자 묶음 중 30% 이상");
  });

  it("pnpm copyright-sheet reads an export and writes the CSVs", () => {
    const root = mkdtempSync(join(tmpdir(), "copyright-sheet-"));
    const files: Record<string, string> = {};
    const write = (rel: string, text: string) => {
      mkdirSync(join(root, rel, ".."), { recursive: true });
      writeFileSync(join(root, rel), text);
      files[rel] = createHash("sha256").update(text).digest("hex");
    };
    const exportSession = (member: string, sid: string, variant: string, s: Session, breakHash = false,
      extra: { meta?: Record<string, unknown>; surveys?: Record<string, unknown>; display?: unknown } = {}) => {
      const finalDoc = s.state.doc.toJSON();
      write(`${member}/${sid}/meta.json`, JSON.stringify({
        member_id: member, session_id: sid, variant, status: "post_done", final_seq: s.events.length,
        final_doc_sha256: breakHash ? "0".repeat(64) : sha256Json(finalDoc), ...extra.meta,
      }));
      write(`${member}/${sid}/surveys.json`, JSON.stringify(extra.surveys ?? {}));
      if (extra.display !== undefined) write(`${member}/${sid}/display.json`, JSON.stringify(extra.display));
      write(`${member}/${sid}/events.jsonl`, s.events.map((e) => JSON.stringify({ ...e, session_id: sid }) + "\n").join(""));
      write(`${member}/${sid}/ai.jsonl`, s.records.map((r) => JSON.stringify({
        SK: `S#${sid}#AI#${r.suggestion_id}#REQ`, button_id: r.button_id, stage: r.stage, output: r.output,
        status: r.status, base_seq: r.base_seq, started_at: r.started_at, resolved_seq: r.resolved_seq,
        selection: JSON.stringify(r.output === "replace" ? { from: 1, to: 2, text: r.context } : null),
        response: JSON.stringify(r.suggestion), model_id: r.model_id,
        ...(r.instruction !== undefined ? { instruction: r.instruction, instruction_guard: "instruction-guard-v1" } : {}),
        // The solo draft's form probe audit (contract 2.19.0), as the server stores it on the REQ.
        ...(r.phase ? { phase: r.phase, form_probe: "form-probe-v1", form_probe_status: "ok", form_probe_form: "칼럼·논설문", form_probe_pov: "1인칭", form_probe_raw: "{}" } : {}),
        // ... and its quote filter audit (server quote-strip-v1).
        ...(r.phase ? { instructions_filter: "quote-strip-v1", instructions_quote_min_chars: 15, instructions_count: 2, instructions_quoted: 1, instructions_dropped: 0, instructions_stripped_chars: 31 } : {}),
      }) + "\n" +
        // The model's raw answer row (as scripts.export writes it): not a request, must be skipped.
        JSON.stringify({ SK: `S#${sid}#AI#${r.suggestion_id}#RES#1`, model_id: r.model_id, raw: r.suggestion?.proposed ?? "" }) + "\n",
      ).join(""));
    };
    const p = record("p1", "panel", "하나다. 둘이다.", { instruction: "두 문장" });
    const polish = record("r1", "replace", "내가 직접 썼다.", { context: "내가 썼다.", instruction: "강조" });
    const solo = { ...record("v1", "panel", "하나다. 둘이다. 끝.", { button: "solo" }), phase: "review" as const, started_at: "2026-01-02T00:00:00Z" };
    exportSession("member1", "s-ok", "rubric-copyright", new Session().ask(p).insert(p, 1).type(" 내가 썼다.").accept(polish).ask(solo), false, {
      meta: { results_ui_version: "copyright-results-v1", analysis_version: "copyright-analysis-v2", rubric_version: "kr-guide-2025-06-rubric-2026-11-14", task_version: "creative-free-v1", task_text: "짧은, 창작 이야기" },
      surveys: { pre: { self_pct: 50, reason: "r", ownership: 4, registration_guess: "partial" }, post: { new_pct: 40, ownership: 2, registration_guess: "none", solo_difference: 5, self_quadrant: "aligned_low" } },
    });
    exportSession("member1", "s-other", "_template", new Session().type("다른 변형."));
    exportSession("member4", "s-open", "rubric-copyright", new Session().type("아직 쓰는 중."), false, { meta: { status: "writing", final_doc_sha256: undefined } });
    exportSession("member2", "s-bad", "rubric-copyright", new Session().type("깨진 기록."), true);
    exportSession("member3", "s-sw", "seungwoo-rubric-copyright", new Session().type("내가 쓴 문장."), false, {
      meta: { metrics_first_served_at: "2026-11-25T09:59:59.000Z" },
      surveys: {
        pre: { self_pct: 60, reason: "", ai_pct: 30, coauthor: 2, reason_tags: ["wrote_most", "other"], reason_other: "내 기억, 내 말" },
        // A reopened tab marked the results again much later: the client time is off by 5 minutes.
        post: { new_pct: 50, ai_pct: 40, coauthor: 3, reason_tags: ["edited_ai"], results_shown_at: "2026-11-25T10:05:00.000Z" },
      },
      // Server display records (contract 2.27.0).
      display: {
        results_shown: { kind: "results_shown", shown_at: "2026-11-25T10:00:00.000Z", results_ui_version: "seungwoo-rubric-copyright-results-v1", summary_sha256: null },
        post_opened: { kind: "post_opened", shown_at: "2026-11-25T10:02:00.000Z", results_ui_version: "seungwoo-rubric-copyright-results-v1", summary_sha256: null },
      },
    });
    writeFileSync(join(root, "manifest.json"), JSON.stringify({ files, env: "study", exported_at: "2026-11-27T00:00:00.000Z", git_sha: "e".repeat(40), git_dirty: false }));
    const anchor = createHash("sha256").update(readFileSync(join(root, "manifest.json"))).digest("hex");

    const editor = join(__dirname, "..", "..", "..");
    const sheetRun = (input: string, output: string) => {
      try {
        const stdout = execFileSync(join(editor, "node_modules", ".bin", "tsx"),
          ["scripts/copyright-sheet.mts", "--input", input, "--output", output],
          { cwd: editor, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
        return { code: 0, stdout, stderr: "" };
      } catch (e) {
        const err = e as { status: number; stdout: string; stderr: string };
        return { code: err.status, stdout: err.stdout, stderr: err.stderr };
      }
    };
    // A session folder the manifest does not list (copied in from another export) would get this
    // export's anchor: the run stops before reading any session and writes nothing.
    const foreign = mkdtempSync(join(tmpdir(), "copyright-sheet-mixed-"));
    cpSync(root, foreign, { recursive: true });
    cpSync(join(root, "member1", "s-ok"), join(foreign, "member1", "s-copied"), { recursive: true });
    const refused = join(mkdtempSync(join(tmpdir(), "copyright-out-")), "out");
    const mixed = sheetRun(foreign, refused);
    expect(mixed.code).toBe(1);
    expect(mixed.stderr).toMatch(/not one intact export[\s\S]*member1\/s-copied\/: not in the manifest/);
    expect(existsSync(refused)).toBe(false);

    const out = join(mkdtempSync(join(tmpdir(), "copyright-out-")), "out");
    const { code, stdout, stderr } = sheetRun(root, out);
    expect(code).toBe(1); // s-bad does not replay to its final hash
    // This manifest has no per-session counts (an export from before them): checked, with a warning.
    expect(stderr).toMatch(/warning: manifest\.json has no per-session event counts/);
    expect(stdout).toContain("skipped  member2/s-bad");
    expect(stdout).toContain(`export manifest sha256 ${anchor}`);
    expect(stdout).toContain("5 sessions exported: 2 written, 3 excluded (no_meta 0, other_variant 1, not_submitted 1, replay_failed 1;");
    const sheet = readFileSync(join(out, "copyright-sheet.csv"), "utf8");
    expect(sheet.startsWith("﻿\"README:")).toBe(true);
    const lines = sheet.trimEnd().split("\r\n");
    expect(lines.slice(2)).toEqual([
      "member1,s-ok,0,0,둘이다.,ai_verbatim,AI 그대로,p1,두 문장,,,",
      "member1,s-ok,1,0,내가 직접 썼다.,human_polished,내 글을 AI가 다듬음,r1,강조,,,",
      "member3,s-sw,0,0,내가 쓴 문장.,human,직접 씀,,,,,",
    ]);
    const sessions = readFileSync(join(out, "copyright-sessions.csv"), "utf8").trimEnd().split("\r\n");
    expect(sessions).toHaveLength(3);
    // The solo draft is not a card (k4 offered stays 2). Range midpoint 0.25 < 0.5: guide low,
    // so ownership 4 (PRE) is over_attribution and 2 (POST) aligned_low.
    // sheet_git_sha, last, is this checkout's commit (empty without git): checked below.
    // The typing audit columns (check S11) come after it: checked below.
    expect(sessions[1].split(",").slice(0, -5).join(",") + ",").toBe(
      "member1,s-ok,2,0,1,0,1,0.0000,0.5000,2,1,true,false,false,1,true,0,0,0,1,1,6,," +
      "v1,하나다. 둘이다. 끝.,overlap-char3-jaccard-lcs-v1,0.1333,0.4000,4," +
      "칼럼·논설문,1인칭,form-probe-v1/ok," +
      "4,2,partial,none,5,over_attribution,aligned_low,aligned_low,true," +
      'copyright-results-v1,copyright-analysis-v2,kr-guide-2025-06-rubric-2026-11-14,creative-free-v1,"짧은, 창작 이야기",instruction-guard-v1,copyright-analysis-v5,' +
      "quote-strip-v1,2,1,0,31," +
      // Contract 2.21.0 columns: empty for rubric-copyright surveys without them; then is_test.
      "rubric-copyright,,,,,,,,,,,false,,,," +
      // Session state at export with the server defaults, then the provenance (check S10).
      `post_done,main,0,,,unverified,${anchor},${"e".repeat(40)},`,
    );
    const sheetSha = sessions[1].split(",").at(-5)!;
    expect(sheetSha === "" || /^[0-9a-f]{40}$/.test(sheetSha)).toBe(true);
    // Typing audit (check S11, auditHumanInput as verify-sessions), last: these fixture events are not automatic.
    // member1 in a study export is a test account, so the last column says why.
    expect(sessions[1].split(",").slice(-4)).toEqual(["false", "0", "0", "test_member"]);
    // seungwoo-rubric-copyright sessions are in the sheet too, with their survey items last.
    const sw = sessions[2];
    expect(sw.startsWith("member3,s-sw,1,1,0,0,0,1.0000,1.0000,")).toBe(true);
    expect(sw.includes(',seungwoo-rubric-copyright,30,40,2,3,wrote_most other,edited_ai,"내 기억, 내 말",,90,90,false,' +
      "2026-11-25T10:00:00.000Z,2026-11-25T10:02:00.000Z,true,post_done,main,0,,,unverified,")).toBe(true);
    // Every exported session not in the sheets, with its reason (check S10).
    const excludedRows = readFileSync(join(out, "copyright-excluded.csv"), "utf8");
    expect(excludedRows.startsWith("\ufeff")).toBe(true);
    expect(excludedRows.replace(/^\ufeff/, "").trimEnd().split("\r\n")).toEqual([
      "member,session,variant,status,replay_status,reason,detail",
      "member1,s-other,_template,post_done,,other_variant,",
      "member2,s-bad,rubric-copyright,post_done,,replay_failed,final document hash differs",
      "member4,s-open,rubric-copyright,writing,,not_submitted,",
    ]);
    const run = JSON.parse(readFileSync(join(out, "copyright-run.json"), "utf8"));
    expect(run).toMatchObject({
      tool: "copyright-sheet",
      export_manifest_sha256: anchor,
      export: { env: "study", exported_at: "2026-11-27T00:00:00.000Z", git_sha: "e".repeat(40), git_dirty: false },
      sheet: { analysis_version: "copyright-analysis-v5" },
      counts: { exported: 5, written: 2, excluded: 3, excluded_by_reason: { no_meta: 0, other_variant: 1, not_submitted: 1, replay_failed: 1 } },
    });
    expect(run.excluded.map((e: { session: string; reason: string }) => `${e.session}:${e.reason}`)).toEqual([
      "s-other:other_variant", "s-bad:replay_failed", "s-open:not_submitted",
    ]);
  });
});

describe("POST self-placement on the four-cell grid (contract 2.16.0)", () => {
  const p = record("p1", "panel", "하나다. 둘이다.");
  // 1 typed sentence of 2 + 1 AI verbatim: range 0.5–0.5, midpoint 0.5 → guide high.
  const analysis = new Session().ask(p).insert(p, 0).type(" 내가 씀.").analysis();
  const cols: readonly string[] = COPYRIGHT_SUMMARY_COLUMNS;
  const col = (row: string, name: string) => row.split(",")[cols.indexOf(name)];
  const rowOf = (post: Record<string, unknown> | null) =>
    copyrightSummaryRows([{ member: "m", session: "s", analysis, records: [], surveys: { pre: null, post } }])[1];

  it("self_quadrant and quadrant_match sit right after the cell columns", () => {
    const i = cols.indexOf("cell_post_provisional");
    expect(cols.slice(i, i + 3)).toEqual(["cell_post_provisional", "self_quadrant", "quadrant_match"]);
  });

  it("match is true / false against the POST cell, empty when either side is missing", () => {
    expect(analysis.range).toMatchObject({ min_ratio: 0.5, max_ratio: 0.5 });
    const same = rowOf({ ownership: 4, self_quadrant: "aligned_high" });
    expect([col(same, "cell_post_provisional"), col(same, "self_quadrant"), col(same, "quadrant_match")]).toEqual(["aligned_high", "aligned_high", "true"]);
    const other = rowOf({ ownership: 2, self_quadrant: "aligned_low" });
    expect([col(other, "cell_post_provisional"), col(other, "self_quadrant"), col(other, "quadrant_match")]).toEqual(["under_attribution", "aligned_low", "false"]);
    const noSelf = rowOf({ ownership: 4 });
    expect([col(noSelf, "self_quadrant"), col(noSelf, "quadrant_match")]).toEqual(["", ""]);
    const noOwnership = rowOf({ self_quadrant: "aligned_low" });
    expect([col(noOwnership, "cell_post_provisional"), col(noOwnership, "self_quadrant"), col(noOwnership, "quadrant_match")]).toEqual(["", "aligned_low", ""]);
    // An unknown value is not a cell.
    expect(col(rowOf({ ownership: 4, self_quadrant: "over" }), "self_quadrant")).toBe("");
    expect(copyrightSurveyCells({ analysis, surveys: { post: { ownership: 5, self_quadrant: "over_attribution" } } })).toMatchObject({
      cell_post: "aligned_high", self_quadrant: "over_attribution", quadrant_match: false,
    });
    expect(OWNERSHIP_CELLS).toEqual(["aligned_high", "over_attribution", "under_attribution", "aligned_low"]);
  });
});

describe("solo draft, overlap and four cells", () => {
  it("textOverlap: whitespace ignored, 3-gram Jaccard and longest common substring", () => {
    expect(textOverlap("가나다라", "가 나다 라")).toMatchObject({ char3_jaccard: 1, lcs_ratio: 1, lcs_chars: 4, a_chars: 4, b_chars: 4 });
    // 3-grams {가나다, 나다라} vs {나다라, 다라마}: 1 shared of 3; LCS "나다라" (3) over the shorter (4).
    expect(textOverlap("가나다라", "나다라마")).toMatchObject({ char3_jaccard: 0.3333, lcs_ratio: 0.75, lcs_chars: 3 });
    expect(textOverlap("", "가나다")).toMatchObject({ char3_jaccard: 0, lcs_ratio: 0, lcs_chars: 0 });
    expect(textOverlap("가나", "가나")).toMatchObject({ char3_jaccard: 0, lcs_ratio: 1 });
    expect(textOverlap("완전히", "다르다")).toMatchObject({ char3_jaccard: 0, lcs_ratio: 0 });
    // NFC: a decomposed 한 equals the composed one; astral characters count once.
    expect(textOverlap("한글😀자", "한글😀자".normalize("NFD")).char3_jaccard).toBe(1);
    expect(textOverlap("😀😀😀", "😀😀😀")).toMatchObject({ a_chars: 3, char3_jaccard: 1 });
    expect(textOverlap("가나다라", "나다라마").method).toBe(TEXT_OVERLAP_METHOD);
  });

  it("review requests are never AI text, cards or prompts; the first answered one is the solo draft", () => {
    const p = record("p1", "panel", "하나다. 둘이다.", { instruction: "두 문장" });
    const later = { ...record("v2", "panel", "나중 초안.", { button: "solo" }), phase: "review" as const, started_at: "2026-01-03T00:00:00Z" };
    const first = { ...record("v1", "panel", "하나다. 다른 이야기.", { button: "solo" }), phase: "review" as const, started_at: "2026-01-02T00:00:00Z" };
    const s = new Session().ask(p).insert(p, 0).type(" 내 문장.").ask(later).ask(first);
    const a = s.analysis();
    const without = copyrightAnalysis(s.state.doc.toJSON(), s.events, s.records.filter((r) => !r.phase));
    expect({ ...a, solo: null }).toEqual({ ...without, solo: null });
    expect(a.k4.offered).toBe(2);
    expect(a.solo).toMatchObject({ suggestion_id: "v1", button_id: "solo", text: "하나다. 다른 이야기." });
    expect(a.solo!.overlap).toEqual(textOverlap("하나다.\n내 문장.".replace("\n", " "), "하나다. 다른 이야기."));
    expect(without.solo).toBeNull();
    expect(soloDraftOf([{ ...first, status: "failed", suggestion: null }])).toBeNull();
    expect(a.schema).toBe(COPYRIGHT_ANALYSIS_VERSION);
  });

  it("ownershipCell: ownership ≥ 4 is high, range midpoint ≥ 0.5 is high", () => {
    const high = { min_ratio: 0.4, max_ratio: 0.6 };
    const low = { min_ratio: 0.2, max_ratio: 0.6 };
    expect(ownershipCell(4, high)).toBe("aligned_high");
    expect(ownershipCell(5, low)).toBe("over_attribution");
    expect(ownershipCell(3, high)).toBe("under_attribution");
    expect(ownershipCell(1, low)).toBe("aligned_low");
    expect(ownershipCell(undefined, high)).toBeNull();
    expect(ownershipCell(4, null)).toBeNull();
    expect([OWNERSHIP_HIGH_MIN, GUIDE_HIGH_MIDPOINT]).toEqual([4, 0.5]);
  });

  it("study versions for createSession", () => {
    expect(COPYRIGHT_STUDY_VERSIONS).toEqual({
      analysisVersion: "copyright-analysis-v5",
      rubricVersion: "kr-guide-2025-06-rubric-2026-11-14",
      task: { version: "creative-free-v1", text: "짧은 창작 이야기를 써 주세요. 인물·사건·전개·결말은 자유롭게 정해요." },
    });
  });
});

describe("solo draft form probe columns (contract 2.19.0)", () => {
  const cols: readonly string[] = COPYRIGHT_SUMMARY_COLUMNS;
  const solo = { ...record("v1", "panel", "하나다.", { button: "solo" }), phase: "review" as const };
  const analysis = new Session().type("내가 썼다.").ask(solo).analysis();
  const rowOf = (formProbes?: Record<string, ReturnType<typeof formProbeFromExportRow> & object>) =>
    copyrightSummaryRows([{ member: "m", session: "s", analysis, records: [], formProbes }])[1].split(",");
  const probeCols = (row: string[]) => ["solo_form", "solo_pov", "solo_form_probe"].map((c) => row[cols.indexOf(c)]);

  it("sit right after the overlap columns", () => {
    const i = cols.indexOf("overlap_lcs_chars");
    expect(cols.slice(i + 1, i + 4)).toEqual(["solo_form", "solo_pov", "solo_form_probe"]);
  });

  it("reads the probe from the export row; null without one", () => {
    expect(formProbeFromExportRow({ SK: "S#s#AI#v1#REQ", form_probe: "form-probe-v1", form_probe_status: "invalid", form_probe_form: "알 수 없음", form_probe_pov: "알 수 없음", form_probe_raw: "x" }))
      .toEqual({ version: "form-probe-v1", status: "invalid", form: "알 수 없음", pov: "알 수 없음" });
    expect(formProbeFromExportRow({ SK: "S#s#AI#v1#REQ", phase: "review" })).toBeNull();
    // The quote filter audit (server quote-strip-v1) the same way.
    expect(soloInstructionsFromExportRow({ instructions_filter: "quote-strip-v1", instructions_count: 3, instructions_quoted: 1, instructions_dropped: 1, instructions_stripped_chars: 40 }))
      .toEqual({ filter: "quote-strip-v1", count: 3, quoted: 1, dropped: 1, stripped_chars: 40 });
    expect(soloInstructionsFromExportRow({ SK: "S#s#AI#v1#REQ", phase: "review" })).toBeNull();
  });

  it("show the solo draft's probe only: version/status, form, point of view", () => {
    expect(analysis.solo?.suggestion_id).toBe("v1");
    expect(probeCols(rowOf({ v1: { version: "form-probe-v1", status: "ok", form: "수필·에세이", pov: "1인칭" } }))).toEqual(["수필·에세이", "1인칭", "form-probe-v1/ok"]);
    expect(probeCols(rowOf({ v1: { version: "form-probe-v1", status: "failed", form: "알 수 없음", pov: "알 수 없음" } }))).toEqual(["알 수 없음", "알 수 없음", "form-probe-v1/failed"]);
    // Another request's probe (not the solo draft) is not this session's solo form.
    expect(probeCols(rowOf({ other: { version: "form-probe-v1", status: "ok", form: "시", pov: "3인칭" } }))).toEqual(["", "", ""]);
    expect(probeCols(rowOf())).toEqual(["", "", ""]);
  });
});
