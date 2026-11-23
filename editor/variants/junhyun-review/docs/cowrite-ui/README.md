# CoWrite 참가자 화면 비교

모든 캡처는 Chrome에서 실행한 합성 세션입니다. 레퍼런스는 같은 main의 `rubric-copyright`입니다. 화면마다 연구 문항·척도·역할과 공개 조건이 다릅니다.

| 화면 | CoWrite 공통점 | Chapter에서 유지한 조작 |
|---|---|---|
| 시작 | 로고, 중립 테마, 가운데 카드, 제목·설명·입력·주요 버튼 | 주제·키워드·의도, 글자 수와 역할 안내, 별도 Judge 동의 |
| 글쓰기 | 왼쪽 종이 카드, 오른쪽 도구 카드, 상단 사용자·저장 상태, 하단 글자 수·제출 | Tab으로 이어쓰기 요청, 화면 키보드에 대응하는 모바일 호출 |
| AI 제안 | 본문 근처의 선택 가능한 제안과 상태 안내 | 최대 다섯 후보, 방향키·Enter·Esc·Shift+Tab |
| PRE·POST | 560px 읽기 폭, 질문 그룹 경계, 완료 상태, 누락 및 오류 안내 | 기존 질문 순서와 척도, 선택하지 않은 초기 기여도 |
| Chapter·Replay | 760px 결과 열, 본문·재생·근거 묶음과 진행 상태 | 평가 전에 제공하는 근거와 접힌 상세 기록, 저장된 평가 표시 |
| Results·Judge | 결과 카드, 본문 근거, 작성 기록과 상세 분석 | 출처·수락률, 공개 대상 B군의 익명 네 평가 슬롯과 실패·누락 표시 |
| 완료 | 가운데 카드, 저장 확인, 새 글 CTA | POST 저장 이후 완료 표시 |

## 비교 캡처

| rubric-copyright, 1440×900 | junhyun-review, 1440×900 |
|---|---|
| [글쓰기](rubric-writing-desktop.png) | [글쓰기](chapter-writing-desktop.png) |

| rubric-copyright, 390×844 | junhyun-review, 390×844 |
|---|---|
| [PRE](rubric-pre-mobile.png) | [PRE](chapter-pre-mobile.png) |

[390px Chapter Replay](chapter-replay-mobile.png) · [Judge 동일 점수 마커](judge-overlap.png)

1280×800과 320×720도 같은 흐름에서 확인했습니다. 전체 페이지 캡처는 뷰포트보다 세로로 길 수 있습니다. Chrome의 모바일 크기와 터치를 사용하며 iOS/Android 실기기 키보드 검증과는 범위가 다릅니다.

일반 세션의 화면 캡처는 `editor/`에서 `PR32_UI_CAPTURE=/절대경로 pnpm e2e junhyun-review --mock`로 재현할 수 있습니다. Judge는 격리된 테스트 테이블을 만드는 `e2e/capture-pr53.sh`의 합성 공개 경로를 사용합니다.
