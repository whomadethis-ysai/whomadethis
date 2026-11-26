import { INDEPENDENT_JUDGE_UI_VERSION, INDEPENDENT_JUDGE_UI_VERSION_V7, type ChapterDimension, type ChapterRatingValue } from "./chapter-review";

export const AB_DISCLOSURE_VERSION = "chapter-judge-disclosure-ab-v4";
export const SINGLE_ARM_DISCLOSURE_VERSION = "chapter-judge-disclosure-b-only-v1";
export const JUDGE_RESULTS_UI_VERSION = "junhyun-review-replay-judge-ordinal-v2";

export interface JudgeCallView {
  model_key: "nova" | "deepseek";
  repeat_index: 1 | 2;
  status: "succeeded" | "timeout" | "failed" | "invalid_response" | "missing";
  judgment: {
    ratings: Record<ChapterDimension, ChapterRatingValue>;
    rationale: Record<ChapterDimension, { evidence_id: string | null; quote: string | null; explanation: string }>;
  } | null;
}

export type JudgeScoreView = {
  status: JudgeCallView["status"];
  ratings: NonNullable<JudgeCallView["judgment"]>["ratings"] | null;
};

export type JudgeResults =
  | { arm: null }
  | { arm: "A"; status: "facts_only"; display_sha256: string }
  | { arm: "B"; status: "unavailable"; display_sha256: string }
  | { arm: "B"; status: "available"; display_sha256: string; presentation: "ordinal-v2" | "bar-dots-v1"; is_demo: boolean;
      chapters: { chapter_id: string; calls: JudgeScoreView[] }[] };

export function judgeScoreDifference(a: ChapterRatingValue | undefined, b: ChapterRatingValue | undefined) {
  return a && b && /^[1-5]$/.test(a) && /^[1-5]$/.test(b) ? Number(a) - Number(b) : null;
}

/** Measurement cohorts differ across versions while the participant assignment key stays stable. */
export function judgeMeasurementScope(assignmentScope: string, resultsUiVersion: unknown): string {
  if (resultsUiVersion === INDEPENDENT_JUDGE_UI_VERSION) return assignmentScope + "#independent-post-v6";
  if (resultsUiVersion === INDEPENDENT_JUDGE_UI_VERSION_V7) return assignmentScope + "#independent-post-v7-wait";
  return assignmentScope;
}

/**
 * POST /sessions/{sid}/judge-preparation (contract 2.28.0, -judge-ab-v7 only). The same two shapes
 * for A and B: the arm, the scores, models, slots and failures are never in it. `deadline_at` is
 * the server's fixed end of the wait (UTC ISO); screens do not need to show it. `progress_percent`
 * (integer 0–99, see judgeProgressPercent) is in every waiting answer; done has none and the
 * screen shows 100. It reveals success coverage only indirectly (part of the v7 condition).
 */
export type JudgePreparation = { status: "waiting"; deadline_at: string; progress_percent: number } | { status: "done" };

/**
 * The wait's progress (issue #83 D05), the same integer formula as server app/judge_job.py
 * progress_percent: round(100*C/(N+1)) with halves rounded up, C (Chapters with at least one
 * validated Judge evaluation) clamped to 0..N, capped at 99 (100 only with done).
 */
export function judgeProgressPercent(validatedChapters: number, chapters: number): number {
  if (!Number.isInteger(chapters) || chapters < 1) throw new Error("a Judge JOB has at least one Chapter");
  const c = Math.min(Math.max(Math.trunc(validatedChapters), 0), chapters);
  return Math.min(99, Math.floor((200 * c + chapters + 1) / (2 * (chapters + 1))));
}
