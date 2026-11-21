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

export type JudgeResults =
  | { arm: null }
  | { arm: "A"; status: "facts_only"; display_sha256: string }
  | { arm: "B"; status: "unavailable" }
  | { arm: "B"; status: "available"; display_sha256: string; mode: "mock" | "bedrock";
      chapters: { chapter_id: string; calls: JudgeCallView[] }[] };

export function judgeScoreDifference(a: ChapterRatingValue | undefined, b: ChapterRatingValue | undefined) {
  return a && b && /^[1-5]$/.test(a) && /^[1-5]$/.test(b) ? Number(a) - Number(b) : null;
}
