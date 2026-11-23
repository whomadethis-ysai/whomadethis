// The server recognizes this exact Replay version to select the pilot prompt.
export const RESULTS_UI_VERSION = "junhyun-review-results-kpi-bars-acceptance-chapter-replay-v2";
export const COWRITE_RESULTS_UI_VERSION = "junhyun-review-cowrite-chapter-v3";
export const PILOT_REPLAY_AVAILABLE = Boolean(process.env.NEXT_PUBLIC_PREVIEW) || process.env.NODE_ENV === "development";
