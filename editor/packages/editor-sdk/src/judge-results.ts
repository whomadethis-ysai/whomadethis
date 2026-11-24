import { INDEPENDENT_JUDGE_UI_VERSION, type ChapterDimension, type ChapterRatingValue } from "./chapter-review";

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
  return resultsUiVersion === INDEPENDENT_JUDGE_UI_VERSION ? assignmentScope + "#independent-post-v6" : assignmentScope;
}
