# Windows에서 junha-question 실행하기

이 폴더의 `start.bat`을 더블클릭하면 PowerShell 창에서 에디터가 켜지고,
준비가 끝나면 기본 브라우저가 자동으로 열립니다. 종료는 PowerShell 창에서 Ctrl+C입니다.
PowerShell 창은 실행 오류를 읽을 수 있도록 종료 후에도 남아 있습니다.
바탕 화면에서 실행하고 싶으면 `start.bat`의 바로가기를 만드세요(파일 자체를 옮기지 마세요).

PowerShell을 저장소 루트에서 열고 실행합니다. WSL은 필요 없습니다.
패키지 설치가 끝난 상태에서 다음 명령을 사용합니다.

```powershell
# 화면 보기: 서버 없이 테스트용 AI 응답으로 동작
powershell -ExecutionPolicy Bypass -File .\editor\variants\junha-question\windows.ps1

# 정적 배포 파일 빌드
powershell -ExecutionPolicy Bypass -File .\editor\variants\junha-question\windows.ps1 build

# Chrome 브라우저 테스트
powershell -ExecutionPolicy Bypass -File .\editor\variants\junha-question\windows.ps1 e2e-mock
```

화면 주소: http://localhost:3001/v/junha-question/ (아무 토큰으로 로그인).
종료: 실행한 창에서 Ctrl+C. 테스트 전에 실행 중인 화면 서버를 끄세요.

Node.js 24 이상을 사용합니다. 기본 Node가 오래되었으면 이 PC의 Codex 내장 Node 24를 찾아 사용합니다.
다른 PC에서는 Node.js 24와 pnpm 12.18.0을 준비하고 `editor`에서 `pnpm install`을 먼저 실행하세요.

Node 24가 기본 환경에 있으면 `editor`에서 다음 명령도 같습니다.

```powershell
pnpm --filter junha-question dev:mock
pnpm --filter junha-question build
pnpm --filter junha-question check
pnpm --filter junha-question e2e:mock
```

빌드 결과는 이 폴더의 `out/`에 생깁니다. Windows용 exe가 아니라 브라우저에서 실행하는 웹 에디터입니다.
일반 빌드는 API 서버 `http://localhost:8010`이 필요합니다. 서버 없는 화면 확인은 위 mock 명령을 사용하세요.
mock 기록은 연구 데이터로 사용하지 않습니다.

공통 연구 규칙 검사기는 Windows 경로를 처리하지 못해 현재 `check`가 실패합니다.
검사를 건너뛰거나 성공으로 처리하지 않습니다. 자세한 팀장 요청은 `AGENTS.md`에 적었습니다.
공통 `pnpm dev:all` 등의 Windows 지원은 포함하지 않습니다.
