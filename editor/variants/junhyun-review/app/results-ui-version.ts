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

export const LEGACY_CHAPTER_TASK = {
  version: "junhyun-review-chapter-v2-default-v1",
  text: "400–700자로 작성해 주세요. 글쓰기를 시작하면 세 작성 역할 중 하나가 배정돼요.\n" +
    "AI 후보는 자유롭게 선택·거절·수정할 수 있어요. 글을 완성하면 글뭉치별로 평가해요.",
} as const;
