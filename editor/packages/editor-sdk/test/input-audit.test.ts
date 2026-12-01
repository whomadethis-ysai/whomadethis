// @vitest-environment jsdom
/**
 * Typing-speed and test-session marks (check S11, src/audit/input.ts): bursts of human_input
 * events, net characters per second, the first-event lower bound (v2), IME-free Hangul (v2), the
 * fast mark, and the is_test reasons. Some cases record through the real recorder with fake
 * timers so the ts spacing is the recorder's own.
 */
import { Editor } from "@tiptap/core";
import { TextSelection } from "@tiptap/pm/state";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  auditHumanInput, BURST_GAP_MS, FAST_INPUT_CPS, FAST_INPUT_MIN_CHARS, IME_FREE_MIN_CHARS, INPUT_AUDIT_VERSION, inputBursts,
  isImeFreeHangul, receivedTimesFromExport, STUDY_REHEARSAL_MEMBERS, testReasons,
} from "../src/audit";
import { EventRecorder, recorderExtension } from "../src/recorder";
import { INITIAL_DOC, baseExtensions } from "../src/schema";
import type { CowriteEvent } from "../src/types";

const T0 = Date.parse("2026-11-20T10:00:00.000Z");
const ctx = { member_id: "user11", env: "study" }; // a participant code (user1–user10 are rehearsal codes)

/** One event at `ms` after T0; human_input carries chars like the recorder writes them. */
function ev(seq: number, ms: number, inserted = 0, deleted = 0, type: CowriteEvent["type"] = "human_input"): CowriteEvent {
  return {
    event_id: `e${seq}`, session_id: "s", seq, ts: new Date(T0 + ms).toISOString(), type, content_sha256: "x",
    payload: type === "human_input" ? { steps: Array.from({ length: Math.max(inserted, deleted, 1) }, () => ({})), chars: { inserted, deleted } } : {},
  } as CowriteEvent;
}

/** A human_input event that inserts `text` (one replace step), as the recorder writes it. */
function evText(seq: number, ms: number, text: string, deleted = 0): CowriteEvent {
  const inserted = Array.from(text).length;
  return {
    event_id: `e${seq}`, session_id: "s", seq, ts: new Date(T0 + ms).toISOString(), type: "human_input", content_sha256: "x",
    payload: { steps: [{ stepType: "replace", from: 1, to: 1 + deleted, slice: { content: [{ type: "text", text }] } }], chars: { inserted, deleted } },
  } as CowriteEvent;
}

const HANGUL_60 = "가나다라마바사아자차카타파하".repeat(5).slice(0, 60);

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
    // Exactly 10 chars/s is fast; a few quick keys (under 10 characters) are not.
    expect(FAST_INPUT_CPS).toBe(10);
    expect(inputBursts([ev(1, 0, 1), ev(2, 1000, 10)])[0]).toMatchObject({ chars_per_second: 10, fast: true });
    expect(inputBursts([ev(1, 0, 1), ev(2, 1000, 9)])[0]).toMatchObject({ chars_per_second: 9, fast: false });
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
    expect(BURST_GAP_MS).toBe(3000);
    expect(bursts[4]).toMatchObject({ duration_ms: null, chars_per_second: null });
  });

  it("gives no rate and no mark to a session without human_input", () => {
    expect(auditHumanInput([ev(1, 0, 0, 0, "focus")], {}, ctx)).toMatchObject({
      human_input_events: 0, bursts: 0, measured_bursts: 0, fast_bursts: 0, max_chars_per_second: null, automatic_suspect: false, burst_list: [],
    });
  });
});

describe("input audit first-event lower bound (check S11 v2)", () => {
  it("marks one long event right after another event, which the burst rate cannot measure", () => {
    // 131 characters 0.6 s after an AI event, as one human_input event and nothing after it.
    const events = [ev(1, 0, 0, 0, "ai_accept"), ev(2, 600, 131)];
    const [b] = inputBursts(events);
    expect(b).toMatchObject({ first_seq: 2, events: 1, chars_per_second: null, first_event_chars: 131,
      first_event_window_from: "previous_event", first_event_max_window_ms: 600, first_event_min_cps: 218.33, first_event_fast: true, fast: true });
    const audit = auditHumanInput(events, {}, ctx);
    expect(audit).toMatchObject({ version: INPUT_AUDIT_VERSION, fast_bursts: 1, first_event_fast_bursts: 1, fast_chars: 131,
      max_chars_per_second: null, max_first_event_min_cps: 218.33, automatic_suspect: true });
    // A human_input next does not shorten the window: the editor may have closed the group early
    // (a continue request on Tab) with typing right after, so the 300 ms close delay is not subtracted.
    const closed = inputBursts([ev(1, 0, 0, 0, "focus"), ev(2, 600, 131), ev(3, 600 + BURST_GAP_MS + 1, 1)])[0];
    expect(closed).toMatchObject({ first_event_max_window_ms: 600, first_event_min_cps: 218.33, fast: true });
    // 10 characters typed in 1 s, closed early by Tab and followed by more typing: 10 chars/s at most, not 14.29.
    const tab = inputBursts([ev(1, 0, 0, 0, "ai_accept"), ev(2, 1050, 10), ev(3, 1100 + BURST_GAP_MS + 1, 1)])[0];
    expect(tab).toMatchObject({ first_event_max_window_ms: 1050, first_event_min_cps: 9.52, first_event_fast: false });
    // The first event of a burst of several: its own bound, besides the rate of events 2..n.
    const several = inputBursts([ev(1, 0, 0, 0, "focus"), ev(2, 1000, 40), ev(3, 2500, 2), ev(4, 4000, 2)])[0];
    expect(several).toMatchObject({ events: 3, chars_per_second: 1.33, first_event_max_window_ms: 1000, first_event_min_cps: 40, fast: true });
  });

  it("leaves a person's pace, a few characters, and an unknown or backwards window unmarked", () => {
    // 20 characters 5 s after the previous event: at least 4 chars/s, a person's pace.
    expect(inputBursts([ev(1, 0, 0, 0, "focus"), ev(2, 5000, 20)])[0]).toMatchObject({ first_event_min_cps: 4, first_event_fast: false, fast: false });
    // Under FAST_INPUT_MIN_CHARS characters is never fast, however short the window.
    expect(inputBursts([ev(1, 0, 0, 0, "focus"), ev(2, 0, FAST_INPUT_MIN_CHARS - 1)])[0]).toMatchObject({ first_event_max_window_ms: 0, first_event_min_cps: 90, fast: false });
    // A previous ts after this one (another device's clock) or a missing previous event: no bound.
    expect(inputBursts([ev(1, 5000, 0, 0, "focus"), ev(2, 0, 50)])[0]).toMatchObject({ first_event_max_window_ms: null, first_event_min_cps: null, fast: false });
    expect(inputBursts([ev(3, 0, 0, 0, "focus"), ev(5, 100, 50)])[0]).toMatchObject({ first_event_window_from: null, first_event_min_cps: null });
  });

  it("measures seq 1 from META created_at to its server receive time, never the client ts", () => {
    // 255 characters as seq 1, received 4.7 s after the session was created (both server time).
    const created = "2026-11-20T09:00:00.000Z";
    const times = receivedTimesFromExport('{"received_at":"2026-11-20T09:00:04.700Z","seq":1}\n{"received_at":null,"seq":2}\n');
    expect([...times]).toEqual([[1, "2026-11-20T09:00:04.700Z"]]);
    // The client ts (T0, an hour later on another clock) is not used.
    const events = [ev(1, 0, 255), ev(2, 60_000, 0, 0, "focus")];
    const audit = auditHumanInput(events, { created_at: created }, { ...ctx, received_at: times });
    expect(audit.burst_list[0]).toMatchObject({ first_seq: 1, first_event_window_from: "session_created", first_event_max_window_ms: 4700,
      first_event_min_cps: 54.26, first_event_fast: true, fast: true });
    expect(audit.automatic_suspect).toBe(true);
    // Without event_times.jsonl (an export before contract 2.27.0) or META created_at: no bound.
    expect(auditHumanInput(events, { created_at: created }, ctx).burst_list[0]).toMatchObject({ first_event_window_from: "session_created", first_event_min_cps: null, fast: false });
    expect(auditHumanInput(events, {}, { ...ctx, received_at: times }).burst_list[0]).toMatchObject({ first_event_min_cps: null, fast: false });
    // A person's first sentence a minute after the session started stays unmarked.
    const slow = receivedTimesFromExport('{"received_at":"2026-11-20T09:01:00.000Z","seq":1}');
    expect(auditHumanInput([ev(1, 0, 40)], { created_at: created }, { ...ctx, received_at: slow }).burst_list[0])
      .toMatchObject({ first_event_max_window_ms: 60_000, first_event_min_cps: 0.67, fast: false });
  });
});

describe("input audit IME-free Hangul (check S11 v2)", () => {
  it("marks a long Hangul event with nothing deleted, counts only", () => {
    // 60 Hangul characters a minute after the previous event: not fast, but typed without an IME.
    const events = [ev(1, 0, 0, 0, "focus"), evText(2, 60_000, HANGUL_60)];
    expect(isImeFreeHangul(events[1])).toBe(true);
    const audit = auditHumanInput(events, {}, ctx);
    expect(audit).toMatchObject({ fast_bursts: 0, ime_free_hangul_events: 1, ime_free_hangul_chars: 60, automatic_suspect: true });
    expect(audit.burst_list[0]).toMatchObject({ ime_free_hangul: 1, fast: false });
    expect(JSON.stringify(audit)).not.toContain("가");
    // Under IME_FREE_MIN_CHARS characters, mostly not Hangul, or any deletion: not marked.
    expect(isImeFreeHangul(evText(2, 0, HANGUL_60.slice(0, IME_FREE_MIN_CHARS - 1)))).toBe(false);
    expect(isImeFreeHangul(evText(2, 0, "가나다 " + "abcdefghij".repeat(6)))).toBe(false);
    expect(isImeFreeHangul(evText(2, 0, HANGUL_60 + "abc", 1))).toBe(false);
  });
});

describe("input audit is_test (check S11)", () => {
  it("takes META is_test, a default test account in a study export, and a smoke topic", () => {
    expect(testReasons({ is_test: true }, ctx)).toEqual(["meta_is_test"]);
    expect(testReasons({}, { member_id: "member2", env: "study" })).toEqual(["test_member"]);
    expect(testReasons({ topic: "[smoke] 2026-11-20" }, ctx)).toEqual(["smoke_topic"]);
    // Study rehearsal codes (user1–user10, 2026-11-30) take the participant flow, so no META mark.
    for (const member of STUDY_REHEARSAL_MEMBERS) {
      expect(testReasons({}, { member_id: member, env: "study" })).toEqual(["rehearsal_member"]);
    }
    expect(testReasons({}, { member_id: "user11", env: "study" })).toEqual([]);
    expect(testReasons({}, { member_id: "user10", env: "study" })).toEqual(["rehearsal_member"]);
    expect(testReasons({}, { member_id: "user14", env: "study" })).toEqual([]);
    expect(testReasons({}, { member_id: "user1", env: "pilot" })).toEqual([]);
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

  it("a person's Hangul through an IME is not marked; the same text inserted at once is", () => {
    // An IME composes every syllable in place (ㄱ -> 가 -> 각): 3 updates per syllable, 90 ms apart,
    // so 60 syllables are one event (no 300 ms pause) with deletions, after a first key and a pause.
    const syllables = Array.from(HANGUL_60);
    const ime = record((editor, wait) => {
      editor.view.dispatch(editor.state.tr.insertText("a"));
      wait(1000);
      for (const ch of syllables) {
        const jamo = ["ㄱ", ch, ch];
        let at = editor.state.selection.from;
        for (const [i, part] of jamo.entries()) {
          const tr = i === 0 ? editor.state.tr.insertText(part) : editor.state.tr.insertText(part, at, at + 1);
          editor.view.dispatch(tr);
          at = editor.state.selection.from - 1;
          wait(90);
        }
      }
      wait(1000);
    });
    const h = auditHumanInput(ime, {}, ctx);
    expect(h).toMatchObject({ human_input_events: 2, ime_free_hangul_events: 0, fast_bursts: 0, automatic_suspect: false });
    expect(h.burst_list[1].deleted_chars).toBeGreaterThan(0);
    expect(h.burst_list[1].first_event_min_cps).toBeLessThan(FAST_INPUT_CPS);

    // A script inserting those 60 characters in one transaction 3.5 s after the first key (its own burst).
    const script = record((editor, wait) => {
      editor.view.dispatch(editor.state.tr.insertText("a"));
      wait(3500);
      editor.view.dispatch(editor.state.tr.insertText(HANGUL_60));
      wait(1000);
    });
    const a = auditHumanInput(script, {}, ctx);
    expect(a).toMatchObject({ human_input_events: 2, ime_free_hangul_events: 1, ime_free_hangul_chars: 60, fast_bursts: 1, first_event_fast_bursts: 1, automatic_suspect: true });
    expect(a.burst_list[1]).toMatchObject({ events: 1, chars_per_second: null, first_event_chars: 60, first_event_max_window_ms: 3500,
      first_event_min_cps: 17.14, first_event_fast: true });
  });
});
