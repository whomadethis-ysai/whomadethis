/**
 * Why submit is off right now, as one ordered list (useCowriteEditor's submitChecks /
 * submitBlockReason). Pure, so it can be tested without an editor. submit() uses the same
 * messages for the checks it repeats (chapter paragraphs, baseline, recording).
 * Wording and order: editor/docs/UX-PROPOSAL.md ("제출").
 */
import { chapterManifest } from "./chapter-analysis";
import type { SyncState } from "./types";

export type SubmitCheckId = "length" | "sync" | "ai_busy" | "chapter_paragraphs" | "baseline" | "recording";

export interface SubmitCheck {
  readonly id: SubmitCheckId;
  readonly ok: boolean;
  /** Why it fails, in the writer's words; null when ok. */
  readonly message: string | null;
}

/** Shown while this tab has no lease yet: nothing can be recorded, so nothing may change the text. */
export const WAIT_FOR_LEASE = "서버 연결을 확인하는 중이에요. 잠시 후 쓸 수 있어요.";
export const BASELINE_FIRST = "먼저 인간 초안을 확정해 주세요.";
export const CHAPTER_HARD_BREAK = "글뭉치 평가에서는 수동 줄바꿈(Shift+Enter) 대신 문단 나눔(Enter)을 사용해 주세요.";

export interface SubmitCheckInput {
  /** Characters in the document (code points). */
  chars: number;
  range: { min: number; max: number };
  sync: SyncState;
  /** AiState status ("idle" when no AI request or review is open). */
  aiStatus: string;
  submitting: boolean;
  /** This tab holds the lease and records. */
  recording: boolean;
  /** A baseline-v1 session whose human draft is not frozen yet (or is being frozen). */
  baselineMissing: boolean;
  /** Chapter sessions only: the document as JSON, to check its paragraphs. */
  chapterDoc?: (() => unknown) | null;
}

/** The length sentence the variants show ("N자 더 쓰면…", "N자를 줄이면…"). */
export function lengthReason(chars: number, range: { min: number; max: number }): string | null {
  if (chars < range.min) return `${range.min - chars}자 더 쓰면 제출할 수 있어요.`;
  if (chars > range.max) return `${chars - range.max}자를 줄이면 제출할 수 있어요.`;
  return null;
}

/** A Chapter document must split into paragraphs (no Shift+Enter hard breaks). */
export function chapterParagraphsOk(doc: unknown): boolean {
  try {
    chapterManifest(doc, 0);
    return true;
  } catch {
    return false;
  }
}

const check = (id: SubmitCheckId, message: string | null): SubmitCheck => ({ id, ok: message === null, message });

/**
 * All checks in blocking order: the variants' order first (length, connection, AI busy), then
 * the ones submit() used to report only after a click (chapter paragraphs, baseline, lease).
 * The chapter check runs only once the length fits, as in submit().
 */
export function buildSubmitChecks(input: SubmitCheckInput): SubmitCheck[] {
  const length = lengthReason(input.chars, input.range);
  const writable = input.sync === "synced" || input.sync === "pending" || input.sync === "offline";
  const chapterBad = !!input.chapterDoc && length === null && !chapterParagraphsOk(input.chapterDoc());
  return [
    check("length", length),
    check("sync", input.sync === "offline" ? "연결이 돌아오면 제출할 수 있어요." : !writable ? "지금은 제출할 수 없어요." : null),
    check("ai_busy", input.aiStatus !== "idle" || input.submitting ? "AI 제안을 먼저 마무리해 주세요." : null),
    check("chapter_paragraphs", chapterBad ? CHAPTER_HARD_BREAK : null),
    check("baseline", input.baselineMissing ? BASELINE_FIRST : null),
    check("recording", input.recording ? null : WAIT_FOR_LEASE),
  ];
}

/** The first failing message, or null when submit is allowed. */
export function submitBlockReasonOf(checks: readonly SubmitCheck[]): string | null {
  return checks.find((c) => !c.ok)?.message ?? null;
}
