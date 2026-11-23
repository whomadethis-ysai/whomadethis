import { COPYRIGHT_TASK } from "@whomade/editor-sdk";

// Historical stimuli. Keep these identifiers for sessions created before the standard pilot.
export const RESULTS_UI_VERSION = "junhyun-review-results-kpi-bars-acceptance-chapter-replay-v2";
export const COWRITE_RESULTS_UI_VERSION = "junhyun-review-cowrite-chapter-v3";
export const PILOT_REPLAY_AVAILABLE = Boolean(process.env.NEXT_PUBLIC_PREVIEW) || process.env.NODE_ENV === "development";

// The wording is shared with rubric-copyright; the Chapter task has its own conditions.
export const CHAPTER_TASK = {
  version: "junhyun-review-chapter-creative-v1",
  text: COPYRIGHT_TASK.text,
} as const;
