# 두 글쓰기 모드의 공통 설문 제안

대화형과 이어쓰기형의 자기 기여도, 판단 이유, 전체 글의 소유감 문항을 공통으로 제시한다. `common-authorship-v1`은 연구 도구 버전 제안이다. 이 PR에서 새 설문은 개발용 Mock에서 생성된 세션에만 적용한다. 운영 서버는 계약 2.25.0과 저장된 세션의 설문 규칙을 계속 사용한다. 화면 식별자, 기록, 결과 공개 자극과 최초 Judge 영수증은 유지한다.

## 구현한 결정

| 결정 | 적용 |
|---|---|
| 01 | SDK 진행률을 두 변형에서 사용한다. Chapter 평가·Replay와 #84 대기 관문은 2/4, 공식 결과는 3/4다. 신규 PRE 제목과 안내를 공유하고 참가자 ID를 헤더에 표시한다. |
| 02 | 새 설문은 무응답으로 시작하고 숫자 입력을 blur·Enter·제출 시 5% 단위로 확정한다. 기존 세션 및 SDK 기본값의 측정 해상도는 유지한다. |
| 03 | 두 시점 공통 복수 선택, 조건부 기타, 선택 자유서술을 쓴다. |
| 04 | 전체 글의 소유감 1(전혀 아니다)~5(매우 그렇다)를 직접 응답한다. 신규 이어쓰기 설문에서 저자 주장 문항을 빼고 과거 응답은 그대로 둔다. |
| 05 | 대화형의 등록 예상, 독립 AI 기여도, AI 공동 저자, POST 4분면·조건부 단독 초안 비교 문항을 유지한다. |
| 06 | 문항이 모두 채워지면 녹색 체크에 ‘응답 입력 완료’ 접근성 이름을 붙인다. 서버 저장 실패는 별도로 안내한다. |
| 07 | 신규 설문 PRE는 ‘다음’, POST는 ‘제출하기’를 사용한다. 남은 항목을 버튼 위에 표시하고 저장 완료 후에만 전환한다. |
| 08 | 공통 진행률과 제목 사이에 ‘← 글 다시 고치기’ 또는 ‘← 결과 다시 보기’를 표시한다. 기존 SDK 이동 정책과 study 재작성 금지를 유지한다. 글뭉치 내부 이동은 ‘이전 글뭉치’로 표기한다. |

## 이유 코드와 연구 해석

| 기존 코드 | 신규 코드와 문구 | 해석 |
|---|---|---|
| `idea_topic` | `idea_topic_self` · 아이디어와 주제를 내가 정했다 | ‘처음’이라는 시간 한정과 아이디어·주제 표현이 달라 버전별 비교 |
| `directed_by_prompts` | `content_flow_self` · 글의 내용과 흐름을 내가 정했다 | 프롬프트를 통한 지시로 범위를 한정하지 않음 |
| `wrote_most` | `sentences_self` · 문장을 내가 직접 작성했다 | 기존 ‘대부분’ 기준이 없음 |
| `selected_arranged` | `selected_ai_content` · AI가 제안한 내용을 내가 선택했다 | 배치 또는 문장으로 한정하지 않음 |
| `edited_ai` | `edited_ai_content` · AI가 작성한 내용을 내가 수정했다 | 문장보다 범위가 넓음 |
| `ai_wrote_most` | `many_ai_parts` · AI가 작성한 부분이 많다 | 문장보다 범위가 넓음 |
| `other` | `other` · 기타 | 선택 시 `reason_other`가 필요하며 버전별 의미를 보존 |

`reason`은 참가자가 선택적으로 직접 입력한 글이다. 선택 문구로 이 필드를 합성하지 않는다. 기존 코드와 새 코드는 귀속·번역 표에서만 대응시킨다.

전체 글 소유감은 문서 단위의 자기보고다. 분석은 설문 버전·모드·프로토콜을 유지하며, 순서척도의 PRE→POST 전이와 방향을 기술한다. 저자 주장 값은 소유감으로 변환하지 않는다. 글뭉치 단위 역방향 원점수는 그대로 내보낸다. 같은 방향으로 비교하는 분석이 필요한 경우 해당 역방향 루브릭의 변환을 `6 - 원점수`로 명시한다. 기존 분석·대시보드·Export는 변경하지 않는다. 새 세션을 운영에 추가할 때만 버전 인식과 결측 처리를 함께 검토한다.

## 팀장 인계용 계약 예시

세션 생성 당시 승인된 측정 도구를 META `survey_version`에 고정하고 세션 조회에 추가하는 방안을 제안한다. 이 버전은 `results_ui_version`과 독립이며 동일 UI에서 기존 세션을 재개할 수 있다. 생산 API 경로와 계약 번호 선택은 팀장 승인 사항이다. 아래 경로는 현재 격리 Mock에서만 구현했다.

```http
POST /sessions/{sid}/survey/unified/pre
{"self_pct":70,"ownership":4,"reason_tags":["idea_topic_self","other"],"reason_other":"직접 설명","reason":""}
→ 200 {"status":"pre_done"}

POST /sessions/{sid}/survey/unified/post
{"new_pct":75,"ownership":5,"reason_tags":["sentences_self"],"reason":"","liked":"","disliked":""}
→ 200 {"status":"post_done"}
```

대화형은 두 요청에 `registration_guess`(full/partial/none), `ai_pct`(독립 0~100, 5의 배수), `coauthor`(1~5)를 추가하고, POST의 `self_quadrant` 및 실제 단독 초안 이용 시 `solo_difference`를 유지한다. 기존 결과 화면의 PRE 열람 예외와 시각 기록을 보존한다. 이어쓰기형은 위 대화형 필드를 받지 않는다.

이번 제안에서는 새 POST의 `changed` 입력을 없애고 불변 PRE와 비교하여 `changed_computed`, `ownership_changed_computed`를 저장한다. 비교는 완료 후에만 읽으며 `difference_pp`, `ownership_difference`, 두 시점의 원 응답을 제공하고 기존 비교 열람 확인 경로를 유지한다. 새 계약에서 `author_claim`, 기존 이유 코드, 5의 배수가 아닌 퍼센트, 기타와 텍스트의 불일치는 400 사례로 검증한다. 기존 세션·기존 API의 author_claim 및 reason 유효성은 보존한다.

운영 추가 전에는 서버/Mock 공통 계약 사례, 소유자 인증, 이전 설문 버전 조회·재개, 동의 및 공개 관문, 불변 PRE, 중복 요청, Export와 연구 대시보드의 새 버전 처리에 대한 검증이 필요하다. #81의 참여 동의와 #84의 상태/최초 공개 처리에는 기존 계약을 사용한다.

## 로컬 검증 명령

```bash
# editor/에서
pnpm check
pnpm e2e junhyun-review --mock
pnpm e2e rubric-copyright --mock
# editor/variants/junhyun-review/에서
UNIFIED_SURVEY_CAPTURE=/path/to/output pnpm exec playwright test -c playwright.unified.config.ts
```

전용 브라우저 검사는 개발 빌드 두 개와 Playwright가 관리하는 메모리 Mock으로 실행한다. 합성 토큰과 합성 응답을 사용한다.
