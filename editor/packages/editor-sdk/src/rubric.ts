/**
 * Shared shape of the four-dimension rubric answers (adoption-v1, chapter-contribution-v1),
 * mirroring server app/rubric.py. Types and validation only: each protocol keeps its own
 * labelled RUBRIC and OPTIONS (adoption.ts, chapter-review.ts) because the wording is part of
 * the instrument.
 */
export const RATING_VALUES = ["1", "2", "3", "4", "5", "uncertain", "not_applicable"] as const;
export type RatingValue = typeof RATING_VALUES[number];
export const FOUR_LEVEL_DIMENSIONS = ["content", "structure", "expression", "word"] as const;
export type FourLevelDimension = typeof FOUR_LEVEL_DIMENSIONS[number];

export interface RubricAnswer<D extends string = FourLevelDimension> {
  ratings: Record<D, RatingValue>;
  ownership: number;
  reason: string;
}

/**
 * The shared part of an answer, as the server checks it: exactly the four dimensions, each a
 * RATING_VALUES value; ownership an integer 1-5; reason a string of at most 2000 characters
 * that is not blank. Other keys of `value` (rubric_version, identity) are the caller's to check.
 */
export function validRubricAnswer(value: unknown): value is RubricAnswer {
  if (!value || typeof value !== "object") return false;
  const v = value as RubricAnswer;
  return Number.isInteger(v.ownership) && v.ownership >= 1 && v.ownership <= 5
    && typeof v.reason === "string" && !!v.reason.trim() && v.reason.length <= 2000
    && !!v.ratings && Object.keys(v.ratings).length === FOUR_LEVEL_DIMENSIONS.length
    && FOUR_LEVEL_DIMENSIONS.every((id) => (RATING_VALUES as readonly unknown[]).includes(v.ratings[id]));
}
