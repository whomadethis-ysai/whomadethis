// @vitest-environment jsdom
import { Editor } from "@tiptap/core";
import { closeHistory } from "@tiptap/pm/history";
import { afterEach, describe, expect, it } from "vitest";
import { eventContentHash, sha256Json, sha256Text } from "../src/hash";
import { COWRITE_META } from "../src/prov";
import { EventRecorder, recorderExtension } from "../src/recorder";
import { applySteps, replay } from "../src/replay";
import { INITIAL_DOC, baseExtensions, editorSchema } from "../src/schema";
import type { CowriteEvent } from "../src/types";

// Expected values computed on the server with Python `rfc8785` + hashlib (SPEC 7.1).
describe("hashes match the server", () => {
  it("event content hash (Korean, emoji, nested, null, bool)", () => {
    const event = {
      event_id: "7c9e6679-7425-40de-944b-e07fc1f90ae7",
      session_id: "16fd2706-8baf-433b-82eb-8c7fada847da",
      seq: 3,
      ts: "2026-11-08T10:31:22.123+09:00",
      type: "human_input" as const,
      payload: {
        steps: [{ stepType: "replace", from: 1, to: 1, slice: { content: [{ type: "text", text: "한글 😀 é" }] } }],
        chars: { inserted: 6, deleted: 0 },
        z: true,
        a: null,
      },
    };
    expect(eventContentHash(event)).toBe("40c26788dd58683e58f75c938c7e218f9b8430623ba11107c84df4b91e99b1fd");
  });

  it("document hash, independent of key order", () => {
    const doc = {
      content: [
        {
          content: [
            {
              marks: [{ attrs: { after_ai: false, edited: false, origin: "human", stage: null, suggestion_id: null }, type: "prov" }],
              text: "가나",
              type: "text",
            },
          ],
          type: "paragraph",
        },
      ],
      type: "doc",
    };
    expect(sha256Json(doc)).toBe("156d2bfe59af2306cec845a47fef5012cb76320139beaf2000dd106dbd93fc98");
    expect(sha256Json(INITIAL_DOC)).toBe("af3eb6738adbda042982affc7bd51a9bb9b85fb726c026816142a8034b55b591");
  });

  it("string hash uses raw UTF-8 without normalization", () => {
    expect(sha256Text("[수정]가을에")).toBe("e072ccedcb165d3772b889d86dbc67661f571ff7e3e805d23a5334126b8e4b0c");
    expect(sha256Text("é")).toBe("bf12767b0f2a56b2190075bae8169f656e3ce8d6357d4aff184bc6c7ea48f9f6");
    expect(sha256Text("é")).toBe("4a99557e4033c3539de2eb65472017cad5f9557f7a0625a09f1c3f6e2ba69c4c");
  });
});

// Destroy every editor after its test, so ProseMirror's DOM observer timers
// never fire after the jsdom environment is gone (an unhandled error on slower CI).
const editors: Editor[] = [];
afterEach(() => {
  while (editors.length) editors.pop()!.destroy();
});

/** Headless editor wired to a recorder, like the real hook. */
function setup() {
  const events: CowriteEvent[] = [];
  const recorder = new EventRecorder("16fd2706-8baf-433b-82eb-8c7fada847da", (e) => events.push(e));
  recorder.setEnabled(true);
  const editor = new Editor({
    element: document.createElement("div"),
    extensions: [...baseExtensions(), recorderExtension(recorder)],
    content: INITIAL_DOC,
  });
  editors.push(editor);
  return { editor, recorder, events };
}

function marks(editor: Editor) {
  const out: string[] = [];
  editor.state.doc.descendants((n) => {
    if (!n.isText) return;
    const m = n.marks.find((x) => x.type.name === "prov")!;
    out.push(`${m.attrs.origin}${m.attrs.edited ? "/edited" : ""}${m.attrs.after_ai ? "/after" : ""}:${n.text}`);
  });
  return out;
}

function acceptAI(editor: Editor, from: number, to: number, text: string, id = "s1") {
  const mark = editor.schema.marks.prov.create({ origin: "ai", suggestion_id: id, stage: "revision", edited: false, after_ai: false });
  editor.view.dispatch(
    editor.state.tr.replaceWith(from, to, editor.schema.text(text, [mark])).setMeta(COWRITE_META, {
      type: "ai_accept",
      payload: { suggestion_id: id, base_seq: 0, proposed_sha256: sha256Text(text), applied_sha256: sha256Text(text) },
    }),
  );
}

describe("provenance (SPEC 7.5)", () => {
  it("typed text is human", () => {
    const { editor } = setup();
    editor.commands.insertContentAt(1, "가나다");
    expect(marks(editor)).toEqual(["human:가나다"]);
  });

  it("typing inside AI text: new chars human+after_ai, AI span edited (case 3)", () => {
    const { editor } = setup();
    editor.commands.insertContentAt(1, "가나");
    acceptAI(editor, 3, 3, "AIAI");
    editor.commands.insertContentAt(5, "x");
    expect(marks(editor)).toEqual(["human:가나", "ai/edited:AI", "human/after:x", "ai/edited:AI"]);
  });

  it("deleting part of AI text marks the rest edited (case 4)", () => {
    const { editor } = setup();
    acceptAI(editor, 1, 1, "ABCD");
    editor.commands.deleteRange({ from: 2, to: 3 });
    expect(marks(editor)).toEqual(["ai/edited:ACD"]);
  });

  it("undo restores the marks before the edit (case 10)", () => {
    const { editor } = setup();
    acceptAI(editor, 1, 1, "ABCD");
    editor.view.dispatch(closeHistory(editor.state.tr)); // a later, separate edit
    editor.commands.insertContentAt(3, "x");
    editor.commands.undo();
    expect(marks(editor)).toEqual(["ai:ABCD"]);
  });
});

describe("recording and replay", () => {
  it("typing still being grouped is in the document but has no seq yet (no snapshot then)", () => {
    const { editor, recorder, events } = setup();
    editor.view.dispatch(editor.state.tr.insertText("가"));
    recorder.close();
    const seq = recorder.localSeq;
    editor.view.dispatch(editor.state.tr.insertText("나"));
    // The SDK takes a snapshot only when nothing is grouped: otherwise the document is
    // ahead of localSeq and the snapshot would claim the wrong seq.
    expect(recorder.grouping).toBe(true);
    expect(recorder.localSeq).toBe(seq);
    expect(editor.state.doc.textContent).toBe("가나");
    recorder.close();
    expect(recorder.grouping).toBe(false);
    expect(recorder.localSeq).toBe(seq + 1);
    expect(events).toHaveLength(seq + 1);
  });

  it("a recorder that does not hold the lease records nothing and says so", () => {
    const { editor, recorder, events } = setup();
    recorder.setEnabled(false);
    expect(recorder.recording).toBe(false);
    editor.view.dispatch(editor.state.tr.insertText("가"));
    recorder.close();
    expect(events).toHaveLength(0);
  });

  it("plain typing records one step per keystroke after the first", () => {
    const { editor, recorder, events } = setup();
    for (const ch of ["가", "나", "다", "라"]) editor.view.dispatch(editor.state.tr.insertText(ch));
    recorder.close();
    const steps = events.flatMap((e) => (e.payload.steps as unknown[]) ?? []);
    expect(steps).toHaveLength(5); // 4 inserts + 1 mark on the first character
    expect(marks(editor)).toEqual(["human:가나다라"]);
  });

  it("typing right after AI text is human + after_ai, not AI; the AI text stays unedited (case 11)", () => {
    const { editor } = setup();
    acceptAI(editor, 1, 1, "AI");
    editor.view.dispatch(editor.state.tr.insertText("x"));
    // Typing at an edge does not change any AI character (prov rule: only changed AI text is edited).
    expect(marks(editor)).toEqual(["ai:AI", "human/after:x"]);
  });

  it("replaying recorded events reproduces the document with marks", () => {
    const { editor, recorder, events } = setup();
    editor.commands.insertContentAt(1, "오늘은 날씨가 좋다");
    recorder.close();
    acceptAI(editor, 1, 4, "[수정]오늘은");
    recorder.close();
    editor.commands.insertContentAt(editor.state.doc.content.size - 1, " 정말");
    recorder.close();
    editor.commands.undo();
    recorder.close();

    expect(events.map((e) => e.seq)).toEqual(events.map((_, i) => i + 1));
    expect(events.map((e) => e.type)).toEqual(["human_input", "ai_accept", "human_input", "undo"]);
    for (const e of events) expect(eventContentHash(e)).toBe(e.content_sha256);

    const result = replay(events, editorSchema());
    expect(result.failedSeq).toBeNull();
    expect(sha256Json(result.doc.toJSON())).toBe(sha256Json(editor.getJSON()));
  });

  it("payload.chars counts inserted and deleted characters", () => {
    const { editor, recorder, events } = setup();
    editor.commands.insertContentAt(1, "가나다라");
    recorder.close();
    editor.commands.deleteRange({ from: 2, to: 4 });
    recorder.close();
    expect(events.map((e) => e.payload.chars)).toEqual([
      { inserted: 4, deleted: 0 },
      { inserted: 0, deleted: 2 },
    ]);
  });

  it("a missing seq or a bad step fails replay", () => {
    const { editor, recorder, events } = setup();
    editor.commands.insertContentAt(1, "가");
    recorder.close();
    editor.commands.insertContentAt(2, "나");
    recorder.close();
    expect(replay([events[1]], editorSchema()).failedSeq).toBe(1);
    const broken = { ...events[1], payload: { ...events[1].payload, steps: [{ stepType: "replace", from: 99, to: 99 }] } };
    expect(replay([events[0], broken], editorSchema()).failedSeq).toBe(2);
    const doc = editorSchema().nodeFromJSON(INITIAL_DOC);
    expect(applySteps(doc, editorSchema(), [{ stepType: "nope" }]).error).not.toBeNull();
  });

  it("a disabled recorder (read-only tab) records nothing", () => {
    const { editor, recorder, events } = setup();
    recorder.setEnabled(false);
    editor.commands.insertContentAt(1, "가");
    recorder.add("blur", {});
    recorder.close();
    expect(events).toHaveLength(0);
  });
});

import { readFileSync } from "node:fs";
import { computeMetrics } from "../src/metrics";

describe("computeMetrics equals the server's metrics (SPEC 7.6)", () => {
  const load = (name: string) => JSON.parse(readFileSync(`${process.cwd()}/test/fixtures/${name}`, "utf8"));
  it("a real recorded session", () => {
    const fx = load("metrics-session.json");
    expect(computeMetrics(fx.doc, fx.events, fx.req_statuses)).toEqual(fx.expected);
  });
  for (const fx of load("metrics-cases.json")) {
    it(`case: ${fx.name}`, () => {
      expect(computeMetrics(fx.doc, fx.events, fx.req_statuses)).toEqual(fx.expected);
    });
  }
});

import { provenanceCounts } from "../src/metrics";

describe("AI-influenced label (HaLLMark)", () => {
  it("is a separate mark: origin stays human, typing at its end does not extend it, replay reproduces it", () => {
    const { editor, recorder, events } = setup();
    editor.commands.insertContentAt(1, "가나다라");
    recorder.close();
    const type = editor.schema.marks.influence;
    editor.view.dispatch(
      closeHistory(editor.state.tr.addMark(2, 4, type.create({ suggestion_id: "s1" }))).setMeta(COWRITE_META, {
        type: "label_mark",
        payload: { action: "add", label: "ai_influenced", suggestion_id: "s1" },
      }),
    );
    recorder.close();
    editor.commands.insertContentAt(4, "마"); // right after the labelled "나다"
    recorder.close();
    expect(marks(editor)).toEqual(["human:가", "human:나다", "human:마라"]);
    expect(provenanceCounts(editor.state.doc.toJSON())).toEqual({ human: 3, ai: 0, influenced: 2, total: 5 });
    const label = events.find((e) => e.type === "label_mark")!;
    expect(label.payload.chars).toEqual({ inserted: 0, deleted: 0 });
    const r = replay(events, editorSchema());
    expect(r.failedSeq).toBeNull();
    expect(sha256Json(r.doc.toJSON())).toBe(sha256Json(editor.state.doc.toJSON()));
  });
});
