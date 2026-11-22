# rubric-copyright

> 작업 규칙과 안내: `editor/variants/AGENTS.md` (바꿔도 되는 것, 꼭 지킬 연구 조건, 막혔을 때). 이 파일은 내 변형의 노트입니다.

## 아이디어 (한두 줄)

AI와 대화하며 짧은 창작 이야기를 쓴 뒤, 참가자가 느끼는 "내 글" 정도와 기여도를 한국 저작권 등록 안내서 기준으로 잠정 계산한 결과와 비교합니다.

기준: 문화체육관광부·한국저작권위원회, 「생성형 인공지능 활용 저작물의 저작권 등록 안내서」(2025.6). 법적 판단은 법원이 하고, 이 도구는 연구용 잠정 계산만 보여 줍니다.

## 가설: 이 변형을 쓰면 사용자는 자기 기여를 어떻게 느낄 것인가

- 자유 프롬프트로 AI 문장을 골라 넣은 참가자는 안내서 기준(사람이 쓴 문장만 확실히 인정)보다 자기 기여를 높게 느낄 것이다(과대 귀속).
- 안내서 기준과 AI 단독 초안을 본 뒤(POST)에는 등록 예상과 소유감이 기준 쪽으로 움직일 것이다.

## 연구 조건 (이 변형만의 것)

| 항목 | 내용 |
|---|---|
| 과제 (E1) | 주제 화면에 "짧은 창작 이야기를 써 주세요. 인물·사건·전개·결말은 자유롭게 정해요." 주제는 자유. 문구와 과제 ID `creative-free-v1`을 세션 META에 기록(`COPYRIGHT_TASK`) |
| 글 길이 | 새 세션은 120–700자(세션 META에 `submit_min_chars: 120`, `submit_max_chars: 700` 저장, 서버 `NO_SEED_SUBMIT`). 이 값이 없는 예전 세션은 120–200자 그대로. 결과 v3부터 |
| 글쓰기 | 왼쪽 본문, 오른쪽 AI 대화(720px 이하에서는 본문 아래). 자유 요청(1~500자) → AI 답 2~4문장을 문장 카드로 → 카드마다 "본문에 넣기"(커서 위치, AI 출처로 기록). 본문을 선택하면 "이 부분 다듬기"(지시 + 본문 안 비교 후 바꾸기/그대로 두기). 쓰는 동안 출처는 보이지 않음 |
| 대화 프롬프트 (E2) | 바로 앞 글과 이야기 흐름에 이어지게, 키워드 나열 없이, 요청에 맞는 장면·전개를 문장으로 제안(`buttons.yaml`의 `chat`) |
| PRE·POST | 기존 기여도(`PercentField`)·이유에 더해 저작권 등록 예상(전체 인정 / 일부 인정 / 불인정, 앞에 중립 문장 "저작권 등록은 사람이 창작한 부분에만 인정돼요."만)과 "이 글은 내 글이다"(1~5). POST에 PRE 값은 보여 주지 않음. POST에만 필수 문항 "4분면에서 내 글의 위치를 골라 주세요"(`self_quadrant`, 계약 2.16.0, 아래 E5) |
| 결과 | SDK 고정 결과(출처 비율·범례·검증 배지·지표 표) 아래에 안내서 기준 잠정 계산: 문장별 출처 표(직접 씀 / AI 그대로 / AI를 고침 / 내 글을 AI가 다듬음), 잠정 인정 문장 비율 범위(최소 = 직접 쓴 문장, 최대 = 고친 AI 문장과 AI가 다듬은 내 문장까지), K4(골라서 배열) 힌트, 요청 수, 기준 요약, 면책 문구(SDK `COPYRIGHT_DISCLAIMER_KO` 하나) |
| 안내서 쪽 번호 | SDK `COPYRIGHT_GUIDE`의 쪽 번호는 팀장이 2025.6 PDF(저작권관계자료 2025-02, 인쇄된 쪽 번호)로 대조함. `COPYRIGHT_GUIDE_PAGES_CHECKED`에 `{ by, date, edition }`이 있어 결과 화면에 "쪽" 열이 나오고, 코더 시트 README에 확인한 사람·날짜가 들어감. 쪽 번호를 바꾸면 다시 `null`로 두고 대조한 뒤 채움(그동안은 열을 숨기고 README에 "아직 대조하지 않음" 표시). 확인: leo-im, 2026-11-22 |
| AI 단독 초안 (E4) | PRE 저장 뒤 결과 화면에서 한 번, 같은 주제와 과제 문구만으로 AI가 쓴 이야기(`solo`, `phase: review`). 모델은 참가자가 글쓰기에서 고른 모델(SDK `sessionModel`: 이 세션의 마지막 글쓰기 AI 요청의 모델, 없으면 모델 선택 칸의 값. 모델 선택이 꺼진 환경에서는 서버 기본 모델). 실제로 쓴 모델은 요청 기록의 `model_id`·`model_choice`. 쓰는 동안은 요청할 수 없음(버튼 없음, 서버도 거절). 내 글과 나란히 보여 줌. POST에 "두 글이 얼마나 다르다고 느끼나요?"(1 거의 같다 – 5 완전히 다르다, `solo_difference`). 초안을 받지 못한 세션은 이 문항을 묻지 않음 |
| 겹침 점수 (E4) | 3글자 Jaccard, 최장 공통 부분 문자열 비율은 코더 시트(`pnpm copyright-sheet`)에만. 화면에 보이지 않음 |
| 네 칸 (E5) | 가로 "이 글은 내 글이다"(4 이상 = 높음, SDK `OWNERSHIP_HIGH_MIN`) × 세로 안내서 잠정 범위의 가운데 값((최소+최대)/2, 0.5 이상 = 높음, `GUIDE_HIGH_MIDPOINT`), 칸 이름은 SDK `OwnershipCell`(`ownershipCell()`). POST에서 참가자가 자기 칸을 고름: Astryx `RadioList`를 2×2로 배치(위 = 범위 넓음, 오른쪽 = 내 글이라고 느낌, 축 이름은 설명 문구에도), 칸 문구는 두 축을 그대로 말하는 중립 문장(과대·과소 귀속 같은 말은 화면에 쓰지 않음). PRE에는 없음. 계산된 칸은 POST 저장 뒤 완료 화면에서만, POST 소유감과 결과 화면과 같은 SDK 분석(`copyrightAnalysis`)의 범위로 계산해 "내가 고른 칸"과 함께 2×2 그림 + 글 목록으로 보여 줌(PRE 칸은 보이지 않음, 면책 문구 `COPYRIGHT_DISCLAIMER_KO`). 범위를 계산할 수 없으면 고른 칸만. 새로고침해도 서버에서 다시 읽음(`GET /sessions/{sid}/survey/post`, `post_done`에서만). 코더 시트에 `cell_pre_provisional`·`cell_post_provisional` 옆 `self_quadrant`·`quadrant_match`(고른 칸 = POST 계산 칸, 한쪽이 없으면 빈칸) |
| 버전 기록 (E3) | 세션을 만들 때 `results_ui_version`(`rubric-copyright-results-v3`, `app/Topic.tsx`), 분석·루브릭·과제 버전(`COPYRIGHT_STUDY_VERSIONS`)을 META에. 서버 안내문 버전은 AI 요청마다 `instruction_guard` |

## 디자인

Astryx 0.7.10(neutral) 컴포넌트로 만듭니다(`editor/variants/AGENTS.md` 4장). 색·분위기는 `app/globals.css`의 `[data-astryx-theme]`에서 바꿉니다. 예외 요청: (없음)

## 바꾼 것 (화면 / 버튼 / 프롬프트 / 지표)

- 버튼: `chat`(AI에게 요청, panel, 지시 필수), `refine`(이 부분 다듬기, replace, 지시 필수), `solo`(AI 혼자 쓴 글, review 단계, 결과 화면 전용). 과제 문구를 바꾸면 `buttons.yaml`의 두 프롬프트와 SDK `COPYRIGHT_TASK`를 함께 바꾸고 과제 버전을 올립니다.
- 화면: `Topic.tsx`(과제 문구, 버전 기록), `Writer.tsx`(대화 패널, 문장 카드, 다듬기), `Surveys.tsx`(등록 예상·소유감·두 글 비교·4분면 자기 위치), `Copyright.tsx`(안내서 기준 잠정 계산), `Solo.tsx`(AI 단독 초안 나란히 보기), `Quadrant.tsx`(POST 4분면 문항, 완료 화면의 4분면).
- 결과 화면을 바꾸면 `Topic.tsx`의 `RESULTS_UI_VERSION`을 올립니다.
- 관련 없는 요청의 고정 거절 답(SDK `INSTRUCTION_REFUSAL`, 서버와 같은 문장)은 문장 카드가 아님: 대화 패널에 "본문에 넣기" 없이 보이고, K4의 받은 카드 수에서 빠짐(`k4.refusals`, 분석 `copyright-analysis-v3`).
- 결과 화면 v2: 위쪽 어절 출처 표시 아래에 "같은 AI 답에서 넣은 문장 옆에 직접 쓰면 그 답의 문장을 모두 고침으로 셈, 문장별 출처는 아래 표" 안내. 표시와 비율 계산(서버 공식 지표)은 그대로.
- 결과 화면 v3: POST에 4분면 자기 위치 문항(필수), 완료 화면에 "내가 고른 칸"과 "계산된 칸"(POST 기준). 결과 화면(POST 전)은 v2와 같음. 분석 버전(`copyright-analysis-v3`)은 그대로(`copyrightAnalysis` 출력 모양이 바뀌지 않음).

## 써본 소감

## 백엔드 요청

(없음. 필요한 계약 2.15.0·2.16.0 기능은 같은 브랜치에서 SDK·서버에 더함)
