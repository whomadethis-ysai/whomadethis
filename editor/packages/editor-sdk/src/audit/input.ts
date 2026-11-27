/**
 * Typing-speed marking of one exported session (check S11), run by verify-sessions. It marks,
 * it never fails a session: the result says which typing bursts were faster than a person
 * types (automatic or non-human input, e.g. a macro or a text expander) and whether the
 * session belongs to a test account, so the analysis can leave them out.
 *
 * Bursts. The recorder groups keystrokes less than 300 ms apart into one `human_input` event
 * and stamps it (`ts`, the client clock) when it closes, 300 ms after its last keystroke; the
 * start of an event is not recorded. A burst is a run of consecutive events (by seq, nothing
 * else between them) that are all `human_input` and each at most BURST_GAP_MS after the one
 * before. Its `duration_ms` is last ts minus first ts. Every character of events 2..n of the
 * burst was typed inside that window (after the first event's last keystroke, before the last
 * event's), so `chars_per_second` = those characters / duration. A burst of one event, or with
 * a duration of 0 or an unreadable ts, has no rate (null): how long its one event took is not
 * recorded.
 *
 * Characters are net (`chars.inserted - chars.deleted`, at least 0) per event: a Hangul IME
 * replaces the syllable being composed on every jamo (ㅎ → 하 → 한: 3 inserted, 2 deleted for
 * one character), so inserted characters would count Korean typing two or three times.
 * A burst is `fast` when its rate is at least FAST_INPUT_CPS and it measured at least
 * FAST_INPUT_MIN_CHARS characters (a few quick keys are not a burst of automatic input).
 * Client `ts` is only compared within one session (AGENTS.md: server time across sessions).
 *
 * is_test. True when any reason holds: `meta_is_test` (META `is_test`, the server's
 * STUDY_TEST_MEMBERS mark from contract 2.26.0), `test_member` (a study export, manifest `env`
 * "study", and `member_id` one of the default STUDY_TEST_MEMBERS: sessions those accounts made
 * before 2.26.0 have no META mark; pilot members are the team itself, so not outside the
 * study), `smoke_topic` (the topic starts with "[smoke]", what server scripts/smoke.py writes).
 *
 * Only seqs, counts and times go into the result (never participant text or the topic).
 */
import type { CowriteEvent } from "../types";
import type { ExportMeta } from "./types";

export const INPUT_AUDIT_VERSION = 1;
/** Characters per second at or above which a burst is marked fast (non-human). */
export const FAST_INPUT_CPS = 15;
/** A burst is marked fast only when it measured at least this many characters. */
export const FAST_INPUT_MIN_CHARS = 10;
/** A pause longer than this between two human_input events ends the burst. */
export const BURST_GAP_MS = 2000;
/** server app/consent_version.py DEFAULT_STUDY_TEST_MEMBERS (team decision 2026-11-25). */
export const DEFAULT_STUDY_TEST_MEMBERS: readonly string[] = ["lead", "member1", "member2", "member3", "member4"];
/** Topic prefix of the sessions server scripts/smoke.py writes. */
export const SMOKE_TOPIC_PREFIX = "[smoke]";

export type TestReason = "meta_is_test" | "test_member" | "smoke_topic";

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
  /** Net characters of the fast bursts (all their events). */
  fast_chars: number;
  /** Net characters of every human_input event. */
  net_chars: number;
  max_chars_per_second: number | null;
  /** True when at least one burst is fast. */
  automatic_suspect: boolean;
  thresholds: { fast_cps: number; min_chars: number; burst_gap_ms: number };
  burst_list: InputBurst[];
}

export interface InputAuditContext {
  member_id: string;
  /** Manifest `env` of the export (local, pilot, study), or null when unknown. */
  env: string | null;
}

const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : 0);

function charsOf(ev: CowriteEvent): { inserted: number; deleted: number } {
  const c = (ev.payload as { chars?: { inserted?: unknown; deleted?: unknown } }).chars;
  return { inserted: num(c?.inserted), deleted: num(c?.deleted) };
}

const netOf = (ev: CowriteEvent) => {
  const c = charsOf(ev);
  return Math.max(0, c.inserted - c.deleted);
};

function timeOf(ev: CowriteEvent): number | null {
  const t = typeof ev.ts === "string" ? Date.parse(ev.ts) : NaN;
  return Number.isFinite(t) ? t : null;
}

/** Why this session is a test session (empty: a participant session). */
export function testReasons(meta: ExportMeta, ctx: InputAuditContext): TestReason[] {
  const reasons: TestReason[] = [];
  if (meta.is_test === true) reasons.push("meta_is_test");
  if (ctx.env === "study" && DEFAULT_STUDY_TEST_MEMBERS.includes(ctx.member_id)) reasons.push("test_member");
  if (typeof meta.topic === "string" && meta.topic.trimStart().startsWith(SMOKE_TOPIC_PREFIX)) reasons.push("smoke_topic");
  return reasons;
}

function burstOf(run: CowriteEvent[]): InputBurst {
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
  const measured = net - netOf(run[0]);
  const first = timeOf(run[0]);
  const last = timeOf(run[run.length - 1]);
  const duration = first === null || last === null ? null : last - first;
  const cps = run.length >= 2 && duration !== null && duration > 0 ? Math.round((measured / (duration / 1000)) * 100) / 100 : null;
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
    fast: cps !== null && cps >= FAST_INPUT_CPS && measured >= FAST_INPUT_MIN_CHARS,
  };
}

/** Split the human_input events into bursts (see the file comment). */
export function inputBursts(events: readonly CowriteEvent[]): InputBurst[] {
  const bursts: InputBurst[] = [];
  let run: CowriteEvent[] = [];
  const flush = () => {
    if (run.length) bursts.push(burstOf(run));
    run = [];
  };
  for (const ev of [...events].sort((a, b) => a.seq - b.seq)) {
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
  const bursts = inputBursts(events);
  const fast = bursts.filter((b) => b.fast);
  const rates = bursts.map((b) => b.chars_per_second).filter((r): r is number => r !== null);
  return {
    version: INPUT_AUDIT_VERSION,
    is_test: reasons.length > 0,
    test_reasons: reasons,
    human_input_events: bursts.reduce((n, b) => n + b.events, 0),
    bursts: bursts.length,
    measured_bursts: rates.length,
    fast_bursts: fast.length,
    fast_chars: fast.reduce((n, b) => n + b.net_chars, 0),
    net_chars: bursts.reduce((n, b) => n + b.net_chars, 0),
    max_chars_per_second: rates.length ? Math.max(...rates) : null,
    automatic_suspect: fast.length > 0,
    thresholds: { fast_cps: FAST_INPUT_CPS, min_chars: FAST_INPUT_MIN_CHARS, burst_gap_ms: BURST_GAP_MS },
    burst_list: bursts,
  };
}
