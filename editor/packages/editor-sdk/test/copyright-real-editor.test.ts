// @vitest-environment jsdom
/**
 * Copyright categories with the real editor plugins (prov plugin + recorder), not the synthetic
 * Session of copyright-analysis.test.ts: the plugin marks every span of a suggestion `edited`
 * once anything is typed or deleted next to it, which must not turn untouched cards into AI를 고침.
 */
import { Editor } from "@tiptap/core";
import { TextSelection } from "@tiptap/pm/state";
import { afterEach, describe, expect, it } from "vitest";
import { copyrightAnalysis } from "../src/copyright-analysis";
import { outlineInsert } from "../src/editor";
import { sha256Text } from "../src/hash";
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
    expect(e.edited()).toBe(true); // the plugin flagged the card, the analysis must not follow it
    expect(e.cats([r])).toEqual([["바다는 넓다.", "ai_verbatim"], ["내 문장.", "human"]]);
  });

  it("editing one card of an answer leaves the other cards AI 그대로", () => {
    const e = setup().insert(r, 0).type(" ").insert(r, 1).remove("넓");
    expect(e.cats([r])).toEqual([["바다는 다.", "ai_edited"], ["하늘은 높다.", "ai_verbatim"]]);
  });

  it("backspacing the writer's text next to a card keeps the card AI 그대로", () => {
    const e = setup().insert(r, 0).type("x 내 글이다.").remove("x");
    expect(e.edited()).toBe(true);
    expect(e.cats([r])).toEqual([["바다는 넓다.", "ai_verbatim"], ["내 글이다.", "human"]]);
  });

  it("deleting the start or the end mark of a card makes it AI를 고침 (copyright-analysis-v4)", () => {
    const e = setup().insert(r, 0).type(" ").insert(r, 1).remove("바다는 ");
    expect(e.cats([r])).toEqual([["넓다.", "ai_edited"], ["하늘은 높다.", "ai_verbatim"]]);
    const f = setup().insert(r, 2).remove(".");
    expect(f.cats([r])).toEqual([["별이 빛난다", "ai_edited"]]);
  });

  it("two cards in a row get a space between them and both stay AI 그대로", () => {
    const e = setup().insert(r, 0).insert(r, 1);
    expect(e.text()).toBe("바다는 넓다. 하늘은 높다.");
    expect(e.edited()).toBe(false);
    expect(e.cats([r])).toEqual([["바다는 넓다.", "ai_verbatim"], ["하늘은 높다.", "ai_verbatim"]]);
  });
});
