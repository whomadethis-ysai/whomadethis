// Increment the UI version when the screen shown before POST changes.
// Replay and Judge are exceptions: the server matches their exact UI versions for
// pilot prompts and disclosure. The task version distinguishes the new default flow.
export const RESULTS_UI_VERSION = "junhyun-review-results-kpi-bars-acceptance-chapter-replay-v2";
export const COWRITE_RESULTS_UI_VERSION = "junhyun-review-cowrite-chapter-v3";
export const PILOT_REPLAY_AVAILABLE = Boolean(process.env.NEXT_PUBLIC_PREVIEW) || process.env.NODE_ENV === "development";


export const CHAPTER_TASK_GUIDANCE = [
  "400–700자로 작성해 주세요. 글쓰기를 시작하면 세 작성 역할 중 하나가 배정돼요.",
  "AI 후보는 자유롭게 선택·거절·수정할 수 있어요. 글을 완성하면 글뭉치별로 평가해요.",
] as const;

export const CHAPTER_TASK = {
  version: "junhyun-review-chapter-v2-default-v1",
  text: CHAPTER_TASK_GUIDANCE.join("\n"),
};
