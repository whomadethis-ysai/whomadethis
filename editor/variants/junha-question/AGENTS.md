# junha-question

> 작업 규칙과 안내: `editor/variants/AGENTS.md` (바꿔도 되는 것, 꼭 지킬 연구 조건, 막혔을 때). 이 파일은 내 변형의 노트입니다.

## 아이디어 (한두 줄)

junha의 변형. 글쓰기 오른쪽에 ‘오늘의 질문’ 카드를 두어 사용자가 자기 경험에서 글감을 찾도록 돕습니다.

## 가설: 이 변형을 쓰면 사용자는 자기 기여를 어떻게 느낄 것인가

질문을 통해 자기 경험을 떠올리고 필요한 부분만 AI로 고치면, 아이디어와 판단에 대한 자기 기여를 더 분명하게 느낄 수 있습니다. 아직 검증하지 않은 가설입니다.

## 바꾼 것 (화면 / 버튼 / 프롬프트 / 지표)

- `start.bat` 더블클릭 → PowerShell에서 mock 서버 실행 → 준비된 뒤 기본 브라우저 열기. 경로에 공백이 있거나 작업 폴더가 달라도 실행합니다. 사용 중인 3001 포트는 오류를 표시하며 기존 서버를 종료하지 않습니다.

- 글쓰기 오른쪽 ‘오늘의 질문’: ‘최근 내 생각을 바꾼 작은 순간은 무엇인가요?’를 고정 표시합니다. 매일 자동 변경하거나 AI로 생성하지 않습니다.
- AI 버튼 3개: 어휘 변경, 문장 다듬기, 구조 정리. 모두 선택한 글을 비교 후 바꿉니다. 기록·출처·연구 흐름은 기본 틀 그대로입니다.
- 사용자 요청으로 WSL 대신 Windows에서 실행합니다. `run.mjs`로 환경 변수·CLI 실행을 처리하며 macOS/Linux에서도 같은 명령을 씁니다. 공통 스크립트와 SDK는 수정하지 않습니다.

## 써본 소감

실제 모델 프롬프트 품질과 사용자의 자기 기여도 변화는 아직 확인하지 않았습니다. mock은 프롬프트를 읽지 않습니다.

### 실행 확인

- `start.bat`을 다른 작업 폴더에서 실행해 PowerShell·mock 서버가 시작되고 HTTP 200으로 응답함을 확인했습니다. 기본 Chrome에 CoWrite 탭이 자동으로 열리는 것도 확인했습니다.

- Windows / Node 24.19.0 / pnpm 12.18.0에서 패키지 설치 완료. 새 라이브러리는 추가하지 않았습니다.
- `powershell -ExecutionPolicy Bypass -File .\editor\variants\junha-question\windows.ps1 build`: 성공, `out/` 생성.
- `node editor/variants/junha-question/run.mjs e2e-mock` (Node 24): Chrome mock 테스트 4개 통과. 질문 카드와 버튼 3개도 검사합니다.
- `node editor/variants/junha-question/run.mjs check` (Node 24): SDK·변형 타입 검사 및 SDK 테스트 45개 통과 후 공통 연구 규칙 검사에서 실패. 아래 Windows 경로 문제로 전체 검사는 미통과입니다.
- live 서버·DynamoDB 연결과 실제 모델은 확인하지 않았습니다. `OWNER`는 GitHub 아이디를 확인하지 못해 비어 있습니다. push 전에 본인 GitHub 아이디를 채워야 합니다.

## 백엔드 요청

- 팀장에게 요청: 공통 `scripts/check-rules.mjs`는 `path.includes("/app/")`와 `path.split("/")`를 사용하여 Windows에서 app 코드를 찾지 못하고 연구 조건 14개를 누락으로 판정합니다. 경로 구분자를 정규화하도록 공통 검사기를 수정해 주세요. 이 변형에서는 검사기를 수정하거나 우회하지 않습니다.
- 공통 `check-setup`, `check`, `e2e`, `dev-all`에도 Windows 지원이 필요합니다. 현재 이 변형의 전용 실행 명령만 Windows에서 지원합니다.
