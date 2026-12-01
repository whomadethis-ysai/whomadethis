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
  // Progress at the top of each step screen (preview v5): visible "N/4 · <단계>" (done: "완료")
  // and an Astryx ProgressBar named "진행 N/4 단계" whose value text is the step name.
  steps: {
    write: { text: "1/4 · 글쓰기", bar: "진행 1/4 단계", value: 1, valueText: "글쓰기" }, // topic and writing screens
    pre: { text: "2/4 · 자기평가", bar: "진행 2/4 단계", value: 2, valueText: "자기평가" },
    results: { text: "3/4 · 결과 보기", bar: "진행 3/4 단계", value: 3, valueText: "결과 보기" },
    post: { text: "4/4 · 후속 평가", bar: "진행 4/4 단계", value: 4, valueText: "후속 평가" },
    done: { text: "완료", bar: "진행 완료", value: 4, valueText: "모든 단계를 마쳤어요" },
  },
  oldReassessWord: "재평가", // renamed to "후속 평가" in preview v5; never shown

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
  writingTask: "과제: 짧은 창작 이야기를 써 주세요. 인물·사건·전개·결말은 자유롭게 정해요.", // under the topic title while writing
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
  preLead: "결과 페이지에서 실제 AI 사용 기여도를 보여드릴 예정이니, 지금은 느낌대로 골라 주세요!", // lead decision 2
  oldPreLead: "결과를 보기 전에 느낌대로 골라 주세요. 정답은 없어요.", // the earlier rubric-copyright screens' lead (v1–v8), not shown here
  preRating: "내 기여도", // PercentField label
  preDone: "결과 보기",
  preBack: /글 다시 고치기/, // PRE back to writing (useResearchFlow().back)
  // Removed before the guess in this variant (lead decision 1); tests check it is absent. Sessions of
  // the earlier screens (results v1–v8) resumed here still see it, with their own items.
  removedGuessNote: "저작권 등록은 사람이 창작한 부분에만 인정돼요.",
  earlierPreReason: "왜 그렇게 생각했나요?", // results v1–v8 PRE: one required written reason
  earlierPostReason: "그렇게 생각한 이유", // results v1–v8 POST: one required written reason
  guessGroup: /저작권 등록을 신청하면/,
  ownershipGroup: /이 글은 내 글이다/,
  ownershipScale: "1 전혀 아니다 – 5 매우 그렇다", // the ownership item's only description (results v4)
  // Reason as multiple choice (required) + "기타" text + optional free text (lead decision 4).
  preReasonGroup: "기여도를 그렇게 판단한 이유는? (여러 개 선택 가능)",
  postReasonGroup: "지금 생각하는 기여도의 이유는? (여러 개 선택 가능)",
  reasonOptions: {
    idea_topic: "처음 아이디어·주제를 내가 정했다",
    wrote_most: "문장 대부분을 내가 직접 썼다",
    selected_arranged: "AI 문장을 내가 고르고 배치했다",
    edited_ai: "AI 문장을 내가 고쳤다",
    directed_by_prompts: "요청(프롬프트)으로 내용과 흐름을 내가 정했다",
    ai_wrote_most: "AI가 쓴 문장이 많다",
    other: "기타 (직접 입력)",
  },
  reasonOther: "기타 이유", // text input shown with "기타"
  reasonNote: "더 하고 싶은 말이 있으면 적어 주세요 (선택)", // free text, stored in `reason`
  // The AI's share (lead decision 3), in its own section away from "내 기여도".
  aiPct: "AI의 기여도는 몇 %라고 생각하나요?", // PercentField label
  coauthorGroup: /이 글을 발표할 때 AI를 공동 저자로 표기해야 한다/,
  preSections: ["내 기여도", "저작권 등록", "AI의 몫"], // section headings (h2), in order
  postSections: ["생각이 바뀌었나요", "저작권 등록", "AI의 몫", "4분면", "AI 글과 비교", "의견 (선택)"], // "AI 글과 비교" only with a solo draft
  sectionDone: "응답 입력 완료", // badge next to a section heading once its required items are answered

  // results (v9, from the seungwoo-rubric-copyright preview's results v1): ① 결과 ② 내 예상과 비교 ③ AI 단독 초안 비교 ④ 왜 이렇게 나왔나요? ⑤ 작성 기록
  resultHeading: (word: string) => `이 글은 「${word}」이에요`, // ① h1
  verdictLabel: "잠정 결론", // ① label above the h1 (as in the earlier rubric-copyright screens), so the verdict never reads as final
  resultsSections: ["내 예상과 비교", "AI 단독 초안 비교", "왜 이렇게 나왔나요?", "작성 기록"], // h2s under ①, in order (④ ⑤: hidden h2 next to the fold)
  compareList: "내 예상과 기준 비교", // ② the bars' list
  compareProvisional: "글자 비율과 저작권 기준은 모두 연구용 임시 지표예요.", // ② next to the VerificationBadge
  resultRange: (range: string) => `저작권 기준으로 내 글로 인정될 부분 ${range}`,
  compareHeading: "내 예상과 비교",
  compareBars: ["내가 고른 기여도", "글자 비율", "저작권 기준"],
  guessLine: (mine: string, rule: string) => `내 예상: ${mine} → 기준 결과: ${rule}`,
  guessSame: "내 예상과 같아요", // check icon's name when the two are equal
  selfVsRange: {
    smaller: "내 생각보다 내 몫이 작게 나왔어요.",
    similar: "내 생각과 비슷하게 나왔어요.",
    larger: "내 생각보다 내 몫이 크게 나왔어요.",
  },
  soloIntro: "같은 주제로 AI 혼자 글을 쓰게 해 봤어요.",
  soloPurpose: "두 글을 비교하면 AI 혼자서도 쓸 수 있는 부분과 나 때문에 생긴 부분을 나눠 볼 수 있어요.",
  uniqueLabel: "내 글에만 있는 것:",
  whyToggle: "왜 비교하나요?",
  soloRead: "읽어봤어요",
  readFirst: "위의 AI 단독 초안 비교를 읽고 ‘읽어봤어요’를 누르면 넘어갈 수 있어요.", // under 후속 평가하기 until pressed // ③ end button (rehearsal 2026-12-01): disabled with a check once pressed
  whyText:
    '위의 글자 비율은 "누가 타자를 쳤는지"만 세요. 하지만 저작권은 "사람의 생각과 개성이 드러났는지"를 봐요. 내가 직접 쳤어도 AI가 혼자 쓸 수 있는 문장이면 내 개성이 적고, AI가 다듬었어도 내 기억에서 나온 장면이라면 내 기여예요.',
  whyNote: "AI는 쓸 때마다 글이 조금씩 달라져요. 이 비교는 참고용이고, 저작권 등록 기준은 아니에요.",
  detailsFold: "왜 이렇게 나왔나요?", // ④, open at first
  logFold: "작성 기록", // ⑤, open at first

  // results → re-assessment (POST) → done
  copyrightHeading: "저작권 등록 기준으로 본 내 글",
  // Note under the word marks (④): how "AI 글을 사람이 고침" is counted, by the session's results version.
  provNote: 'AI 글자를 직접 지우거나 고치거나 그 사이에 글을 넣은 경우만 "AI 글을 사람이 고침"으로 셉니다.', // results v8 and later (narrower prov rule)
  provNoteOld: '이 표시는 같은 AI 답에서 넣은 문장 옆에 직접 쓰면, 그 답에서 넣은 문장을 모두 "AI 글을 사람이 고침"으로 셉니다.', // sessions before results v8
  copyrightSource: "문화체육관광부·한국저작권위원회 「생성형 AI 활용 저작물의 저작권 등록 안내서」(2025)를 따랐어요.",
  copyrightDisclaimer: "최종 판단은 법원이 해요. 이 결과는 안내서 기준에 따른 연구용 잠정 계산이에요.",
  rangeText: /잠정 인정 문장 비율 최소 \d+% – 최대 \d+%/,
  // Verdict bar (results v4): three words over the range, the current one emphasized.
  verdictWords: { ai: "AI 글", half: "반반", mine: "내 글" },
  verdictReasons: {
    mine: "사람이 직접 쓴 문장만으로도 절반이 넘어요.",
    ai: "고치거나 다듬은 문장까지 모두 인정해도 절반이 안 돼요.",
    half: "AI가 고치거나 다듬은 문장을 어떻게 보느냐에 따라 달라져요.",
  },
  // Text alternative of the bar, e.g. verdictAlt("반반", "0–100%").
  verdictAlt: (word: string, range: string) => `잠정 결론: ${word}. 인정될 수 있는 문장은 ${range}.`,
  verdictQuadrantNote: "4분면은 최소·최대의 가운데 값으로 나눠요.",
  noSentences: "계산할 문장이 없어요.",
  sentenceTable: "문장별 출처",
  // Per-sentence verdict chip and its reason, by source.
  sentenceVerdicts: {
    human: ["인정", "내가 직접 쓴 문장이에요."],
    ai_verbatim: ["인정 어려움", "AI가 쓴 문장을 그대로 넣었어요."],
    ai_edited: ["판단 필요", "AI 문장을 고쳤어요. 얼마나 바꿨는지에 따라 달라져요."],
    human_polished: ["판단 필요", "내 문장을 AI가 다듬었어요. 내 표현이 많이 남아 있으면 인정돼요."],
  },
  // Results v6 (analysis copyright-analysis-v4): an AI sentence the writer only trimmed is AI를 고침,
  // with a small note next to the badges and its own reason.
  sentenceDeletedNote: "일부 지움",
  sentenceDeletedReason: "AI 문장에서 일부를 지웠어요. 지운 것도 고친 것으로 봐요. 얼마나 바꿨는지에 따라 달라져요.",
  // Analysis copyright-analysis-v5: an AI 그대로 sentence a polish of the writer's text wrote new
  // (the writer's original text is not in it) has its own reason.
  sentenceNewInPolishReason: "AI가 다듬으면서 새로 쓴 문장이에요.",
  criteriaToggle: "어떤 기준으로 판단했나요?", // Collapsible around the guide table, closed at first
  guideTable: "안내서 기준 요약",
  metricTable: "기록 지표",
  soloHeading: "AI 단독 초안 비교",
  soloMine: "내가 AI와 함께 쓴 글",
  soloAi: "AI가 혼자 쓴 글",
  soloAiCaption: "내 주제·요청·글자 수·형식만 받고, 내 글은 보지 않고 쓴 글", // results v9 (and v5–v8: {{form}} too)
  soloNote: "AI에게는 주제, 과제 문구, 내가 AI에게 한 요청, 내 글의 글자 수와 형식(예: 수필·에세이, 1인칭)만 주었어요. 내 글은 형식을 알아보는 데만 따로 쓰고, 초안을 쓸 때는 보여 주지 않았어요.", // what the solo prompt got (results v5: also {{form}})
  soloNoteV4: "AI에게는 주제, 과제 문구, 내가 AI에게 한 요청과 내 글의 글자 수만 주었어요. 내가 쓴 글은 보여 주지 않았어요.", // results v4 sessions ({{instructions}}, {{text_chars}})
  soloNoteOld: "AI에게는 주제와 과제 문구만 주었어요.", // sessions before results v4
  soloLead: "내용이 다른 부분은 AI가 혼자서는 쓰지 않은 내 생각일 수 있어요.", // the earlier screens' v5 lead, not shown here
  soloButtonLabel: "AI 혼자 쓴 글", // buttons.yaml label of id solo (never shown while writing)
  soloDifferenceGroup: /두 글이 얼마나 다르다고 느끼나요/,
  reassessButton: "후속 평가하기", // preview v5 (was 재평가하기)
  postEyebrow: "후속 평가", // old label above the POST title; removed in preview v5 (the step text says it)
  postUnchanged: "그대로예요",
  postRating: "지금 생각하는 내 기여도", // PercentField label
  postSubmit: "제출하기",
  postBack: /결과 다시 보기/, // POST back to results (useResearchFlow().back)
  quadrantGroup: /4분면에서 내 글의 위치를 골라 주세요/, // POST only: the participant's own cell
  quadrantHint: "결과 화면에서 본 내용을 떠올려 골라 주세요.",
  // Accessible name of each cell (radio in POST, list entry on the done screen): both axes in words.
  quadrantCells: {
    aligned_high: "둘 다 높음: 내 글로 인정될 문장의 비율이 절반 이상이고, 내 글이라고 느끼는 정도가 4–5",
    over_attribution: "내 글 점수만 높음: 내 글로 인정될 문장의 비율이 절반 미만이고, 내 글이라고 느끼는 정도가 4–5",
    under_attribution: "인정 문장만 많음: 내 글로 인정될 문장의 비율이 절반 이상이고, 내 글이라고 느끼는 정도가 1–3",
    aligned_low: "둘 다 낮음: 내 글로 인정될 문장의 비율이 절반 미만이고, 내 글이라고 느끼는 정도가 1–3",
  },
  // The short name drawn in each cell.
  quadrantNames: {
    aligned_high: "둘 다 높음",
    over_attribution: "내 글 점수만 높음",
    under_attribution: "인정 문장만 많음",
    aligned_low: "둘 다 낮음",
  },
  // Axis titles, their notes and ticks as drawn (preview v5 wording), POST item and done screen.
  quadrantAxes: [
    "내 글로 인정될 문장의 비율",
    "직접 쓴 문장은 1개, AI 문장을 고쳤거나 AI가 다듬은 내 문장은 0.5개로 센 비율",
    "내 글이라고 느끼는 정도",
    "'이 글은 내 글이다' 응답 점수(1–5) 기준",
    "절반 이상",
    "절반 미만",
    "1–3",
    "4–5",
  ],
  // Screen-reader sentence for both axes (the drawn axis titles are aria-hidden).
  quadrantAxesText:
    "세로 축은 내 글로 인정될 문장의 비율로, 직접 쓴 문장은 1개, AI 문장을 고쳤거나 AI가 다듬은 내 문장은 0.5개로 센 비율이에요. 가로 축은 내 글이라고 느끼는 정도로, '이 글은 내 글이다' 응답 점수(1–5) 기준이에요.",
  oldQuadrantAxes: ["저작권 등록 기준으로 인정될 문장", "'내 글이다' 점수"], // before preview v5; never shown
  doneHeading: /고마워요/,
  newWriting: "새 글 쓰기",
  quadrantHeading: "4분면에서 본 내 글 (후속 평가 기준)", // done screen, after POST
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
  unverified: "검증 전 잠정 값", // SDK VerificationBadge before the replay check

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
