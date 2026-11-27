// @vitest-environment jsdom
/**
 * Typing-speed and test-session marks (check S11, src/audit/input.ts): bursts of human_input
 * events, net characters per second, the fast mark, and the is_test reasons. One case records
 * through the real recorder with fake timers so the ts spacing is the recorder's own.
 */
import { Editor } from "@tiptap/core";
import { TextSelection } from "@tiptap/pm/state";
import { afterEach, describe, expect, it, vi } from "vitest";
import { auditHumanInput, BURST_GAP_MS, FAST_INPUT_CPS, inputBursts, testReasons } from "../src/audit";
import { EventRecorder, recorderExtension } from "../src/recorder";
import { INITIAL_DOC, baseExtensions } from "../src/schema";
import type { CowriteEvent } from "../src/types";

const T0 = Date.parse("2026-11-20T10:00:00.000Z");
const ctx = { member_id: "user1", env: "study" };

/** One event at `ms` after T0; human_input carries chars like the recorder writes them. */
function ev(seq: number, ms: number, inserted = 0, deleted = 0, type: CowriteEvent["type"] = "human_input"): CowriteEvent {
  return {
    event_id: `e${seq}`, session_id: "s", seq, ts: new Date(T0 + ms).toISOString(), type, content_sha256: "x",
    payload: type === "human_input" ? { steps: Array.from({ length: Math.max(inserted, deleted, 1) }, () => ({})), chars: { inserted, deleted } } : {},
  } as CowriteEvent;
}

describe("input audit bursts (check S11)", () => {
  it("measures the characters of events 2..n over first-to-last ts", () => {
    // 4 events 1 s apart, 5 chars each: 15 chars measured over 3 s = 5 chars/s.
    const [b] = inputBursts([ev(1, 0, 5), ev(2, 1000, 5), ev(3, 2000, 5), ev(4, 3000, 5)]);
    expect(b).toMatchObject({ first_seq: 1, last_seq: 4, events: 4, steps: 20, inserted_chars: 20, net_chars: 20,
      duration_ms: 3000, measured_chars: 15, chars_per_second: 5, fast: false });
  });

  it("marks a burst at or above FAST_INPUT_CPS with enough characters as fast", () => {
    // 3 events 0.5 s apart: 2 * 8 = 16 chars in 1 s.
    const audit = auditHumanInput([ev(1, 0, 8), ev(2, 500, 8), ev(3, 1000, 8)], {}, ctx);
    expect(audit.burst_list[0]).toMatchObject({ chars_per_second: 16, fast: true });
    expect(audit).toMatchObject({ bursts: 1, measured_bursts: 1, fast_bursts: 1, fast_chars: 24, automatic_suspect: true,
      max_chars_per_second: 16, thresholds: { fast_cps: FAST_INPUT_CPS, min_chars: 10, burst_gap_ms: BURST_GAP_MS } });
    // Exactly 15 chars/s is fast; a few quick keys (under 10 characters) are not.
    expect(inputBursts([ev(1, 0, 1), ev(2, 1000, 15)])[0]).toMatchObject({ chars_per_second: 15, fast: true });
    expect(inputBursts([ev(1, 0, 1), ev(2, 300, 6)])[0]).toMatchObject({ chars_per_second: 20, fast: false });
  });

  it("counts net characters, so a Hangul IME's replaced syllables are not typing speed", () => {
    // Each event: 3 jamo updates for one syllable (3 inserted, 2 deleted) = 1 net character.
    const events = Array.from({ length: 11 }, (_, i) => ev(i + 1, i * 400, 30, 20));
    const [b] = inputBursts(events);
    expect(b).toMatchObject({ inserted_chars: 330, deleted_chars: 220, net_chars: 110, measured_chars: 100, duration_ms: 4000,
      chars_per_second: 25, fast: true });
    // Pure deletion is 0 net characters, never fast.
    expect(inputBursts([ev(1, 0, 0, 30), ev(2, 400, 0, 30)])[0]).toMatchObject({ net_chars: 0, chars_per_second: 0, fast: false });
  });

  it("splits bursts at another event, a pause over BURST_GAP_MS, a seq gap or an unreadable ts", () => {
    const bad = { ...ev(9, 9000, 3), ts: "not a time" } as CowriteEvent;
    const bursts = inputBursts([
      ev(1, 0, 3), ev(2, 500, 3), ev(3, 600, 0, 0, "focus"), ev(4, 700, 3),
      ev(5, 700 + BURST_GAP_MS, 3), ev(6, 701 + 2 * BURST_GAP_MS, 3), ev(8, 702 + 2 * BURST_GAP_MS, 3), bad,
    ]);
    expect(bursts.map((b) => [b.first_seq, b.last_seq])).toEqual([[1, 2], [4, 5], [6, 6], [8, 8], [9, 9]]);
    // One event alone has no rate: how long it took is not recorded.
    expect(bursts[2]).toMatchObject({ duration_ms: 0, chars_per_second: null, fast: false });
    expect(bursts[4]).toMatchObject({ duration_ms: null, chars_per_second: null });
  });

  it("gives no rate and no mark to a session without human_input", () => {
    expect(auditHumanInput([ev(1, 0, 0, 0, "focus")], {}, ctx)).toMatchObject({
      human_input_events: 0, bursts: 0, measured_bursts: 0, fast_bursts: 0, max_chars_per_second: null, automatic_suspect: false, burst_list: [],
    });
  });
});

describe("input audit is_test (check S11)", () => {
  it("takes META is_test, a default test account in a study export, and a smoke topic", () => {
    expect(testReasons({ is_test: true }, ctx)).toEqual(["meta_is_test"]);
    expect(testReasons({}, { member_id: "member2", env: "study" })).toEqual(["test_member"]);
    expect(testReasons({ topic: "[smoke] 2026-11-20" }, ctx)).toEqual(["smoke_topic"]);
    expect(testReasons({ is_test: true, topic: "  [smoke] x" }, { member_id: "lead", env: "study" }))
      .toEqual(["meta_is_test", "test_member", "smoke_topic"]);
    expect(auditHumanInput([], { is_test: true }, ctx)).toMatchObject({ is_test: true, test_reasons: ["meta_is_test"] });
  });

  it("leaves participants and pilot members unmarked", () => {
    expect(testReasons({}, ctx)).toEqual([]);
    expect(testReasons({ is_test: false, topic: "주제" }, ctx)).toEqual([]);
    // Pilot (and unknown env) members are the team writing for real: only META marks them.
    expect(testReasons({}, { member_id: "member4", env: "pilot" })).toEqual([]);
    expect(testReasons({}, { member_id: "member4", env: null })).toEqual([]);
  });
});

describe("input audit on the real recorder (check S11)", () => {
  const editors: Editor[] = [];
  afterEach(() => {
    editors.splice(0).forEach((e) => e.destroy());
    vi.useRealTimers();
  });

  function record(type: (editor: Editor, wait: (ms: number) => void) => void): CowriteEvent[] {
    vi.useFakeTimers({ now: T0 });
    const events: CowriteEvent[] = [];
    const recorder = new EventRecorder("s", (e) => events.push(e));
    recorder.setEnabled(true);
    const editor = new Editor({ element: document.createElement("div"), extensions: [...baseExtensions(), recorderExtension(recorder)], content: INITIAL_DOC });
    editors.push(editor);
    editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, editor.state.doc.content.size - 1)));
    type(editor, (ms) => vi.advanceTimersByTime(ms));
    recorder.close();
    return events;
  }

  it("a person's typing with pauses stays under the mark; a fast stream of keys is marked", () => {
    // 4 words of 5 keys 150 ms apart (one event each, closed by a 600 ms pause): about 3.4 chars/s.
    const human = record((editor, wait) => {
      for (let w = 0; w < 4; w++) {
        for (const ch of "abcde") { editor.view.dispatch(editor.state.tr.insertText(ch)); wait(150); }
        wait(600);
      }
    });
    const h = auditHumanInput(human, {}, ctx);
    expect(h).toMatchObject({ human_input_events: 4, bursts: 1, fast_bursts: 0, automatic_suspect: false });
    expect(h.max_chars_per_second).toBeLessThan(FAST_INPUT_CPS);

    // A macro: 20 keys 10 ms apart, then 350 ms off, four times: 60 chars in about 1.4 s.
    const macro = record((editor, wait) => {
      for (let w = 0; w < 4; w++) {
        for (let i = 0; i < 20; i++) { editor.view.dispatch(editor.state.tr.insertText("x")); wait(10); }
        wait(350);
      }
    });
    const m = auditHumanInput(macro, {}, ctx);
    expect(m).toMatchObject({ human_input_events: 4, bursts: 1, fast_bursts: 1, fast_chars: 80, automatic_suspect: true });
    expect(m.max_chars_per_second).toBeGreaterThan(FAST_INPUT_CPS);
  });
});
