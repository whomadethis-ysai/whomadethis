# seung-meta-template

> 작업 규칙과 안내: `editor/variants/AGENTS.md` (바꿔도 되는 것, 꼭 지킬 연구 조건, 막혔을 때). 이 파일은 내 변형의 노트입니다.

## 아이디어 (한두 줄)

Meta의 디자인 시스템 Astryx(https://github.com/meta/astryx, neutral 테마)로 화면을 처음부터 새로 만든 변형. 연구 흐름과 기록은 SDK 그대로.

## 가설: 이 변형을 쓰면 사용자는 자기 기여를 어떻게 느낄 것인가

익숙한 업무용 앱처럼 차분한 무채색 화면에서는 AI 도구가 "기능 패널"로 느껴져, 사용자가 AI 사용을 도구 사용으로 받아들이고 자기 기여를 더 높게 평가할 것이다.

## 바꾼 것 (화면 / 버튼 / 프롬프트 / 지표)

- 화면: 처음부터 새로 작성(지금 기본 틀 `_template`이 이 코드와 같음). Astryx 컴포넌트(TopNav, Card, Button, TextInput, TextArea, RadioList, Banner, Table, Heading, Text, VStack, Spinner) 사용.
  - 회색 바탕 위 흰 문서 카드(본문) + 오른쪽 AI 도구 카드 + 하단 고정 막대(글자 수, 제출).
  - AI 도구 아이콘 색은 Astryx 색상 세트(보라·파랑·시안·틸·초록).
  - SDK 색 변수를 Astryx neutral에 맞춤: 주요 동작 = 거의 검정(#1B1B1B), AI = 정보 파랑(#0067CE), 주의 = 빨강(#C0262C).
- 그대로 쓴 SDK 부분: 본문 에디터, 제안 검토(인라인 diff·결정 막대), 저장 상태, 기여도 슬라이더, 출처 표시·범례·검증 배지.
- 버튼·프롬프트·지표: 기본(`_template`)과 같음.
- 파일: `page.tsx`(화면 전환, SDK `useResearchFlow`), `providers.tsx`(Astryx 테마·한국어), `ui.tsx`(상단 막대·아이콘), 화면별 `Login`·`Topic`·`Writer`·`Surveys`·`Results`.

## 주의

- Astryx 0.7.10(베타)로 버전을 고정함. 올릴 때는 `pnpm check`와 이 변형의 E2E를 다시 돌릴 것.
- 글꼴은 Pretendard(한글). Astryx 기본 글꼴 Figtree는 외부(Google Fonts)에서 불러오므로 쓰지 않음(`theme-neutral/fonts.css`를 import하지 말 것).
- Astryx 스타일은 cascade layer 안에 있어서, 이 폴더의 `globals.css`와 SDK 스타일(레이어 없음)이 항상 우선함.

## 써본 소감

## 백엔드 요청
