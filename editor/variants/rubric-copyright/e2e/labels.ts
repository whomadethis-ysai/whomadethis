/**
 * Every on-screen text the browser tests look for, in one place.
 *
 * If a test fails only because you renamed something on YOUR screens (a button, a heading, a label),
 * change it in SCREEN below — that is fine.
 * FIXED comes from the SDK or from the research design (SPEC 6). If a test fails on one of those,
 * your variant broke a research condition: fix the screen, not this file.
 */

/** Your variant's own wording. Change these together with your screens. */
export const SCREEN = {
  // login and topic
  tokenLabel: "토큰",
  loginButton: "들어가기",
  topicHeading: "무엇에 대해 쓸까요?",
  taskText: "짧은 창작 이야기를 써 주세요. 인물·사건·전개·결말은 자유롭게 정해요.", // COPYRIGHT_TASK.text
  topicLabel: "주제",
  startButton: "쓰기 시작",

  // writing screen
  skipLink: "본문으로 건너뛰기",
  writingMain: "글쓰기", // name of the <main> that holds the editor
  toolsAside: "AI와 대화", // name of the chat panel
  counterMeter: "글자 수",
  submitButton: "제출하기",
  submitLengthHint: /120자 더 쓰면 제출할 수 있어요/, // why submit is disabled at 0 characters
  readonlyNotice: "다른 탭에서 이 글을 쓰고 있어요",
  chatLog: "대화 기록",
  promptBox: "AI에게 할 말",
  sendButton: "보내기",
  insertButton: "본문에 넣기",
  refineSection: "이 부분 다듬기",
  refineBox: "어떻게 다듬을까요?",
  refineButton: "이 부분 다듬기", // button label = buttons.yaml label of id refine
  refineLabel: "이 부분 다듬기",
  selectFirstHint: "본문에서 고칠 부분을 선택하면 AI에게 다듬어 달라고 할 수 있어요.",

  // self-assessment (PRE)
  preHeading: /내 기여도는 몇 %/,
  preRating: "내 기여도", // PercentField label
  preReason: "왜 그렇게 생각했나요?",
  preDone: "결과 보기",
  preBack: /글 다시 고치기/, // PRE back to writing (useResearchFlow().back)
  guessNote: "저작권 등록은 사람이 창작한 부분에만 인정돼요.",
  guessGroup: /저작권 등록을 신청하면/,
  ownershipGroup: /이 글은 내 글이다/,

  // results → re-assessment (POST) → done
  copyrightHeading: /저작권 등록 안내서 기준/,
  copyrightDisclaimer: "최종 판단은 법원이 해요. 이 결과는 안내서 기준에 따른 연구용 잠정 계산이에요.",
  rangeText: /잠정 인정 문장 비율 최소 \d+% – 최대 \d+%/,
  sentenceTable: "문장별 출처",
  guideTable: "안내서 기준 요약",
  metricTable: "기록 지표",
  soloHeading: "같은 주제로 AI가 혼자 쓴 글",
  soloMine: "내가 쓴 글",
  soloAi: "AI가 혼자 쓴 글",
  soloButtonLabel: "AI 혼자 쓴 글", // buttons.yaml label of id solo (never shown while writing)
  soloDifferenceGroup: /두 글이 얼마나 다르다고 느끼나요/,
  reassessButton: "재평가하기",
  postUnchanged: "그대로예요",
  postRating: "지금 생각하는 내 기여도", // PercentField label
  postReason: "그렇게 생각한 이유",
  postSubmit: "제출하기",
  postBack: /결과 다시 보기/, // POST back to results (useResearchFlow().back)
  quadrantGroup: /4분면에서 내 글의 위치를 골라 주세요/, // POST only: the participant's own cell
  quadrantCells: {
    aligned_high: "내 글이라고 느끼고, 안내서 기준 인정 범위도 넓음",
    over_attribution: "내 글이라고 느끼고, 안내서 기준 인정 범위는 좁음",
    under_attribution: "내 글이라고 덜 느끼고, 안내서 기준 인정 범위는 넓음",
    aligned_low: "내 글이라고 덜 느끼고, 안내서 기준 인정 범위도 좁음",
  },
  doneHeading: /고마워요/,
  newWriting: "새 글 쓰기",
  quadrantHeading: "4분면에서 본 내 글 (재평가 기준)", // done screen, after POST
  quadrantList: "4분면 위치", // text alternative of the done-screen grid
  chosenMark: "내가 고른 칸",
  computedMark: "계산된 칸",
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
