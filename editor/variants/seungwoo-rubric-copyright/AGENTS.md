# seungwoo-rubric-copyright

> 작업 규칙과 안내: `editor/variants/AGENTS.md` (바꿔도 되는 것, 꼭 지킬 연구 조건, 막혔을 때). 이 파일은 내 변형의 노트입니다.

`rubric-copyright`(결과 v6)를 복사해 만든 새 변형입니다. `rubric-copyright`는 그대로 두고, 팀원 의견(팀장 승인)을 이 변형에만 넣었습니다. 글쓰기 화면·버튼(`chat`·`refine`·`solo`)·프롬프트·형식 분류(`{{form}}`)·인용 빼기(`quote-strip-v1`)·분석 `copyright-analysis-v5`(아래)·120–700자·모델 선택·완료 화면(4분면)은 `rubric-copyright`와 같습니다.

## 아이디어 (한두 줄)

`rubric-copyright`와 같은 과제로 쓴 뒤, 결과 화면에서 "내 예상"(PRE에서 고른 기여도와 저작권 등록 예상)을 기준 결과와 바로 나란히 보여 줍니다. 이유는 고정 선택지로 모으고, 내 몫과 AI 몫을 따로 묻습니다.

기준: 문화체육관광부·한국저작권위원회, 「생성형 인공지능 활용 저작물의 저작권 등록 안내서」(2025.6). 법적 판단은 법원이 하고, 이 도구는 연구용 잠정 계산만 보여 줍니다.

## 가설: 이 변형을 쓰면 사용자는 자기 기여를 어떻게 느낄 것인가

- `rubric-copyright`의 가설(과대 귀속, POST에서 기준 쪽으로 이동)과 같습니다.
- 내 예상과 기준 결과를 나란히 보면, POST의 기여도·등록 예상이 `rubric-copyright`보다 기준 쪽으로 더 많이 움직일 것이다(대신 PRE 값에 끌리는 기준점 효과도 섞임. 그래서 따로 분석).
- 내 기여도와 AI 기여도를 따로 물으면 합이 100이 아닌 사람이 있을 것이다(`pct_sum_*`).

## 연구 조건 (이 변형만의 것)

| 항목 | 내용 |
|---|---|
| E1–E5 | `rubric-copyright/AGENTS.md`의 과제(E1), 대화·다듬기 프롬프트(E2), 버전 기록(E3), AI 단독 초안(E4, 겹침 점수는 코더 시트에만), 네 칸(E5)을 그대로 물려받음. 저작권 변형 목록 `COPYRIGHT_VARIANTS`(서버 `app/protocols.py`, SDK `protocols.ts`)에 이 변형이 있어 120–700자(`NO_SEED_SUBMIT`)와 코더 시트(`pnpm copyright-sheet`, 세션 시트 `variant` 열로 구분)가 같게 동작 |
| PRE·POST 공통 | 저작권 등록 예상 앞의 문장 "저작권 등록은 사람이 창작한 부분에만 인정돼요."를 뺌(팀장 결정 1). 묶음은 PRE "내 기여도"·"저작권 등록"·"AI의 몫", POST "생각이 바뀌었나요"·"저작권 등록"·"AI의 몫"·"4분면"·"AI 글과 비교"(초안이 있을 때만)·"의견 (선택)" |
| PRE 안내 | 페이지 안내 문장 "결과 페이지에서 실제 AI 사용 기여도를 보여드릴 예정이니, 지금은 느낌대로 골라 주세요!"(팀장 결정 2. `rubric-copyright`는 "결과를 보기 전에 느낌대로 골라 주세요. 정답은 없어요."). `check-rules`에 이 문장 검사가 없어 예외는 필요 없었음. 승인된 문구 예외: SPEC 6("'기여도'는 자기평가 문항에만", 결과는 "검증된 기여도 측정이 아님")과 달리 결과 화면이 "실제 AI 사용 기여도"를 보여 준다고 안내함(팀장이 정한 문장 그대로). 결과 화면 자체는 측정값에 "기여도"를 쓰지 않고(② 목록 이름 "내 예상과 기준 비교"), 임시 지표·검증 상태를 함께 보여 줌(②) |
| AI의 몫 (필수, PRE·POST) | "AI의 기여도는 몇 %라고 생각하나요?"(SDK `PercentField`, 값 없이 시작, `ai_pct` 0–100 정수)와 "이 글을 발표할 때 AI를 공동 저자로 표기해야 한다"(1–5, 설명 "1 전혀 아니다 – 5 매우 그렇다", `coauthor`). "내 기여도"와 다른 묶음("AI의 몫")에 두고 사이에 "저작권 등록" 묶음이 있어 바로 100−x로 답하지 않게 함(팀장 결정 3) |
| 이유 (PRE·POST) | 여러 개 고르기(Astryx `CheckboxList`, 하나 이상 필수, `reason_tags`). 제목 PRE "기여도를 그렇게 판단한 이유는? (여러 개 선택 가능)", POST "지금 생각하는 기여도의 이유는? (여러 개 선택 가능)". 선택지(고정 코드): 처음 아이디어·주제를 내가 정했다(`idea_topic`), 문장 대부분을 내가 직접 썼다(`wrote_most`), AI 문장을 내가 고르고 배치했다(`selected_arranged`), AI 문장을 내가 고쳤다(`edited_ai`), 요청(프롬프트)으로 내용과 흐름을 내가 정했다(`directed_by_prompts`), AI가 쓴 문장이 많다(`ai_wrote_most`), 기타 (직접 입력)(`other`). "기타"를 고르면 "기타 이유" 칸이 나타나고 필수(앞뒤 공백을 SDK `trimReasonOther`로 지운 뒤 1–200자, `reason_other`. 서버·mock이 같은 공백 목록을 씀). 그 아래 "더 하고 싶은 말이 있으면 적어 주세요 (선택)"은 예전 `reason` 칸에 저장(이 변형에서는 빈칸 허용, 서버는 `reason_tags`가 있을 때만 PRE `reason` 빈칸을 받음). 화면 문구는 이 변형(`Surveys.tsx` `REASON_LABELS`), 코드는 SDK `REASON_TAGS`(팀장 결정 4) |
| 결과 화면 순서 (결과 v1) | ① 결과 ② 내 예상과 비교 ③ AI 단독 초안 비교 ④ 왜 이렇게 나왔나요? ⑤ 작성 기록, 그다음 "후속 평가하기"(팀장 결정 5. 미리보기 v5에서 "재평가하기"를 바꿈). 화면 순서(PRE → 결과 → POST → 완료)는 SDK `useResearchFlow()` 그대로 |
| ① 결과 | 제목(h1) "이 글은 「내 글/반반/AI 글」이에요"(결론 규칙은 `rubric-copyright`의 `verdictOf`: 최소 ≥ 50%면 내 글, 최대 < 50%면 AI 글, 그 밖은 반반). 제목 위 라벨은 `rubric-copyright`처럼 "잠정 결론"(결론이 확정처럼 읽히지 않게. 계산 전·문장이 없을 때는 "결과"), "저작권 기준으로 내 글로 인정될 부분 60–80%"(화면 범위 형식은 `rubric-copyright`의 `rangeWords`: 같으면 "70%"), 결론 막대와 이유 한 줄, 면책 배너(SDK `COPYRIGHT_DISCLAIMER_KO`, 불러오는 중·오류일 때도 보임) |
| ② 내 예상과 비교 | 가로 막대 세 개: "내가 고른 기여도"(PRE `self_pct`), "글자 비율"(서버 공식 지표 `metrics.text_source.human_pct`, ④의 "텍스트 출처 비율"과 같은 값), "저작권 기준"(잠정 범위를 띠로). 그 아래 "저작권 등록 예상" 줄 "내 예상: <PRE 예상> → 기준 결과: <규칙 결과>", 둘이 같으면 체크 아이콘(Astryx `Icon` `check`, 이름 "내 예상과 같아요"). 규칙 결과는 SDK `registrationByRange`(최대 0 → 불인정, 최소 1 → 전체 인정, 그 밖 일부 인정). 한 문장은 SDK `selfVsRange`(화면에 보이는 반올림 %로 비교): PRE 기여도 > 최대 "내 생각보다 내 몫이 작게 나왔어요.", 최소–최대(양 끝 포함) "내 생각과 비슷하게 나왔어요.", < 최소 "내 생각보다 내 몫이 크게 나왔어요." PRE 값은 서버에서 읽음(`survey.getPre`, `GET /sessions/{sid}/survey/pre`, 계약 2.21.0). 막대 바로 아래 SDK `VerificationBadge`(④와 같은 상태, 예: "검증 전 잠정 값")와 "글자 비율과 저작권 기준은 모두 연구용 임시 지표예요.", 글자 비율이 어절 기준이라는 설명: 공식 지표가 처음 보이는 곳에서도 SPEC 6의 "임시 지표, 검증 전" 틀을 지킴(고정 제목·안내 문구는 ④에 그대로). 저작권 분석을 불러오지 못하면 경고 배너와 "다시 불러오기"(막대 둘만 보이는 이유를 알림). 목록 이름 "내 예상과 기준 비교". 막대는 Astryx에 맞는 부품이 없어(ProgressBar는 진행률이고 범위를 못 그림) `div`를 `globals.css`에서 토큰 색으로만 그리고 스크린리더에서 숨김(이름·값 글자가 대신함). 결론 막대처럼 검사 대상 요소가 아니어서 `ASTRYX_RAW_ALLOWED`에 넣지 않음 |
| PRE 값 보여 주기 (7.5 예외) | 루트 `AGENTS.md` 7.5 "POST에서 PRE 값을 보여 주지 않음"의 이 변형만의 예외(팀장 승인, 안 A): 결과 화면(POST 전)에서 PRE의 기여도와 등록 예상을 보여 줌. POST가 PRE 값에 끌릴 수 있음(기준점 효과)을 받아들이고, 분석 때 이 변형은 `rubric-copyright`와 따로 봄. POST 화면 자체는 PRE 값을 채우거나 보여 주지 않음(슬라이더는 값 없이 시작). **PRE도 `rubric-copyright`와 비교할 수 없음**: PRE 안내 문장이 결과에서 "실제 AI 사용 기여도"를 보여 준다고 미리 알리고(답에 영향), 등록 예상 앞 규범 문장이 없고, `ai_pct`·`coauthor` 문항이 사이에 있고, 이유가 자유 글이 아니라 "AI가 쓴 문장이 많다"를 포함한 고정 선택지임. 그래서 PRE·POST 모두 이 변형만 따로 분석하고 두 변형을 합치지 않음. PRE를 다시 읽는 SDK 함수(`survey.getPre`, `api.getSurveyPre`)는 `check-rules.mjs`의 `PRE_SHOWN_ON_RESULTS`(팀장만 추가)에 있는 변형만 쓸 수 있음(`pnpm check` `[연구]`) |
| ③ AI 단독 초안 비교 | "같은 주제로 AI 혼자 글을 쓰게 해 봤어요.", `rubric-copyright` v5의 사실 안내 문장(주제, 과제 문구, 내 요청, 글자 수와 형식만 줌), "두 글을 비교하면 AI 혼자서도 쓸 수 있는 부분과 나 때문에 생긴 부분을 나눠 볼 수 있어요.", 두 글 나란히(AI 글 캡션 "내 주제·요청·글자 수·형식만 받고, 내 글은 보지 않고 쓴 글": 사실 안내와 같은 범위), "내 글에만 있는 것: w1 · w2 · …"(SDK `uniqueWords`, AI 호출 없음: 낱말을 나눠 문장부호·고정 조사·어미 목록 `UNIQUE_WORD_SUFFIXES`를 떼고, 2자 이상 어간 중 단독 초안과 주제에 없는 것, 처음 나온 순서, 중복 없이 최대 8개, 방법 `unique-words-suffix-v2`(미리보기 v2부터: 동사·형용사·부사 어미로 끝나는 낱말(`UNIQUE_WORD_PREDICATE_ENDINGS`)과 흔한 말(`UNIQUE_WORD_STOPWORDS`, 우리·그·함께 등)은 빼고, 와/과로 끝나는 명사(청기와·사과·결과 등)에서는 와/과를 떼지 않음. v1은 "청기 · 차려 · 주셨 · 우리"처럼 잘린 낱말이 섞였음). 없으면 줄을 숨김). AI가 쓴 요약 문장은 없음. `rubric-copyright` v5의 "내용이 다른 부분은 …" 문장은 목적 문장과 겹쳐 뺌. 접기 "왜 비교하나요?"(처음엔 닫힘): 글자 비율과 저작권 기준의 차이 설명, 정보 아이콘과 "AI는 쓸 때마다 글이 조금씩 달라져요. 이 비교는 참고용이고, 저작권 등록 기준은 아니에요." |
| ④ 왜 이렇게 나왔나요? | Astryx `Collapsible`, 처음엔 열림(닫을 수 있음). 접기 단추 안에는 제목 요소를 둘 수 없어서, 같은 글자의 h2를 스크린리더용으로(Astryx `VisuallyHidden`) 따로 두어 ②·③과 같은 단계의 제목이 됨(구역 이름도 이 h2). SDK 고정 결과(제목 "텍스트 출처 비율 (임시 지표)"·안내 문구·`VerificationBadge`·`ProvenanceLegend`·`ProvenanceText`), 잠정 인정 문장 비율 최소–최대와 뜻, "4분면은 최소·최대의 가운데 값으로 나눠요.", 문장별 표(판단 배지, 일부 지움), K4, 요청 수, 접힌 기준 표 "어떤 기준으로 판단했나요?", 면책 문구 |
| ⑤ 작성 기록 | Astryx `Collapsible`, 처음엔 열림(④처럼 스크린리더용 h2): SDK 지표 표(8줄, 문구 그대로) |
| 진행 표시 (미리보기 v5) | 단계 화면마다 맨 위에 작은 글 "N/4 · <단계>"와 Astryx `ProgressBar`(`ui.tsx` `StepProgress`): 1/4 글쓰기(주제·글쓰기 화면), 2/4 자기평가(PRE), 3/4 결과 보기(결과), 4/4 후속 평가(POST), 완료 화면은 숫자 없이 "완료"(막대 가득). 막대 이름 "진행 N/4 단계"(완료는 "진행 완료"), 값 글자는 단계 이름(완료는 "모든 단계를 마쳤어요"). 보이는 글은 스크린리더에서 숨겨 두 번 읽지 않게 함. 글쓰기 화면에서는 본문 카드 안 맨 위(출처와 무관, `expectProvenanceHidden` 그대로). 불러오기 실패 화면("글을 열지 못했어요", "결과를 불러오지 못했어요.")에도 같은 단계로 보임(잠깐 뜨는 불러오는 중 화면에는 없음) 자기평가·후속 평가 화면 제목 위의 라벨("자기평가", "후속 평가")은 진행 표시와 겹쳐서 뺌 |
| 4분면 축 문구 (미리보기 v5) | 세로 축 "내 글로 인정될 문장의 비율", 설명 "직접 쓴 문장은 1개, AI 문장을 고쳤거나 AI가 다듬은 내 문장은 0.5개로 센 비율"(눈금 절반 이상/절반 미만). 가로 축 "내 글이라고 느끼는 정도", 설명 "'이 글은 내 글이다' 응답 점수(1–5) 기준"(눈금 1–3 / 4–5). 칸 이름은 그대로. 세로 값은 SDK `ownershipCell`이 쓰는 잠정 범위의 가운데 값 (최소 + 최대) / 2와 같음: 최소는 직접 쓴 문장(`human`)만, 최대는 AI를 고침(`ai_edited`)·내 글을 AI가 다듬음(`human_polished`)까지 센 비율이므로 가운데 값 = (`human` + ½ × (`ai_edited` + `human_polished`)) / 전체 문장 수, 기준 `GUIDE_HIGH_MIDPOINT` 0.5. 칸마다의 스크린리더 문장도 새 축 이름(예: "둘 다 높음: 내 글로 인정될 문장의 비율이 절반 이상이고, 내 글이라고 느끼는 정도가 4–5"), 두 축 설명은 POST 항목의 설명(`aria-describedby`)과 완료 화면의 숨긴 글로 읽힘. 완료 화면 제목 "4분면에서 본 내 글 (후속 평가 기준)" |
| 버전 기록 (E3) | `results_ui_version` = `seungwoo-rubric-copyright-results-v1`(`app/Topic.tsx`). 단독 초안 안내 문장·캡션은 이 버전을 `rubric-copyright` v6과 같게 읽음(`Solo.tsx` `resultsVersion`: `seungwoo-…-vN` = rubric v(5+N)). 분석·루브릭·과제 버전은 `COPYRIGHT_STUDY_VERSIONS` 그대로 |

## 디자인

Astryx 0.7.10(neutral) 컴포넌트로 만듭니다(`editor/variants/AGENTS.md` 4장). 이유 선택은 `CheckboxList`(긴 문구가 잘리지 않게 글자 노드 라벨), 기타 이유는 `TextInput`, 접기는 `Collapsible`, 아이콘은 Astryx `Icon`(이모지 없음). 비교 막대·결론 막대는 `globals.css`의 토큰 색 `div`. 390px에서 가로 스크롤 없음. 예외 요청: (없음)

## 바꾼 것 (화면 / 버튼 / 프롬프트 / 지표)

- 결과 v1(이 변형의 첫 버전): `rubric-copyright` 결과 v6에서 위 표의 PRE·POST 항목과 결과 화면 ①–⑤를 바꿈. 버튼·프롬프트·분석은 그대로.
- 화면 파일: `Surveys.tsx`(새 항목, 이유 선택), `Results.tsx`(①–⑤ 배치, 분석과 PRE를 한 번씩 불러옴), `Copyright.tsx`(① `VerdictSummary`, ④ `CopyrightDetails`), `Compare.tsx`(②, 새 파일), `Solo.tsx`(③), `Topic.tsx`(버전). `Writer.tsx`(미리보기 v5의 진행 표시 빼고)·`buttons.yaml`(첫 줄 주석만)은 `rubric-copyright`와 같음. `Quadrant.tsx`는 미리보기 v5부터 축 문구와 완료 화면 제목이 다름.
- 분석 `copyright-analysis-v5`(팀장 승인, `rubric-copyright`와 같이. 결과 화면 버전 `seungwoo-rubric-copyright-results-v1`은 그대로): 다듬기가 내 글을 늘려 새로 쓴 문장(내 원래 글이 남지 않은 문장)은 "내 글을 AI가 다듬음"이 아니라 "AI 그대로", ④ 문장 표의 이유는 "AI가 다듬으면서 새로 쓴 문장이에요."(직접 친 글자가 있으면 AI를 고침). ①의 범위·결론과 ②의 비교도 이 분류로 계산. 규칙과 기준값은 `rubric-copyright/AGENTS.md`의 같은 줄, 코더 시트 `provisional_detail`의 `ai_new_in_polish`.
- 미리보기 v5(팀장 승인, 결과 화면 버전 `seungwoo-rubric-copyright-results-v1` 그대로: 아래 예외): "재평가"를 "후속 평가"로 통일(결과 버튼 "후속 평가하기", POST 제목 위 라벨 "후속 평가"(전에는 "다시 평가"), 완료 화면 4분면 제목. 저장 필드 이름은 그대로), 단계 화면마다 진행 표시(위 표), 4분면 축 문구와 축 설명(위 표). 파일: `ui.tsx`(`StepProgress`), `Topic.tsx`·`Writer.tsx`·`Surveys.tsx`·`Results.tsx`·`page.tsx`(진행 표시), `Quadrant.tsx`(축 문구), `globals.css`(가로 축 설명 가운데 정렬), `e2e/`(문구와 진행·축 검사).
- 결과 화면을 바꾸면 `Topic.tsx`의 `RESULTS_UI_VERSION`을 올리고, `Solo.tsx`의 `resultsVersion`이 새 버전을 읽는지 확인합니다. 예외: 이 변형이 `main`에 합쳐지기 전(미리보기 `preview/seungwoo-rubric-copyright/<버전>`만 있는 동안)에는 결과 v1을 다듬는 중이므로 올리지 않습니다. 그동안의 세션은 미리보기 버전과 META `analysis_version`으로 구분합니다(분석 v5의 새 이유 문구가 이 경우). 합친 뒤에 결과 화면을 바꾸면 반드시 올립니다.

## 써본 소감

## 백엔드 요청

(없음. 필요한 계약 2.21.0 기능 — 새 설문 항목, `GET /sessions/{sid}/survey/pre`, `COPYRIGHT_VARIANTS`, `copyright-compare` — 은 같은 브랜치에서 SDK·서버에 더함)
