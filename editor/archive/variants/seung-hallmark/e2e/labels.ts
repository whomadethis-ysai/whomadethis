/**
 * Every on-screen text the browser tests look for, in one place.
 *
 * If a test fails only because you renamed something on YOUR screens (a button, a heading, a label),
 * change it in SCREEN below — that is fine.
 * FIXED comes from the SDK or from the research design (SPEC 6). If a test fails on one of those,
 * your variant broke a research condition: fix the screen, not this file.
 */

/** Labels of two buttons in buttons.yaml (ids: paraphrase, conclude). */
const PARAPHRASE = "다르게 쓰기";
const CONCLUDE = "마무리 쓰기";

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
  selectFirstHint: "글을 선택하면 꺼진 버튼이 켜져요.", // why a selection button is disabled
  readonlyNotice: "다른 탭에서 이 글을 쓰고 있어요",

  // HaLLMark: prompt wizard, cards, labels, views
  paraphraseButton: PARAPHRASE,
  concludeButton: CONCLUDE,
  cardsRegion: "프롬프트 카드",
  insertButton: "커서 위치에 넣기",
  replaceButton: "선택한 글과 바꾸기",
  redoButton: "다시 받기",
  labelToolbar: "AI 영향 표시",
  linkSelect: "연결할 프롬프트",
  labelButton: "AI 영향으로 표시",
  unlabelButton: "표시 지우기",
  labelRefused: "선택한 글 중 표시할 수 있는 내 글이 없어요.",
  viewsGroup: "보기",
  historyRegion: "기록 보기",
  sourceFigure: "글의 구성",
  timelineFigure: "타임라인",
  promptTile: (n: number, label: string) => `${n}번 프롬프트: ${label}`,
  resultsHallmark: "HaLLMark 기록",

  // self-assessment (PRE)
  preHeading: /내 기여도는 몇 %/,
  preRating: "내 기여도", // PercentField label
  preReason: "왜 그렇게 생각했나요?",
  preDone: "결과 보기",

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
  // results screen (SPEC 6)
  resultsTitle: "텍스트 출처 비율 (임시 지표)",
  sourceRow: "텍스트 출처 비율",
  metricRows: 9, // this variant adds one row (AI 영향으로 표시한 글자)
  legend: "범례",
  wordSummary: /사람 \d+어절, AI \d+어절/,

  // rating input (SDK PercentField): starts with no value
  ratingNumber: (label: string) => `${label} 숫자 입력`,
  noValue: "선택 안 함",
  firstValueHint: "처음 값은 막대를 누르거나 숫자로 입력해 고르세요.",

  // SDK announcements (card insert, AI-influenced label)
  insertedStatus: "AI 답을 넣었어요. ⌘Z로 되돌릴 수 있어요.",
  labelledStatus: "AI 영향으로 표시했어요. ⌘Z로 되돌릴 수 있어요.",
  unlabelledStatus: "AI 영향 표시를 지웠어요.",

  // save status (SDK SyncStatus)
  saved: /저장됨/,
  offline: /연결 끊김/,

  // marks the required field in its accessible name (Astryx and the template both say 필수)
  required: "필수",
};

/** `text` as a RegExp that matches it literally. */
export const literal = (text: string) => new RegExp(text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
