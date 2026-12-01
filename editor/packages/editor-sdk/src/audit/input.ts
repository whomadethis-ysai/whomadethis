/**
 * Typing-speed marking of one exported session (check S11), run by verify-sessions and
 * copyright-sheet. It marks, it never fails a session: the result says which typing was faster
 * than a person types (automatic or non-human input, e.g. a macro, a text expander or a script
 * that inserts text) and whether the session belongs to a test account, so the analysis can
 * leave them out.
 *
 * Bursts. The recorder groups keystrokes less than 300 ms apart into one `human_input` event
 * (with no length limit) and stamps it (`ts`, the client clock) when it closes, normally 300 ms
 * after its last keystroke; the start of an event is not recorded. A burst is a run of
 * consecutive events (by seq, nothing else between them) that are all `human_input` and each at
 * most BURST_GAP_MS after the one before. Its `duration_ms` is last ts minus first ts. Every
 * character of events 2..n of the burst was typed inside that window (after the first event's
 * last keystroke, before the last event's), so `chars_per_second` = those characters / duration.
 * A burst of one event, or with a duration of 0 or an unreadable ts, has no such rate (null).
 *
 * First event (v2). The first event's characters are not in that rate, and a script that inserts
 * its text in one go makes ONE event. They were all typed after the event just before the burst
 * (any type: the recorder closes the open group before it records anything else, so the group's
 * first keystroke comes after it) and before this event's ts. Nothing is subtracted for the
 * recorder's 300 ms close delay: the editor also closes a group early without recording an event
 * (a continue request on Tab, after which typing may follow as the next human_input; the lease
 * moving to another tab), so the next event's type does not say how the group closed. That
 * window is an UPPER bound on the time they took, so
 * `first_event_min_cps` = the first event's net characters / the window (at least
 * FIRST_EVENT_MIN_WINDOW_MS) is a LOWER bound on their speed. Both ends use one clock: the
 * previous event's and this event's client `ts`, or, for seq 1 (no previous event), the
 * server's META `created_at` and the server's receive time of seq 1 (`received_at` in the
 * export's event_times.jsonl, contract 2.27.0: it is at or after the event was made, so the
 * window only gets longer). Client and server clocks are never mixed; without both server times
 * (an older export) seq 1 has no window (null). A previous event from another device (a session
 * continued elsewhere) has another client clock; a backwards window is null.
 *
 * Characters are net (`chars.inserted - chars.deleted`, at least 0) per event: a Hangul IME
 * replaces the syllable being composed on every jamo (ㅎ → 하 → 한: 3 inserted, 2 deleted for
 * one character), so inserted characters would count Korean typing two or three times.
 * A burst is `fast` when its rate is at least FAST_INPUT_CPS and it measured at least
 * FAST_INPUT_MIN_CHARS characters, or (`first_event_fast`) when `first_event_min_cps` is at
 * least FAST_INPUT_CPS over at least FAST_INPUT_MIN_CHARS first-event characters (a few quick
 * keys are not automatic input). Client `ts` is only compared within one session (AGENTS.md:
 * server time across sessions).
 *
 * IME-free Hangul (v2). Korean typed through an IME always deletes (each composed syllable is
 * replaced as it grows), so a `human_input` event with at least IME_FREE_MIN_CHARS net
 * characters, no deleted character, and at least IME_FREE_HANGUL_SHARE Hangul among its
 * inserted non-space characters was inserted without an IME (pasting from outside is blocked,
 * an in-editor paste is `paste_internal`). Only counts go into the result.
 * `automatic_suspect` is true when a burst is fast or such an event exists.
 *
 * is_test. True when any reason holds: `meta_is_test` (META `is_test`, the server's
 * STUDY_TEST_MEMBERS mark from contract 2.26.0), `test_member` (a study export, manifest `env`
 * "study", and `member_id` one of the default STUDY_TEST_MEMBERS: sessions those accounts made
 * before 2.26.0 have no META mark; pilot members are the team itself, so not outside the
 * study), `rehearsal_member` (a study export and `member_id` one of STUDY_REHEARSAL_MEMBERS,
 * user1–user10: participant codes the team keeps for rehearsals and tests, which take the
 * participant flow and so get no META mark; lead decision 2026-11-30, #131), `smoke_topic` (the
 * topic starts with "[smoke]", what server scripts/smoke.py writes).
 *
 * Only seqs, counts and times go into the result (never participant text or the topic).
 */
import type { CowriteEvent } from "../types";
import type { ExportMeta } from "./types";

/** v2: first-event lower bound, IME-free Hangul, 10 chars/s and a 3 s burst gap. */
export const INPUT_AUDIT_VERSION = 2;
/** Characters per second at or above which a burst is marked fast (non-human). */
export const FAST_INPUT_CPS = 10;
/** A burst is marked fast only when it measured at least this many characters. */
export const FAST_INPUT_MIN_CHARS = 10;
/** A pause longer than this between two human_input events ends the burst. */
export const BURST_GAP_MS = 3000;
/** The first-event window is at least this long (a longer window only lowers the bound). */
export const FIRST_EVENT_MIN_WINDOW_MS = 100;
/** An IME-free Hangul event has at least this many net characters ... */
export const IME_FREE_MIN_CHARS = 50;
/** ... and at least this share of Hangul among its inserted non-space characters. */
export const IME_FREE_HANGUL_SHARE = 0.5;
/** server app/consent_version.py DEFAULT_STUDY_TEST_MEMBERS (team decision 2026-11-25). */
export const DEFAULT_STUDY_TEST_MEMBERS: readonly string[] = ["lead", "member1", "member2", "member3", "member4"];
/**
 * Participant codes kept for team rehearsals and tests in the study (lead decision 2026-11-30):
 * participants start at user11. Their sessions are excluded from every study analysis.
 */
export const STUDY_REHEARSAL_MEMBERS: readonly string[] = ["user1", "user2", "user3", "user4", "user5", "user6", "user7", "user8", "user9", "user10"];
/** Topic prefix of the sessions server scripts/smoke.py writes. */
export const SMOKE_TOPIC_PREFIX = "[smoke]";

export type TestReason = "meta_is_test" | "test_member" | "rehearsal_member" | "smoke_topic";

export interface InputBurst {
  first_seq: number;
  last_seq: number;
  /** human_input events in the burst. */
  events: number;
  /** ProseMirror steps in those events (about one per keystroke or IME update). */
  steps: number;
  inserted_chars: number;
  deleted_chars: number;
  /** Net characters (inserted - deleted per event, at least 0) of all events. */
  net_chars: number;
  /** Last ts - first ts in ms; null when a ts cannot be read. 0 for one event. */
  duration_ms: number | null;
  /** Net characters of events 2..n, the ones typed inside duration_ms. */
  measured_chars: number;
  /** measured_chars per second, 2 decimals; null when there is no duration to measure. */
  chars_per_second: number | null;
  /** Net characters of the first event. */
  first_event_chars: number;
  /** Where the first event's window starts: the previous event's ts, or META created_at (seq 1). */
  first_event_window_from: "previous_event" | "session_created" | null;
  /** Upper bound (ms) on the time the first event's characters took; null when unknown. */
  first_event_max_window_ms: number | null;
  /** Lower bound on the first event's speed, 2 decimals; null without a window. */
  first_event_min_cps: number | null;
  /** first_event_min_cps >= FAST_INPUT_CPS over >= FAST_INPUT_MIN_CHARS first-event characters. */
  first_event_fast: boolean;
  /** IME-free Hangul events in the burst. */
  ime_free_hangul: number;
  /** The rate or the first-event bound is fast. */
  fast: boolean;
}

export interface InputAudit {
  version: number;
  is_test: boolean;
  test_reasons: TestReason[];
  human_input_events: number;
  bursts: number;
  /** Bursts with a rate (two or more events over a positive duration). */
  measured_bursts: number;
  fast_bursts: number;
  /** Fast bursts whose first-event lower bound is fast. */
  first_event_fast_bursts: number;
  /** Net characters of the fast bursts (all their events). */
  fast_chars: number;
  /** Net characters of every human_input event. */
  net_chars: number;
  max_chars_per_second: number | null;
  /** Highest first-event lower bound (chars/s); null when no burst has one. */
  max_first_event_min_cps: number | null;
  /** IME-free Hangul events and their net characters. */
  ime_free_hangul_events: number;
  ime_free_hangul_chars: number;
  /** True when at least one burst is fast or one event is IME-free Hangul. */
  automatic_suspect: boolean;
  thresholds: {
    fast_cps: number;
    min_chars: number;
    burst_gap_ms: number;
    ime_free_min_chars: number;
    ime_free_hangul_share: number;
  };
  burst_list: InputBurst[];
}

export interface InputAuditContext {
  member_id: string;
  /** Manifest `env` of the export (local, pilot, study), or null when unknown. */
  env: string | null;
  /**
   * Server receive time by seq (event_times.jsonl, `receivedTimesFromExport`); absent for an
   * export without it. Only seq 1 uses it, against META `created_at`.
   */
  received_at?: ReadonlyMap<number, string>;
}

const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : 0);
const round2 = (n: number) => Math.round(n * 100) / 100;

function charsOf(ev: CowriteEvent): { inserted: number; deleted: number } {
  const c = (ev.payload as { chars?: { inserted?: unknown; deleted?: unknown } }).chars;
  return { inserted: num(c?.inserted), deleted: num(c?.deleted) };
}

const netOf = (ev: CowriteEvent) => {
  const c = charsOf(ev);
  return Math.max(0, c.inserted - c.deleted);
};

const parseTime = (v: unknown): number | null => {
  const t = typeof v === "string" ? Date.parse(v) : NaN;
  return Number.isFinite(t) ? t : null;
};

const timeOf = (ev: CowriteEvent): number | null => parseTime(ev.ts);

/** event_times.jsonl ({"seq", "received_at"} lines) as seq -> received_at; empty for null. */
export function receivedTimesFromExport(text: string | null): Map<number, string> {
  const times = new Map<number, string>();
  for (const line of (text ?? "").split("\n")) {
    if (!line.trim()) continue;
    const row = JSON.parse(line) as { seq?: unknown; received_at?: unknown };
    if (typeof row.seq === "number" && typeof row.received_at === "string") times.set(row.seq, row.received_at);
  }
  return times;
}

/** Text the event's replace steps insert (slice text nodes), for the Hangul share only. */
function insertedText(ev: CowriteEvent): string {
  const out: string[] = [];
  const walk = (node: unknown) => {
    if (!node || typeof node !== "object") return;
    const n = node as { text?: unknown; content?: unknown };
    if (typeof n.text === "string") out.push(n.text);
    if (Array.isArray(n.content)) n.content.forEach(walk);
  };
  const steps = (ev.payload as { steps?: unknown }).steps;
  for (const step of Array.isArray(steps) ? steps : []) {
    const slice = (step as { slice?: { content?: unknown } } | null)?.slice;
    if (slice && Array.isArray(slice.content)) slice.content.forEach(walk);
  }
  return out.join("");
}

const HANGUL = /[ᄀ-ᇿ㄰-㆏ꥠ-꥿가-힣ힰ-퟿]/u;

/** A human_input event inserted without an IME (see the file comment). */
export function isImeFreeHangul(ev: CowriteEvent): boolean {
  const c = charsOf(ev);
  if (ev.type !== "human_input" || c.deleted !== 0 || netOf(ev) < IME_FREE_MIN_CHARS) return false;
  const letters = Array.from(insertedText(ev)).filter((ch) => !/\s/u.test(ch));
  if (!letters.length) return false;
  return letters.filter((ch) => HANGUL.test(ch)).length / letters.length >= IME_FREE_HANGUL_SHARE;
}

/** Why this session is a test session (empty: a participant session). */
export function testReasons(meta: ExportMeta, ctx: InputAuditContext): TestReason[] {
  const reasons: TestReason[] = [];
  if (meta.is_test === true) reasons.push("meta_is_test");
  if (ctx.env === "study" && DEFAULT_STUDY_TEST_MEMBERS.includes(ctx.member_id)) reasons.push("test_member");
  if (ctx.env === "study" && STUDY_REHEARSAL_MEMBERS.includes(ctx.member_id)) reasons.push("rehearsal_member");
  if (typeof meta.topic === "string" && meta.topic.trimStart().startsWith(SMOKE_TOPIC_PREFIX)) reasons.push("smoke_topic");
  return reasons;
}

/** What the first event's window is measured against (see the file comment). */
interface FirstEventAnchor {
  /** The event right before the burst (seq - 1), if exported. */
  prev: CowriteEvent | null;
  /** META created_at (server clock), for seq 1. */
  createdAt: number | null;
  /** Server receive time of seq 1. */
  receivedSeq1: number | null;
}

function firstEventWindow(first: CowriteEvent, a: FirstEventAnchor): { from: InputBurst["first_event_window_from"]; ms: number | null } {
  let from: InputBurst["first_event_window_from"] = null;
  let start: number | null = null;
  let end: number | null = null;
  if (a.prev) {
    from = "previous_event";
    start = timeOf(a.prev);
    end = timeOf(first);
  } else if (first.seq === 1) {
    from = "session_created";
    start = a.createdAt;
    end = a.receivedSeq1;
  }
  if (start === null || end === null || end < start) return { from, ms: null };
  return { from, ms: end - start };
}

function burstOf(run: CowriteEvent[], anchor: FirstEventAnchor): InputBurst {
  let inserted = 0;
  let deleted = 0;
  let steps = 0;
  for (const ev of run) {
    const c = charsOf(ev);
    inserted += c.inserted;
    deleted += c.deleted;
    const s = (ev.payload as { steps?: unknown }).steps;
    steps += Array.isArray(s) ? s.length : 0;
  }
  const net = run.reduce((n, ev) => n + netOf(ev), 0);
  const firstChars = netOf(run[0]);
  const measured = net - firstChars;
  const first = timeOf(run[0]);
  const last = timeOf(run[run.length - 1]);
  const duration = first === null || last === null ? null : last - first;
  const cps = run.length >= 2 && duration !== null && duration > 0 ? round2(measured / (duration / 1000)) : null;
  const rateFast = cps !== null && cps >= FAST_INPUT_CPS && measured >= FAST_INPUT_MIN_CHARS;
  const win = firstEventWindow(run[0], anchor);
  const minCps = win.ms === null ? null : round2(firstChars / (Math.max(win.ms, FIRST_EVENT_MIN_WINDOW_MS) / 1000));
  const firstFast = minCps !== null && minCps >= FAST_INPUT_CPS && firstChars >= FAST_INPUT_MIN_CHARS;
  return {
    first_seq: run[0].seq,
    last_seq: run[run.length - 1].seq,
    events: run.length,
    steps,
    inserted_chars: inserted,
    deleted_chars: deleted,
    net_chars: net,
    duration_ms: duration,
    measured_chars: measured,
    chars_per_second: cps,
    first_event_chars: firstChars,
    first_event_window_from: win.from,
    first_event_max_window_ms: win.ms,
    first_event_min_cps: minCps,
    first_event_fast: firstFast,
    ime_free_hangul: run.filter(isImeFreeHangul).length,
    fast: rateFast || firstFast,
  };
}

/**
 * Split the human_input events into bursts (see the file comment). `meta` and `received_at`
 * give seq 1 its first-event window (server clock); without them seq 1 has none.
 */
export function inputBursts(
  events: readonly CowriteEvent[],
  meta: ExportMeta = {},
  received_at?: ReadonlyMap<number, string>,
): InputBurst[] {
  const sorted = [...events].sort((a, b) => a.seq - b.seq);
  const bySeq = new Map(sorted.map((ev) => [ev.seq, ev]));
  const createdAt = parseTime(meta.created_at);
  const receivedSeq1 = parseTime(received_at?.get(1));
  const bursts: InputBurst[] = [];
  let run: CowriteEvent[] = [];
  const flush = () => {
    if (run.length) {
      const head = run[0];
      bursts.push(burstOf(run, { prev: bySeq.get(head.seq - 1) ?? null, createdAt, receivedSeq1 }));
    }
    run = [];
  };
  for (const ev of sorted) {
    if (ev.type !== "human_input") {
      flush();
      continue;
    }
    const prev = run[run.length - 1];
    if (prev) {
      const a = timeOf(prev);
      const b = timeOf(ev);
      // An unreadable or backwards ts, or a long pause, ends the burst.
      if (ev.seq !== prev.seq + 1 || a === null || b === null || b < a || b - a > BURST_GAP_MS) flush();
    }
    run.push(ev);
  }
  flush();
  return bursts;
}

export function auditHumanInput(events: readonly CowriteEvent[], meta: ExportMeta, ctx: InputAuditContext): InputAudit {
  const reasons = testReasons(meta, ctx);
  const bursts = inputBursts(events, meta, ctx.received_at);
  const fast = bursts.filter((b) => b.fast);
  const rates = bursts.map((b) => b.chars_per_second).filter((r): r is number => r !== null);
  const bounds = bursts.map((b) => b.first_event_min_cps).filter((r): r is number => r !== null);
  const imeFree = events.filter(isImeFreeHangul);
  return {
    version: INPUT_AUDIT_VERSION,
    is_test: reasons.length > 0,
    test_reasons: reasons,
    human_input_events: bursts.reduce((n, b) => n + b.events, 0),
    bursts: bursts.length,
    measured_bursts: rates.length,
    fast_bursts: fast.length,
    first_event_fast_bursts: fast.filter((b) => b.first_event_fast).length,
    fast_chars: fast.reduce((n, b) => n + b.net_chars, 0),
    net_chars: bursts.reduce((n, b) => n + b.net_chars, 0),
    max_chars_per_second: rates.length ? Math.max(...rates) : null,
    max_first_event_min_cps: bounds.length ? Math.max(...bounds) : null,
    ime_free_hangul_events: imeFree.length,
    ime_free_hangul_chars: imeFree.reduce((n, ev) => n + netOf(ev), 0),
    automatic_suspect: fast.length > 0 || imeFree.length > 0,
    thresholds: {
      fast_cps: FAST_INPUT_CPS,
      min_chars: FAST_INPUT_MIN_CHARS,
      burst_gap_ms: BURST_GAP_MS,
      ime_free_min_chars: IME_FREE_MIN_CHARS,
      ime_free_hangul_share: IME_FREE_HANGUL_SHARE,
    },
    burst_list: bursts,
  };
}
