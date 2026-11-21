import type { ChapterDimension, ChapterRatingValue } from "./chapter-review";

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
  | { arm: "B"; status: "unavailable" }
  | { arm: "B"; status: "available"; display_sha256: string; mode: "mock" | "bedrock";
      chapters: { chapter_id: string; calls: JudgeCallView[] }[] }
  | { arm: "B"; status: "available"; display_sha256: string; presentation: "ordinal-v1" | "ordinal-v2"; is_demo: boolean;
      chapters: { chapter_id: string; calls: JudgeScoreView[] }[] };

export function judgeScoreDifference(a: ChapterRatingValue | undefined, b: ChapterRatingValue | undefined) {
  return a && b && /^[1-5]$/.test(a) && /^[1-5]$/.test(b) ? Number(a) - Number(b) : null;
}
