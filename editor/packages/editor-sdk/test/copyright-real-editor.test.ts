// @vitest-environment jsdom
/**
 * Copyright categories with the real editor plugins (prov plugin + recorder), not the synthetic
 * Session of copyright-analysis.test.ts. Sessions from SDKs before the narrower prov rule have
 * every span of a suggestion marked `edited` once anything was typed or deleted next to it; the
 * analysis must not turn such untouched cards into AI를 고침. The plugin now marks only AI text
 * whose characters changed (prov-edits.test.ts), so these flags stay off.
 */
import { Editor } from "@tiptap/core";
import { TextSelection } from "@tiptap/pm/state";
import { afterEach, describe, expect, it } from "vitest";
import { commonEnds } from "../src/common-ends";
import { copyrightAnalysis } from "../src/copyright-analysis";
import { outlineInsert } from "../src/editor";
import { sha256Text } from "../src/hash";
import { COWRITE_META } from "../src/prov";
import { EventRecorder, recorderExtension } from "../src/recorder";
import { INITIAL_DOC, baseExtensions } from "../src/schema";
import type { AiRecord, CowriteEvent } from "../src/types";

const editors: Editor[] = [];
afterEach(() => editors.splice(0).forEach((e) => e.destroy()));

function panel(id: string, proposed: string): AiRecord {
  const suggestion = {
    suggestion_id: id,
    button_id: "ask",
    stage: "idea" as const,
    output: "panel" as const,
    original: "",
    proposed,
    proposed_sha256: sha256Text(proposed),
    base_seq: 0,
  };
  return { ...suggestion, model_id: "mock", status: "panel", started_at: "2026-01-01T00:00:00Z", resolved_seq: null, context: "", suggestion, instruction: "질문" };
}

/** An accepted "이 부분 다듬기" (replace) of `original`. */
function refine(id: string, original: string, proposed: string): AiRecord {
  const suggestion = {
    suggestion_id: id,
    button_id: "refine",
    stage: "revision" as const,
    output: "replace" as const,
    original,
    proposed,
    proposed_sha256: sha256Text(proposed),
    base_seq: 0,
  };
  return { ...suggestion, model_id: "mock", status: "accepted", started_at: "2026-01-01T00:00:00Z", resolved_seq: null, context: original, suggestion, instruction: "다듬어 줘" };
}

function setup() {
  const events: CowriteEvent[] = [];
  const recorder = new EventRecorder("16fd2706-8baf-433b-82eb-8c7fada847da", (e) => events.push(e));
  recorder.setEnabled(true);
  const editor = new Editor({ element: document.createElement("div"), extensions: [...baseExtensions(), recorderExtension(recorder)], content: INITIAL_DOC });
  editors.push(editor);
  const end = () => editor.state.doc.content.size - 1;
  const at = (pos: number) => editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, pos)));
  const api = {
    insert(r: AiRecord, part: number) {
      at(end());
      editor.view.dispatch(outlineInsert(editor.state, r.suggestion!, part)!.tr);
      recorder.close();
      return api;
    },
    type(text: string) {
      at(end());
      for (const ch of text) editor.view.dispatch(editor.state.tr.insertText(ch));
      recorder.close();
      return api;
    },
    /** Accept a replace suggestion like acceptSuggestion: only the changed middle becomes AI text. */
    accept(r: AiRecord) {
      const sg = r.suggestion!;
      const from = 1 + editor.state.doc.firstChild!.textContent.indexOf(sg.original);
      const { pre, suf } = commonEnds(sg.original, sg.proposed);
      const mark = editor.schema.marks.prov.create({ origin: "ai", suggestion_id: sg.suggestion_id, stage: sg.stage, edited: false, after_ai: false });
      const tr = editor.state.tr.replaceWith(from + pre, from + sg.original.length - suf, editor.schema.text(sg.proposed.slice(pre, sg.proposed.length - suf), [mark]));
      tr.setMeta(COWRITE_META, { type: "ai_accept", payload: { suggestion_id: sg.suggestion_id, base_seq: 0, proposed_sha256: sg.proposed_sha256, applied_sha256: sg.proposed_sha256 } });
      editor.view.dispatch(tr);
      recorder.close();
      return api;
    },
    /** Delete `text` (first match in the first paragraph). */
    remove(text: string) {
      const from = 1 + editor.state.doc.firstChild!.textContent.indexOf(text);
      editor.view.dispatch(editor.state.tr.delete(from, from + text.length));
      recorder.close();
      return api;
    },
    cats(records: AiRecord[]) {
      recorder.close();
      const a = copyrightAnalysis(editor.getJSON(), events, records);
      expect(a.replay_error).toBeNull();
      return a.sentences.map((s) => [s.text, s.category]);
    },
    text: () => editor.state.doc.textContent,
    edited: () => {
      let any = false;
      editor.state.doc.descendants((n) => {
        if (n.isText && n.marks.some((m) => m.type.name === "prov" && m.attrs.edited)) any = true;
      });
      return any;
    },
  };
  return api;
}

describe("copyright categories with the real prov plugin", () => {
  const r = panel("p1", "바다는 넓다. 하늘은 높다. 별이 빛난다.");

  it("typing the writer's own sentence after a card keeps the card AI 그대로", () => {
    const e = setup().insert(r, 0).type(" 내 문장.");
    expect(e.edited()).toBe(false); // typing at the card's edge changes no AI character
    expect(e.cats([r])).toEqual([["바다는 넓다.", "ai_verbatim"], ["내 문장.", "human"]]);
  });

  it("editing one card of an answer leaves the other cards AI 그대로", () => {
    const e = setup().insert(r, 0).type(" ").insert(r, 1).remove("넓");
    expect(e.cats([r])).toEqual([["바다는 다.", "ai_edited"], ["하늘은 높다.", "ai_verbatim"]]);
  });

  it("backspacing the writer's text next to a card keeps the card AI 그대로", () => {
    const e = setup().insert(r, 0).type("x 내 글이다.").remove("x");
    expect(e.edited()).toBe(false); // the deleted "x" was the writer's own character
    expect(e.cats([r])).toEqual([["바다는 넓다.", "ai_verbatim"], ["내 글이다.", "human"]]);
  });

  it("deleting the start or the end mark of a card makes it AI를 고침 (copyright-analysis-v4)", () => {
    const e = setup().insert(r, 0).type(" ").insert(r, 1).remove("바다는 ");
    expect(e.cats([r])).toEqual([["넓다.", "ai_edited"], ["하늘은 높다.", "ai_verbatim"]]);
    const f = setup().insert(r, 2).remove(".");
    expect(f.cats([r])).toEqual([["별이 빛난다", "ai_edited"]]);
  });

  it("a refine that fills two sentences out into four keeps only the rewrite as 다듬음 (copyright-analysis-v5)", () => {
    const fill = refine("r1", "철수는 학교에 갔다. 비가 왔다.", "철수는 아침 일찍 학교에 갔다. 하늘은 잿빛이었다. 우산이 없었다. 결국 옷이 다 젖었다.");
    const e = setup().type("철수는 학교에 갔다. 비가 왔다.").accept(fill);
    expect(e.cats([fill])).toEqual([
      ["철수는 아침 일찍 학교에 갔다.", "human_polished"],
      ["하늘은 잿빛이었다.", "ai_verbatim"],
      ["우산이 없었다.", "ai_verbatim"],
      ["결국 옷이 다 젖었다.", "ai_verbatim"],
    ]);
    // Trimming a new sentence afterwards: AI를 고침.
    const f = setup().type("철수는 학교에 갔다. 비가 왔다.").accept(fill);
    f.remove("결국 ");
    expect(f.cats([fill]).at(-1)).toEqual(["옷이 다 젖었다.", "ai_edited"]);
  });

  it("polishing a word inside the writer's sentence stays 다듬음; a kept writer's sentence claims no new one (copyright-analysis-v5)", () => {
    const word = refine("r1", "좋다", "훌륭하다");
    expect(setup().type("날씨가 정말 좋다.").accept(word).cats([word])).toEqual([["날씨가 정말 훌륭하다.", "human_polished"]]);
    const fill = refine("r2", "철수는 학교에 갔다. 비가 왔다.", "철수는 아침 일찍 학교에 갔다. 먹구름이 몰려 비가 쏟아졌었다. 비가 왔다.");
    expect(setup().type("철수는 학교에 갔다. 비가 왔다.").accept(fill).cats([fill])).toEqual([
      ["철수는 아침 일찍 학교에 갔다.", "human_polished"],
      ["먹구름이 몰려 비가 쏟아졌었다.", "ai_verbatim"],
      ["비가 왔다.", "human"],
    ]);
  });

  it("two cards in a row get a space between them and both stay AI 그대로", () => {
    const e = setup().insert(r, 0).insert(r, 1);
    expect(e.text()).toBe("바다는 넓다. 하늘은 높다.");
    expect(e.edited()).toBe(false);
    expect(e.cats([r])).toEqual([["바다는 넓다.", "ai_verbatim"], ["하늘은 높다.", "ai_verbatim"]]);
  });
});
