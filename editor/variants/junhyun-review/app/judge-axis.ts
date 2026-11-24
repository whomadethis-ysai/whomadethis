import type { ChapterRatingValue } from "@whomade/editor-sdk";

export const JUDGE_TICKS = ["1", "2", "3", "4", "5"] as const;

export function isAxisScore(value: ChapterRatingValue | undefined): value is typeof JUDGE_TICKS[number] {
  return JUDGE_TICKS.some(tick => tick === value);
}

/** The display order is assigned by the server. Keep all four rows even when a score is absent. */
export function judgeAxisMarkers(self: ChapterRatingValue | undefined, scores: readonly (ChapterRatingValue | undefined)[]) {
  const machineRows = [2, 3, 5, 6];
  return [
    ...(isAxisScore(self) ? [{ slot: 0, row: 4, score: self }] : []),
    ...scores.flatMap((score, index) => isAxisScore(score) ? [{ slot: index + 1, row: machineRows[index], score }] : []),
  ];
}

/** Percent position on the continuous 1–5 display axis. Source ratings keep their schema. */
export function axisScorePosition(value: unknown): number | null {
  if (typeof value !== "number" && (typeof value !== "string" || !/^\d+(?:\.\d+)?$/.test(value))) return null;
  const score = Number(value);
  return Number.isFinite(score) && score >= 1 && score <= 5 ? (score - 1) * 25 : null;
}
