// This stimulus includes the verified Chapter Replay and the expanded ordinal anchors.
export const JUDGE_RESULTS_UI_VERSION = "junhyun-review-replay-judge-ordinal-v2";
export const hasJudgeRatingGuide = (version: string | undefined) =>
  version === JUDGE_RESULTS_UI_VERSION || version === "junhyun-review-replay-judge-ordinal-v1";
