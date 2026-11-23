import { AB_JUDGE_UI_VERSION, INDEPENDENT_JUDGE_UI_VERSION, MAIN_JUDGE_UI_VERSION } from "@whomade/editor-sdk";

// This stimulus includes the verified Chapter Replay and the expanded ordinal anchors.
export const JUDGE_RESULTS_UI_VERSION = "junhyun-review-replay-judge-ordinal-v2";
export const hasJudgeRatingGuide = (version: string | undefined) =>
  version === JUDGE_RESULTS_UI_VERSION || version === MAIN_JUDGE_UI_VERSION || version === AB_JUDGE_UI_VERSION || version === INDEPENDENT_JUDGE_UI_VERSION;
