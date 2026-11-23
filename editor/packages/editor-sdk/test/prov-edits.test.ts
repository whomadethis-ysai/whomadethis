// @vitest-environment jsdom
/**
 * The prov plugin's `edited` / `after_ai` rule with the real editor (prov plugin + recorder):
 * - AI text is `edited` only when its characters changed: AI characters deleted or typed over
 *   (also by a paste over them), or characters (not only a paragraph break) inserted, with
 *   nothing selected, strictly between characters of the same suggestion;
 * - only the contiguous run of that suggestion at that place, in that paragraph, is flagged;
 * - typing at an edge of AI text is human + after_ai (SPEC 7.5 case 11 now: not edited);
 * - a replace that re-writes characters it already had (a Korean IME composition re-read by the
 *   browser) changes only its middle, and the unchanged parts keep their old marks; when
 *   repeated characters make the middle's place ambiguous, the writer's cursor decides.
 * Every flow also checks that replaying the recorded events gives the same document.
 */
import { Editor, getSchema } from "@tiptap/core";
import { closeHistory } from "@tiptap/pm/history";
import type { Slice } from "@tiptap/pm/model";
import { TextSelection, type Transaction } from "@tiptap/pm/state";
import { afterEach, describe, expect, it } from "vitest";
import { outlineInsert } from "../src/editor";
import { sha256Json, sha256Text } from "../src/hash";
import { computeMetrics } from "../src/metrics";
import { COWRITE_META } from "../src/prov";
import { EventRecorder, recorderExtension } from "../src/recorder";
import { replay } from "../src/replay";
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

const R = panel("p1", "바다는 넓다. 하늘은 높다. 별이 빛난다.");
const Q = panel("p2", "구름이 흐른다.");

function setup() {
  const events: CowriteEvent[] = [];
  const recorder = new EventRecorder("16fd2706-8baf-433b-82eb-8c7fada847da", (e) => events.push(e));
  recorder.setEnabled(true);
  const editor = new Editor({ element: document.createElement("div"), extensions: [...baseExtensions(), recorderExtension(recorder)], content: INITIAL_DOC });
  editors.push(editor);
  let clip: Slice | null = null;
  const d = (tr: Transaction) => editor.view.dispatch(tr);
  const find = (text: string, nth = 0) => {
    const hits: number[] = [];
    editor.state.doc.descendants((n, pos) => {
      if (!n.isTextblock) return;
      let idx = n.textContent.indexOf(text);
      while (idx >= 0) {
        hits.push(pos + 1 + idx);
        idx = n.textContent.indexOf(text, idx + 1);
      }
      return false;
    });
    if (hits[nth] === undefined) throw new Error(`not found: ${text}`);
    return hits[nth];
  };
  const api = {
    editor,
    events,
    /** A pause between edits: the next edit is its own event and its own undo step. */
    pause() {
      recorder.close();
      d(closeHistory(editor.state.tr));
      return api;
    },
    cursor(pos: number) {
      d(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, pos)));
      return api;
    },
    find,
    range(from: number, to: number) {
      d(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, from, to)));
      return api;
    },
    /** Cursor after (or before) the first occurrence of `text`. */
    at(text: string, after = true) {
      const p = find(text);
      return api.cursor(after ? p + text.length : p);
    },
    end() {
      return api.cursor(editor.state.doc.content.size - 1);
    },
    select(text: string, nth = 0) {
      const a = find(text, nth);
      d(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, a, a + text.length)));
      return api;
    },
    /** "커서 위치에 넣기" of one sentence card (or the whole answer). */
    card(rec: AiRecord = R, part?: number) {
      d(closeHistory(outlineInsert(editor.state, rec.suggestion!, part)!.tr));
      recorder.close();
      return api;
    },
    /** Typing through ProseMirror's text input path (stored marks, inclusive prov). */
    type(text: string) {
      for (const ch of text) {
        const { from, to } = editor.state.selection;
        if (!editor.view.someProp("handleTextInput", (f) => f(editor.view, from, to, ch))) d(editor.state.tr.insertText(ch));
      }
      return api;
    },
    enter() {
      editor.commands.keyboardShortcut("Enter");
      return api;
    },
    /** Backspace: deletes the selection, or the character before the cursor (joins paragraphs at a start). */
    backspace(n = 1) {
      for (let i = 0; i < n; i++) {
        const { from, to, empty } = editor.state.selection;
        if (!empty) d(editor.state.tr.deleteSelection());
        else if (editor.state.selection.$from.parentOffset === 0) editor.commands.joinBackward();
        else d(editor.state.tr.delete(from - 1, to));
      }
      return api;
    },
    /** Delete: deletes the selection, or the character after the cursor. */
    deleteForward(n = 1) {
      for (let i = 0; i < n; i++) {
        const { from, to, empty } = editor.state.selection;
        d(empty ? editor.state.tr.delete(from, from + 1) : editor.state.tr.delete(from, to));
      }
      return api;
    },
    copy() {
      clip = editor.state.selection.content();
      return api;
    },
    cut() {
      clip = editor.state.selection.content();
      d(editor.state.tr.deleteSelection().setMeta("uiEvent", "cut"));
      recorder.close();
      return api;
    },
    /** What the SDK's handlePaste dispatches for text copied in this editor. */
    paste() {
      d(editor.state.tr.replaceSelection(clip!).setMeta(COWRITE_META, { type: "paste_internal", payload: {} }));
      recorder.close();
      return api;
    },
    /**
     * A Korean IME composition at the cursor as Chrome reports it: the first jamo comes in as a
     * plain insert (inheriting the marks before it), then every update re-reads the whole
     * composing DOM text node, which is still the text node the cursor was in (with the marks
     * it had when the composition began), and replaces it with the node's new text.
     */
    ime(updates: string[]) {
      const st = editor.state;
      const cursor = st.selection.from;
      const $c = st.doc.resolve(cursor);
      // At the start of a paragraph the composition joins the text node after the cursor.
      const atStart = $c.textOffset === 0 && !$c.nodeBefore?.isText;
      const node = $c.textOffset > 0 ? $c.parent.child($c.index()) : atStart ? $c.nodeAfter : $c.nodeBefore;
      if (!node?.isText) throw new Error("no text node at the cursor");
      const nodeStart = cursor - ($c.textOffset > 0 ? $c.textOffset : atStart ? 0 : node.nodeSize);
      const offset = cursor - nodeStart;
      const staleMarks = node.marks;
      const text = node.text!;
      d(editor.state.tr.insertText(updates[0]));
      let composed = updates[0];
      for (const next of updates.slice(1)) {
        const domText = text.slice(0, offset) + next + text.slice(offset);
        const tr = editor.state.tr.replaceWith(nodeStart, nodeStart + text.length + composed.length, editor.schema.text(domText, staleMarks));
        d(tr.setSelection(TextSelection.create(tr.doc, nodeStart + offset + next.length)));
        composed = next;
      }
      return api;
    },
    undo() {
      editor.commands.undo();
      recorder.close();
      return api;
    },
    redo() {
      editor.commands.redo();
      recorder.close();
      return api;
    },
    /** Spans per paragraph: origin, /E for edited, /after for after_ai, then the text. */
    spans(): string[] {
      const out: string[] = [];
      editor.state.doc.forEach((block) => {
        const parts: string[] = [];
        block.forEach((n) => {
          const m = n.marks.find((x) => x.type.name === "prov")!;
          parts.push(`${m.attrs.origin}${m.attrs.edited ? "/E" : ""}${m.attrs.after_ai ? "/after" : ""}:${n.text}`);
        });
        out.push(parts.join(" | "));
      });
      return out;
    },
    metrics() {
      recorder.close();
      return computeMetrics(editor.getJSON(), events);
    },
    /** Replaying the recorded events gives exactly this document, marks included. */
    replays() {
      recorder.close();
      const r = replay(events, getSchema(baseExtensions()));
      expect(r.failedSeq).toBeNull();
      expect(sha256Json(r.doc.toJSON())).toBe(sha256Json(editor.getJSON()));
      return api;
    },
  };
  return api;
}

const CARD0 = "ai:바다는 넓다.";

describe("edits at the edge of AI text do not mark it edited", () => {
  it("copy a card, Enter, paste: both copies stay AI, unedited", () => {
    const e = setup().card(R, 0).pause().select("바다는 넓다.").copy().end().enter().pause().paste().pause();
    expect(e.spans()).toEqual([CARD0, CARD0]);
    expect(e.metrics().post_ai_edit.ai_chars_edited).toBe(0);
    e.replays();
  });

  it("copy a card, space, paste: the space is human + after_ai, both copies unedited", () => {
    const e = setup().card(R, 0).pause().select("바다는 넓다.").copy().end().type(" ").pause().paste().pause();
    expect(e.spans()).toEqual([`${CARD0} | human/after:  | ${CARD0}`]);
    e.replays();
  });

  it("Enter then Backspace at the end of a card leaves it as it was", () => {
    const e = setup().card(R, 0).pause().end().enter().pause().backspace().pause();
    expect(e.spans()).toEqual([CARD0]);
    e.replays();
  });

  it("a typo next to a card, then deleting it: the card stays unedited", () => {
    const e = setup().card(R, 0).pause().end().type("x").pause();
    expect(e.spans()).toEqual([`${CARD0} | human/after:x`]);
    e.backspace().pause();
    expect(e.spans()).toEqual([CARD0]);
    expect(e.metrics().post_ai_edit.ai_chars_edited).toBe(0);
    e.replays();
  });

  it("typing a sentence after a card: the space is after_ai, the rest plain human", () => {
    const e = setup().card(R, 0).pause().end().type(" 그리고").pause();
    expect(e.spans()).toEqual([`${CARD0} | human/after:  | human:그리고`]);
    e.replays();
  });

  it("typing right before a card (case 11, start edge)", () => {
    const e = setup().card(R, 0).pause().cursor(1).type("나").pause();
    expect(e.spans()).toEqual([`human/after:나 | ${CARD0}`]);
    e.replays();
  });

  it("the space between two cards: typing in it or deleting it marks neither card", () => {
    const e = setup().card(R, 0).card(R, 1).pause();
    expect(e.spans()).toEqual(["ai:바다는 넓다. | human:  | ai:하늘은 높다."]);
    e.at("넓다. ").type("그").pause();
    expect(e.spans()).toEqual(["ai:바다는 넓다. | human:  | human/after:그 | ai:하늘은 높다."]);
    e.backspace().pause().backspace().pause(); // 그, then the space
    expect(e.spans()).toEqual(["ai:바다는 넓다.하늘은 높다."]);
    e.replays();
  });

  it("typing over the writer's own text between two cards of one answer marks neither card", () => {
    const e = setup().card(R, 0).card(R, 1).pause();
    const p = e.find(" 하늘");
    e.range(p, p + 1).type("x").pause();
    expect(e.spans()).toEqual(["ai:바다는 넓다. | human/after:x | ai:하늘은 높다."]);
    e.select("x").copy().range(p, p + 1).paste().pause();
    expect(e.spans()).toEqual(["ai:바다는 넓다. | human/after:x | ai:하늘은 높다."]);
    expect(e.metrics().post_ai_edit.ai_chars_edited).toBe(0);
    e.replays();
  });

  it("Enter at the end of a card, between its sentences, and at the start of its paragraph", () => {
    const end = setup().card(R).pause().end().enter().pause().type("내 글").pause();
    expect(end.spans()).toEqual(["ai:바다는 넓다. 하늘은 높다. 별이 빛난다.", "human:내 글"]);
    end.replays();
    const mid = setup().card(R).pause().at("넓다. ").enter().pause();
    expect(mid.spans()).toEqual(["ai:바다는 넓다. ", "ai:하늘은 높다. 별이 빛난다."]);
    mid.replays();
    const start = setup().card(R).pause().cursor(1).enter().pause();
    expect(start.spans()).toEqual(["", "ai:바다는 넓다. 하늘은 높다. 별이 빛난다."]);
    expect(start.metrics().post_ai_edit.ai_chars_edited).toBe(0);
    start.replays();
  });

  it("Enter inside a word of a card is a paragraph break, not an edit", () => {
    const e = setup().card(R, 0).pause().at("바다는 ").enter().pause();
    expect(e.spans()).toEqual(["ai:바다는 ", "ai:넓다."]);
    e.replays();
  });

  it("cutting the writer's text next to a card does not mark it", () => {
    const e = setup().card(R, 0).pause().end().type(" 내 글").pause().select(" 내 글").cut().pause();
    expect(e.spans()).toEqual([CARD0]);
    e.replays();
  });

  it("typing over an AI character with the same character is no change", () => {
    const e = setup().card(R, 0).pause().select("넓").type("넓").pause();
    expect(e.spans()).toEqual([CARD0]);
    e.replays();
  });
});

describe("changing AI characters marks only that run edited", () => {
  it("typing inside AI text (case 3)", () => {
    const e = setup().card(R, 0).pause().at("바다는").type("x").pause();
    expect(e.spans()).toEqual(["ai/E:바다는 | human/after:x | ai/E: 넓다."]);
    e.replays();
  });

  it("deleting part of AI text (case 4), also the last character", () => {
    const e = setup().card(R, 0).pause().select("넓").deleteForward().pause();
    expect(e.spans()).toEqual(["ai/E:바다는 다."]);
    e.replays();
    const last = setup().card(R, 0).pause().end().backspace().pause();
    expect(last.spans()).toEqual(["ai/E:바다는 넓다"]);
    expect(last.metrics().post_ai_edit.ai_chars_edited).toBe(5);
    last.replays();
  });

  it("typing over an AI character with a different one, and cutting AI text", () => {
    const over = setup().card(R, 0).pause().select("넓").type("좁").pause();
    expect(over.spans()).toEqual(["ai/E:바다는  | human/after:좁 | ai/E:다."]);
    over.replays();
    const cut = setup().card(R, 0).pause().select("넓다").cut().pause();
    expect(cut.spans()).toEqual(["ai/E:바다는 ."]);
    cut.replays();
  });

  it("undo and redo restore the marks (case 10)", () => {
    const e = setup().card(R, 0).pause().at("바다는").type("x").pause().undo();
    expect(e.spans()).toEqual([CARD0]);
    e.redo();
    expect(e.spans()).toEqual(["ai/E:바다는 | human/after:x | ai/E: 넓다."]);
    e.replays();
  });

  it("editing one of two cards of the same answer leaves the other card unedited", () => {
    const e = setup().card(R, 0).card(R, 1).pause().select("넓").deleteForward().pause();
    expect(e.spans()).toEqual(["ai/E:바다는 다. | human:  | ai:하늘은 높다."]);
    e.replays();
  });

  it("the same suggestion in another paragraph is not marked", () => {
    const e = setup().card(R).pause().at("넓다. ").enter().pause().select("넓").deleteForward().pause();
    expect(e.spans()).toEqual(["ai/E:바다는 다. ", "ai:하늘은 높다. 별이 빛난다."]);
    e.replays();
  });

  it("only the suggestion that changed: a different card next to it stays unedited", () => {
    const e = setup().card(R, 0).card(Q).pause().end().backspace().pause();
    expect(e.spans()).toEqual(["ai:바다는 넓다. | ai/E:구름이 흐른다"]);
    e.replays();
  });

  it("pasting over selected AI text: the pasted text keeps its marks, the rest of that run is edited", () => {
    const e = setup().card(R, 0).pause().select("넓다").copy().select("바다는").paste().pause();
    expect(e.spans()).toEqual(["ai:넓다 | ai/E: 넓다."]);
    e.replays();
  });

  it("pasting at the end of a card does not mark it (case 9: the pasted text keeps its marks)", () => {
    const e = setup().card(R, 0).pause().select("바다는").copy().end().paste().pause();
    expect(e.spans()).toEqual(["ai:바다는 넓다.바다는"]);
    e.replays();
  });
});

describe("Korean IME composition next to and inside AI text", () => {
  it("right after a card: the card stays AI, only the new syllables are human", () => {
    const e = setup().type("내 글이다.").pause().card(R, 0).pause().end().ime(["ㄱ", "그"]).pause();
    expect(e.spans()).toEqual(["human:내 글이다.  | ai:바다는 넓다. | human/after:그"]);
    e.ime(["ㄹ", "리"]).pause();
    expect(e.spans()).toEqual(["human:내 글이다.  | ai:바다는 넓다. | human/after:그 | human:리"]);
    expect(e.metrics().post_ai_edit.ai_chars_edited).toBe(0);
    e.replays();
  });

  it("inside a card: the card stays AI (edited), only the new syllable is human + after_ai", () => {
    const e = setup().card(R, 0).pause().at("바다").ime(["ㄱ", "그"]).pause();
    expect(e.spans()).toEqual(["ai/E:바다 | human/after:그 | ai/E:는 넓다."]);
    e.replays();
  });

  it("inside a card, composing the same syllable as the next one", () => {
    const e = setup().card(R, 0).pause().at("바다는 ").ime(["ㄴ", "너", "넓"]).pause();
    expect(e.editor.state.doc.textContent).toBe("바다는 넓넓다.");
    expect(e.spans()).toEqual(["ai/E:바다는  | human/after:넓 | ai/E:넓다."]);
    e.replays();
  });

  it("a re-read that gives the same text with other marks keeps the old marks", () => {
    const e = setup().card(R, 0).pause();
    const human = e.editor.schema.marks.prov.create({ origin: "human", suggestion_id: null, stage: null, edited: false, after_ai: false });
    const size = e.editor.state.doc.content.size;
    e.editor.view.dispatch(e.editor.state.tr.replaceWith(1, size - 1, e.editor.schema.text("바다는 넓다.", [human])));
    e.pause();
    expect(e.spans()).toEqual([CARD0]);
    e.replays();
  });

  it("after Enter at the end of a card: a plain human line", () => {
    const e = setup().card(R, 0).pause().end().enter().pause().type("그").pause();
    expect(e.spans()).toEqual([CARD0, "human:그"]);
    e.replays();
  });

  it("right after a card, then Backspace: the card is unchanged", () => {
    const e = setup().card(R, 0).pause().end().ime(["ㄱ", "그"]).pause().backspace().pause();
    expect(e.spans()).toEqual([CARD0]);
    e.replays();
  });

  it("a composing syllable that goes away next to the same AI syllable: the AI one stays", () => {
    // The re-read "바바다는 넓다." -> "바다는 넓다." fits deleting either 바; the cursor says which.
    const start = setup().card(R, 0).pause().cursor(1).ime(["ㅂ", "바", ""]).pause();
    expect(start.spans()).toEqual([CARD0]);
    expect(start.metrics().post_ai_edit.ai_chars_edited).toBe(0);
    start.replays();
    const inside = setup().card(R, 0).pause().at("바").ime(["ㄷ", "다", ""]).pause();
    expect(inside.spans()).toEqual(["ai/E:바다는 넓다."]); // edited while 다 was inside it
    inside.replays();
  });

  it("a re-read that adds a syllable next to the same AI syllable is placed at the cursor", () => {
    const reread = (cursor: number) => {
      const e = setup().card(R, 0).pause().cursor(cursor);
      const ai = e.editor.state.doc.firstChild!.firstChild!.marks;
      const tr = e.editor.state.tr.replaceWith(1, 8, e.editor.schema.text("바바다는 넓다.", ai));
      e.editor.view.dispatch(tr.setSelection(TextSelection.create(tr.doc, cursor + 1)));
      return e.pause();
    };
    const atStart = reread(1); // typed before the card (case 11)
    expect(atStart.spans()).toEqual([`human/after:바 | ${CARD0}`]);
    atStart.replays();
    const inside = reread(2); // typed after the card's first 바
    expect(inside.spans()).toEqual(["ai/E:바 | human/after:바 | ai/E:다는 넓다."]);
    inside.replays();
  });
});
