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
  candidateList: "AI 제안",
  continueButton: "이어쓰기",
  continueHint: "커서 앞까지의 글을 이어 쓸 문장을 최대 5개 제안해요.",
  // login and topic
  tokenLabel: "토큰",
  loginButton: "들어가기",
  topicHeading: "무엇에 대해 쓸까요?",
  topicLabel: "주제",
  keywordsLabel: "키워드 (쉼표로 구분, 5개 내외)",
  intentLabel: "글에서 전하고 싶은 내용",
  startButton: "쓰기 시작",

  // writing screen
  skipLink: "본문으로 건너뛰기",
  writingMain: "글쓰기", // name of the <main> that holds the editor
  toolsAside: "AI 도구", // name of the AI tools area
  counterMeter: "글자 수",
  submitButton: "제출하기",
  submitLengthHint: /180자 더 쓰면 제출할 수 있어요/, // why submit is disabled at 0 characters
  selectFirstHint: "고칠 부분을 먼저 선택하세요.", // why a selection button is disabled
  readonlyNotice: "다른 탭에서 이 글을 쓰고 있어요",
  vocabLabel: VOCAB,
  vocabButton: new RegExp(VOCAB),

  // self-assessment (PRE)
  preHeading: /내 기여도는 몇 %/,
  preRating: "내 기여도", // PercentField label
  preReason: "왜 그렇게 생각했나요?",
  preDone: "결과 보기",

  reviewHeading: "수정 이력 리뷰",
  changeGroup: "수정 변화 평가 — 작가·모델 공통 문항",
  saveReview: "사건 평가 저장",
  savedReview: "이 사건의 평가를 저장했어요",

  // results → re-assessment (POST) → done
  reassessButton: "재평가하기",
  postUnchanged: "그대로예요",
  postRating: "지금 생각하는 내 기여도", // PercentField label
  postReason: "그렇게 생각한 이유",
  postSubmit: "제출하기",
  doneHeading: /고마워요/,
};

/** Research conditions and SDK wording. Do not change. */
export const FIXED = {
  candidatesShown: /제안 \d+개/,
  insertedStatus: "넣었어요. ⌘Z로 되돌릴 수 있어요.",
  dismissedStatus: "제안을 닫았어요",
  reopenedStatus: "다시 열었어요",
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
