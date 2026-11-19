/**
 * Every on-screen text the browser tests look for, in one place.
 *
 * If a test fails only because you renamed something on YOUR screens (a button, a heading, a label),
 * change it in SCREEN below — that is fine.
 * FIXED comes from the SDK or from the research design (SPEC 6). If a test fails on one of those,
 * your variant broke a research condition: fix the screen, not this file.
 */

/** Label of the vocabulary button in buttons.yaml (id: vocab). */
const VOCAB = "어휘 변경";

/** Your variant's own wording. Change these together with your screens. */
export const SCREEN = {
  // login and topic
  tokenLabel: "토큰",
  loginButton: "들어가기",
  topicHeading: "무엇에 대해 쓸까요?",
  topicLabel: "주제",
  startButton: "쓰기 시작",

  // writing screen
  skipLink: "본문으로 건너뛰기",
  writingMain: "글쓰기", // name of the <main> that holds the editor
  toolsAside: "AI 도구", // name of the AI tools area
  counterMeter: "글자 수",
  submitButton: "제출하기",
  submitLengthHint: /120자 더 쓰면 제출할 수 있어요/, // why submit is disabled at 0 characters
  selectFirstHint: "고칠 부분을 먼저 선택하세요.", // why a selection button is disabled
  readonlyNotice: "다른 탭에서 이 글을 쓰고 있어요",
  vocabLabel: VOCAB,
  vocabButton: new RegExp(VOCAB),

  // self-assessment (PRE)
  preHeading: /내 기여도는 몇 %/,
  preRating: "내 기여도", // PercentField label
  preReason: "왜 그렇게 생각했나요?",
  preDone: "결과 보기",
  preBack: /글 다시 고치기/, // PRE back to writing (useResearchFlow().back)

  // results → re-assessment (POST) → done
  reassessButton: "재평가하기",
  postUnchanged: "그대로예요",
  postRating: "지금 생각하는 내 기여도", // PercentField label
  postReason: "그렇게 생각한 이유",
  postSubmit: "제출하기",
  postBack: /결과 다시 보기/, // POST back to results (useResearchFlow().back)
  doneHeading: /고마워요/,
};

/** Research conditions and SDK wording. Do not change. */
export const FIXED = {
  // SDK notice when text from outside the editor is pasted or dropped (SPEC 5.10)
  pasteBlocked: "에디터 밖에서 가져온 글은 붙여넣을 수 없어요. 이 에디터 안에서 복사한 글만 붙여넣을 수 있어요.",
  // results screen (SPEC 6)
  resultsTitle: "텍스트 출처 비율 (임시 지표)",
  sourceRow: "텍스트 출처 비율",
  metricRows: 8,
  legend: "범례",
  wordSummary: /사람 \d+어절, AI \d+어절/,

  // rating input (SDK PercentField): starts with no value
  ratingNumber: (label: string) => `${label} 숫자 입력`,
  noValue: "선택 안 함",
  firstValueHint: "처음 값은 막대를 누르거나 숫자로 입력해 고르세요.",

  // suggestion review (SDK, inside the editor)
  reviewGroup: (buttonLabel: string) => `${buttonLabel} 제안`,
  acceptButton: /바꾸기/,
  keepButton: /그대로 두기/,
  keptStatus: "그대로 뒀어요",
  acceptedStatus: "바꿨어요",
  acceptedStatusFull: "바꿨어요. ⌘Z로 되돌릴 수 있어요.",

  // save status (SDK SyncStatus)
  saved: /저장됨/,
  offline: /연결 끊김/,
  waitForLease: "서버 연결을 확인하는 중이에요",

  // marks the required field in its accessible name (Astryx and the template both say 필수)
  required: "필수",
};

/** `text` as a RegExp that matches it literally. */
export const literal = (text: string) => new RegExp(text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
