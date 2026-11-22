// Update this version when the results shown before POST change.
export const RESULTS_UI_VERSION = "junhyun-review-results-kpi-bars-acceptance-chapter-replay-v2";
export const LEGACY_RESULTS_UI_VERSION = "junhyun-review-results-kpi-bars-acceptance-v1";
export const PILOT_REPLAY_AVAILABLE = Boolean(process.env.NEXT_PUBLIC_PREVIEW) || process.env.NODE_ENV === "development";
