# whomadethis editor SPEC

> `editor/`(에디터 SDK와 팀원별 에디터 변형)의 설계 명세입니다. 팀장과 AI 에이전트(Claude Code, Codex)가 SDK·기본 틀·검사 도구를 만들고 고칠 때 읽습니다. 팀원(변형 작업)은 이 문서 대신 `editor/variants/AGENTS.md`를 읽습니다.
> 작업 규칙과 결정은 저장소 루트 `AGENTS.md`가 이 문서보다 우선합니다.
> 7장 공통 계약은 백엔드 명세 `server/docs/SPEC.md`의 7장과 같은 글입니다.
> 경로는 `editor/` 기준입니다(예: `packages/editor-sdk/` = `editor/packages/editor-sdk/`). `.github/`만 저장소 루트에 있습니다.

**아직 없는 것 (배포 단계).** 아래는 설계만 있고 코드가 없습니다. 이 문서에서 이 부분을 다루는 절 제목에는 **(배포 단계)**를 붙입니다.

- AWS 호스팅: S3 정적 사이트 + CloudFront(정적 라우팅, CSP 응답 헤더), 배포 값은 팀장 PC의 로컬 파일과 저장소 시크릿 (4장)
- 배포 워크플로 `deploy-variant.yml`·`deploy-template.yml`·`sdk-allowlist.yml`, 스크립트 `upload-variant.mjs`·`smoke-routes.mjs`, `build-info.json` (8.6)
- 팀원별 배포 IAM 역할과 GitHub OIDC 신뢰 정책 (8.5)
- 기계가 읽는 계약 원본 `server/contract/`, 그것으로 만드는 API 타입 생성·Ajv 스키마 검사, 두 SPEC 7장을 비교하는 `spec-sync-check.yml` (3장, 7장)

지금 있는 것: 로컬 범위(DynamoDB Local + 로컬 API + `next dev`/정적 빌드)의 연구 흐름 전체, CI 파일 `.github/workflows/check.yml`과 `.github/CODEOWNERS`.

## 0. 작업 규칙 (에이전트용)

- 진행 방식은 루트 `AGENTS.md` 1장을 따릅니다(시작할 때 계획을 한 번 승인받고, 요청 범위를 끝까지 구현·테스트).
- 이 문서에 없는 결정은 합리적인 기본값으로 정하고 루트 `AGENTS.md` 7장 "정해 둔 것"에 남깁니다(되돌리기 어려운 것만 질문).
- `editor/`에는 서버 코드를 두지 않습니다. 서버 기능은 `server/`에서 만듭니다(팀원 변형은 변형 `AGENTS.md`의 "백엔드 요청"에 적음).
- 계약(7장)은 팀장만 고칩니다. 바꿀 때의 절차는 7장 머리말에 있습니다.
- 실제 사람 이름을 계정·토큰·기록의 사용자 ID에 쓰지 않습니다. 팀원은 `member1`~`member4`, 팀장은 `lead`. 예외: 변형 이름은 `<만든 사람>-<아이디어>`로 만든 사람이 정한 이름을 쓸 수 있고 세션 기록에 남습니다(루트 `AGENTS.md` 2장).
- 0~11장은 **팀장이 SDK·기본 틀·검사 도구·CI를 만들 때** 쓰는 명세입니다. 팀원 규칙은 `editor/AGENTS.md`(폴더 규칙)와 `editor/variants/AGENTS.md`(팀원용 안내, 8.3)에 따로 둡니다. 저장소 루트의 `AGENTS.md`·`CLAUDE.md`는 팀장 작업 규칙이므로 팀원 규칙으로 바꾸지 않습니다.
- **연구 데이터 원칙:** SDK는 서버가 확인하지 않은 기록을 저장된 것으로 취급하지 않습니다. 기록이 어긋나면 화면에 알리고 이벤트로 남깁니다.
- 테스트를 실행하지 않았거나 실패한 항목을 "완료"로 보고하지 않습니다.

## 1. 목적과 범위

인간-AI 공동 글쓰기에서 작성·수정 이력과 자기 기여도 평가를 비교하는 연구용 에디터의 **1단계(파일럿)** 프론트엔드입니다. 2단계(본 연구)는 참여자가 최종 에디터를 쓰는 단계로, AWS에서 파일럿과 분리된 별도 환경(`APP_ENV=study`, 사이트 `study.whomadethis.dev`)을 씁니다(server SPEC 1장, 4장). 본 연구는 `junhyun-review`(Chapter v6)와 `rubric-copyright`(결과 v9) 두 변형만 운영하고, 서버 설정 `STUDY_VARIANTS`가 그 밖의 변형으로 세션을 만들지 못하게 막습니다(계약 2.25.0, server 5.6). 참가자는 동의한 뒤 두 방식 중 하나를 고르고(서버 기록, 계약 2.26.0, server 5.15), 서버 설정 `REQUIRED_CONSENT_VERSION`을 넣으면 그 버전의 승인된 동의문(`contract/consent/<버전>.txt`)에 동의하고 방식을 고르기 전에는 세션을 만들 수 없고, 고른 방식의 변형으로만 시작합니다(테스트 계정 `STUDY_TEST_MEMBERS`는 예외이고 세션에 `is_test`가 붙음). 이 진입 화면은 아직 없습니다(`docs/proposals/PARTICIPANT_ONBOARDING_RFC.md`).

- 팀장이 공통 SDK(`packages/editor-sdk`)와 기본 틀(`variants/_template`)을 만듭니다.
- 팀원(비개발자 포함)은 `_template`을 복사해 자기 변형을 만들고 Claude Code나 Codex로 바이브 코딩합니다.
- 변형은 Next.js 정적 파일로 빌드합니다. 모든 API 호출은 공용 백엔드(`/api/v1`)로 가고, Next.js용 서버는 두지 않습니다. 빌드 결과를 S3에 올려 CloudFront로 제공하는 것은 배포 단계입니다.
- 팀원끼리 변형을 써 보고 같은 형식의 기록을 비교해 최종 실험 에디터를 고릅니다.
- **변형:** `_template`(기본 틀, Astryx), `rubric-copyright`(자유 프롬프트 대화 + 문장 카드, PRE·POST 저작권 등록 예상·소유감, 결과에 안내서 기준 잠정 계산과 AI 단독 초안. 새 세션은 120–700자, 7.1. 결과 v9(`rubric-copyright-results-v9`, 계약 2.25.0)부터는 미리보기 `seungwoo-rubric-copyright`(v5)의 화면을 정식 이름으로 가져온 것: PRE·POST의 AI 기여도·공동 저자·이유 선택 항목, 결과 화면의 "내 예상과 비교"(저장된 PRE를 다시 보여 주는 연구 조건 예외, 8.1)와 AI 단독 초안 비교. 결과 v1–v8 세션은 저장된 `results_ui_version`으로 구분함. 이 화면에서 이어 써도 화면이 세션의 버전을 읽어 그 세션의 PRE·POST 항목(새 항목 없이 자유 글 이유, 등록 예상 앞 문장)을 묻고 결과 화면에서 PRE를 읽거나 보여 주지 않음. 서버는 설문 항목·`GET survey/pre`에서 변형·버전을 보지 않으므로 이 구분은 화면이 지킴), `junhyun-review`(키워드로 시작하는 이어쓰기 + PRE 뒤 결과 공개 전에 평가 단계가 있는 다른 연구 조건. 새 세션은 모두 Chapter v2(`keyword-chapter-v2`, 400–700자)이고 화면의 과제 문구를 `task_version`·`task_text`로 남김. 로컬·파일럿의 새 세션은 Chapter v6(계약 2.24.0): 저작권 변형과 같은 창작 과제, PRE 뒤 글뭉치 누적 재생, 5% 간격의 독립 PRE·POST, 소유감 역방향 루브릭(1 = 나, 5 = AI), POST 뒤 본인만 보는 PRE·POST 비교. 본 연구 `study`도 계약 2.25.0부터 Chapter v6(그 전에는 예전 Chapter v3). Judge 공개 빌드(`NEXT_PUBLIC_JUDGE_DISCLOSURE=1`)에서는 서버가 허용할 때만 주제 화면에서 Judge 공개 동의를 받음(일반 파일럿 /v는 기본 꺼짐, 본 연구는 서버 `JUDGE_DISCLOSURE_ENABLED`로 정함), server 5.6·5.13). `seungwoo-rubric-copyright`는 미리보기(8.7)로만 배포됐던 `rubric-copyright` 복사본으로, 지금은 `rubric-copyright` 결과 v9가 되었고 폴더가 없습니다. 그 미리보기 세션을 읽으려고 저작권 변형 목록 `COPYRIGHT_VARIANTS`와 분석에는 이름을 남깁니다. **보관한 변형:** `seung-wmt`(모던 미니멀), `seung-meta-template`(기본 틀의 원본), `seung-coauthor`(CoAuthor 논문: Tab 이어쓰기 후보), `seung-hallmark`(HaLLMark 논문: 쓰는 동안 출처·AI 영향 표시), 결과 v1–v8의 `rubric-copyright`는 `editor/archive/variants/<변형>/`에 있고 pnpm 워크스페이스·`pnpm check`·CI·파일럿 자동 배포에서 빠졌습니다(이미 배포된 파일럿 화면과 설정은 그대로, `editor/archive/AGENTS.md`).

**범위 밖(정식 연구 단계):** IRB 동의서, 정식 설문, 보상 배분, 관리자 페이지, 참가자 코드, 실험 조건 배정.

## 2. 저장소 구조

```text
editor/
├── AGENTS.md                    # editor 폴더 규칙 원본 (Codex)
├── CLAUDE.md                    # 한 줄: @AGENTS.md (Claude Code)
├── docs/
│   ├── SPEC.md                  # 이 문서
│   └── UX-PROPOSAL.md           # 화면 원칙 (Astryx 기준)
├── package.json                 # pnpm workspaces 루트, 공통 스크립트 (`dev`, `dev:all`, `dev:mock`, `check`, `test`, `e2e` 등, 9장)
├── pnpm-workspace.yaml          # packages/*, variants/*, allowBuilds(설치 스크립트 허용·차단 목록)
├── .nvmrc                       # 24
├── scripts/
│   ├── new-variant.mjs          # _template 복사, 패키지 이름·OWNER·변형 노트 설정, (--branch) 브랜치를 만들고 전환 (8.2)
│   ├── check.mjs                # pnpm check [<변형>]: 전체 또는 변형 하나만 검사
│   ├── e2e.mjs                  # pnpm e2e [<변형>] [--mock]: 변형의 Playwright 테스트 (--mock은 3001번만)
│   ├── check-setup.mjs          # pnpm check-setup: 이 컴퓨터의 준비물 확인 (pnpm 없이도 node로 실행)
│   ├── dev-all.mjs              # pnpm dev:all <변형> [--mock]: DynamoDB Local + API + 변형을 한 번에 (5.12, 9장)
│   ├── check-rules.mjs          # [연구] 조건, 정적 export 금지 항목, next.config, buttons.yaml 검사 (8.1)
│   ├── sdk-hash.mjs             # packages/editor-sdk 트리 해시 계산
│   ├── build-info.mjs           # 변형 빌드 정보 NEXT_PUBLIC_BUILD_GIT_SHA·NEXT_PUBLIC_VARIANT_TREE_SHA256 (4장, 계약 2.27.0)
│   ├── copyright-sheet.mts      # 저작권 변형 세션의 코더 시트 (5.9, tsx로 실행)
│   ├── verify-sessions.mts      # export 데이터 재현 검증 (5.9, tsx로 실행)
│   ├── export-dir.mts           # export 폴더 읽기·manifest 확인·결과 provenance·체크아웃 정보 (verify-sessions·copyright-sheet가 씀, 5.9)
│   ├── m6-client.mts            # Judge 워커 유료 실측 M6의 API 쪽(합성 v7 세션·대기 폴링, tsx). server/backend/scripts/m6/judge-m6-run.sh가 실행 (팀장 전용)
│   └── verify-export-session.mts # 연구 대시보드용 export 세션 검증 (9장)
├── packages/
│   └── editor-sdk/              # 공통 SDK `@whomade/editor-sdk` (팀장만 수정)
│       ├── package.json         # exports: "." (src/index.ts), "./ui.css", "./testing", "./build"
│       ├── build/buttons-env.mjs # next.config.ts용: buttons.yaml → NEXT_PUBLIC_BUTTONS (프롬프트 제외)
│       ├── src/
│       │   ├── index.ts         # 공개 API (5.1)
│       │   ├── api.ts           # fetch 클라이언트, CONTRACT_VERSION, 토큰 저장, 401 알림
│       │   ├── types.ts         # 계약 타입(이벤트, 버튼, 제안, 세션, 지표), DOC_CHANGING, 제출 글자 수 범위
│       │   ├── session.ts       # 로그인, 세션 생성, 변형별 현재 세션, 탭 client_id, markOnce, 설문
│       │   ├── flow.ts          # useResearchFlow: 화면 순서 (5.13)
│       │   ├── editor.ts        # useCowriteEditor: 복구, lease, AI 상태 기계, 입력 가드, 스냅샷, 제출
│       │   ├── recorder.ts      # 트랜잭션 → 이벤트 (seq, 300ms 묶음, payload.chars)
│       │   ├── queue.ts         # 이벤트 큐 (localStorage 보관, 배치, ack, 재전송)
│       │   ├── lease.ts         # LeaseKeeper: lease 획득·갱신, 공백 뒤 서버 확인 (5.5)
│       │   ├── prov.ts          # prov mark + 출처 추적 플러그인, influence mark
│       │   ├── suggestion.ts    # 인라인 diff와 결정 막대(decoration)
│       │   ├── schema.ts        # TipTap/ProseMirror 스키마, INITIAL_DOC, schemaVersion (재현 검증과 공유)
│       │   ├── hash.ts          # RFC 8785 정규화 JSON + SHA-256 (@noble/hashes, canonicalize)
│       │   ├── replay.ts        # 이벤트 → 문서 재생 (복구와 verify-sessions가 사용)
│       │   ├── metrics.ts       # 7.6 계산(표시·비교·mock용), provenanceCounts
│       │   ├── copyright-analysis.ts # 저작권 변형의 문장별 출처 분류·잠정 범위·코더 시트 행 (5.1)
│       │   ├── copyright-compare.ts  # rubric-copyright 결과 v9(예전 seungwoo-rubric-copyright) 결과 화면용 비교 (5.1)
│       │   ├── chapter-replay.ts # 글뭉치 누적 재생(표시용, 5.1, server 5.6)
│       │   ├── judge-results.ts # Judge 결과 화면 타입·점수 차·대기 진행률 (server 5.13)
│       │   ├── display.ts       # 서버가 기록하는 화면 표시 recordDisplay·useRecordDisplay (5.1, server 5.16)
│       │   ├── exposure.ts      # export display.json 읽기와 노출 기준 시각 exposureTiming (5.1, server 5.13·5.16)
│       │   ├── models.ts        # 모델 선택(sessionModel 등, 5.1)
│       │   ├── mock.ts          # mock 모드 메모리 서버 (5.12)
│       │   ├── testing.ts       # 변형 E2E용 [연구] 검사 expectProvenanceHidden (8.1)
│       │   └── ui/              # components.tsx(공통 UI), styles.css(--cw-* 토큰) (5.14)
│       ├── tools/               # 연구 도구: chapter-judge-runner.ts, judge-study-analysis.ts 등 (server 5.13)
│       └── test/                # Vitest (sdk·queue·lease·prov-edits·copyright-analysis·chapter-replay·survey-reasons 등, fixtures/: 서버가 만든 기대값)
└── variants/
    ├── AGENTS.md                # 팀원용 안내 (바꿔도 되는 것, 연구 조건, 막혔을 때)
    ├── _template/               # 기본 틀 (팀장 관리, Astryx). pnpm new-variant가 복사
    │   ├── OWNER                # GitHub 사용자명 한 줄
    │   ├── buttons.yaml         # 7.3 기본 버튼 5개
    │   ├── next.config.ts       # 변형 이름 = 폴더 이름 (8.1)
    │   ├── playwright.config.ts # mock(:3001)·live(:3000) 프로젝트, 설치된 Chrome
    │   ├── package.json
    │   ├── app/                 # page.tsx(화면 전환), Login, Topic, Writer, Surveys, Results, ui, providers, hooks.ts, globals.css
    │   └── e2e/                 # Playwright: labels.ts(SCREEN/FIXED), helpers.ts, mock.spec.ts, live.spec.ts
    └── <만든 사람>-<아이디어>/    # 팀원 변형 (사람당 여러 개). 위 구조 + AGENTS.md(변형 노트, 8.4)·CLAUDE.md
```

- `_template`에는 변형 노트 `AGENTS.md`가 없습니다. `new-variant`가 새 변형에 만들어 넣습니다(8.4).
- 팀원 시작 안내는 `editor/README.md` 대신 `variants/AGENTS.md`가 맡습니다. 사람용 소개는 저장소 루트 `README.md`입니다.
- 저장소 루트의 `research-dashboard/`는 읽기 전용 연구 대시보드입니다. export를 읽고 검증하는 일은 연구자(팀장) PC에서만 합니다: `editor/`의 의존성을 쓰며 `editor/`에서 `node --import tsx ../research-dashboard/server.mts [<export 폴더> <manifest SHA-256>]`로 실행합니다(기본 `127.0.0.1:4175`). 검증한 export로 연구 질문별 집계, Judge 공개 영수증, 코더 시트를 보여 주고, 연구 데이터를 쓰지 않습니다. 원자료(export, 세션별 행, 글, 설문 이유 원문)는 팀장 PC에 남습니다. 팀원이 파일럿 사이트에서 보도록 올리는 것은 **집계 전용 공유 스냅샷**(`research-dashboard-share-v1`. 세션별 행, 세션·참가자 목록, 가명·`member_id`·`session_id` 없음) 파일 하나와 화면 틀(`public/` → 사이트 `dash/`, 데이터 없음)뿐입니다. 사이트에서는 같은 화면이 `GET /api/v1/research/dashboard`(계약 2.23.0, 허용된 계정만)로 스냅샷을 읽고, 코호트와 영역만 바꿔 볼 수 있습니다(다른 필터, 참가자·세션 화면, 세션별 내보내기는 없음). 서버 쪽 설계(허용 목록 `RESEARCH_VIEWERS`, 저장 위치, 상태 코드)는 server SPEC 5.14, 사용법은 `research-dashboard/README.md`, CI는 9장.
- 저장소 루트의 `.github/`에는 `workflows/check.yml`(`pnpm check`, 변형 mock E2E, 서버 pytest. PR과 `main` push 모두 바뀐 곳만. 9장)과 `CODEOWNERS`(`* @leo-im`)가 있습니다(8.5).

## 3. 기술 스택과 버전

| 항목 | 버전/도구 |
|---|---|
| Node.js | 24 LTS (`.nvmrc`, `engines: >=24`) |
| 패키지 관리 | pnpm 12 workspaces (lock 고정). minimumReleaseAge 예외 없음, 실행하지 않는 설치 스크립트는 `pnpm-workspace.yaml`의 `allowBuilds`에 `false`로 명시 |
| 프레임워크 | Next.js 16.4.5, App Router, `output: 'export'` |
| 에디터 | TipTap 3.33.0 (`@tiptap/core`·`pm`·`react`·`starter-kit`, ProseMirror 기반). 버전은 고정하고 스키마 정의 해시를 `schema_version`에 기록 |
| 언어 | TypeScript ~6.0 strict |
| 해시 | `@noble/hashes`(SHA-256), `canonicalize`(RFC 8785) |
| 기본 틀 UI | Astryx 0.7.10(`@astryxdesign/core`, `@astryxdesign/theme-neutral`, 버전 고정) + `@stylexjs/stylex` 0.19.1, 글꼴 Pretendard 1.3.9(npm으로 포함). 보관한 `seung-wmt`도 같은 Astryx 부품을 쓰고 테마 값(`[data-astryx-theme]`의 `--color-*`)과 배치 CSS로 분위기를 냈음 |
| 단위 테스트 | Vitest 5.1 + jsdom (SDK) |
| E2E | Playwright 1.65, 이 컴퓨터에 설치된 Chrome(`channel: chrome`, 브라우저 내려받지 않음) |
| 스크립트 실행 | Node ESM(`.mjs`), TypeScript 스크립트는 `tsx` |
| API 타입 | 손으로 쓴 `src/types.ts` |
| 지표 검증 | 서버 `metrics.py`가 만든 기대값 fixture(`test/fixtures/`) |

- **아직 없음:** ESLint + Prettier.
- **(배포 단계)** 계약 원본 `server/contract/`가 생기면 API 타입은 `../server/contract/openapi.json` → `openapi-typescript`로 만들고(생성 결과 커밋, CI가 최신 여부 검사), 스키마는 `../server/contract/schemas/*.json` → Ajv로 테스트·CI에서 fixture를 검증합니다.

## 4. 인프라 계약

**로컬·빌드에서 쓰는 값**

| 값 | 쓰는 곳 | 설명 |
|---|---|---|
| `NEXT_PUBLIC_API_BASE` | 빌드·로컬 개발 | API 주소. 없으면 SDK 기본값 `http://localhost:8010/api/v1`(로컬 API 포트 8010). 백엔드 `CORS_ALLOW_ORIGINS`에 `http://localhost:3000` 필요(변형 두 개를 동시에 띄울 때는 `:3002`도, 루트 `AGENTS.md` 6장). 배포 때는 `https://xxxx.cloudfront.net/api/v1` |
| `NEXT_PUBLIC_AI_MODE` | 로컬 개발 | `mock`이면 백엔드 호출 없음(5.12), 그 밖의 값·없음은 live. `pnpm dev:mock`이 넣음 |
| `NEXT_PUBLIC_VARIANT` | 빌드·개발 (자동) | 변형 이름 = 폴더 이름. `next.config.ts`가 `basename(process.cwd())`로 넣음(8.1) |
| `NEXT_PUBLIC_BUTTONS` | 빌드·개발 (자동) | 변형 `buttons.yaml`의 공개 필드 JSON(프롬프트 제외). `next.config.ts`가 SDK `publicButtonsJson()`으로 넣음. mock 모드가 씀 |
| `NEXT_PUBLIC_SDK_TREE_SHA256` | 빌드 (자동) | 변형 `build` 스크립트가 `scripts/sdk-hash.mjs`로 넣음. 개발 서버에서는 없고 SDK가 `"dev"`를 보냄 |
| `NEXT_PUBLIC_BUILD_GIT_SHA`, `NEXT_PUBLIC_VARIANT_TREE_SHA256` | 빌드 (자동, 계약 2.27.0) | 변형 `build` 스크립트가 `scripts/build-info.mjs`로 넣음: 빌드한 git 커밋(소문자 hex 40자), 변형 폴더의 추적 파일 해시(`sdk-hash.mjs`와 같은 방식). SDK가 세션 생성 때 `build_git_sha`·`variant_tree_sha256`으로 보내 META `client_build_git_sha`·`variant_tree_sha256`에 남음(server 5.16). 개발 서버·직접 돌린 `next build`에서는 없고 SDK가 보내지 않음 |
| `NEXT_DIST_DIR` | 로컬 개발 (자동) | mock 개발 서버의 빌드 폴더 `.next-mock`(일반 서버와 동시 실행) |

**배포 값 (배포 단계)** — 팀장이 Terraform으로 만든 인프라의 값을 팀장 PC의 로컬 파일(저장소 밖)에 두고 팀장의 로컬 배포 스크립트가 읽습니다. 워크플로는 같은 내용의 저장소 시크릿을 읽습니다(2026-12-05 저장소 공개 전에는 저장소 변수(Variables)였고 지금은 지움, server SPEC 3.2). 팀원에게 AWS 자격 증명은 주지 않습니다.

| 값 | 쓰는 곳 | 설명 |
|---|---|---|
| `SITE_BUCKET` | 배포 CI | `s3://$SITE_BUCKET/v/<variant>/` |
| `CONFIG_BUCKET` | 배포 CI | `s3://$CONFIG_BUCKET/config/<variant>/buttons.yaml` |
| `CLOUDFRONT_DISTRIBUTION_ID` | 팀장 전용 | 긴급 무효화만. 변형 배포는 무효화하지 않음(server SPEC 4.4) |
| `SITE_BASE_URL` | 배포 CI smoke | `https://xxxx.cloudfront.net` |
| `DEPLOY_ROLE_ARN_<MEMBER_ID>` | 배포 CI | 팀원별 OIDC 역할(8.5). 예: `DEPLOY_ROLE_ARN_MEMBER1`, `DEPLOY_ROLE_ARN_LEAD` |
| `SDK_ALLOWLIST_KEY` | `sdk-allowlist.yml` | `config/_sdk/allowlist.json` |
| `MEMBER_GITHUB_USERS` | 배포 CI | `{"member1":"<github user>", ...}` (JSON, 실수 방지 검사용) |

### 4.1 정적 라우팅 (배포 단계)

인프라가 보장하는 동작입니다(server SPEC 4.3·4.4). 로컬에서는 `next dev`가 `/v/<variant>/`를 그대로 제공합니다.

- `/v/<variant>/...`는 S3(OAC)로 갑니다. CloudFront Function이 `.../`로 끝나면 `index.html`을 붙이고, 확장자 없는 경로는 `/`를 붙여 301로 보냅니다.
- 없는 경로는 S3 404를 그대로 돌려줍니다(배포 전역 오류 페이지 없음).
- 그래서 변형은 반드시 `trailingSlash: true`로 빌드하고, 모든 페이지가 `<경로>/index.html` 형태로 나와야 합니다(8.1).

## 5. SDK (`@whomade/editor-sdk`)

### 5.1 공개 API

변형은 **연구 흐름 훅 `useResearchFlow` + 에디터 훅 `useCowriteEditor`**를 중심으로 SDK를 씁니다. 가져오는 곳은 패키지 진입점뿐입니다: `@whomade/editor-sdk`(`src/index.ts`), `@whomade/editor-sdk/ui.css`, `@whomade/editor-sdk/testing`(E2E용), `@whomade/editor-sdk/build`(`next.config.ts`용). SDK 내부 파일 import는 `[연구]` 검사 오류입니다(8.1).

```ts
// 인증 (session.ts)
login(token: string): Promise<{ memberId: string }>   // GET /me 확인 후 localStorage에 저장
logout(): void                                        // 토큰과 이 변형의 현재 세션을 지움
restoreLogin(): Promise<string | null>                // 저장된 토큰을 /me로 확인 (401이면 지움)

// 연구 흐름 (flow.ts, 5.13) — 모든 변형의 page.tsx가 반드시 사용
useResearchFlow(resumePostFor?: (resultsUiVersion?: string) => boolean): {   // resumePostFor(선택): 참이면 POST 화면을 새로고침 뒤에도 다시 엶(5.13)
  screen: { name: 'booting' | 'login' | 'topic' } | { name: 'write' | 'pre' | 'results' | 'post' | 'done'; sid: string };
  memberId: string | null;
  resultsUiVersion: string | undefined;  // 현재 세션의 저장된 results_ui_version(resumePostFor를 줄 때만 받음)
  signedIn(memberId): void; signOut(): void;
  started(sid): void;          // 주제 화면에서 createSession 직후
  submitted(): void;           // 글쓰기 → PRE
  preDone(): void;             // PRE → 결과
  reassess(): void;            // 결과의 [재평가하기] → POST (결과 화면에서만)
  postDone(): Promise<void>;   // POST → 서버 상태로 (done)
  closedTo(s: SessionState): void;  // 이미 닫힌 세션: 서버 상태의 화면으로
  newWriting(): void;          // [새 글 쓰기] → 주제
  back: (() => Promise<void>) | null;  // 이전 단계로 (5.13). 갈 수 없는 화면에서는 null
}

// 세션 (session.ts)
VARIANT: string                                       // NEXT_PUBLIC_VARIANT (폴더 이름)
createSession(opts: { variant: string; topic: string; reviewEnabled?; keywordSeed?; submitMinChars?: 120 | 180 | 400; submitMaxChars?: 700; resultsUiVersion?; studyVersions?: { analysisVersion?, rubricVersion?, task?: { version, text } }; judgeDisclosureConsent?: true }): Promise<{ sessionId: string }>  // 변형은 { variant: VARIANT, ... }로만 ([연구] 검사). 연구 버전은 META에만(2.15.0), 글자 수 범위는 정해진 조합만(7.1), Judge 동의는 2.22.0(server 5.6, 5.13). Chapter v6(2.24.0)는 studyVersions.rubricVersion `chapter-contribution-ownership-inverse-v2` 필수, 생성 규칙 위반은 400 + details.rule(server 5.6)
reviewAI(sid, button, { model? }?): Promise<Suggestion>  // phase: review 버튼(2.15.0): PRE 뒤 참가자 글 없이 답(주제, 프롬프트에 쓰면 글자 수·글쓰기 중 요청·글의 형식. 2.17.0·2.19.0, server 5.7.3). 세션에 이미 답이 있으면 그것을, 응답을 잃으면 같은 request_id로(오류로 끝나면 다음 요청은 새 id). model: 고른 모델(주지 않으면 보내지 않음). useCowriteEditor().requestAI는 review 버튼을 무시
sessionModel(sid): Promise<string | null>  // review 요청에 쓸 모델(models.ts): 이 세션 마지막 글쓰기 요청의 모델(서버가 아직 제공할 때), 없으면 선택 칸 값, 선택이 꺼져 있으면 null
INSTRUCTION_REFUSAL, isInstructionRefusal(text)        // instruction 버튼의 고정 거절 문장(서버 app/buttons.py와 같음, 앞뒤 공백을 지운 뒤 같을 때만). 거절 답은 문장 카드가 아님(answer-parts.ts)
getCurrentSessionId() / setCurrentSessionId(sid | null)  // localStorage cowrite:current_sid:<변형>
cleanupOldQueues(keepSid): void
markOnce(key: string): string                         // sessionStorage에 처음 시각만 기록 (cowrite:shown:<sid>, cowrite:post_opened:<sid>)
recordDisplay(sid, kind, { resultsUiVersion?, summary? }) / useRecordDisplay(sid, kind, input | null)  // 2.27.0: 화면이 처음 그려진 뒤 서버에 표시 기록(POST /sessions/{sid}/display, server 5.16). kind는 results_shown(summary = 화면이 보여 준 값, 8 KB 이하)·post_opened·comparison_shown. 서버가 종류마다 처음 기록을 서버 시각으로 유지. 같은 요약은 한 페이지에서 한 번, 보여 준 값이 바뀌면(다시 불러오기 뒤) 다시 보냄(서버가 옆에 남김). 요청마다 화면을 그린 빌드(build_git_sha·variant_tree_sha256·sdk_tree_sha256)도 보냄. 네트워크 오류·5xx는 다시 시도. 실패해도 화면을 막지 않음. markOnce 값은 예전처럼 POST에 붙음
DISPLAY_KINDS, DISPLAY_SUMMARY_MAX_BYTES(8192), canonicalBytes(value), displaySummary(summary)   // 2.27.0: 표시 종류, 요약 상한, 정규 JSON(7.1) UTF-8 바이트 수. displaySummary는 상한을 넘는 요약을 자르지 않고 {summary_omitted:"too_large", canonical_bytes}로 바꿈
displayRecordsFromExport(displayJson), exposureTiming({ meta, surveys, display }), EXPOSURE_UNCERTAIN_SECONDS(60)   // exposure.ts(2.27.0, 분석용 순수 함수): export display.json을 종류별로 읽고, 노출 기준 시각(서버 results_shown.shown_at, 없으면 metrics_first_served_at)과 결과 화면 노출이 불확실한지(POST의 클라이언트 results_shown_at이 기준과 60초 넘게 다르거나, 서버 results_shown 기록이 metrics_first_served_at보다 60초 넘게 늦음)를 돌려줌(server 5.13)
survey.submitPre(sid, { selfPct, reason, authorClaim?, registrationGuess?, ownership?, aiPct?, coauthor?, reasonTags?, reasonOther? })   // authorClaim: "yes"|"no"|"unsure", `keyword-chapter-v2` 세션만, 그 세션에서는 필수(없거나 다른 세션에 보내면 400, server 5.13). 선택 항목(2.15.0): "full"|"partial"|"none", 1–5 정수. 2.21.0: aiPct 0–100, coauthor 1–5, reasonTags(REASON_TAGS 코드 1–7개, 있으면 reason은 빈칸 가능), reasonOther(reasonTags에 "other"가 있을 때만, trimReasonOther 뒤 1–200자). 보낸 것만 전송 (server 5.13)
survey.getMetrics(sid): Promise<Metrics>              // 서버 계산 (7.6), verification 포함
survey.submitPost(sid, { changed, newPct, reason, liked, disliked, authorClaim?, registrationGuess?, ownership?, soloDifference?, selfQuadrant?, aiPct?, coauthor?, reasonTags?, reasonOther? })  // results_shown_at·post_opened_at은 SDK가 markOnce 값으로 자동으로 붙임. authorClaim은 submitPre와 같은 규칙. selfQuadrant(2.16.0): SelfQuadrant 네 칸 중 하나
survey.submitIndependentPost(sid, { newPct, reason, authorClaim, liked, disliked })  // Chapter v6 POST(2.24.0): changed를 보내지 않음, newPct는 5의 배수, reason은 공백만이면 안 됨. 서버가 changed_computed만 저장(server 5.13)
survey.getPost(sid): Promise<StoredPostSurvey | StoredIndependentPostSurvey>  // 저장된 POST 설문(2.16.0). post_done에서만, 그 밖은 409 conflict. v6 설문은 changed 키 없음
survey.getPre(sid): Promise<StoredPreSurvey>          // 저장된 PRE 설문(2.21.0). pre_done·revealed·post_done에서만(Chapter v6는 post_done만, 2.24.0). 변형은 PRE_SHOWN_ON_RESULTS에 있을 때만 씀(8.1)
api                                                   // 저수준 클라이언트: me, createSession, getSession, getDoc(sid, fromStart?), getButtons, lease,
                                                      //   postEvents, postSnapshot, requestAI, listAI(GET /sessions/{sid}/ai), submit, surveyPre, getSurveyPre, metrics, surveyPost, getSurveyPost, getJudgeResults, confirmJudgeExposure(server 5.13).
                                                      //   2.24.0: submitIndependentPost, surveyComparison(GET survey/comparison), markSurveyComparison(POST survey/comparison-view), judgeConsentStatus(GET /sessions/judge-consent)(server 5.6, 5.13). getSession(sid, { includeResultsUiVersion })는 저장된 `results_ui_version`도 받음(server 5.0)
                                                      //   2.26.0: getParticipantConsent(consentVersion?)(GET /participant/consent[?consent_version=]), putParticipantConsent(PUT /participant/consent), putParticipantOnboarding(PUT /participant/onboarding): 참가자 동의·글쓰기 방식 선택(동의 버전마다 기록, server 5.15). mock도 같은 규칙·오류 코드(REQUIRED_CONSENT_VERSION 강제·STUDY_TEST_MEMBERS와 본 연구의 승인 동의문 검사만 서버). 승인된 동의문 표 `APPROVED_CONSENTS`(버전 → `contract/consent/<버전>.txt`의 SHA-256, 서버 `app/consent_version.py`와 같은 값, `test/consent.test.ts`. 첫 줄이 `CONSENT_DRAFT_MARKER`("초안 — 승인 전 문구")인 자리표시 파일은 넣지 않음. 지금은 `study-consent-v1`)와 `isApprovedConsentHash`. 화면은 그 파일의 글을 그대로 보여 주고 `sha256Text(글)`을 보냄
                                                      //   2.28.0: judgePreparation(sid, signal?)(POST /sessions/{sid}/judge-preparation, `{status:"waiting",deadline_at,progress_percent}` 또는 `{status:"done"}`, server 5.13. progress_percent는 judgeProgressPercent와 같은 식, done이면 화면이 100). request()의 선택 인자 signal. mock도 같은 규칙(setMockJudgeDeadlineSec·endMockJudgeJob·markMockJudgeChapterValidated는 테스트용. 계약 표 `wait_v7_progress`가 서버와 mock에서 같은 값 25를 확인)
                                                      //   2.27.0: recordDisplay(sid, { kind, results_ui_version, summary?, summary_sha256?, build_git_sha?, variant_tree_sha256?, sdk_tree_sha256? })(POST /sessions/{sid}/display, server 5.16, 응답에 repeat·differs). createSession은 빌드 정보 build_git_sha·variant_tree_sha256(있을 때만)도 보냄
getToken(), onUnauthorized(listener)                  // 401을 받으면 알림 (useResearchFlow가 로그인 화면으로)
ApiError, NetworkError, CONTRACT_VERSION, SDK_VERSION, MOCK_MODE

// 에디터 (editor.ts)
useCowriteEditor(opts: { sessionId: string; hooks?: VariantHooks; continueButton?: Button | null }): {
  load: { status: 'loading' } | { status: 'error'; message } | { status: 'closed'; session } | { status: 'ready'; session };
  editor: Editor | null;       // TipTap Editor. 화면에는 SDK가 다시 내보내는 <EditorContent editor={...}>로 그림
  sync: { state: 'synced' | 'pending' | 'offline' | 'readonly' | 'conflict'; ackedSeq; unsent; error; leaseUntil };
  localSeq: number;            // 마지막으로 만든 이벤트 seq
  charCount: number;           // 코드 포인트 수(공백 포함)
  selectionText: string | null;  // AI 버튼에 보낼 수 있는 선택 글
  aiBlocked: string | null;    // AI 버튼을 막는 이유 (충돌, 읽기 전용, 서버 확인 중, 미확인 50개 초과, rate limit 카운트다운)
  ai: AiState;                 // idle | requesting(continuing?) | reviewing | choosing (5.6)
  requestAI(button: Button, options?: { instruction?: string }): Promise<void>;  // instruction: true 버튼은 instruction(1~500자, validInstruction) 없이는 보내지 않음
  acceptSuggestion(): void; rejectSuggestion(): void;       // replace 검토 중인 제안
  chooseCandidate(i?), moveCandidate(±1), dismissCandidates(reason), reopenCandidates(), canReopen  // continue (5.6.1)
  outlines: Suggestion[];      // panel 답 카드 (최신이 앞), 새로고침 뒤 listAI로 복원
  insertOutline(suggestionId, partIndex?): void;            // 카드 → 커서 위치(선택이 있으면 그 자리)에 AI 글로. partIndex(2.15.0): splitAnswerParts(답)의 그 문장만
  markInfluence(suggestionId?): boolean; clearInfluence(): boolean;  // AI 영향 표시 (influence mark, 7.5.1)
  selectText(text): boolean;   // 문서에서 처음 나오는 text를 선택 (같은 맥락으로 다시 묻기 등)
  docVersion: number;          // 문서(글·표시)가 바뀔 때마다 증가 (실시간 표시용)
  onEvent(listener): () => void;  // 기록되는 모든 이벤트 구독 (타임라인용)
  submitRange: { min; max };   // 이 세션의 제출 글자 수 범위(저장된 값, 없으면 120–200, 7.1)
  submitChecks; submitBlockReason: string | null;  // 제출 조건(글자 수 → 연결 → AI 진행 중 → 글뭉치 문단(Chapter만) → 초안 확정 → 기록 준비)과 첫 막힌 이유(없으면 null)
  submit(): Promise<{ ok: true } | { ok: false; message }>;  // 큐 비우기 → 제출 (5.7)
  submitting: boolean;
  notice: string | null;       // 수락·거절·넣기 뒤 잠깐 보이는 안내
  logEvent(name, payload): void;  // type = "x_" + name, name ^[a-z0-9_]{1,40}$, 8 KB 이하
}
MAX_CHARS (2000), SUBMIT_MIN_CHARS (120), SUBMIT_MAX_CHARS (200)(저장된 범위가 없을 때의 기본값), docText(doc, from?, to?), ACCEPT_SHORTCUT ("⌘↵" / "Ctrl+Enter")
submitRange(session), COPYRIGHT_VARIANTS, isCopyrightVariant(variant), PROTOCOLS, protocolOf(seed), isChapterSession(...)   // 제출 범위·프로토콜 표 (protocols.ts, 서버 app/protocols.py와 같음, 7.1)

// 공통 UI (ui/components.tsx, 5.14) + CSS: import "@whomade/editor-sdk/ui.css"
SyncStatus, ProvenanceText, ProvenanceLegend, VerificationBadge, PercentField, EditorContent

// 기록·검증 도구
replay(events, schema, start?, startSeq?), editorSchema(), baseExtensions(), INITIAL_DOC, schemaVersion()
buildChapterReplay(events, initialDoc, requests, manifest), verifiedReplayCandidates(events, requests)   // 글뭉치 누적 재생: 표시용 계산, 기록하지 않음(server 5.6)
judgeScoreDifference(a, b)                            // Judge 결과 화면용 점수 차(judge-results.ts, server 5.13)
INDEPENDENT_POST_UI_VERSION, INDEPENDENT_JUDGE_UI_VERSION, usesIndependentSurveys(v), usesServerComputedChange(v), usesPilotChapterUI(v)   // chapter-review.ts: Chapter v6(와 철회한 v4·v5) UI 버전 판단(2.24.0, server 5.6)
INDEPENDENT_JUDGE_UI_VERSION_V7, usesJudgeWait(v), JudgePreparation, judgeProgressPercent(C, N)   // chapter-review.ts·judge-results.ts: Judge 자동 실행 대기 `-judge-ab-v7`(2.28.0). judgeProgressPercent는 서버 progress_percent와 같은 정수 식(#83 D05). 분석 코호트는 judgeMeasurementScope의 `#independent-post-v7-wait`(judge-results.ts)
INVERSE_OWNERSHIP_RUBRIC, chapterRubricVersion(ui), storedChapterRubric(ui, rubric)   // 새 세션의 루브릭, 저장된 META로 정하는 세션 루브릭(없으면 예전 세션은 v1). 분석용 소유감 강도 chapterOwnershipStrength는 inverse-v2에만 6 − 원점수(src/chapter-review.ts, index에서 내보내지 않음, tools 전용)
Prov, Influence (mark 정의), sha256Text, sha256Json, eventContentHash

// 표시·비교용 (서버와 같은 식, 서버가 만든 fixture로 테스트)
computeMetrics(doc, events, reqStatuses?: string[], verification?): Metrics   // 7.6 전체 모양. AI 제안 수는 reqStatuses가 있을 때만(mock)
provenanceCounts(doc): { human; ai; influenced; total }                       // 쓰는 동안 출처 비율 (공백 제외)

// 저작권 루브릭 분석 (copyright-analysis.ts, copyright-compare.ts): 순수 함수, node:fs 없음. 결과 화면과 코더 시트(5.9)가 같은 코드를 씀
COPYRIGHT_VARIANTS, isCopyrightVariant(variant)       // protocols.ts: "rubric-copyright", "seungwoo-rubric-copyright"(결과 v9가 된 미리보기 이름, 그 세션을 읽으려고 남김). 서버 app/protocols.py에 같은 목록(test/fixtures/protocols.json으로 확인)
copyrightAnalysis(doc, events, records): CopyrightAnalysis   // 최종 글의 문장별 출처 분류(human·ai_verbatim·ai_edited·human_polished), 잠정 범위, K4 힌트, AI 단독 초안 겹침.
                                                      //   안내서 기준의 연구용 잠정 계산이며 저작권을 판정하지 않음(코더가 K1–K7을 정함)
                                                      //   분석 copyright-analysis-v5(COPYRIGHT_ANALYSIS_VERSION, 세션 생성 때 COPYRIGHT_STUDY_VERSIONS로 META에 기록).
                                                      //   v3: instruction 거절 답(isInstructionRefusal)은 K4 받은 카드에서 빼고 k4.refusals·k4.refusal_inserts로 셈
                                                      //   v4: AI 문장 일부를 지운 것도 ai_edited, 문장마다 edits(typed·polished·deleted)
                                                      //   v5: 내 글을 다듬은 문장은 내 원래 글이 남아 있을 때만 human_polished(polish-retention-v1: 원래 문장과 이어진 같은 글자
                                                      //   POLISH_KEEP_LCS(6)자 이상, 3글자 묶음 POLISH_KEEP_SHARE3(30%) 이상, 원래 문장과 가장 가까운 문장(POLISH_CLAIM_MIN_LCS 2자 이상),
                                                      //   또는 낱말·구절만 다듬음. 원래 조각이 POLISH_MIN_PIECE_LETTERS(2)자 미만이면 뺌). 아니면 new_in_polish로 AI 글로 셈
textOverlap(a, b), soloDraftOf(records)              // AI 단독 초안(첫 review 답)과 최종 글의 겹침(overlap-char3-jaccard-lcs-v1)
ownershipCell(ownership, range), OWNERSHIP_CELLS    // 네 칸: 소유감 ≥ 4(OWNERSHIP_HIGH_MIN) × 범위 가운데 ≥ 0.5(GUIDE_HIGH_MIDPOINT). POST self_quadrant와 같은 문자열
registrationByRange(range), selfVsRange(selfPct, range), uniqueWords(mine, solo, topic)   // copyright-compare.ts: rubric-copyright 결과 v9(예전 seungwoo-rubric-copyright) 결과 화면용 비교, AI 호출 없음

// 타입: AiRecord, Button, CowriteEvent, Metrics, SessionState, SessionStatus, Stage, Suggestion, SyncState, VariantHooks,
//       WordOrigin, AiState, CowriteEditor, LoadState, FlowView, Screen, ProvAttrs, QueueStatus

// @whomade/editor-sdk/testing (변형 E2E, 8.1)
expectProvenanceHidden(page): Promise<void>; provenanceStyleDiffs(page): Promise<string[]>
DOC_START, DOC_END   // 문서 처음·끝으로 가는 키: macOS는 Meta+ArrowUp/Down, 그 밖(CI의 Ubuntu)은 Control+Home/End

// @whomade/editor-sdk/build (변형 next.config.ts)
publicButtonsJson(dir = process.cwd()): string        // buttons.yaml → NEXT_PUBLIC_BUTTONS (프롬프트 제외)
```

- SDK 내부는 `camelCase`, API 경계에서 `snake_case`로 변환합니다(`survey`, `useCowriteEditor`). 저수준 `api`와 계약 타입(`Suggestion`, `Metrics`, `SessionState`, `AiRecord`)은 서버 필드 이름(`snake_case`) 그대로입니다.
- 모든 요청에 `Authorization: Bearer <token>`, `X-Contract-Version`(`api.ts`의 `CONTRACT_VERSION`, `2.31.0`) 헤더를 붙입니다.
- 세션 생성 시 `sdk_version`(SDK `package.json` 버전과 같은 상수 `0.1.0`), `sdk_tree_sha256`(빌드 시 `NEXT_PUBLIC_SDK_TREE_SHA256`, 개발 서버는 `"dev"`), `schema_version`(`schemaVersion()`: 스키마 노드·mark 정의 해시)을 보냅니다. 계약 2.27.0부터 변형 `build` 스크립트로 빌드한 사이트는 `build_git_sha`(빌드 커밋)와 `variant_tree_sha256`(변형 폴더 해시)도 보냅니다(server 5.16). `sdk_version`은 그대로 상수입니다.
- SDK의 컴포넌트·훅은 클라이언트 전용(`'use client'`)입니다.
- 로그인 토큰(로컬): `dev-member1`~`dev-member4`, `dev-lead`(서버 `APP_ENV=local`일 때만). mock 모드는 출력 가능한 ASCII 토큰(영문·숫자·기호, 공백 없음)이면 무엇이든 `member1`. 한글·중간 공백·빈 값은 요청 없이 401(`login()`, 실제 서버와 같음).

### 5.2 변형 훅

```ts
interface VariantHooks {
  postprocess?(proposed: string, ctx: { buttonId: string; stage: Stage; original: string }): string;
  computeMetrics?(doc: ProvDoc, events: Event[]): { formula_version: string; [k: string]: unknown };
}
```

- 위치: 변형의 `app/hooks.ts`가 `variantHooks`를 내보내고, `Writer.tsx`가 `useCowriteEditor({ sessionId, hooks: variantHooks })`로 넘깁니다. `_template`은 빈 객체입니다.
- `postprocess`는 diff를 그리기 전에 적용합니다(continue 후보에는 후보마다, `original: ""`). 결과가 원래 응답과 다를 때만 `x_postprocess {suggestion_id, proposed, processed}` 이벤트를 남기며, `ai_accept`의 `proposed_sha256`은 **서버가 준 원래 응답** 기준입니다(서버 검증과 일치시키기 위해). 실제로 적용된 내용은 `ai_accept.steps`에 남고, 적용된 텍스트의 해시를 `applied_sha256`으로 보냅니다(후처리가 없으면 `proposed_sha256`과 같음, continue는 고른 후보의 `candidate_sha256`과 같음).
- `computeMetrics`가 있으면 결과 화면이 `api.getDoc(sid, true)`(초기 문서 + 모든 이벤트)를 재생한 문서로 계산해 서버 값 옆에 "변형 자체 지표"로 보여 줍니다. 이 값은 기록으로 남기지 않습니다(제출 뒤에는 서버가 이벤트를 받지 않음). 기록이 필요해지면 방식을 따로 정합니다.
- 변형 정의 이벤트는 훅 대신 `useCowriteEditor`의 `logEvent(name, payload)` → `x_<name>`으로 남깁니다.

### 5.3 출처 추적

- 7.5 규칙을 TipTap mark(`prov.ts`의 `Prov`) + ProseMirror 플러그인으로 구현합니다.
- `prov`는 `inclusive: true`입니다. 사람 글 뒤에 이어 친 글자는 표시를 물려받아 추가 step이 없습니다(한 글자당 step 1개).
- 사람 편집은 `appendTransaction`에서 고칩니다(루트 `AGENTS.md` 7.3, 테스트 `test/prov-edits.test.ts`). mark 고침은 원인이 된 편집과 같은 이벤트에 step으로 기록되므로 재생하면 같은 mark가 됩니다.
  - 바뀐 부분만 봅니다: 기존 글자를 새 글로 바꾸는 replace step은 옛 글과 새 글의 앞뒤 공통 부분(서로게이트 쌍은 나누지 않음)을 빼고 가운데만 넣은·지운 글자로 봅니다. 빼낸 공통 부분에는 옛 문서의 mark를 다시 씌웁니다. 브라우저가 조합 중인 한글 글자 노드를 통째로 다시 읽어도 AI 글이 새로 넣은 사람 글이 되지 않게 하기 위해서입니다(다시 읽은 조각의 mark는 낡았을 수 있음). 같은 글자로 덮어쓰면 바뀐 것이 없습니다.
  - 같은 글자가 이어져 있어 넣거나 지운 자리가 여러 곳으로 맞으면 바뀌기 전 커서 자리로 정합니다: 지운 글자는 커서 바로 앞 → 바로 뒤 → 가장 가까운 곳, 넣은 글자는 커서 자리(조합 중이던 `바`가 사라질 때 옆의 AI `바`를 지운 것으로 보지 않게).
  - 새로 넣은 범위(바뀐 가운데)는 `origin: human`으로 고치고(AI 글 옆에 쳐서 AI mark를 물려받은 경우 포함), AI 글자 바로 앞·뒤이거나 AI 구간 안이면 `after_ai: true`로 합니다.
  - `edited: true`는 AI 글자가 바뀌었을 때만 붙입니다(7.5). 붙이는 범위는 바뀐 자리에서 이어진 같은 제안의 글자(같은 문단 안)뿐이고, 문서 전체의 같은 제안 글자에 퍼뜨리지 않습니다.
  - 붙여넣기(`paste_internal`, 끌어서 옮기기·복사 포함)는 붙여넣은 글자의 mark를 그대로 두고(7.5 사례 9) 위 `edited` 규칙만 따릅니다. 붙여넣은 글자는 그 제안의 남은 글로 세지 않습니다.
  - undo/redo와 SDK가 만든 트랜잭션(`COWRITE_META`: 수락·카드 넣기·AI 영향 표시)은 건드리지 않습니다.
- AI 수락 시 원문과 적용할 글의 앞뒤 공통 부분을 빼고(서로게이트 쌍은 나누지 않음) 바뀐 가운데 부분에만 AI mark를 붙입니다(같은 트랜잭션). 글자 단위 diff 전체가 아니라 공통 접두·접미 기준입니다.
- 작가가 정하는 "AI 영향" 표시는 `prov`와 별개인 `influence` mark입니다(7.5.1).
- 모든 문서 변경 트랜잭션을 이벤트로 기록합니다(`recorder.ts`): 사람 입력은 300ms 단위로 묶은 `human_input`, 그 밖에는 `undo`/`redo`/`paste_internal`/`ai_accept`/`outline_copy`/`label_mark`. 플러그인이 덧붙인 트랜잭션의 step은 원인이 된 이벤트에 함께 넣습니다. **mark 변경도 step에 포함되므로 재생하면 mark까지 재현됩니다.**
- 문서를 바꾸는 이벤트의 payload에는 `chars: {inserted, deleted}`(replace step의 삽입·삭제 코드 포인트 수, mark step은 0)를 SDK가 넣습니다. 서버(Python)는 step을 재생할 수 없어서 지표의 입력·삭제 글자 수를 이 값으로 합산합니다.
- 수락·넣기·AI 영향 표시는 각각 하나의 되돌리기 단위입니다(`closeHistory`).

### 5.4 이벤트 큐와 동기화

- `seq`는 세션별 1부터 증가합니다(`EventRecorder`). 이벤트를 만들면 즉시 localStorage `cowrite:queue:<sid>`에 저장합니다(새로고침 대비, `queue.ts`). 큐가 비면 키를 지웁니다.
- `ts`는 브라우저 현지 시간대 오프셋이 붙은 ISO 문자열(밀리초 포함)입니다.
- 2초마다 또는 50개가 쌓이면 `ackedSeq + 1`부터 보냅니다(`base_seq = ackedSeq`). 한 요청은 **최대 90개이면서 직렬화한 본문이 900 KB 이하**가 되도록 앞에서부터 자릅니다. 응답의 `last_seq`로 `ackedSeq`를 갱신하고 그 이하를 큐에서 지웁니다.
- 응답별 처리:

| 응답 | SDK 동작 |
|---|---|
| `200` | `ackedSeq` 갱신, 백오프·배치 크기 초기화 |
| 네트워크 오류·5xx(`retry_later` 포함) | `sync: 'offline'`, 지수 백오프(1→30초)로 재전송 |
| `413 payload_too_large` | 배치 최대 개수를 절반으로 줄여 재전송(1개짜리가 413이면 `conflict`로 멈춤) |
| `401 unauthorized` | 큐는 유지한 채 `sync: 'offline'`("로그인이 필요해요"), 5초 뒤 다시 시도. 같은 401이 `onUnauthorized`로 알려져 `useResearchFlow`가 로그인 화면을 보여 줌. 다시 로그인하면 이어서 전송 |
| `400` 등 위에 없는 오류 | 편집 중지, `sync: 'conflict'`, 오류 코드 표시(SDK 버그이므로 재전송하지 않음) |
| `409 seq_gap` | 큐의 첫 이벤트가 `details.expected_base_seq + 1` 이하이면 `ackedSeq`를 그 값으로 맞추고 그 다음부터 재전송, 아니면(빠진 이벤트가 큐에 없음) `conflict` |
| `409 seq_conflict` | 편집 중지, `sync: 'conflict'`, "기록 충돌: 이 글은 분석에서 제외될 수 있어요" 표시 |
| `409 lease_held` | 편집 중지, `sync: 'readonly'`, 기록 중지, `details.lease_until` 이후 lease 재획득 시도(5.5) |
| `409 session_closed` | 편집 중지, `sync: 'conflict'`("이미 제출된 글이에요"). 서버 상태의 화면으로 옮기는 것은 에디터를 처음 열 때만 함(`load.status: 'closed'` → `closedTo`) |
| `429 rate_limited` | (AI 요청만 해당) `details.retry_after_sec` 동안 AI 버튼 비활성, 남은 초 표시 |

- 이벤트 내용은 한 번 만들면 바꾸지 않습니다. 재전송 시 같은 `event_id`·`content_sha256`.
- **새로고침 복구(에디터 진입 시):** `GET /sessions/{sid}`로 상태·`last_seq` 확인(다른 변형의 세션이면 열지 않고 오류, `writing`이 아니면 `closed`) → `GET /sessions/{sid}/doc`(최신 스냅샷 + 이후 커밋된 이벤트)을 `replay.ts`로 재생(실패하면 오류 화면) → 로컬 큐에서 `seq > last_seq`인 것을 이어서 재생해 복원하고 다시 보냄. 로컬 큐에 `last_seq` 이후 이벤트가 없으면(뒤처짐, 다른 기기 등) 서버 문서로 계속합니다. 큐 이상은 5.4.1. 그다음 lease를 얻은 탭만 기록을 시작합니다(5.5).

### 5.4.1 브라우저 저장소의 한계와 복구

**localStorage를 씁니다.** IndexedDB는 용량이 크고 비동기지만 트랜잭션·버전 관리 코드가 늘어납니다. 본문이 2000자로 제한되고(7.1) 확인된 이벤트는 바로 지우므로 큐는 수백 KB를 넘지 않을 것으로 보고, 1단계에서는 localStorage로 충분하다고 판단합니다. 단, 모든 변형이 같은 origin이라 localStorage 용량(브라우저별 origin당 수 MB)을 함께 쓴다는 점을 감안해 아래 규칙을 둡니다.

| 상황 | 감지 | SDK 동작 | 연구 데이터 처리 |
|---|---|---|---|
| 저장 용량 초과 | `setItem`의 `QuotaExceededError` | 편집 중지(`conflict`), "브라우저 저장 공간이 부족해 편집을 멈췄어요" 표시. 메모리에 있는 기록은 계속 서버로 보냄(보내기가 완전히 실패하면 그때 멈춤). 처음 한 번만 처리하므로 기록을 남기다 다시 저장에 실패해도 반복되지 않음 | `client_recovery(reason: "storage_full")` 1회 기록, 위와 함께 서버로 보냄 |
| 저장 도중 브라우저 강제 종료 | 이벤트는 큐에 먼저 쓰고 나서 화면 상태를 확정 | 큐에 없는 편집은 화면에도 남지 않음 | 서버 기록과 최종본이 일치하므로 영향 없음 |
| 사용자가 브라우저 데이터 삭제 | 재접속 시 큐 없음(마지막으로 알던 seq를 알 수 없음) | 서버 문서(`GET /doc`)로 복원, 이후 계속 작성 | 미전송분은 서버에 없고 최종본에도 없으므로 재현성은 유지. 행동 기록 일부가 빠질 수 있음(감지 불가) |
| 큐 손상 | 항목 JSON 파싱 실패, `content_sha256` 재계산 불일치, 또는 미확인 이벤트 재생 실패 | 손상된 큐를 버리고 서버 문서로 복원 | `client_recovery(reason: "queue_corrupt")` 기록 → 서버 플래그 |
| 큐가 서버보다 뒤처짐(다른 기기에서 이어 씀) | 큐에 `seq > last_seq`인 이벤트 없음 | 서버 문서로 복원 | 정상(서버가 원본) |
| 큐가 서버보다 앞서지만 이어지지 않음 | 큐의 첫 미확인 seq ≠ 서버 `last_seq + 1` | 큐를 보내지 않고 서버 문서로 계속 작성 | `client_recovery(reason: "queue_lost")` 기록 → 서버 플래그 |
| 저장된 큐가 서버 기록과 갈라짐(다른 탭·기기가 같은 seq를 씀) | 서버에 이미 있는 seq의 `content_sha256`이 다름(5.5) | 큐 전체를 버리고 서버 문서로 시작 | `client_recovery(reason: "queue_lost")` 기록 → 서버 플래그 |
| 네트워크 장시간 끊김 | 전송 실패 지속 | `offline` 표시, 미확인 50개 초과 시 AI 버튼 비활성, **미확인 500개 초과 시 편집 중지**, 제출은 동기화 후에만 | 재연결 후 순서대로 전송 |

- **아직 없음:** 저장 용량 초과 때 다른 세션의 확인된 큐 키를 정리하고 한 번 다시 시도하는 것, 오프라인이 2시간을 넘으면 편집을 멈추는 것.
- 큐 키는 세션별(`cowrite:queue:<sid>`)입니다. 시작할 때(`useResearchFlow`) 현재 세션이 아닌 **빈** 큐 키만 지우고(`cleanupOldQueues`), 제출에 성공하면 그 세션의 큐 키를 지웁니다. **아직 없음:** `post_done` 세션과 7일 지난 세션의 큐 키 정리.
- `client_recovery`는 문서를 바꾸지 않는 이벤트입니다. lease를 얻은 뒤에 기록합니다. 이 이벤트가 있는 세션은 분석에서 따로 표시됩니다(server SPEC 5.11).

**SDK가 쓰는 브라우저 저장소 키** (변형은 직접 건드리지 않음, `check-rules` 경고)

| 키 | 저장소 | 내용 |
|---|---|---|
| `cowrite:token` | localStorage | 로그인 토큰 (5.11) |
| `cowrite:current_sid:<변형>` | localStorage | 이 변형의 지금 쓰는 글. 모든 변형이 같은 origin이라 변형별로 둠 |
| `cowrite:queue:<sid>` | localStorage | 미확인 이벤트 큐 |
| `cowrite:recovery:<sid>` | localStorage (가득 차면 sessionStorage) | 아직 서버에 저장되지 않은 복구 사유 (5.5) |
| `cowrite:client:<sid>` | sessionStorage | 탭별 `client_id` (5.5) |
| `cowrite:shown:<sid>`, `cowrite:post_opened:<sid>` | sessionStorage | 결과를 처음 본 시각, POST를 처음 연 시각 (`markOnce`, 7.8) |
| `cowrite:post_draft:<sid>` | sessionStorage | POST 입력 중인 값 (기본 틀 `Surveys.tsx`가 씀) |

### 5.5 Lease와 여러 탭

lease는 한 세션에 동시에 한 탭만 기록하게 하는 서버 쪽 잠금입니다(서버 lease 60초). 처리는 `src/lease.ts`의 `LeaseKeeper`가 맡고, `editor.ts`·`queue.ts`가 그 결과에 따라 기록·전송을 멈추거나 다시 시작합니다.

**기본 동작**

- 탭마다 `client_id`(UUID)를 `sessionStorage`(`cowrite:client:<sid>`)에 둡니다. 같은 탭을 새로고침하면 유지되고, 탭마다 다릅니다.
- 에디터 진입 시 `POST /lease`를 보냅니다. `lease_held`면 읽기 전용(`sync: 'readonly'`)으로 두고 **아무 이벤트도 기록하지 않으며**(두 탭의 seq가 겹치지 않게), 응답의 `lease_until`이 지나면 자동으로 다시 시도합니다(탭을 닫았다 다시 연 경우 최대 60초 대기).
- 읽기 전용이던 탭이 lease를 다시 얻으면 페이지를 새로고침해 서버 문서로 새로 시작합니다(그사이 다른 탭이 썼을 수 있음).
- **편집, AI 요청·수락·후보 넣기, 제출은 lease를 가진(기록 중인) 동안에만 됩니다.** 기록 중이 아니면 `aiBlocked`와 `submit()`이 "서버 연결을 확인하는 중이에요"를 돌려주고, `requestAI`·`acceptSuggestion`·`chooseCandidate`·`reopenCandidates`는 문서를 바꾸지 않습니다. 제출을 기록 중으로 제한하는 것은 남은 복구 사유가 먼저 기록·전송된 뒤 제출되게 하기 위해서입니다.
- 처음 lease 요청이 네트워크 오류·5xx로 실패하면 편집을 막은 채 "서버 연결을 확인하는 중이에요"를 알리고 5초 뒤 다시 시도합니다. 처음 lease를 기다리는 동안에는 전송도 멈춥니다. 이미 기록 중인 탭의 갱신 실패는 기록을 멈추지 않습니다(lease 유효 시간 안에 다음 갱신).
- SDK는 에디터가 열려 있는 동안 30초마다 lease 갱신을 보냅니다(보낼 이벤트 유무와 관계없이, `conflict`이면 멈춤). 이벤트 배치가 저장되면 서버도 lease를 연장합니다.
- lease 요청과 서버 확인 요청은 10초 안에 답이 없으면 실패로 보고 다시 시도합니다(첫 불러오기가 멈추지 않게).
- `LeaseKeeper`는 한 번에 한 시도만 돌립니다. 15초 넘게 끝나지 않은 시도는 새 시도로 대체하고, 대체된 시도의 늦은 응답은 무시합니다. "서버 확인 필요" 상태는 시각과 따로 두어 서버 확인이 성공해야만 풀립니다.

**서버 확인 (오래된 문서로 기록을 시작하지 않기)**

- **첫 lease 뒤에는 항상 서버를 확인합니다.** 이 페이지가 불러온 문서는 첫 lease가 올 때 이미 오래됐을 수 있습니다(문서·lease 응답 지연, 그사이 다른 기기가 씀). 그래서 첫 lease를 얻으면 전송·기록을 멈춘 채 `GET /sessions/{sid}`의 `last_seq`가 불러온 문서의 seq와 같은지 확인하고, 다르면 새로고침합니다(페이지당 요청 1개).
- **lease 공백 뒤 다시 얻을 때도 같습니다.** 처음 lease를 늦게 얻었거나, lease 없이 65초(서버 lease 60초 + 여유)가 넘게 지난 뒤 다시 얻으면 그사이 다른 탭(다른 기기)이 썼을 수 있습니다. 이때는 lease 요청 전부터 큐 전송을 멈추고(`queue.hold`) 기록과 편집도 멈춥니다. 기록기를 끄면 묶던 입력이 이벤트로 닫혀 큐에 저장되므로, 확인 결과 새로고침하더라도 그 입력은 다음 로드에서 갈라진 기록으로 발견되어 `client_recovery`로 남습니다. lease를 얻은 뒤 `GET /sessions/{sid}`의 `last_seq`가 이 탭의 `acked`와 같을 때만 기록·전송을 다시 시작하고, 다르면 페이지를 새로고침해 서버 문서로 새로 시작합니다. lease 요청이나 세션 확인이 실패하면 전송을 멈춘 채로 두고 다시 시도합니다(`lease_held`면 읽기 전용 → 다시 얻으면 새로고침).
- 서버는 lease 없는 탭의 이벤트를 겹치는 seq 비교보다 먼저 `lease_held`로 거절합니다(server SPEC 5.5). 그래서 오래된 이벤트가 `seq_conflict`를 남길 수 있는 순간은 lease를 얻은 직후뿐이고, 그때는 전송이 멈춰 있습니다.

**공백을 재는 법**

- 공백은 서버가 이 탭의 lease를 마지막으로 확인한 요청을 **보낸 시각**부터 잽니다(응답을 받은 시각이 아님). 서버는 보낸 뒤 어느 순간에 연장했으므로, 늦게 온 응답이 공백을 짧아 보이게 할 수 없습니다.
- 서버가 lease를 확인한 요청: lease 요청 성공(뒤이은 서버 확인이 실패해도), 또는 이벤트 배치 저장 성공(이미 저장된 배치의 재전송도 같음, `onAccepted`). 그래서 서버 확인만 실패한 뒤의 재시도나, 갱신 요청만 실패하고 이벤트는 저장되는 경우는 공백이 아닙니다.
- 공백은 문서 불러오기를 시작한 때부터도 세고(`lease.loaded()`, 탭 ID 교체 판단용), lease 응답을 받은 뒤 다시 판단합니다.

**긴 공백 뒤 탭 ID 교체**

- 65초를 넘는 공백 뒤에는 탭 ID(`client_id`)를 **공백당 한 번** 새로 만듭니다(`renewTabClientId`, 새로고침해도 유지). lease 응답이 유실돼 다시 시도할 때는 같은 새 ID를 씁니다. 새 ID로 나가는 것은 lease 요청뿐이라 한 번이면 충분하고, 재시도마다 바꾸면 방금 얻은 자기 lease와 충돌합니다.
- 그 전에 이 탭이 보내 아직 도착하지 않은 요청은 옛 ID를 담고 있어 서버가 `lease_held`로 거절하므로, lease를 다시 얻은 뒤 늦게 도착해 `seq_conflict`를 남기지 못합니다.
- 짧은 공백에는 ID를 바꾸지 않습니다. 이 탭의 옛 lease가 아직 유효해 새 ID가 거절되고, 그사이 다른 탭이 lease를 얻었다 놓을 수도 없기 때문입니다.

**새로고침 때 저장된 큐가 다른 탭의 기록과 갈라졌는지 확인**

- 브라우저에 남은 미전송 큐 중 서버에 이미 있는 seq(`≤ last_seq`)의 이벤트는 서버의 `content_sha256`과 같아야 합니다(필요하면 `?from_start=true`로 가져옴, `firstDivergence`). 하나라도 다르면 다른 탭(기기)이 같은 seq를 먼저 썼다는 뜻이므로 큐 전체를 버리고 서버 문서로 시작하며 `client_recovery(queue_lost, "saved queue differs from the server at seq N")`를 남깁니다. seq만 보고 남은 step을 서버 문서에 이어 붙이지 않습니다.
- 저장된 큐는 확인 단계에서 지우지 않고 `queue.init`이 정리합니다(개발 모드에서 불러오기가 두 번 실행돼도 복구 기록이 사라지지 않게).

**복구 사유 보관**

- 복구 사유는 큐를 정리하기 전에 브라우저 저장소(`cowrite:recovery:<sid>`)에 먼저 적어 둡니다. 이 탭이 lease를 얻으면 남은 사유를 `client_recovery` 이벤트로 기록하고(페이지마다 한 번), 서버가 그 이벤트를 저장했음을 확인한 뒤(`ackedSeq`가 그 seq 이상)에야 사유를 지웁니다. 그래서 처음 lease 요청이 실패하거나 새로고침해도 사유가 사라지지 않습니다.
- 저장 공간이 차서 사유를 못 적으면 `sessionStorage`(이 탭의 별도 공간, 새로고침해도 남음)에 적고, 그래도 안 되면 어차피 버릴 큐를 먼저 지워 공간을 만든 뒤 다시 적습니다. 그래도 안 되면 메모리에 두었다가 lease를 얻을 때 보냅니다. 사유를 꺼낼 때는 두 저장소를 모두 읽습니다.
- 자동 새로고침 직전에는 메모리에만 있는 사유를 한 번 더 저장해 봅니다. 그래도 저장하지 못하면 새로고침하지 않고 편집을 멈춘 채 이유를 보여 줍니다(새로고침하면 유실 사실이 사라지므로). 저장 공간이 차서 큐에 메모리로만 남은 미전송 이벤트가 있을 때(`queue.memoryOnly`)도 같습니다: 새로고침 전에 그 유실을 복구 사유로 적고, 적지 못하면 새로고침하지 않습니다.

**알려진 한계:** 한 탭이 오프라인으로 60초 넘게 쓰는 동안 다른 탭(기기)이 같은 글을 쓰면, 돌아온 탭은 새로고침으로 서버 문서를 따르고 오프라인 동안 쓴 내용은 `client_recovery(queue_lost)`로 표시된 채 버려집니다(기록 무결성을 지키는 쪽을 택함). 같은 브라우저의 두 탭은 미전송 큐(브라우저 저장소)를 함께 쓰므로 다른 탭이 그 큐를 이어받아 보냅니다. 그래서 실제로는 다른 기기에서 같은 세션 주소를 열 때만 생깁니다.

### 5.6 AI 제안 흐름과 충돌 방지

```text
replace:   idle ──버튼 클릭──> requesting ──응답──> reviewing ──수락/거절──> idle
                                 │ 오류·타임아웃 → ai_error 이벤트 → idle
                                 └ (reviewing 진입 시 검증 실패) → ai_stale 이벤트 → idle
panel:     idle ──버튼 클릭──> requesting ──응답──> (카드에 추가) idle
continue:  idle ──Tab──> requesting(continuing, 편집 가능) ──응답──> choosing ──고르기/닫기──> idle   (5.6.1)
```

`ai.status`(`AiState`)는 `idle`(실패 시 `error`·`buttonId` 포함) / `requesting` / `reviewing` / `choosing`입니다. 아래 1~6은 `output: replace` 기준입니다.

1. **버튼을 누르는 순간부터 본문 편집과 다른 AI 버튼을 잠급니다**(`requesting`). 응답을 기다리는 동안의 편집으로 선택 범위가 어긋나는 문제를 막기 위해서입니다. 요청을 보내기 전에 큐를 비웁니다(`ackedSeq === localSeq`가 될 때까지 최대 5초). 직전 제안의 해소 이벤트가 서버에 반영돼야 서버의 활성 제안이 풀리기 때문입니다. 비우지 못하면 잠금을 풀고 "저장이 끝나지 않았어요. 잠시 후 다시 눌러 주세요."를 표시합니다.
2. 요청 값: `request_id`(새 UUID), `client_id`, `button_id`, `base_seq = localSeq`, `document`(현재 본문 텍스트, 문단 사이 `\n`), `input: selection` 버튼이면 `selection {from,to,text}`와 `selection_sha256`. 여러 문단 선택도 허용하며 문단 사이는 `\n`으로 보내고, 제안의 `\n`은 문단 나눔으로 되돌립니다.
3. 응답이 오면 적용 전에 검증합니다. 현재 문서의 `from..to` 텍스트가 응답의 `original`과 같은지 비교하고, 다르면 `ai_stale(reason: "selection_changed", proposed_sha256 포함)`을 기록하고 diff를 띄우지 않습니다. 잠금이 정상이라면 일어나지 않지만, 변형 코드가 잠금을 우회하는 경우를 대비합니다. **아직 없음:** `base_seq` 이후 문서를 바꾸는 이벤트(7.2)가 있으면 `ai_stale(reason: "doc_changed")`로 보는 판정.
4. `reviewing`: 선택 범위 안에 인라인 diff(지워질 글자 취소선, 들어갈 글자 밑줄, `suggestion.ts`의 decoration이라 문서는 바뀌지 않음) + 문단 아래 결정 막대 [바꾸기] [그대로 두기]. ⌘/Ctrl+Enter = 바꾸기, Esc = 그대로 두기, 포커스는 [바꾸기]에서 시작. 부분 수락 없음. 편집 잠금 유지.
5. 수락: 변경을 한 트랜잭션(하나의 되돌리기 단위)으로 적용하고 `ai_accept {suggestion_id, base_seq, proposed_sha256, applied_sha256, steps, chars}` 기록. 바뀐 글자가 없으면 `steps: []`로 기록. 거절: `ai_reject {suggestion_id, base_seq, proposed_sha256}` 기록.
6. 네트워크 오류·504로 응답을 못 받거나 `409 ai_in_progress`면 3초 간격으로 같은 `request_id`를 재시도합니다(최대 45초). 결과가 이미 저장됐으면 서버가 그 결과를 그대로 돌려줍니다. 서버 장애 복구 중에는 Bedrock이 한 번 더 호출될 수 있습니다(server SPEC 5.7 보장 수준). 그래도 실패하면 `ai_error`(네트워크 오류는 `http_status: 0`·`code: "network"`, 마지막이 HTTP 응답(504·`ai_in_progress`)이면 그 상태 코드와 `code: "timeout"`).
- `502 llm_error`: 잠금 해제, "AI 제안을 받지 못했어요 (llm_error)" 표시(버튼 옆, `ai.buttonId`). 같은 `request_id`로 재시도하지 않고, 사용자가 다시 누르면 새 `request_id`로 요청합니다. 이 경우 `ai_error`는 보내지 않습니다(서버가 이미 `failed`로 기록).
- `409 ai_busy`: 서버에 진행 중인 다른 제안이 있습니다. **항상** 큐를 비운 뒤 아래 "남은 제안 정리"를 하고, 그다음 사용자가 다시 누를 수 있게 잠금을 풉니다.
- `429 rate_limited`: 잠금 해제, `retry_after_sec` 동안 버튼 비활성.
- 미확인 이벤트(`localSeq - ackedSeq`)가 50개를 넘으면 AI 버튼을 막습니다(서버의 `base_seq` 허용 범위 안에 두기 위해).
- **남은 제안 정리:** `GET /sessions/{sid}`의 `active_suggestion`을 봅니다. 에디터를 열 때(lease를 얻은 뒤)와 `ai_busy`를 받았을 때 합니다.
  - `pending`: 그 응답의 `suggestion_id`·`base_seq`·`proposed_sha256`으로 `ai_stale(reason: "resumed")`를 보냅니다.
  - `processing`: 건너뜁니다. 서버가 만료 후 `failed`로 정리하거나, 다음 요청에서 `ai_busy`가 날 수 있습니다. **아직 없음:** 그 `suggestion_id`를 `request_id`로 `POST /ai`를 다시 보내 결과를 받은 뒤 `ai_stale(reason: "resumed")`로 정리하는 것.
  - 없음: 할 일 없음.
7. `output: panel`(답 카드)은 **모든 단계(stage)에서** 쓸 수 있습니다. diff 없이 `outlines` 목록 맨 앞에 카드로 쌓고 바로 `idle`로 돌아갑니다(본문을 바꾸지 않으므로 잠금 해제). 응답의 `original`에는 보낸 선택 글(맥락)이 들어 있어 카드에 함께 보일 수 있습니다. 카드의 "커서 위치에 넣기"(`insertOutline`)는 커서 위치(선택한 글이 있으면 그 자리)에 넣고 `outline_copy {suggestion_id, text, steps, chars}` 기록 + AI mark(`stage`는 그 버튼의 단계). 하나의 되돌리기 단위입니다. 계약 2.15.0부터 `insertOutline(id, partIndex)`는 답을 문장으로 나눈 것(`splitAnswerParts`: `. ! ? …`(와 전각형)·줄바꿈에서 나누고 끝 기호는 문장에 붙이며, 앞뒤 공백을 지우고 빈 것은 버림. 같은 답이면 항상 같은 결과) 중 그 문장만 같은 `suggestion_id`의 AI mark로 넣고 `part_index`·`part_count`를 함께 기록합니다(범위 밖 번호는 아무것도 하지 않음).
8. `instruction: true` 버튼(7.3, 계약 2.15.0): `requestAI(button, { instruction })`. 앞뒤 공백을 지운 1~500자(코드 포인트)가 아니면 요청하지 않습니다(`validInstruction`, `INSTRUCTION_MAX_CHARS`). panel이면 7번처럼 카드로, replace(`input: selection`, "이 부분 다듬기")면 1~6번의 인라인 검토로 이어집니다. `AiRecord.instruction`(`listAI`)으로 새로고침 뒤에도 요청 글을 보여 줄 수 있습니다. 쓰는 동안 출처를 보이지 않는 규칙(7.5)은 그대로입니다.
9. **카드 복원:** 새로고침 뒤 에디터가 `api.listAI(sid)`(`GET /sessions/{sid}/ai`: 세션의 AI 요청 기록. 버튼, 단계, 상태, 맥락, 답; 프롬프트 원문 제외)에서 상태가 `panel`인 답을 다시 카드로 채웁니다(최신이 앞). 같은 기록으로 변형이 프롬프트 기록·타임라인을 그릴 수 있습니다.

### 5.6.1 이어쓰기 후보 (`output: continue`, CoAuthor식)

CoAuthor(Lee et al., CHI 2022)를 따른 방식입니다. `junhyun-review`(키워드 시작 이어쓰기)와 보관한 `seung-coauthor`가 썼고, 다른 변형도 `buttons.yaml`에 넣어 쓸 수 있습니다.

- 버튼: `input: document`, `output: continue`, `candidates: 1~5`(기본 1). 변형이 `useCowriteEditor({ ..., continueButton })`로 넘기면 SDK가 키보드를 처리합니다: **Tab** 요청, **↑↓** 후보 이동(`x_ai_navigate {suggestion_id, index}` 기록), **Enter** 넣기, **Esc** 닫기, **Shift+Tab** 마지막으로 닫은 후보 다시 열기. 아무것도 열려 있지 않을 때 Esc 다음 Tab은 에디터 밖으로 나갑니다(키보드 사용자를 가두지 않음). 한글 조합 중 키는 무시합니다. 후보 목록 모양은 변형이 `ai.status === "choosing"`일 때 `ai.texts`·`ai.index`로 그립니다.
- 요청: `document`는 **커서 앞 글**, `selection` 없음. 요청 전 큐 비우기는 replace와 같습니다.
- 요청 중(`requesting`, `continuing: true`)과 후보 선택 중(`choosing`)에는 **편집을 잠그지 않습니다.** 기다리는 동안 타이핑하면 그 요청은 결과가 와도 띄우지 않고 `ai_reject(reason: "typed_while_waiting")`로 기록합니다(다시 열 수 있음).
- 응답: `candidates: [{text, sha256}]`(서버가 첫 문장만 남기고 빈 것·중복을 뺌. 커서 앞이 공백으로 끝나지 않으면 앞에 공백 하나). `proposed_sha256`은 후보 묶음 전체의 해시입니다. 후보가 없으면 안내만 하고 `idle`(서버 상태 `empty`).
- 넣기(`chooseCandidate`): 고른 후보를 커서 위치에 AI 글로 넣고 `ai_accept {suggestion_id, base_seq, proposed_sha256, candidate_index, candidate_sha256, applied_sha256, steps, chars}` 기록. 커서 위치에 넣으므로 요청 뒤 글이 바뀌어도 유효합니다(stale 판정 없음). 하나의 되돌리기 단위.
- 닫기(`dismissCandidates`): `ai_reject {suggestion_id, base_seq, proposed_sha256, reason}`, `reason`은 `esc` / `typed`(타이핑) / `cursor_moved`(커서 이동) / `click_outside` / `new_request`(선택 중 다시 Tab). 서버 상태는 `dismissed`이며 종료가 아닙니다.
- 다시 열기(`reopenCandidates`): 마지막으로 닫은 묶음을 `ai_reopen {suggestion_id, base_seq, proposed_sha256}`로 기록하고 다시 보여 줍니다. 다시 연 묶음에서도 고를 수 있습니다.

### 5.7 제출

1. 편집 잠금.
2. 큐를 모두 보내 `ackedSeq === localSeq`가 될 때까지 기다림(최대 30초, 실패 시 "저장되지 않은 기록이 있어 제출할 수 없습니다" 표시 후 잠금 해제).
3. `POST /submit {client_id, final_seq: localSeq, doc, doc_sha256, text}`. 성공하면 큐 전송을 멈추고 그 세션의 큐 키를 지운 뒤 `{ok: true}`를 돌려줍니다. 화면은 `useResearchFlow().submitted()`로 PRE로 갑니다.
4. `409 unsynced_events`면 2로 돌아감(1회), 그래도 실패하면 오류 표시.
5. 제출 글자 수는 세션에 저장된 범위이고, 없으면 120–200자입니다(7.1). 변형 화면은 `useCowriteEditor().submitRange`로 범위를 읽고(기본 틀 `Writer.tsx`), 첫 막힌 이유 `submitBlockReason`이 있으면 제출 버튼을 비활성으로 둡니다. SDK `submit()`도 같은 범위를 검사해 범위 밖이면 보내지 않고 안내 문구를 돌려주며, 서버도 제출 때 다시 검사합니다(server 5.10). 입력 상한은 SDK가 2000자(`MAX_CHARS`, 공백 포함 코드 포인트)로 강제합니다(5.10).
6. 제출은 이 탭이 기록 중일 때(lease와 서버 확인 완료)만 됩니다(5.5).

### 5.8 스냅샷

- 커밋된 이벤트 50개마다, **`ackedSeq === localSeq`이고 기록기가 모으는 중인 입력이 없는 순간에만**(`recorder.grouping === false`. 모으는 중인 타이핑은 문서에는 이미 있지만 seq가 없음) `POST /snapshots {client_id, seq: ackedSeq, doc, doc_sha256}`을 보냅니다(문서가 정확히 그 seq까지의 상태여야 재현 검증이 맞음). 그 순간이 오지 않으면 다음 기회로 미룹니다. 실패해도 편집은 계속되며 다음 주기에 다시 보냅니다. 최종 스냅샷은 제출이 대신합니다.

### 5.9 재현 검증 (`replay.ts`, `pnpm verify-sessions`)

- `replay(events, schema, start = INITIAL_DOC, startSeq = 0)` → `{doc, failedSeq, error}`: 시작 문서(초기 문서 7.1 또는 스냅샷)에서 `startSeq` 다음 이벤트의 step을 `seq` 순서대로 적용합니다. 대상 타입은 `DOC_CHANGING`(`human_input`, `undo`, `redo`, `paste_internal`, `ai_accept`, `outline_copy`, `label_mark`). seq가 비면 그 seq를 `failedSeq`로 돌려줍니다. 에디터 복구(5.4)와 결과 화면의 변형 자체 지표(5.2)도 이 함수를 씁니다.
- `pnpm verify-sessions --input <export 폴더> --output <결과 폴더>`(`scripts/verify-sessions.mts`, tsx): 입력은 server `scripts/export.py` 형식(`<member>/<session>/meta.json`·`events.jsonl`·`snapshots/<seq>.json`, server SPEC 5.11). 먼저 입력이 export 하나 그대로인지 확인합니다(`export-dir.mts`의 `exportProblems`): `manifest.json`의 파일이 모두 있고 해시가 같은지, manifest에 없는 파일·폴더·심볼릭 링크가 없는지(다른 export에서 복사해 넣은 세션 폴더도 거절. macOS Finder의 `.DS_Store`만 무시), manifest의 `sessions`가 세션 폴더와 정확히 같고 세션마다 `events.jsonl`(있으면 `event_times.jsonl`도)의 줄 수가 `event_count`와 같은지. `sessions`가 없는 옛 export(세션별 수를 넣기 전)는 앞의 두 검사(해시, manifest에 없는 경로)만 하고 경고를 출력합니다(`OLD_MANIFEST_WARNING`. 보관한 옛 export를 새 검증기로 다시 검증할 수 있게). `--output`은 새 경로이거나 빈 폴더여야 하고(있는 파일이면 거절) export 폴더 안이면 안 됩니다(종료 코드 2). 그다음 제출된 세션(`final_doc_sha256` 있음)마다 초기 문서에서 재생하며 → 각 이벤트의 `content_sha256` 재계산 → 각 스냅샷 seq에서 문서 해시 비교 → `ai_accept.applied_sha256`이 `proposed_sha256`(continue는 `candidate_sha256`)과 같은지(세션에 `x_postprocess`가 있으면 건너뜀) → 마지막 seq = `final_seq` → 최종 문서 해시 = `final_doc_sha256`. 결과는 세션마다 `<결과 폴더>/<session_id>.json` `{session_id, member_id, status: "verified" | "failed", first_mismatch_seq, checked_snapshots, reason, protocol_audit, ai_audit, input_audit, provenance}`(결과 형식 버전 `VERIFY_TOOL_VERSION` 2, `export-dir.mts`). `protocol_audit`은 프로토콜별 검사(`@whomade/editor-sdk/audit`의 `PROTOCOL_AUDITS`: `verified`/`failed`/`skipped`, `reason`, `checks`. 검사가 없는 프로토콜은 `null`). `ai_audit`은 AI 기록 검사(점검 S9, `@whomade/editor-sdk/audit`의 `auditAiRecords`, `src/audit/ai.ts`, 재현이 통과한 세션만. 재현이 실패하면 `skipped`): `{version: 1, status: "verified" | "failed" | "skipped", reason, checks: {pairing, response_hash, status, accept_text}, counts: {requests, responses, accepts, flagged_conflicts}, accepts: [{suggestion_id, seq, marked_before_sha256, marked_after_sha256, expected_marked_sha256, applied_sha256, ok}], problems}`. `pairing`: `ai.jsonl`의 RES(`AI#<id>#RES#<n>`)마다 REQ가 있고 n이 REQ의 `attempt` 이하, 응답(`response`)이 있는 REQ는 그 시도의 오류 없는 RES, REQ 시도의 RES에 `error_code`가 있으면 REQ가 같은 코드로 `failed`, `abandoned_processing`이 아닌 `failed`는 그 RES가 있음. `response_hash`: REQ `proposed_sha256` = 응답의 `proposed_sha256` = 응답 글의 해시(continue는 후보마다 `sha256`과 묶음 `"\n".join(texts)`). `status`: `ai_accept`·`ai_reject`·`ai_stale`이 REQ의 `resolved_seq`이면 REQ 상태가 그 이벤트의 결과(accepted, rejected(continue는 dismissed), stale)이고 `base_seq`·`proposed_sha256`이 같음. 반영되지 않은 해소 이벤트(continue의 앞선 닫기는 제외)는 세션에 `ai_conflict` 플래그가 있을 때만 허용(`flagged_conflicts`). 거꾸로 accepted·rejected·dismissed·stale·client_error REQ의 `resolved_seq`는 그 이벤트(client_error는 `ai_error`의 `request_id`). `accept_text`: 반영된 `ai_accept`마다 실제 넣은 글(replace는 응답 `proposed`, continue는 `candidate_index`의 후보, 세션에 그 제안의 `x_postprocess`가 있으면 `processed`)의 해시 = `applied_sha256`, continue는 `candidate_sha256` = 저장된 후보 해시. 이벤트를 재생하며 수락 직전 문서에 그 제안의 AI 표시(`prov` origin `ai`, 같은 `suggestion_id`) 글자가 없고, 직후 AI 표시 글자가 끊기지 않고 문단 사이를 `"\n"`으로 이은 글이 넣은 글의 바뀐 가운데(replace, `commonEnds`, 7.5 사례 2)나 후보(continue)에서 앞뒤 줄바꿈을 뺀 것과 같음(해시로 비교해 결과에 남김). 결과에는 해시·id·seq만 남고 글은 넣지 않습니다. `replay_status`(`status`)는 바꾸지 않으며 서버 `reconcile`은 `ai_audit`을 기록하지 않습니다. `input_audit`은 자동·비인간 입력과 테스트 세션 표시(점검 S11, `auditHumanInput`, `src/audit/input.ts`, 제출 세션마다 재현 결과와 상관없이 `events.jsonl`로 계산. seq 1의 시간 창에만 `meta.json` `created_at`과 `event_times.jsonl`을 씀): `{version: 2, is_test, test_reasons, human_input_events, bursts, measured_bursts, fast_bursts, first_event_fast_bursts, fast_chars, net_chars, max_chars_per_second, max_first_event_min_cps, ime_free_hangul_events, ime_free_hangul_chars, automatic_suspect, thresholds: {fast_cps: 10, min_chars: 10, burst_gap_ms: 3000, close_ms: 300, ime_free_min_chars: 50, ime_free_hangul_share: 0.5}, burst_list: [{first_seq, last_seq, events, steps, inserted_chars, deleted_chars, net_chars, duration_ms, measured_chars, chars_per_second, first_event_chars, first_event_window_from, first_event_max_window_ms, first_event_min_cps, first_event_fast, ime_free_hangul, fast}]}`(v2: 첫 이벤트 하한·IME 없는 한글 추가, 기준 초당 15자 → 10자, 묶음 간격 2초 → 3초. v1 키는 그대로). 묶음(burst)은 seq가 이어지고 사이에 다른 이벤트가 없으며 앞 이벤트와 `ts` 간격이 `BURST_GAP_MS`(3초) 이하인 `human_input` 이벤트들입니다. 레코더는 300ms 안의 입력을 길이 제한 없이 이벤트 하나로 묶고 닫을 때(보통 마지막 입력 300ms 뒤) 시각을 찍으므로 이벤트 하나가 걸린 시간은 없습니다. 그래서 `duration_ms`는 마지막 `ts` − 첫 `ts`이고, 그 사이에 친 글자인 2번째 이벤트부터의 순 글자(`measured_chars`)를 그 시간으로 나눠 `chars_per_second`(소수 둘째 자리)를 냅니다. 이벤트가 하나이거나 시간이 0이거나 `ts`를 읽을 수 없으면 `null`. **첫 이벤트 하한(v2):** 스크립트가 글을 한 번에 넣으면 이벤트 하나가 되어 위 속도로는 잴 수 없습니다(파일럿에서 50자 넘는 이런 이벤트 14개가 표시되지 않았고 순 글자의 18%만 잼). 묶음 첫 이벤트의 글자는 바로 앞 이벤트(종류 무관: 레코더는 다른 이벤트를 기록하기 전에 열린 묶음을 먼저 닫음) 뒤, 이 이벤트의 `ts` 전에 친 것이므로 그 사이(`first_event_max_window_ms`. 레코더의 300ms 닫힘 지연은 빼지 않음: 에디터가 이벤트를 남기지 않고 묶음을 일찍 닫는 경우가 있어(Tab 이어쓰기 요청 뒤 바로 이어 친 입력, lease가 다른 탭으로 넘어감) 다음 이벤트 종류로는 어떻게 닫혔는지 알 수 없음)는 걸린 시간의 **상한**이고, `first_event_min_cps` = 첫 이벤트 순 글자 ÷ 그 시간(최소 `FIRST_EVENT_MIN_WINDOW_MS` 100ms)은 속도의 **하한**입니다. 양 끝은 같은 시계만 씁니다: 앞 이벤트와 이 이벤트의 클라이언트 `ts`(`first_event_window_from: "previous_event"`), 앞 이벤트가 없는 seq 1은 META `created_at`과 seq 1의 서버 수신 시각 `event_times.jsonl` `received_at`(둘 다 서버 시계, `"session_created"`. 수신은 이벤트가 만들어진 뒤라 창은 길어지기만 함). 클라이언트와 서버 시계는 섞지 않으며, 서버 시각이 둘 다 없으면(계약 2.27.0 전 export) seq 1은 `null`. 앞 이벤트가 없거나(seq가 빔) 시각이 거꾸로면(다른 기기에서 이어 쓴 세션의 다른 시계 등) `null`. 순 글자는 이벤트마다 `chars.inserted − chars.deleted`(0 이상)입니다(한글 IME는 조합 중인 글자를 계속 바꿔 넣어 삽입 글자가 2–3배로 셈). 묶음 속도가 초당 `FAST_INPUT_CPS`(10)자 이상이면서 잰 글자가 `FAST_INPUT_MIN_CHARS`(10)자 이상이거나, 첫 이벤트 하한이 초당 10자 이상이면서 그 글자가 10자 이상(`first_event_fast`)이면 `fast`. **IME 없는 한글(v2):** IME로 친 한글은 조합 중인 글자를 바꿔 넣느라 늘 지우므로, 순 글자 `IME_FREE_MIN_CHARS`(50)자 이상, 지운 글자 0, 넣은 공백 아닌 글자 중 한글이 `IME_FREE_HANGUL_SHARE`(0.5) 이상인 `human_input` 이벤트는 IME 없이 들어온 글입니다(외부 붙여넣기는 막히고 안의 붙여넣기는 `paste_internal`, 5.10). 개수만 남깁니다(`ime_free_hangul_events`·`ime_free_hangul_chars`, 묶음마다 `ime_free_hangul`). `fast` 묶음이나 IME 없는 한글 이벤트가 하나라도 있으면 `automatic_suspect`. 파일럿 사람 입력 묶음은 최대 초당 6.21자(p99 4.69)였습니다. **아직 없음:** 레코더가 이벤트 하나의 길이·시작 시각을 남기지 않음(`recorder.ts` 300ms 묶음에 길이 제한 없음). 바꾸면 이벤트 안 속도를 직접 잴 수 있음. `is_test`는 `test_reasons` 중 하나라도 있으면 참: `meta_is_test`(META `is_test`, server 5.15), `test_member`(manifest `env`가 `study`이고 `member_id`가 기본 `STUDY_TEST_MEMBERS` `lead`·`member1`–`member4`: 2.26.0 전 세션용. 파일럿 계정은 실제 기록이라 표시하지 않음), `smoke_topic`(주제가 `[smoke]`로 시작, server `scripts/smoke.py`). `ts`는 클라이언트 시계라 한 세션 안의 간격에만 씁니다. 결과에는 seq·개수·시각만 남고 글과 주제는 넣지 않습니다. 표시만 하므로 종료 코드와 `replay_status`를 바꾸지 않고, 요약 줄에 `marked fast input`(`automatic_suspect` 세션)·`test session` 개수를 적으며, 서버 `reconcile`은 기록하지 않습니다. `provenance`는 결과를 검사한 대상에 묶습니다: export `manifest.json`의 sha256(앵커), `meta.json`의 세션 상태(`status`·`final_seq`·`last_seq`·`final_doc_sha256`), 검증 도구(`tool`·`version`·`sdk_version`·`git_sha`·`git_dirty`(커밋 안 된 editor 변경 여부)). 종료 코드: 0 모두 통과, 1 재현이나 프로토콜 검사나 AI 기록 검사 실패(결과는 모두 씀), 2 사용법 오류(비어 있지 않거나 폴더가 아니거나 export 안에 있는 `--output` 포함), 3 export 하나 그대로가 아니거나(위 확인) 예상 못 한 오류로 멈춤(결과가 빠졌을 수 있어 기록하지 않음). 끝에 manifest의 `env`·`exported_at`·서버 `git_sha`를 출력합니다.
- seq 누락, step 적용 실패, 해시 불일치는 모두 `failed`이며 조용히 넘어가지 않습니다. 결과 반영: `server/backend`에서 `uv run python -m scripts.reconcile --apply-verification <결과 폴더>`(기본 dry run, 쓰려면 `--yes`. 세션이 `provenance`의 상태 그대로일 때만 조건부로 씀, server SPEC 5.11). 세 단계를 한 번에: `server/backend`에서 `uv run python -m scripts.verify_apply --env local`.
- `pnpm copyright-sheet --input <export 폴더> --output <결과 폴더>`(`scripts/copyright-sheet.mts`, tsx): 저작권 변형(`COPYRIGHT_VARIANTS`) 세션의 코더 시트. 제출된 세션마다 재생해 최종 문서 해시가 `final_doc_sha256`과 같을 때만 `copyrightAnalysis`를 돌리고(다르면 빼고 종료 코드 1), UTF-8(BOM) CSV 세 개와 실행 기록 JSON 하나를 씁니다(점검 S10). 모든 줄에 이 export의 앵커를 찍으므로 입력은 verify-sessions와 같은 확인(`exportProblems`)을 통과해야 합니다: manifest에 없는 세션 폴더·파일(다른 export에서 복사해 넣은 세션 등)이 있거나 해시가 다르면 세션을 읽기 전에 멈추고 아무것도 쓰지 않습니다(종료 코드 1). 참가자 글은 출력하지 않습니다.
  - `copyright-sheet.csv`: README 줄, 머리줄, 문장마다 한 줄(임시 분류, 연결된 AI 요청 글, 비어 있는 `coder1_code`·`coder2_code`(K1–K7), 맨 끝 `provisional_detail`: AI를 고침의 이유 `typed`·`polished`·`deleted`, 다듬기가 내 원래 글 없이 새로 쓴 문장이면 `ai_new_in_polish`).
  - `copyright-sessions.csv`: 세션마다 한 줄. 개수·잠정 범위·K4 힌트(거절 답 수 `k4_refusals`·`k4_refusal_inserts` 포함)·프롬프트 수, AI 단독 초안과 겹침 점수, 단독 초안의 형식 분류(`solo_form`·`solo_pov`·`solo_form_probe`), PRE·POST 설문 항목과 잠정 네 칸, POST에서 고른 칸(`self_quadrant`)과 계산한 칸이 같은지(`quadrant_match`), 연구 버전, 단독 초안 요청의 인용 빼기 감사(`solo_instructions_*`), 그 뒤 계약 2.21.0 열 `variant`, PRE·POST `ai_pct`·`coauthor`·`reason_tags`(공백으로 이음)·`reason_other`, `pct_sum_pre`·`pct_sum_post`(내 기여도 + AI 기여도. 없는 항목은 빈칸), 그 뒤 계약 2.26.0 열 `is_test`(`true`/`false`: 본 연구 테스트 계정의 세션. 행은 그대로 두므로 분석에서 `true` 행을 걸러 냄, server SPEC 5.15), 계약 2.27.0 열 `server_results_shown_at`·`server_post_opened_at`·`exposure_uncertain`(5.2·server SPEC 5.16), 그 뒤 export 때의 세션 상태(점검 S10, `meta.json`. 예전 세션에 없는 키는 서버 기본값): `status`, `channel`(없으면 `main`), `reopen_count`(없으면 `0`. 1 이상이면 자기평가 질문을 본 뒤 고친 글, server SPEC 5.3), `contract_version`, `sdk_tree_sha256`, `replay_status`(서버에 기록된 재현 검증, 없으면 `unverified`), 그 뒤 출처 `export_manifest_sha256`(export `manifest.json`의 sha256, 재현 검증 결과의 앵커와 같음)·`export_git_sha`(export한 체크아웃의 커밋, manifest `git_sha`, 옛 export는 빈칸)·`sheet_git_sha`(시트를 만든 editor 체크아웃의 커밋, git이 없으면 빈칸). 그 뒤 맨 끝에 입력 표시(점검 S11, verify-sessions와 같은 `auditHumanInput`을 이 시트가 `events.jsonl`·`event_times.jsonl`로 직접 계산. verify-sessions 결과는 필요 없음): `input_automatic_suspect`(`true`/`false`), `input_fast_bursts`, `input_ime_free_hangul`(IME 없는 한글 이벤트 수). 연구 대시보드가 내려받게 하는 같은 CSV는 출처 세 열과 입력 표시 세 열이 빈칸입니다.
  - `copyright-excluded.csv`: 시트에 넣지 않은 export 세션마다 한 줄 `member,session,variant,status,replay_status,reason,detail`. `reason`은 `no_meta`(`meta.json` 없음·읽을 수 없음), `other_variant`(저작권 변형이 아님), `not_submitted`(`final_doc_sha256` 없음), `replay_failed`(재현이 최종 문서 해시와 다름, `detail`에 이유). `replay_failed`만 종료 코드 1로 만듭니다.
  - `copyright-run.json`: 앵커 `export_manifest_sha256`, export 출처(`export`: manifest의 `env`·`exported_at`·`git_sha`·`git_dirty`, 옛 export는 `null`), 시트를 만든 체크아웃(`sheet`: `sdk_version`·`git_sha`·`git_dirty`·`analysis_version`), 개수(`counts`: `exported`·`written`·`excluded`·`excluded_by_reason`), 이유 설명(`exclude_reasons`)과 뺀 세션 목록(`excluded`). 끝에 같은 개수와 앵커·git sha를 출력합니다.

### 5.10 입력 가드

- 외부 붙여넣기 차단: 에디터 안에서 복사·잘라내기·끌기를 할 때 SDK가 그 세션 ID와 실제로 클립보드에 들어간 텍스트(ProseMirror `transformCopied`)를 메모리에 기억하고, 붙여넣는 `text/plain`이 그 텍스트와 같을 때(공백 차이 무시)만 허용합니다(`paste_internal`, 원래 mark 유지). 나머지는 막고 `paste_blocked {length}`를 기록하며 화면에 안내(`notice`)를 띄웁니다. 기억은 메모리에만 있으므로 새로고침하면 사라집니다. 복사·잘라내기·끌기·붙여넣기 직전에는 화면의 선택 범위를 에디터 상태에 먼저 맞춥니다(빠른 단축키가 이전 선택으로 처리되지 않게).
- 끌어다 놓기: 같은 규칙으로 이 세션 에디터 안의 글만 허용합니다. 옮기기(기본)는 원래 자리를 지우고 놓은 자리에 넣는 한 트랜잭션, 복사(보조 키)는 넣기만이며 둘 다 `paste_internal`로 기록하고 원래 mark를 유지합니다. 나머지는 막고 `drop_blocked`를 기록하며 안내를 띄웁니다.
- 본문 2000자(공백 포함 코드 포인트) 초과 트랜잭션은 적용하지 않습니다(7.1).
- 창·탭 이탈은 막지 않고 기록만 합니다. `visibilitychange`(hidden)·`blur`는 `blur` 이벤트로, `visibilitychange`(visible)·`focus`는 `focus` 이벤트로 기록합니다(7.2에 별도 타입 없음). 같은 상태가 연달아 나오면 하나만 기록합니다.

### 5.11 인증 토큰 저장

- 토큰은 localStorage(`cowrite:token`)에 둡니다.
- **알려진 위험:** 모든 변형이 같은 origin(배포 때는 같은 CloudFront 도메인)에서 실행되므로, 한 변형의 스크립트가 다른 팀원의 토큰을 읽을 수 있습니다. 팀원끼리 서로의 변형을 써 보는 1단계에서는 이 위험을 받아들이고, 토큰은 팀장이 SSM에서 언제든 교체·폐기할 수 있게 합니다. 외부 참가자를 받는 2단계에서는 HttpOnly 쿠키 방식으로 바꿉니다.
- **(배포 단계)** 배포된 변형에는 CloudFront 응답 헤더로 CSP가 붙습니다(server SPEC 4.3). `connect-src 'self'` 등으로 **토큰이나 글을 외부 서버로 보내는 것**은 브라우저가 막지만, 같은 origin 안에서 다른 키를 읽는 것은 막지 못합니다.
- 변형 코드는 외부 스크립트·폰트·이미지를 쓸 수 없으므로 모두 npm 패키지나 변형 폴더 안의 파일로 둡니다.
- 연구 대시보드의 사이트 화면(`/dash/index.html`, server SPEC 5.14)도 같은 origin에서 같은 키(`cowrite:token`)만 읽고 씁니다. 그래서 한 변형의 스크립트가 허용된 계정의 토큰으로 공유 스냅샷 API를 부를 수 있고, 이 때문에 공유 스냅샷에는 집계만 담습니다.

### 5.12 mock 모드

`NEXT_PUBLIC_AI_MODE=mock`이면 SDK가 백엔드 없이 메모리 서버(`src/mock.ts`)로 동작합니다. AI 응답은 서버 `mock_ai.py`·`continuation.py`와 같은 규칙(replace·panel·continue), 버튼은 변형 자신의 `buttons.yaml`(`NEXT_PUBLIC_BUTTONS`, 없으면 기본 5개), `login`은 출력 가능한 ASCII 토큰이면 `member1`로 처리(한글·공백·빈 값은 401), 이벤트는 콘솔에 출력, seq 검증(`seq_gap`·`seq_conflict`)·제안 해소(`ai_conflict`·`label_conflict` 플래그 포함)·세션 상태 전이·지표(`computeMetrics`)는 서버와 같은 규칙으로 흉내 냅니다. lease는 항상 허용합니다(두 탭 읽기 전용은 흉내 내지 않음). 새로고침하면 모두 사라집니다.

- 실행: `pnpm dev:mock`(기본 틀) 또는 `pnpm dev:all <변형> --mock` → `http://localhost:3001/v/<변형>/`. 빌드 폴더는 `.next-mock`이라 일반 개발 서버(:3000)와 동시에 띄울 수 있습니다.
- 인터넷·Docker 없이 화면 작업을 할 때 씁니다. **mock은 실제 저장·S3·인증·비밀 헤더를 확인하지 않으므로**, 연동 확인은 live E2E(로컬 API)로만 합니다.

### 5.13 연구 흐름 (`useResearchFlow`, `flow.ts`)

- 화면 순서(6장)는 SDK가 정하고 모든 변형의 `page.tsx`가 `useResearchFlow()`를 씁니다(`[연구]` 검사). 변형마다 흐름 코드를 따로 두면 순서가 바뀔 수 있기 때문입니다(자기평가 전 결과 공개 등).
- 시작: 저장된 토큰을 `/me`로 확인(`restoreLogin`) → 세션은 URL `?sid=`, 없으면 `cowrite:current_sid:<변형>` → `GET /sessions/{sid}`의 상태로 화면을 정함(`writing`→write, `submitted`→pre, `pre_done`·`revealed`→results, `post_done`→done). 세션을 찾지 못하면 주제 화면.
- **변형별 세션:** 다른 변형에서 시작한 세션은 열지 않습니다. 흐름은 URL의 `sid`를 지우고 이 변형의 현재 세션(없으면 주제 화면)으로 갑니다. 에디터(`useCowriteEditor`)도 `session.variant !== VARIANT`면 기록하지 않고 오류를 보여 줍니다. 모든 변형이 같은 origin을 써서, 다른 변형의 글이 다른 화면으로 기록되는 것을 막기 위해서입니다.
- 화면 전환은 순서를 지키는 함수(`started`, `submitted`, `preDone`, `reassess`, `postDone`, `closedTo`, `newWriting`)로만 합니다. POST는 결과 화면의 `reassess()`로만 열리고, 새로고침하면 결과 화면으로 돌아갑니다. 예외: 변형이 `useResearchFlow(resumePostFor)`를 주고 그 세션의 `results_ui_version`에 대해 참이면(지금은 `junhyun-review`의 서버 계산 POST 버전, `usesServerComputedChange`), `reassess()`가 표시용 기록(`history.state`)에 세션을 남겨 같은 탭의 새로고침 뒤에도 `revealed` 세션의 POST 화면을 다시 엽니다(POST → 결과로 돌아가면 지움). 순서는 그대로입니다. `post_done`이 되면 현재 세션 저장값을 지웁니다.
- 어느 요청이든 401이면 로그인 화면으로 갑니다(`onUnauthorized`).
- **이전 단계로(`back`)는 두 곳만:** POST → 결과(둘 다 결과를 본 뒤라 연구에 영향 없음, 입력 중인 값은 `cowrite:post_draft:<sid>`에 남음), PRE → 글쓰기(PRE 저장 전, `api.reopen(sid, via)` → server SPEC 5.3. 서버의 `can_reopen`이 `true`일 때만, 본 연구에서는 기본으로 꺼짐). 결과 → PRE, 완료 → 앞 화면, 글쓰기 → 주제는 없습니다. 다른 화면에서 `back`은 `null`이라 변형이 버튼을 그리지 않습니다. 다시 고치기가 실패하면 `back()`이 거절(reject)되고 서버 상태의 화면을 보여 줍니다.
- **브라우저 뒤로가기:** 세션 화면(글쓰기~완료)에서는 지금 기록 위에 표시용 기록(`history.pushState`)을 하나 더 두어, 뒤로가기를 눌러도 앱을 벗어나지 않습니다. 누르면 위 `back`과 같은 일을 하고(다시 고치기는 `via: "browser"`로 기록), 갈 수 없는 화면에서는 그대로 머뭅니다. 주소의 `?sid=`는 `replaceState`로 바꾸므로 화면마다 기록이 쌓이지 않습니다.

### 5.14 공통 UI와 디자인 토큰 (`ui/components.tsx`, `ui/styles.css`)

모양·동작이 변형마다 같아야 하는 부분은 SDK가 제공하고, 변형은 배치만 바꿉니다. CSS는 `import "@whomade/editor-sdk/ui.css"`.

| 컴포넌트 | 역할 |
|---|---|
| `<SyncStatus sync localSeq>` | 저장 상태(저장됨 / 저장하는 중 / 연결 끊김, 다시 보내는 중 / 다른 탭에서 쓰는 중 / 기록 문제로 멈춤). 글쓰기 화면 필수 |
| 제안 검토 | 컴포넌트가 아니라 에디터 안 decoration(5.6 4단계). 변형 코드 없음 |
| `<ProvenanceText words>` | 결과 화면 어절별 출처(사람 / AI / AI 글을 사람이 고침), 색과 밑줄 모양으로 구분, 스크린 리더용 요약(사람 n어절, AI n어절, …) |
| `<ProvenanceLegend>` | 범례 |
| `<VerificationBadge state>` | 검증 전 잠정 값 / 기록 재현 검증 완료 / 기록 재현 검증 실패 |
| `<PercentField>` | 0–100 자기평가. **값 없이 시작**(손잡이·채움 없음), 첫 방향키는 값을 정하지 않고 안내, 숫자 입력 대안. 기준점 효과 방지. 선택 옵션(계약 2.24.0, 지금은 `junhyun-review` Chapter v6만): `step={5}`(5% 간격, PageUp/Down도 5, 5의 배수가 아닌 숫자 입력은 입력란을 벗어날 때 안내하고 값 없음), `firstKey="min"`(첫 방향키가 최솟값 0을 고름, End는 100). 기본은 `step={1}`·`firstKey="hint"`로 예전과 같음 |
| `<EditorContent>` | TipTap 그대로 다시 내보냄 |

- 디자인 토큰은 `styles.css`의 `--cw-*` 변수입니다. 기본값은 기본 틀과 같은 **Astryx neutral 팔레트**: 주요 동작 `--cw-action` 거의 검정(#1B1B1B), AI `--cw-ai` 파랑(#0067CE), 주의 `--cw-alert` 빨강(#C0262C). 글꼴 Pretendard(npm). 색을 바꾸면 글자 대비(4.5:1 이상)를 다시 확인합니다.
- 변형은 자기 `globals.css`의 `:root`에서 값만 바꿉니다. 역할(주요 동작 / AI / 주의)은 서로 구분되게 지키고 색 값은 변형이 정합니다(예: 보관한 `seung-wmt`는 자기 색(차가운 회색·남색·하늘색·주홍)을 `[data-astryx-theme]`의 `--color-*`와 `:root`의 `--cw-*`에 고정했음). 일부 토큰은 바탕과 글자색 두 가지로 쓰이므로 바꿀 때 두 조합을 모두 확인합니다(`styles.css` 맨 위 설명).
- 쓰는 동안 AI 색(`--cw-ai`)을 본문 글자에 쓰지 않습니다. 화면 원칙은 `docs/UX-PROPOSAL.md`.

## 6. 기본 에디터 (`variants/_template`)

기본 틀은 Astryx 0.7.10(neutral 테마)으로 만든 화면입니다(보관한 `seung-meta-template`과 같은 코드). 팀원은 `pnpm new-variant`로 복사해 화면을 마음대로 바꾸되, 아래 화면 순서·연구 조건은 SDK와 `[연구]` 검사(8.1)가 지킵니다. 화면별 파일: `page.tsx`(화면 전환, `useResearchFlow`), `Login.tsx`, `Topic.tsx`, `Writer.tsx`, `Surveys.tsx`(PRE·POST), `Results.tsx`, `ui.tsx`(상단 막대·도구 아이콘), `providers.tsx`(Astryx 테마·한국어), `globals.css`(클래스 `mt-`).

**화면과 세션 상태 대응** (`useResearchFlow`, 5.13)

| 화면 | 진입 조건(서버 상태) | 동작 |
|---|---|---|
| 1. 토큰 입력 | 로그인 안 됨 | `login` |
| 2. 주제 입력 | URL `?sid=`도, localStorage `cowrite:current_sid:<변형>`도 없음(또는 다른 변형의 세션) | 주제 한 줄(1~100자) → `createSession({ variant: VARIANT, topic })` → URL `?sid=` |
| 3. 글쓰기 | `writing` | 에디터(최대 2000자 입력), 글자 수(제출 범위는 `cw.submitRange`, 기본 120–200, 막대 눈금 220), 버튼(`api.getButtons`), 답 카드(panel), 저장 상태(`SyncStatus`), [제출하기]. 출처 색 **표시 안 함**(예외: `PROVENANCE_VISIBLE` 변형, 8.1) |
| 4. 자기평가(PRE) | `submitted` | 본인 기여도 0~100 슬라이더 + 이유(필수). `back`이 있으면 [← 글 다시 고치기] → 3(같은 글을 이어서 고치고 다시 제출, 5.13) |
| 5. 결과 공개 | `pre_done` 또는 `revealed` | `survey.getMetrics` → 어절별 출처 표시, 지표 카드(아래), 변형 자체 지표(훅이 있을 때, 5.2), [재평가하기] 버튼. 지표 카드가 처음 그려진 시각을 `markOnce("cowrite:shown:<sid>")`로 sessionStorage에 보관. 이미 값이 있으면 덮어쓰지 않음 |
| 6. 재평가(POST) | `revealed`에서 5의 버튼으로만 진입(버튼에서 `markOnce("cowrite:post_opened:<sid>")`, 덮어쓰지 않음) | 생각이 바뀌었는지, 바뀐 %, 이유, 좋았던 점, 불편했던 점. 새로고침하면 5로 돌아감(입력 중인 값은 sessionStorage `cowrite:post_draft:<sid>`에 임시 보관). [← 결과 다시 보기] → 5(입력 중인 값은 그대로) |
| 7. 완료 | `post_done` | [새 글 쓰기] → 2 |

- 새로고침하면 `?sid=`(없으면 `cowrite:current_sid:<변형>`)로 서버 세션을 읽고 서버 상태에 맞는 화면으로 갑니다. 5·6 구분 외에는 화면을 클라이언트가 따로 결정하지 않습니다. 세션이 `post_done`이 되면 현재 세션 저장값을 지웁니다.
- `input: selection` 버튼은 선택이 없으면 비활성("고칠 부분을 먼저 선택하세요."). `ai.status`가 `idle`이 아니거나 `aiBlocked`가 있으면 모든 버튼 비활성.
- 화면 문구 중 E2E가 찾는 것은 `e2e/labels.ts`에 모읍니다: `SCREEN`(변형이 바꿔도 됨), `FIXED`(연구 조건·SDK 문구, 바꾸면 안 됨). 9장.

**결과 공개 화면 문구와 구성**

- 제목: "텍스트 출처 비율 (임시 지표)". 바로 아래 안내: "글자의 출처만 센 값입니다. 아이디어나 판단 같은 기여는 반영되지 않으며, 검증된 기여도 측정이 아닙니다."
- `verification`이 `unverified`면 제목 옆에 "검증 전 잠정 값" 표시. `verified`면 "기록 재현 검증 완료"(검증은 기록의 정확성을 확인한 것이며 기여도의 타당성을 뜻하지 않음).
- 어절 표시: 사람 / AI / AI·사람 수정을 색과 밑줄 모양으로 함께 구분(색만으로 구분하지 않음), 범례 포함.
- 지표 카드(기본 틀은 8줄, E2E `FIXED.metricRows`): 텍스트 출처 비율(`human_pct`), 최종본에 남은 사람·AI 글자 수, AI 제안(요청·수락·거절, 수락률), 직접 입력·삭제 글자 수, 되돌리기 글자 수, AI 글을 고친 글자 수, 단계별 AI 글자 수, 개요(받은 답 카드 수·본문에 넣은 횟수). AI 영향 표시를 쓰는 변형(보관한 `seung-hallmark`)은 `self_label.ai_influenced_chars` 줄을 더합니다.
- "기여도"라는 단어는 사용자의 자기평가 문항(PRE/POST)에만 씁니다.

**접근성:** 버튼 키보드 조작, 포커스 표시, 슬라이더에 숫자 입력 대안.

## 7. 공통 계약 (두 SPEC에 동일)

> 이 장은 `server/docs/SPEC.md`와 `editor/docs/SPEC.md`에 같은 글로 들어 있습니다. 다른 장을 가리킬 때는 "server 5.7", "editor 8.1"처럼 어느 SPEC인지 붙입니다.
> 계약의 원본은 이 장의 글과 코드(서버 `server/backend/app/`, SDK `editor/packages/editor-sdk/src/`의 `types.ts`·`api.ts`)입니다. 둘이 다르면 코드를 기준으로 이 장을 고칩니다.
> 기계가 읽는 계약 폴더 `server/contract/`(JSON Schema, fixture, `openapi.json`)와 두 SPEC의 7장이 글자 단위로 같은지 검사하는 `spec-sync-check.yml`은 배포 단계에서 만듭니다. 그 전까지 두 7장은 사람이 함께 맞춥니다.

### 7.0 버전

- 계약 버전은 **2.31.0**입니다. 서버 `server/backend/app/config.py`와 SDK `editor/packages/editor-sdk/src/api.ts`의 `CONTRACT_VERSION` 상수가 같은 값을 가집니다.
- SDK는 모든 요청에 `X-Contract-Version` 헤더를 보내고, 서버는 major가 다르면 `400 contract_mismatch`로 거절합니다(server 5.2).
- **major:** 호환이 깨지는 변경(필드·이벤트·상태·에러 코드의 이름이나 의미를 바꾸거나 지움, 필수 필드 추가, 검사를 더 엄격하게 함).
- **minor:** 기존 클라이언트가 그대로 동작하는 추가(선택 필드, 새 이벤트 type·상태·mark·지표 키, 새 API).
- **patch:** 스키마는 그대로이고 글이나 절차만 바뀜.
- **바꾸는 절차:** 한 PR에서 두 SPEC의 7장, 서버·SDK 코드, 두 `CONTRACT_VERSION`을 함께 고칩니다(`server/contract/`가 생기면 그것도).
- 이전 버전과의 차이는 git 기록에서 봅니다.

### 7.1 식별자와 공통 규칙

- `member_id`: 팀원·팀장 계정 `member1`–`member4`, `lead`, 본 연구 참가자 `user11`부터(`user1`–`user10`은 팀 리허설·테스트용, 분석에서 뺌. 팀장이 토큰 발급, server 6.4)
- `variant`: `_template`, 또는 `<만든 사람>-<아이디어>` 형식 `^[a-z][a-z0-9]*(-[a-z0-9]+)+$`(소문자로 시작, 소문자·숫자, 하이픈 1개 이상. 예: `junhyun-review`, `rubric-copyright`). 서버는 형식만 검사하고, `editor/variants/<variant>/buttons.yaml`이 있어야 세션을 만들 수 있습니다(server 5.8). 본 연구(`study`)에서는 서버 설정 `STUDY_VARIANTS`에 있는 변형만 세션을 만들 수 있습니다(그 밖 `403 variant_not_allowed`, 계약 2.25.0, server 5.6). 쓰지 않는 변형은 `editor/archive/variants/<variant>/`로 옮겨 보관하고(빌드·검사·배포하지 않음), 그 이름은 세션 기록에 남아 있으므로 다시 쓰지 않습니다. 변형 이름은 에디터 폴더 이름에서 정해지고 세션 기록에 남습니다. 사용자 ID(`member_id`)와는 따로입니다(루트 `AGENTS.md` 2장 예외)
- `topic`: 앞뒤 공백을 뺀 1~100자(세션 생성 시 필수)
- `session_id`, `event_id`, `request_id`(= `suggestion_id`), `client_id`: UUID v4
- 해시: SHA-256 소문자 hex.
  - JSON(문서, 이벤트): **RFC 8785(JCS, JSON Canonicalization Scheme)**로 정규화한 UTF-8 바이트를 해시. Python은 `rfc8785` 패키지, JS는 `canonicalize` 패키지. 이벤트·문서에는 실수(float)를 넣지 않습니다(정수·문자열·불리언만).
  - 문자열(`selection_sha256`, `proposed_sha256`, `applied_sha256`): 문자열의 UTF-8 바이트를 그대로 해시. 유니코드 정규화(NFC 등)를 하지 않습니다.
  - 서버와 SDK는 같은 해시를 내야 합니다. SDK 테스트(`editor/packages/editor-sdk/test/sdk.test.ts`)가 서버 Python(`rfc8785`)으로 계산한 기대값과 비교합니다.
- 초기 문서: `{"type":"doc","content":[{"type":"paragraph"}]}`. 모든 세션은 이 문서에서 시작하며, 재현 검증도 여기서 시작합니다.
- 본문 길이: 에디터는 2000자(공백 포함 코드 포인트)를 넘는 입력을 받지 않습니다(이벤트와 스냅샷 크기 상한을 지키기 위함). 제출 가능 범위는 세션마다 정해지고 기본은 120–200자입니다. 세션을 만들 때 보낸 `submit_min_chars`·`submit_max_chars`만 META에 저장되며(`GET /sessions/{sid}`도 돌려줌), 저장된 값이 없는 세션(예전 세션 포함)은 120–200자입니다. 허용되는 조합은 표 하나(서버 `app/protocols.py`, SDK `protocols.ts`. 둘이 같은지는 `editor/packages/editor-sdk/test/fixtures/protocols.json`으로 양쪽 테스트가 확인)로 정합니다: 키워드 씨앗이 없는 세션은 기본값(보내지 않음) 또는 저작권 변형(`COPYRIGHT_VARIANTS`: `rubric-copyright`, `seungwoo-rubric-copyright`. 뒤의 것은 `rubric-copyright` 결과 v9가 된 미리보기 이름으로, 그 세션을 읽으려고 남김)만 120–700(`NO_SEED_SUBMIT`), `keyword-adoption-v1`은 기본값만, `keyword-adoption-v2`는 기본값 또는 `junhyun-review`만 180–200(`submit_min_chars: 180`만 저장), `keyword-chapter-v1`·`-v2`는 `junhyun-review`만 400–700(필수). 그 밖의 조합은 `400 invalid_request`(server 5.6). 글자 수 = 텍스트 노드의 코드 포인트 수(공백 포함, 문단 구분 제외, SDK `charCount`와 같음). 변형 화면(`useCowriteEditor().submitRange`), SDK `submit()`, 서버 제출(`400 invalid_request` + `details: {chars, min, max}`)이 모두 같은 범위로 검사합니다.

### 7.2 Event

```json
{
  "event_id": "uuid",
  "session_id": "uuid",
  "seq": 12,
  "ts": "2026-11-20T10:31:22.123+09:00",
  "type": "human_input",
  "payload": {},
  "content_sha256": "hex"
}
```

- `content_sha256` = `{event_id, session_id, seq, ts, type, payload}`의 RFC 8785 정규화 해시.
- `seq`는 세션별 1부터 빈틈없이 증가합니다. 서버가 커밋한 열이 원본입니다(server 5.5).
- 전송: 2초마다 또는 50개가 쌓이면. 한 요청은 **최대 90개이면서 본문 900 KB 이하**. 서버가 확인한 `last_seq` 다음부터 보냅니다. 실패하면 브라우저에 보관했다가 재전송합니다. 같은 이벤트는 같은 `event_id`·`content_sha256`으로 다시 보냅니다.
- **문서를 바꾸는 이벤트:** `human_input`, `undo`, `redo`, `paste_internal`, `ai_accept`, `outline_copy`, `label_mark`. AI 제안 충돌 판정과 재현 검증은 이 집합을 기준으로 합니다(`label_mark`는 mark만 바꾸지만 step이 있으므로 이 집합에 들어감. 코드: SDK `types.ts`·서버 `routes/events.py`의 `DOC_CHANGING`).
- 문서를 바꾸는 이벤트의 payload에는 SDK가 `"chars": {"inserted": n, "deleted": n}`를 넣습니다. 서버는 step을 재생할 수 없으므로 지표(7.6)의 글자 수는 이 값을 합산합니다. 아래 표에서는 `steps`와 함께 생략합니다.

| type | payload | 비고 |
|---|---|---|
| `human_input` | `{"steps": [ProseMirror step JSON]}` | 입력·삭제. 300ms 단위로 묶음 |
| `undo` / `redo` | `{"steps": [...]}` | |
| `paste_internal` | `{"steps": [...]}` | 에디터 안에서 복사한 내용(붙여넣기, 끌어서 옮기기·복사) |
| `paste_blocked` | `{"length": n}` | 외부 붙여넣기 차단 |
| `drop_blocked` | `{}` | 에디터 밖 글의 드래그 앤 드롭 차단 |
| `blur` / `focus` | `{}` | |
| `ai_accept` | `{"suggestion_id", "base_seq", "proposed_sha256", "applied_sha256", "steps": [...]}`. continue는 `"candidate_index"`(0부터), `"candidate_sha256"`(고른 후보의 해시)도 | `applied_sha256`: 실제로 문서에 넣은 텍스트의 해시(후처리 훅이 없으면 `proposed_sha256`과 같고, continue는 `candidate_sha256`과 같음). continue 후보는 커서 위치에 들어감 |
| `ai_reject` | `{"suggestion_id", "base_seq", "proposed_sha256", "reason"(선택)}` | continue에서는 후보를 "닫기"(→ `dismissed`). `reason`: `esc` \| `typed` \| `cursor_moved` \| `click_outside` \| `new_request` \| `typed_while_waiting`(기다리는 동안 타이핑해 취소) |
| `ai_reopen` | `{"suggestion_id", "base_seq", "proposed_sha256"}` | 닫았던 continue 후보를 다시 열기(Shift+Tab). 상태는 바꾸지 않음 |
| `ai_stale` | `{"suggestion_id", "base_seq", "proposed_sha256", "reason": "doc_changed" \| "selection_changed" \| "resumed"}` | 적용 불가로 자동 폐기. `resumed`: 새로고침 후 남은 제안 정리 |
| `ai_error` | `{"request_id", "http_status", "code"}` | 응답을 받지 못함. 네트워크 오류는 `http_status: 0`, `code: "network"`, 타임아웃은 `code: "timeout"` |
| `outline_copy` | `{"suggestion_id", "text", "steps": [...]}`, 답의 한 부분만 넣으면 `"part_index"`, `"part_count"`도(계약 2.15.0) | 패널 카드(`output: panel`, 모든 단계) → 본문. 커서 위치에, 선택한 글이 있으면 그 자리에 넣음. `suggestion_id`가 이 세션의 panel 답이 아니면 서버가 `ai_conflict` 플래그. 일부 넣기는 `text`가 SDK `splitAnswerParts(답)`의 `part_index`번째 문장이고, 서버는 정수 `0 ≤ part_index < part_count`, 답의 문장 수가 `part_count`이고 `text`가 그 `part_index`번째 문장과 같은지 확인(서버 `app/answer_parts.py`는 `splitAnswerParts`를 그대로 옮김. 아니면 `ai_conflict`) |
| `label_mark` | `{"action": "add" \| "remove", "label": "ai_influenced", "suggestion_id": "uuid" \| null, "steps": [...]}` | 작가가 직접 정하는 "AI 영향" 표시(`influence` mark, 7.5.1)를 붙이거나 지움. `suggestion_id`는 연결한 AI 요청(선택, `remove`면 `null`). 이 세션에 없는 요청이면 서버가 `label_conflict` 플래그. ⌘Z로 되돌릴 수 있음 |
| `client_recovery` | `{"reason": "queue_lost" \| "queue_corrupt" \| "storage_full", "detail": "..."}` | 브라우저 보관 실패·손상으로 미전송 기록을 잃었음을 알림. 서버는 `client_recovery` 플래그를 남김 |
| `x_<name>` | 자유(정규화 JSON 8 KB 이하) | 변형 정의 이벤트. `name`은 `^[a-z0-9_]{1,40}$`. SDK가 만드는 것: `x_postprocess {suggestion_id, proposed, processed}`, `x_ai_navigate {suggestion_id, index}`(continue 후보 이동) |

- 위 목록 밖의 `type`은 서버가 `400`으로 거절합니다. `x_` 이벤트는 공통 지표 계산에 쓰지 않습니다.
- 서버만 쓰는 기록(`AI#REQ`/`RES`, 스냅샷)은 이벤트가 아닙니다.

### 7.3 `buttons.yaml`

```yaml
version: 1
buttons:
  - id: vocab                # ^[a-z0-9_]{1,32}$, 변형 안에서 유일
    label: 어휘 변경          # 1~20자
    stage: revision          # idea | structure | sentence | revision
    input: selection         # selection | topic | document
    output: replace          # replace(diff로 반영) | panel(카드로 보여 주고 본문에 넣을 수 있음) | continue(이어쓰기 후보)
    temperature: 0.2         # 선택, 0~1, 기본 0.2
    max_tokens: 600          # 선택, 1~2000, 기본 600
    prompt: |
      다음 문장에서 단어만 바꾸세요. 문장 구조와 의미는 유지합니다.
      {{selection}}

  - id: continue             # 예: seung-coauthor
    label: AI 이어쓰기
    stage: sentence
    input: document          # continue는 document만. {{document}} = 커서 앞까지의 글
    output: continue
    candidates: 5            # 선택, 1~5 정수, 기본 1. output: continue에서만 쓸 수 있음
    temperature: 0.75
    max_tokens: 80
    prompt: |
      아래는 "{{topic}}"에 대한 짧은 한국어 글의 앞부분입니다. 이 글 바로 뒤에 이어질 문장 하나만 쓰세요.
      {{document}}

  - id: ask                  # 참가자가 직접 쓴 요청(계약 2.15.0)
    label: AI에게 묻기
    stage: idea
    input: document
    output: panel
    instruction: true        # 선택, 기본 false. 요청마다 instruction(1~500자)이 필수
    prompt: |
      주제: {{topic}}
      지금까지 쓴 글: {{document}}
      아래 요청에 맞게 2~4문장으로 답하세요.
      {{instruction}}
```

- `version: 1` 필수. 버튼 1~10개, 파일 32 KB 이하. `prompt`는 비어 있으면 안 됨.
- 프롬프트 변수는 `{{selection}}`, `{{topic}}`, `{{document}}`만 허용. `instruction: true` 버튼만 `{{instruction}}`도 허용. `phase: review` 버튼은 아래 `phase` 항목의 변수만 허용.
- `instruction`(선택, 불리언, 기본 `false`, 계약 2.15.0): 참가자가 요청을 직접 씁니다. `output: panel`(`input: topic`·`document`)이나 `output: replace`(`input: selection`)에서만 허용. 이 버튼의 AI 요청은 `instruction`(앞뒤 공백을 지운 뒤 1~500자)이 필수이고, 다른 버튼에 보내면 `400 invalid_request`. 서버가 요청을 구분된 자료 칸으로 넣고 고정 안내문을 앞에 붙입니다(server 5.7 6단계).
- `phase`(선택, `writing`(기본) 또는 `review`, 계약 2.15.0): `review` 버튼은 PRE 저장 뒤(`pre_done`·`revealed`)에만 답하고 쓰는 동안은 `409 conflict`(server 5.7). `input: topic`, `output: panel`, `instruction` 없음에서만 허용하고, 프롬프트 변수는 `{{topic}}`, `{{text_chars}}`, `{{instructions}}`, `{{form}}`만(writing 버튼에 쓰면 오류). `{{text_chars}}`(계약 2.17.0)는 제출한 글의 글자 수(숫자만), `{{instructions}}`(계약 2.17.0)는 글쓰기 중 참가자가 `instruction: true` 버튼으로 보낸 요청 글(붙여 넣은 자기 글은 뺌), `{{form}}`(계약 2.19.0)은 제출한 글의 형식과 시점(예: `수필·에세이, 1인칭`, 분류하지 못하면 `알 수 없음`)이고, 어느 것도 참가자의 글 자체는 넣지 않습니다(server 5.7.3). 공개 목록에 `"phase": "review"`가 붙습니다.
- `output: panel`은 모든 `stage`에서 허용(답은 카드로 쌓이고, "커서 위치에 넣기"로 AI 글이 됨 → `outline_copy`, 단계는 그 버튼의 단계).
- `output: replace`는 `input: selection`에서만 허용(바꿀 범위가 선택 범위로 정해짐).
- `output: continue`는 `input: document`에서만 허용. Tab으로 요청하고, 후보 1~`candidates`개 중 하나를 골라 커서 위치에 넣음(server 5.7.1). `candidates`를 다른 `output`에 쓰면 오류.
- `pilot_prompt`(선택, 계약 2.14.0): `output: continue` 버튼에만 둘 수 있는 두 번째 프롬프트(비어 있으면 안 됨, 변수 규칙은 `prompt`와 같음). 세션 META에 `pilot_button_prompts`가 있는 세션(로컬·파일럿 미리보기의 Chapter 파일럿 세션, server 5.6)에서 서버가 로컬·파일럿 환경일 때만 `prompt` 대신 씁니다. 그 밖의 세션은 `prompt`. 공개 목록에는 나오지 않습니다.
- 검사 위치: 서버는 세션 생성 시(`422 invalid_buttons_config`), 에디터는 `pnpm check`.
- 변형 화면에 공개되는 필드는 `id`, `label`, `stage`, `input`, `output`(+`candidates`, `instruction: true`, `phase: "review"`)뿐이고 프롬프트는 서버만 읽습니다.

**기본 버튼 5개(`_template`)**

| id | label | stage | input | output |
|---|---|---|---|---|
| `outline` | 개요 제안 | idea | topic | panel |
| `storyline` | 스토리라인 변경 | structure | selection | replace |
| `expand` | 문장으로 풀어쓰기 | sentence | selection | replace |
| `logic` | 논리 검토 | revision | selection | replace |
| `vocab` | 어휘 변경 | revision | selection | replace |

### 7.4 에러 형식

```json
{"error": {"code": "seq_gap", "message": "...", "details": {"expected_base_seq": 41}}}
```

| HTTP | code | 의미 |
|---|---|---|
| 400 | `invalid_request` | 형식·해시·seq 연속성·`base_seq` 범위 오류, 제출 글자 수 범위 밖. 요청 형식 검증 실패는 `details.errors`. Chapter 세션 생성 규칙 위반은 `details.rule`(`retired_chapter_ui`·`chapter_ui_environment`·`chapter_rubric`·`judge_consent`·`judge_disabled`, 계약 2.24.0, server 5.6). 본 연구(`study`)에서 승인되지 않은 동의문의 동의는 `details.rule`(`consent_not_approved`: 승인 표에 없는 버전, `consent_text_mismatch`: 그 버전의 승인된 해시와 다름)과 `details.consent_version` (계약 2.26.0, server 5.15) |
| 400 | `contract_mismatch` | 계약 major 버전 불일치 |
| 401 | `unauthorized` | |
| 403 | `forbidden` | 비밀 헤더 불일치 (배포 단계) |
| 403 | `reopen_disabled` | 이 환경에서는 다시 고치기(`reopen`)가 꺼져 있음 (server 5.3) |
| 403 | `variant_not_allowed` | 본 연구(`study`)에서 `STUDY_VARIANTS`에 없는 변형의 세션 생성, 또는 그 변형을 고르는 온보딩, `details.variant` (계약 2.25.0, 온보딩은 2.26.0, server 5.6·5.15). 계약 2.26.0–2.30.0에서는 본 연구에서 온보딩으로 고른 방식과 다른 변형의 세션 생성도 이 코드였음(`details.rule: onboarding_variant_mismatch`). 2.31.0부터 참가자는 두 방식을 모두 쓸 수 있어 이 규칙은 없음 (server 5.15) |
| 403 | `consent_required` | 본 연구(`study`)에서 `REQUIRED_CONSENT_VERSION`의 승인된 동의와 그 버전의 온보딩을 마치지 않고 세션 생성, `details.consent_version`·`details.rule`(`consent_missing`: 그 버전의 동의 기록 없음, `consent_text_mismatch`: 기록의 해시가 승인된 해시와 다름, `onboarding_missing`: 그 버전의 방식 선택 없음). `STUDY_TEST_MEMBERS` 계정은 검사하지 않음 (계약 2.26.0, server 5.15) |
| 403 | `research_forbidden` | 공유용 연구 대시보드 스냅샷을 볼 수 있는 계정이 아님(`RESEARCH_VIEWERS`에 없음. 기본은 아무도 없음, server 5.14) |
| 404 | `not_found` | |
| 409 | `conflict` | 상태 전이 위반. 같은 동의 버전에 다른 동의문 해시(`details.consent_version`), 이미 고른 것과 다른 온보딩 선택(`details.display_order`·`details.chosen_variant`에 저장된 값) (계약 2.26.0, server 5.15) |
| 409 | `consent_required` | 동의 기록이 없는 버전의 온보딩, `details.consent_version` (계약 2.26.0, server 5.15) |
| 409 | `session_in_progress` | 본 연구(`study`)에서 `REQUIRED_CONSENT_VERSION`이 켜진 동안, 참가자(`STUDY_TEST_MEMBERS` 밖)에게 `post_done`이 아닌 세션이 있는데 새 세션 생성. `details.session_id`·`details.variant`·`details.status`(가장 최근에 만든 그런 세션). 사후 평가(POST)까지 마친 뒤 다음 글을 시작 (계약 2.31.0, server 5.15) |
| 409 | `channel_mismatch` | 다른 채널(본 빌드 / 미리보기 빌드)에서 만든 세션 (server 5.2) |
| 409 | `session_closed` | `writing`이 아닌 세션에 편집·AI 요청 |
| 409 | `lease_held` | 다른 탭이 작성 중, `details.lease_until` |
| 409 | `seq_gap` | `details.expected_base_seq` |
| 409 | `seq_conflict` | 같은 seq에 다른 내용 |
| 409 | `unsynced_events` | 제출 시 `final_seq ≠ last_seq`, `details.last_seq` |
| 409 | `ai_in_progress` | 같은 `request_id` 처리 중 |
| 409 | `ai_busy` | 이 세션에 진행 중인 다른 제안이 있음, `details.active_suggestion_id` |
| 409 | `baseline_required` | 사람 초안을 먼저 확정해야 하는 세션(`baseline-v1`: `review_enabled`이고 키워드 시드가 없음)에서 확정 전의 AI 요청·제출 (server 5.7, 5.10) |
| 409 | `review_required` | 결과 공개 전 평가 단계가 끝나지 않음(`details.locked_by`), 또는 결과 공개 전의 Judge 결과 요청 (server 5.13) |
| 409 | `wrong_protocol` | 세션 프로토콜에 없는 요청: Chapter 세션이 아닌데 `/chapters`·글뭉치 평가, `-judge-ab-v7`이 아닌데 `POST /sessions/{sid}/judge-preparation` (server 5.6, 5.13, 계약 2.28.0) |
| 409 | `judge_preparing` | `-judge-ab-v7` 세션의 Judge 준비(JOB)가 아직 끝나지 않아 `GET /metrics`(결과 공개)를 미룸. details 없음, A/B 같음 (계약 2.28.0, server 5.13) |
| 409 | `doc_corrupt` | 저장된 최종 문서가 없거나 해시가 맞지 않아 그 문서로 계산하지 않음(예: review 버튼의 `{{text_chars}}`·`{{form}}`, server 5.7.3) |
| 409 | `judge_exposure_required` | Judge 공개 동의 세션에서 처음 본 결과 화면의 영수증 없이 POST (server 5.13) |
| 409 | `judge_result_invalid` | 게시된 Judge 결과가 고정된 증거와 맞지 않거나, 영수증이 보여 준 화면과 다름 (server 5.13) |
| 413 | `payload_too_large` | |
| 422 | `invalid_buttons_config` | buttons.yaml 검증 실패 또는 변형 폴더에 파일 없음 |
| 429 | `rate_limited` | AI 요청 한도 초과, `details.retry_after_sec` |
| 500 | `unknown_protocol` | 세션에 저장된 키워드 프로토콜을 서버가 모름 (server 5.6) |
| 502 | `llm_error` | AI 요청 실패(저장된 `failed` 결과 재요청 포함). 로컬에서 `BEDROCK_MODEL_ID`가 설정된 경우도(server 5.7) |
| 503 | `retry_later` | 일시적 충돌·스로틀, 같은 요청 재시도 |

### 7.5 `prov` mark

```json
{"type": "prov", "attrs": {
  "origin": "human | ai",
  "suggestion_id": "uuid | null",
  "stage": "idea | structure | sentence | revision | null",
  "edited": false,
  "after_ai": false
}}
```

- `origin`: 그 글자를 만든 쪽. AI 제안을 수락해 들어간 글자는 `ai`.
- `edited`(AI 글자만): 수락 이후 사람이 그 AI 구간의 글자를 바꾼 적이 있으면 `true`. 바꿈은 AI 글자를 지우거나 다른 글자로 덮어쓰기(잘라내기, AI 글을 선택하고 붙여넣기 포함), 또는 아무것도 덮어쓰지 않고 같은 제안의 AI 글자 사이에 글자를 넣기(치기·붙여넣기 모두. 문단 나눔만은 아님)입니다. AI 글 앞뒤 경계에 입력, 문단 나눔, 옆의 사람 글자 지우기, 같은 답의 두 카드 사이에 있는 사람 글을 선택해 덮어쓰기, 같은 글자로 덮어쓰기는 바꿈이 아닙니다. `true`는 바뀐 자리의 AI 구간에만 붙고, 다른 문단이나 다른 카드에 있는 같은 `suggestion_id` 글자에는 퍼지지 않습니다.
- `after_ai`(사람 글자만): AI 글자 바로 앞·뒤나 AI 구간 안에 사람이 입력한 글자면 `true`(AI 글 옆이나 안에서 사람이 쓴 흔적. 경계에 입력한 것만으로는 AI 글이 `edited`가 되지 않음).
- "AI 구간"은 같은 `suggestion_id`를 가진 연속한 글자들입니다(같은 문단 안).
- `prov`는 `inclusive: true`입니다. 사람 글 뒤에 이어 친 글자는 표시를 물려받아 추가 step이 없고, AI 글 옆에 친 글자는 SDK 플러그인이 `human` + `after_ai: true`로 고칩니다.
- 사람 편집에서 바뀐 글자는 step마다 옛 글과 새 글의 앞뒤 공통 부분을 뺀 가운데만입니다. 공통 부분은 옛 mark를 유지하므로, 브라우저가 조합 중인 한글 글자 노드를 다시 읽어도 AI 글자가 사람 글자가 되지 않습니다. 세부는 editor 5.3.
- 위 `edited`·`after_ai` 규칙(바뀐 AI 글자만 `edited`, 경계 입력은 고침이 아님)은 루트 `AGENTS.md` 7.3에서 바꾼 것입니다. 그 전 SDK는 AI 글에 닿기만 해도(경계의 공백·Enter, 옆 사람 글자 지우기, 잘라내기) 그 제안의 글자를 문서 전체에서 `edited`로 표시했고, 한글 입력 중 AI 글이 통째로 사람 글(`after_ai`)이 되기도 했습니다. 어느 SDK로 기록했는지는 세션 META의 `sdk_tree_sha256`로 구분합니다. 그 세션에 이미 보여 준 결과(지표·결과 화면)는 그대로 두고, 예전 세션을 새 규칙으로 다시 계산할지는 나중에 정합니다(이벤트를 재생해 다시 매길 수 있음).
- HTML로는 `<span data-prov data-origin="human|ai" data-suggestion-id data-stage data-edited data-after-ai>`로 그려집니다. 쓰는 화면에서 `[data-origin]`에 스타일을 주지 않습니다(예외 변형만, editor 8.1).
- 원래 누가 썼는지와 그 뒤 누가 고쳤는지는 mark와 이벤트 열로 함께 판단합니다. mark는 최종본의 상태, 이벤트 열은 과정입니다.

| # | 상황 | 최종 mark |
|---|---|---|
| 1 | 사람이 입력 | `human` |
| 2 | 사람 글을 AI가 바꾸고 수락 | 바뀐 글자만 `ai`(+`suggestion_id`, `stage`). 바뀌지 않은 앞뒤 글자는 `human` 유지 |
| 3 | AI 글 중간에 사람이 입력 | 새 글자 `human` + `after_ai: true`, 넣은 자리 앞뒤로 이어진 같은 AI 구간의 글자 `edited: true`(다른 문단·다른 카드의 같은 제안 글자는 그대로) |
| 4 | AI 글 일부를 사람이 삭제(잘라내기, 다른 글자로 덮어쓰기 포함) | 지운 자리에 이어진 남은 AI 글자 `edited: true`(같은 문단 안. 덮어쓴 새 글자는 `human` + `after_ai: true`) |
| 5 | AI 글을 다시 AI가 바꾸고 수락 | 바뀐 글자는 새 `suggestion_id`·`stage`의 `ai`, `edited: false` |
| 6 | 패널 카드(개요 포함)에서 본문으로 넣기(`outline_copy`) | `ai`, `stage`는 그 버튼의 단계(개요는 `idea`), 해당 `suggestion_id` |
| 7 | AI 수락 후 undo | 수락 전 mark로 되돌아감(ProseMirror history) |
| 8 | 거절·stale | mark 변화 없음 |
| 9 | 에디터 안에서 AI 글을 복사해 붙여넣기 | 붙여넣은 글자도 원래 mark 유지(`ai`, 같은 `suggestion_id`). AI 글 앞이나 끝에 붙여넣으면 주변 AI 글은 그대로이고, AI 글을 선택한 채 붙여넣거나 같은 제안의 AI 글자 사이에 붙여넣으면 그 자리에 남은 AI 글자만 `edited: true`(붙여넣은 글자는 남은 글로 세지 않음) |
| 10 | 사람이 AI 글을 고친 뒤 undo | 고치기 전 상태로 되돌아가며 `edited`·`after_ai`도 함께 복원 |
| 11 | AI 구간 바로 앞이나 뒤 경계에 사람이 입력 | 새 글자 `human` + `after_ai: true`. 인접 AI 구간은 그대로(`edited`로 바꾸지 않음) |
| 12 | 사람 글과 AI 글에 걸쳐 선택한 뒤 AI가 바꾸고 수락 | 바뀐 글자는 새 제안의 `ai`. 남은 옛 AI 글자는 원래 `suggestion_id` 유지, `edited`는 바꾸지 않음 |
| 13 | continue 후보를 골라 넣기 | 커서 위치에 넣은 글자 전부 `ai`(+그 제안의 `suggestion_id`, 버튼의 `stage`). 기존 글자는 그대로 |
| 14 | 사람 글에 "AI 영향" 표시(`label_mark`) | `prov`는 그대로 `human`. `influence` mark만 추가(아래) |
| 15 | AI 글 끝·처음·중간에서 문단 나눔(Enter), AI 글 옆의 사람 글자 지우기(잘라내기 포함), AI 글자를 같은 글자로 덮어쓰기 | AI 글자 mark 변화 없음(`edited` 아님) |
| 16 | AI 글 옆이나 안에서 한글 조합(브라우저가 조합 중인 글자 노드를 다시 읽음) | 새로 조합한 글자만 `human`(AI 글자에 붙으면 `after_ai: true`), AI 글자는 `ai` 유지. 경계면 사례 11, 안이면 사례 3과 같음. 조합 중 글자가 같은 AI 글자 옆에서 사라지면 AI 글자는 지운 것으로 보지 않음 |

### 7.5.1 `influence` mark (작가가 직접 정하는 "AI 영향" 표시, HaLLMark)

```json
{"type": "influence", "attrs": {"suggestion_id": "uuid | null"}}
```

- `prov`와 따로 둡니다. `prov`(기록된 출처)는 절대 바꾸지 않으며, 자기 보고를 기록된 출처와 섞지 않습니다(루트 `AGENTS.md` 2장).
- `origin: ai` 글자에는 붙이지 않습니다(이미 AI로 기록됨). 사람 글에만 붙고, 선택 범위 안의 AI 글은 건너뜁니다.
- `suggestion_id`: 영향을 준 AI 요청(선택). 없으면 `null`.
- `inclusive: false`: 표시 끝에서 이어 친 글자는 표시를 물려받지 않습니다.
- 붙이고 지우는 것은 SDK(`markInfluence(suggestionId?)`/`clearInfluence()`)만 하며 `label_mark` 이벤트(mark step)로 기록됩니다(7.2). 하나의 되돌리기 단위라 ⌘Z로 되돌릴 수 있고, 재생하면 재현됩니다.
- HTML로는 `<span data-influence data-influence-id>`. 쓰는 화면에서 `[data-influence]`에 스타일을 주지 않습니다(예외 변형만, editor 8.1).
- 지표는 `self_label`(7.6)로만 세고 텍스트 출처 비율에는 넣지 않습니다.

### 7.6 지표 (임시, 텍스트 출처 기반)

> 이 지표들은 **임시 텍스트 출처 기반 지표**입니다. 사람의 지적 기여도를 측정하는 검증된 공식이 아닙니다. 화면과 문서에서 "기여도"라고 단정하지 않고 "텍스트 출처 비율(임시 지표)"로 표기합니다. `formula_version: temp-2`.

**공통 정의**

- 글자: 최종 문서 텍스트의 유니코드 코드 포인트 1개. 공백은 세지 않습니다(줄바꿈 포함).
- 어절: 공백으로 나눈 단위.
- step 글자 수: `ReplaceStep`/`ReplaceAroundStep`의 삽입 글자 = `slice` 안 텍스트 노드 글자 수, 삭제 글자 = 적용 직전 문서에서 `from..to` 범위의 텍스트 글자 수. mark만 바꾸는 step(`AddMarkStep` 등, 예: `label_mark`)은 0. SDK가 이 값을 이벤트 payload의 `chars`로 넣고, 서버는 그 값을 합산합니다(7.2).
- 문서 글자 순회: 블록 경계와 `hardBreak`는 공백 하나로 봅니다(어절 구분용).

| 키 | 계산식 | 원천 | 계산 시점 | 제외 | 수집하지 못하는 것 |
|---|---|---|---|---|---|
| `direct_edit.inserted_chars` | `human_input` step 삽입 글자 합 | 커밋된 이벤트 | 지표 첫 조회 | `undo`/`redo`/`paste_internal`/`ai_accept`/`outline_copy`/`label_mark` | 에디터 밖에서 쓴 메모, 머릿속 구상 |
| `direct_edit.deleted_chars` | `human_input` step 삭제 글자 합 | 커밋된 이벤트 | 같음 | 위와 같음 | |
| `history.undo_chars` / `history.redo_chars` | `undo`·`redo` step의 삽입+삭제 글자 합(각각) | 커밋된 이벤트 | 같음 | | |
| `paste.internal_chars` | `paste_internal` 삽입 글자 합 | 커밋된 이벤트 | 같음 | | |
| `residual.human_chars` | 최종본에서 `origin: human` 글자 수 | 최종 스냅샷 mark | 같음 | 공백 | AI 제안을 보고 사람이 직접 옮겨 친 글자는 `human`으로 셈 |
| `residual.ai_chars` | 최종본에서 `origin: ai` 글자 수 | 최종 스냅샷 mark | 같음 | 공백 | |
| `post_ai_edit.ai_chars_edited` | 최종본에서 `origin: ai` AND `edited: true` 글자 수 | 최종 스냅샷 mark | 같음 | | 수정 후 다시 지워져 최종본에 없는 흔적 |
| `post_ai_edit.human_chars_after_ai` | 최종본에서 `origin: human` AND `after_ai: true` 글자 수 | 최종 스냅샷 mark | 같음 | | |
| `self_label.ai_influenced_chars` | 최종본에서 `origin`이 `ai`가 아니면서 `influence` mark가 있는 글자 수 | 최종 스냅샷 mark | 같음 | 공백 | 작가의 자기 보고. 텍스트 출처 비율·`residual`에 넣지 않음 |
| `ai_suggestions` | 서버 제안 상태로만 집계: `requested`(REQ 수), `accepted`, `rejected`, `dismissed`, `empty`, `stale`, `failed`(`failed`+`client_error`), `abandoned`, `panel`. `accept_rate` = accepted ÷ (accepted + rejected + dismissed), 분모 0이면 `null`(소수 셋째 자리 반올림). 계산 시점에 아직 `processing`·`pending`인 제안은 `abandoned`로 셉니다(제출 이후이므로) | 서버 AI 기록 | 같음 | 입력 검증에서 거절돼 기록이 없는 요청 | 사용자가 제안을 읽기만 한 시간, 머릿속 반영 |
| `by_stage.ai_chars` | 최종본 `origin: ai` 글자를 `stage`별로 | 최종 스냅샷 mark | 같음 | 공백 | |
| `by_stage.panel_responses` | `panel` 상태 제안 수(모든 단계) | 서버 AI 기록 | 같음 | | 카드를 보고 사람이 직접 쓴 내용(사람 글자로 셈) |
| `by_stage.outline_copies` | `outline_copy` 이벤트 수(모든 패널 카드 넣기) | 커밋된 이벤트 | 같음 | | |
| `text_source.human_pct` | 아래 식 | 최종 스냅샷 mark | 같음 | | 위 "수집하지 못하는 것" 전부 |

**`text_source.human_pct` 식**

- 어절 출처: 어절 안 글자 중 많은 쪽(동점이면 `human`). AI 어절에 `edited: true` 글자가 하나라도 있으면 `ai_edited`.
- `human_pct` = (human 어절 + ai_edited 어절 × 0.5) ÷ 전체 어절 × 100, 소수 첫째 자리 반올림. 전체 0어절이면 `null`.

```json
{
  "formula_version": "temp-2",
  "label": "텍스트 출처 비율(임시 지표)",
  "verification": "unverified",
  "text_source": {"human_pct": 62.5, "words_total": 40,
    "words": [{"text": "오늘은", "origin": "human"}, {"text": "새로운", "origin": "ai_edited", "stage": "revision"}]},
  "residual": {"human_chars": 98, "ai_chars": 37},
  "direct_edit": {"inserted_chars": 140, "deleted_chars": 22},
  "history": {"undo_chars": 6, "redo_chars": 0},
  "paste": {"internal_chars": 0},
  "post_ai_edit": {"ai_chars_edited": 6, "human_chars_after_ai": 3},
  "self_label": {"ai_influenced_chars": 0},
  "ai_suggestions": {"requested": 5, "accepted": 2, "rejected": 1, "dismissed": 0, "empty": 0, "stale": 0, "failed": 1, "abandoned": 0, "panel": 1, "accept_rate": 0.667},
  "by_stage": {"ai_chars": {"idea": 0, "structure": 10, "sentence": 18, "revision": 9}, "panel_responses": 1, "outline_copies": 0}
}
```

- `verification`: 조회 시점의 세션 `replay_status`(`unverified` / `verified` / `failed`).
- 자기평가 비교(PRE·POST)는 `/metrics` 응답에 넣지 않고 export 단계에서 계산합니다(server 5.13).
- 서버 AI 기록이 필요한 값(`ai_suggestions`, `by_stage.panel_responses`)은 공식적으로 서버만 계산합니다. SDK `computeMetrics(doc, events, reqStatuses?, verification?)`는 같은 모양 전체를 돌려주지만 이 두 값은 넘겨받은 제안 상태 목록(`reqStatuses`, mock 모드가 넘김)으로만 셉니다. SDK 테스트는 서버 `metrics.py`가 만든 기대값 fixture(`editor/packages/editor-sdk/test/fixtures/metrics-*.json`, 제안 상태 목록 포함)와 결과 전체를 비교합니다.
- 쓰는 동안 출처를 보여 주는 변형용으로 SDK `provenanceCounts(doc)`가 같은 규칙(공백 제외)으로 `{human, ai, influenced, total}`을 셉니다(`influenced`는 AI 영향으로 표시한 사람 글자, `human`에서 뺌).
- `/metrics` 결과는 첫 조회 때 계산해 저장하고 다시 계산하지 않습니다. 그래서 계산할 때의 코드에 없던 키(예: `self_label`, `ai_suggestions.dismissed`·`empty`)는 그 세션의 저장값에 없을 수 있습니다.

### 7.7 AI 제안 상태

```text
processing ──(Bedrock 성공, replace)──> pending ──ai_accept──> accepted
     │                                     ├──ai_reject──> rejected
     │                                     ├──ai_stale───> stale
     │                                     ├──ai_error───> client_error
     │                                     └──제출────────> abandoned
     ├──(Bedrock 성공, panel)──> panel
     ├──(Bedrock 성공, continue, 후보 0개)──> empty
     ├──(Bedrock 성공했으나 세션이 이미 제출됨)──> abandoned
     ├──(Bedrock 오류·타임아웃)──> failed
     └──(processing_until 경과)
            ├─ attempt = 1: 재요청이 넘겨받아 processing(attempt = 2)
            └─ attempt = 2 또는 다른 제안 요청이 들어옴: failed (error_code = abandoned_processing)

output: continue (후보 1개 이상)
processing ──> pending ──ai_accept(후보 선택)──> accepted
                  │  ├──ai_stale──> stale
                  │  ├──ai_error──> client_error
                  │  └──제출──────> abandoned
                  └──ai_reject(닫기)──> dismissed ──ai_accept(후보 선택)──> accepted
                                           │  ↺ ai_reject, ai_reopen (상태 그대로)
```

- 종료 상태: `accepted`, `rejected`, `stale`, `client_error`, `abandoned`, `panel`, `empty`, `failed`. 종료 상태는 다시 바뀌지 않습니다.
- `dismissed`(continue만): 닫았지만 다시 열어(`ai_reopen`) 수락할 수 있는 상태입니다. `accepted`로만 바뀔 수 있고, 제출 때 `abandoned`로 바꾸지 않습니다(지표에서는 "수락 안 함"으로 셈, 7.6).
- continue 수락은 고른 후보(`candidate_index`·`candidate_sha256`)로 검증하고, 커서 위치에 넣으므로 요청 뒤 글이 바뀌어도 유효합니다. 한 배치 안에서 같은 제안의 상태가 여러 번 바뀌면(닫기 → 다시 열기 → 수락) 한 번의 업데이트로 기록합니다(DynamoDB는 한 트랜잭션에서 같은 항목을 한 번만 바꿀 수 있음).
- 상태 전이는 모두 DynamoDB 조건부 쓰기(`status = <이전 상태>`)로 합니다. 조건이 맞지 않는 해소 이벤트는 저장하되 상태를 바꾸지 않고 `ai_conflict` 플래그를 남깁니다.
- 한 세션의 진행 중 제안(`processing`·`pending`)은 최대 1개입니다(`AIACTIVE` 항목). `panel`·`empty`·`dismissed`가 되면 AIACTIVE를 지웁니다.

### 7.8 세션 상태와 시점

```text
writing ──submit──> submitted ──PRE──> pre_done ──GET metrics──> revealed ──POST──> post_done
   ^                    │
   └──────reopen────────┘   (PRE 저장 전, 다시 고치기. 본 연구 study에서는 기본으로 꺼짐)
```

| 필드 | 기록 시점 |
|---|---|
| `submitted_at` | 제출 성공 (다시 고치기 뒤에는 마지막 제출) |
| `reopens[].at` | 다시 고치기(`reopen`) 성공 |
| `pre_submitted_at` | PRE 저장 |
| `metrics_first_served_at` | 지표 첫 조회(→ `revealed`) |
| `results_shown_at`(클라이언트, 선택) | 지표 카드가 **처음** 화면에 그려진 시각, POST 본문으로 전달 |
| `post_opened_at`(클라이언트, 선택) | POST 화면을 **처음** 연 시각, POST 본문으로 전달 |
| `post_submitted_at` | POST 저장 |
| `survey_comparison_first_viewed_at` | Chapter v6에서 PRE·POST 비교를 처음 화면에 보인 뒤 `POST /sessions/{sid}/survey/comparison-view`(계약 2.24.0, 재시도해도 처음 값, server 5.13) |
| 화면 표시 `shown_at`(서버, `S#<sid>#DISPLAY#<kind>`) | 결과 화면이 값을 처음 그린 뒤(`results_shown`, 보여 준 값 `summary`와 함께), POST 화면을 처음 연 뒤(`post_opened`), Chapter v6 비교를 처음 그린 뒤(`comparison_shown`) `POST /sessions/{sid}/display`(계약 2.27.0, 종류마다 처음 기록 유지, 보여 준 값이 바뀌면 다시 보내 옆에 남김, server 5.16). 분석의 노출 기준은 `results_shown`의 `shown_at`, 없으면 `metrics_first_served_at`(server 5.13) |

## 8. 변형 규칙, 배포, 보안

### 8.1 Next.js 정적 export 규칙 (`scripts/check-rules.mjs`가 검사)

- `next.config.ts`: **변형 이름은 폴더 이름 하나로 정합니다.** `const VARIANT = basename(process.cwd());` → `basePath: \`/v/${VARIANT}\``, `env.NEXT_PUBLIC_VARIANT`(SDK `VARIANT`, 세션 기록), 서버가 읽는 `variants/<이름>/buttons.yaml`, Playwright 주소가 모두 같은 값을 씁니다. 이름을 코드 여러 곳에 따로 적으면 새 변형의 세션이 다른 변형 이름으로 기록될 수 있기 때문입니다. 그 밖에 `output: "export"`, `trailingSlash: true`, `images: { unoptimized: true }`, `env.NEXT_PUBLIC_BUTTONS: publicButtonsJson()`, `transpilePackages: ["@whomade/editor-sdk"]`, `agentRules: false`, `distDir: process.env.NEXT_DIST_DIR ?? ".next"`. `assetPrefix`는 쓰지 않습니다(basePath가 `_next` 경로에도 적용됨). `check-rules`는 이름·export·trailingSlash·basePath·unoptimized 설정 문자열이 있는지와 `assetPrefix`가 없는지 검사합니다.
- `--built`: 빌드 결과(`out/`)에 `index.html`, `404.html`, `_next/static`이 있는지, HTML 안의 에셋 경로가 모두 `/v/<variant>/_next/`로 시작하는지 검사합니다. 지금 변형은 모두 한 페이지라서, 페이지마다 `<경로>/index.html`인지는 따로 검사하지 않습니다.
- 금지(오류): `'use server'`, `app/api/`, `route.ts`, `middleware.ts`, `next/headers`, 동적 세그먼트 `[param]` 폴더, `getServerSideProps`, `revalidate`, `next/image`.
- 페이지 컴포넌트(`app/**/page.tsx`) 맨 위에 `'use client'`.
- 경고: `fetch`·`XMLHttpRequest` 직접 호출, `cowrite:` 저장소 키 직접 접근, `@tiptap/` 직접 import, 기여도 입력용 다른 슬라이더(`type="range"`, `Slider`).
- `buttons.yaml`이 있어야 하고 7.3 규칙을 지켜야 합니다(서버와 같은 검사).
- **`[연구]` 검사**(오류, 주석을 뺀 변형 `app/` 코드 전체 기준, 화면을 처음부터 새로 짜도 연구 조건이 지켜지는지 확인):
  - 필수: `useResearchFlow()`, `useCowriteEditor()`, `<EditorContent>`, `<SyncStatus>`, `<PercentField>` 두 곳(PRE·POST), `<ProvenanceText>`, `<ProvenanceLegend>`, `<VerificationBadge>`, `createSession({ variant: VARIANT, ... })`, `markOnce`의 `cowrite:shown:`·`cowrite:post_opened:` 기록, 6장 결과 화면 문구 3개(제목, 안내, 검증 안내) 그대로.
  - 금지: 출처 속성 `data-prov`·`data-origin`·`data-suggestion-id`·`data-stage`·`data-edited`·`data-after-ai`·`data-influence`(선택자·코드 모두)와 `dataset.<그 속성>` 접근(쓰는 동안 출처·AI 영향 표시를 보이게 하는 것), `@whomade/editor-sdk/src` 내부 import, `packages/`를 상대 경로로 가져오기.
  - 필수(브라우저): `e2e/mock.spec.ts`에 `await expectProvenanceHidden(page);`(SDK `@whomade/editor-sdk/testing`). 에디터 옆에 SDK가 그리는 출처별 span(사람, AI, AI 고침, AI 뒤 사람, AI 영향 표시)을 같은 CSS 아래 그려 색·투명도·굵기·밑줄·테두리·필터·`::before/::after` 등 보이는 스타일을 비교합니다. 코드 검사를 피하는 우회(CSS 이스케이프, JS로 붙인 클래스 등)도 잡습니다.
  - 패키지: 기본 틀에 없는 의존성은 고정 버전이어야 하고(아니면 오류), 고정 버전이어도 "팀장 승인 확인" 경고.
  - **출처 표시 예외:** `check-rules.mjs`의 `PROVENANCE_VISIBLE`(팀장만 추가)에 있는 변형은 출처 속성 금지와 `expectProvenanceHidden` 필수를 건너뜁니다. 지금은 비어 있습니다(승인됐던 `seung-hallmark`는 `editor/archive/variants/`에 보관해 검사하지 않음). 그 변형의 파일럿 세션은 "출처를 보고 쓴" 다른 조건이므로 분석 때 다른 변형과 따로 봅니다.
  - **PRE 다시 보이기 예외:** 저장된 PRE를 읽는 SDK 함수(`survey.getPre`, `api.getSurveyPre`, 계약 2.21.0)는 `check-rules.mjs`의 `PRE_SHOWN_ON_RESULTS`(팀장만 추가, 지금은 `rubric-copyright`만. 결과 v9부터 이 화면이고, 예전에는 미리보기 `seungwoo-rubric-copyright`)에 있는 변형만 쓸 수 있고, 다른 변형의 `app/` 코드에 있으면 오류입니다. 결과 화면에서 PRE 답을 다시 보여 주면 재평가(POST)가 그 값에 끌릴 수 있기 때문입니다. 결과 v9 화면에서 이어 쓴 결과 v1–v8 세션에는 PRE를 읽지도 보여 주지도 않습니다(화면이 세션의 `results_ui_version`으로 가름). 이 화면의 PRE·POST는 다른 조건이므로 분석 때 PRE를 보여 주지 않은 결과 v1–v8 세션과 합치지 않습니다(`results_ui_version`으로 구분).

### 8.2 변형 만들기

```bash
pnpm new-variant <만든 사람>-<아이디어> [--owner <GitHub 사용자명>] [--branch]   # 예: pnpm new-variant seung-focus (보관한 변형 이름과 예전 미리보기 이름 `seungwoo-rubric-copyright`는 쓸 수 없음)
```

- 이름 형식은 서버와 같은 `^[a-z][a-z0-9]*(-[a-z0-9]+)+$`(7.1). 이미 있는 폴더면 실패.
- `--branch`면 먼저 `variant/<이름>` 브랜치를 만들고 그 브랜치로 전환합니다(새 폴더가 그 브랜치에 커밋되게).
- `_template` → `variants/<이름>/` 복사(`node_modules`, `.next*`, `out`, `test-results`, `OWNER` 등 생성물 제외), `package.json`의 `name`을 변형 이름으로. basePath는 폴더 이름에서 자동으로 정해지므로 고치지 않음.
- `OWNER`에 GitHub 사용자명(`--owner`, 없으면 `gh api user`로 조회, 실패하면 빈 줄과 경고).
- 변형 노트 `AGENTS.md`(8.4 틀)와 `CLAUDE.md`(`@AGENTS.md`)를 만듦.
- 그다음 `pnpm install`(lock 파일에 한 줄 추가됨) → `pnpm dev:all <이름>`.

### 8.3 팀원 규칙: `editor/AGENTS.md`(폴더 규칙)와 `editor/variants/AGENTS.md`(팀원용 안내)

`editor/AGENTS.md`는 editor 폴더 전체 규칙(구조, 출처 숨김·SDK 전용 규칙, 실행 명령), `editor/variants/AGENTS.md`는 비개발자 팀원 기준 안내서(시작하기, 바꿔도 되는 것과 파일 위치, 연구 조건, 확인하기, 패키지 추가, 디자인 라이브러리 문제, 막혔을 때, 올리기, 함께 일하는 AI에게)입니다. 내용 요약:

- 수정해도 되는 곳: 자기 `variants/<variant>/`만. `packages/`, `scripts/`, `server/`, 루트 파일, 다른 변형 폴더 수정 금지
- 쓸 수 있는 것: SDK 공개 API(5.1)와 공통 UI(5.14), 훅(5.2), `logEvent`, `buttons.yaml` 형식(7.3: replace·panel·continue)
- 연구 조건: 8.1 `[연구]` 검사 항목 전부. 편집 잠금·이벤트 기록을 우회하지 않기
- 실행: `pnpm install` → `pnpm dev:all <variant>`(또는 `--mock`)
- 점검: 올리기 전에 항상 `pnpm check <variant>`와 `pnpm e2e <variant> --mock`. PR에서는 CI(`.github/workflows/check.yml`)가 그 변형의 `pnpm check <variant>`와 mock 테스트를 돌림(SDK 등 공통 파일을 바꾸면 전체). 실패하면 `e2e/labels.ts`의 `SCREEN`(내 문구) / `FIXED`(연구 조건)로 원인을 나눔
- 새 패키지는 팀장 승인 후 그 변형에만 `--save-exact`로 설치
- 올리기: `variant/<variant>` 브랜치에서 작업하고 PR을 열면 팀장 리뷰 후 `main`에 합침. **(배포 단계)** 브랜치 push → 자동 배포(`https://xxxx.cloudfront.net/v/<variant>/`)와 CI Job Summary 안내
- 서버 기능이 필요하면 변형 `AGENTS.md`의 "백엔드 요청"에 적기
- 글에 이름·연락처 같은 개인 정보를 쓰지 않기

### 8.4 변형 `AGENTS.md` 틀

`new-variant`가 만들어 넣습니다(`_template`에는 없음). 옆에 `CLAUDE.md`(`@AGENTS.md`)도 만듭니다.

```markdown
# <variant>
> 작업 규칙과 안내: `editor/variants/AGENTS.md` (…). 이 파일은 내 변형의 노트입니다.
## 아이디어 (한두 줄)
## 가설: 이 변형을 쓰면 사용자는 자기 기여를 어떻게 느낄 것인가
## 바꾼 것 (화면 / 버튼 / 프롬프트 / 지표)
## 써본 소감
## 백엔드 요청
```

### 8.5 권한 경계 (배포 단계)

**지금 있는 것:** `.github/CODEOWNERS`(`* @leo-im`)와 `.github/workflows/check.yml`. `main` 브랜치 보호(검사 통과·코드 소유자 리뷰 필수)는 GitHub 설정에서 켭니다(저장소 플랜이 허용할 때, 아래 참고). 아래 IAM 경계는 아직 없습니다.

**지금(2026-12-05):** 저장소를 공개로 바꿔 Free에서도 보호가 강제됩니다. `main`은 팀장만 push·merge, PR과 검사 통과 필수, 강제 push·삭제 금지이고, `study-v*` 태그는 팀장만 만듭니다. 아래는 비공개였을 때의 한계입니다.

**GitHub 플랜의 한계(GitHub 문서):** 비공개 저장소의 보호 브랜치, 필수 PR 리뷰, code owners 강제는 GitHub Pro·Team 이상 기능입니다. 비공개 저장소의 배포 보호 규칙(environment protection rules)도 Free에서는 쓸 수 없습니다. 저장소가 GitHub Free 비공개라면:

- 쓰기 권한이 있는 팀원은 `main`을 포함한 모든 브랜치에 push할 수 있습니다.
- 브랜치에서 워크플로 파일을 고치면 그 브랜치의 push는 **고친 워크플로로** 실행됩니다. 폴더 검사·OWNER 검사 같은 CI 단계는 건너뛸 수 있습니다.
- 그래서 CI 검사와 CODEOWNERS는 **실수 방지·리뷰 요청용**이고, 보안 경계가 아닙니다.

**실제 경계는 AWS IAM에 둡니다(server SPEC 4.6).**

1. AWS 신뢰 정책은 GitHub OIDC 토큰의 `sub`와 `aud`만 조건으로 쓸 수 있으므로, 모노레포 `whomadethis`의 `sub`에 `actor`와 `event_name`을 넣도록 커스터마이징합니다(`include_claim_keys = ["repo", "context", "event_name", "actor"]`). 저장소 단위 설정이라 백엔드 배포 역할에도 같은 형식이 적용되며, 백엔드·인프라 역할은 `actor = 팀장`을 요구합니다(server SPEC 4.6).
2. 팀원마다 배포 역할 `deploy-variant-<member_id>`를 두고, 신뢰 정책은 `sub`가 "이 저장소 + 그 팀원의 변형 브랜치 + `push` 이벤트 + 그 팀원의 `actor`"일 때만 허용합니다. 워크플로 파일을 고쳐도 토큰의 `actor`·`event_name`은 GitHub가 정하므로 바꿀 수 없습니다.
3. 각 역할의 권한은 자기 prefix의 S3 쓰기뿐입니다: 사이트 버킷 `v/<변형>`, 설정 버킷 `config/<변형>`. **CloudFront 무효화 권한은 없습니다.** `CreateInvalidation`은 배포 단위까지만 리소스를 지정할 수 있고 경로로 제한할 수 없기 때문이며, 변형 배포에는 무효화가 필요 없습니다(server SPEC 4.4). 백엔드·DynamoDB·데이터 버킷 권한도 없습니다.
4. **정할 것:** 변형 이름이 `<만든 사람>-<아이디어>`(7.1)이고 `member_id`로 시작하지 않으므로, 팀원별 브랜치·S3 prefix 패턴(예: 만든 사람 이름 → `member_id` 대응표)을 배포를 만들 때 정합니다.
5. 정확한 `sub` 형식(새 저장소는 소유자·저장소 불변 ID 포함)은 인프라 구축 전에 설정 후 실제 `sub`를 출력해 확인하고 신뢰 정책 패턴을 확정합니다. 그 정책이 실제로 거부·허용하는지는 9장의 권한 오용 테스트로 확인합니다.
6. 모노레포라 팀원 에이전트도 `server/` 코드를 읽을 수 있습니다. 수정 범위는 `editor/AGENTS.md` 규칙으로 제한하고, 실제 방어는 위 IAM 경계가 합니다.

**SDK 버전과 빌드 추적**

- 빌드 때 `scripts/sdk-hash.mjs`가 `packages/editor-sdk/` 트리 해시(`sdk_tree_sha256`: 파일 경로 순으로 `경로\0sha256(파일)\n`을 이어 붙인 SHA-256, `node_modules`·`dist` 제외)를 계산해 번들 상수(`NEXT_PUBLIC_SDK_TREE_SHA256`)로 넣습니다. 이것은 지금 동작합니다.
- 실험 데이터에 쓰인 SDK는 세션 META의 `sdk_version`·`sdk_tree_sha256`·`schema_version`·`contract_version`으로 추적합니다.
- **(배포 단계)** `build-info.json`(`git_sha`, `sdk_tree_sha256`, `sdk_version`, `contract_version`, 빌드 시각)을 만들어 `v/<variant>/build-info.json`으로 함께 배포합니다.
- **(배포 단계)** `sdk-allowlist.yml`: `main`에서 SDK가 바뀌면 팀장 역할로 `config/_sdk/allowlist.json`에 새 해시를 추가합니다. 팀원 역할은 이 경로에 쓸 수 없습니다. 백엔드는 세션 생성 시 받은 `sdk_tree_sha256`이 allowlist에 없으면 `sdk_unlisted` 플래그를 남깁니다(server SPEC 6.1). 클라이언트가 보고하는 값이므로 **실수로 다른 SDK를 쓴 경우는 잡지만, 일부러 조작한 경우는 잡지 못합니다.**

**위험 구분: 1단계에서 받아들이는 것과 2단계 전에 반드시 해결할 것**

| 위험 | 1단계(팀원 파일럿) | 2단계(본 연구 참가자) 전 필수 조치 |
|---|---|---|
| 팀원이 다른 팀원 prefix에 배포 | IAM에서 거부 | 유지 |
| 워크플로 수정으로 다른 AWS 리소스 접근 | 역할 권한 밖이라 거부 | 유지 |
| 팀원이 다른 팀원 브랜치에 커밋 push | 배포는 실패하지만 커밋은 남음. 수용 | 실험용 에디터는 팀장만 배포 |
| 팀원이 `main`의 SDK를 고침 | 보호 브랜치를 강제할 수 없으면 막을 수 없음. allowlist·`build-info.json`으로 사후 확인. 수용 | SDK를 팀장 전용 저장소나 유료 플랜(보호 브랜치)으로 분리, 또는 실험용 빌드는 팀장이 고정 SHA에서만 생성 |
| 변형 코드가 같은 origin의 다른 토큰을 읽음 | CSP로 외부 유출은 막고, 같은 origin 안의 사용은 수용. 토큰 교체로 대응 | 실험용 에디터만 별도 경로·쿠키(HttpOnly, `Path` 제한)로 인증하고 팀원 변형과 분리 |
| 변형이 편집 잠금·기록을 우회 | 서버 검증(seq·해소 규칙)과 재현 검증으로 탐지. 수용 | 실험에는 팀장이 검토한 단일 에디터만 사용 |

**무료 플랜 유지 판단:** 1단계는 연구 데이터 저장소에 대한 권한이 CI에 전혀 없고, 팀원끼리의 신뢰를 전제로 하므로 무료 플랜으로 진행할 수 있습니다. 2단계는 위 표의 필수 조치가 있어야 하며, 그 조치 중 가장 단순한 것은 "실험용 에디터를 팀장 전용 저장소에서 빌드·배포"입니다.

### 8.6 `deploy-variant.yml` (배포 단계)

**지금 있는 것(파일럿):** 2026-11-27부터 GitHub Actions를 쓰지 않으므로 팀장 PC의 로컬 배포 스크립트(저장소 밖, 팀장 전용, server SPEC 3.2)가 `.github/workflows/deploy-variants.yml`(남겨 두되 팀장이 `gh workflow disable`로 꺼 둠, server SPEC 3.2)과 같은 단계를 팀장 자격 증명으로 실행합니다. `main`(= `origin/main`)에서 바뀐 변형만(SDK·스크립트·워크플로가 바뀌면 전체, `.github/scripts/ci-scope.sh`로 판단) 팀장 역할(`deploy-variant-lead`)로 먼저 SDK 타입 검사·테스트를 한 번(실패하면 아무것도 올리지 않음), 변형마다 `pnpm check <변형> --build-only`(규칙·빌드·빌드 결과 검사. 변형 타입은 `next build`가 검사. 빌드 때 `NEXT_PUBLIC_API_BASE=/api/v1`) → `scripts/upload-variant.mjs`(아래 7·8단계와 `build-info.json`) → `scripts/smoke-routes.mjs`(9단계 + `build-info.json`의 `git_sha`)를 실행합니다. 팀원 브랜치 push 배포(1~4단계, 팀원별 역할)는 아직 없고, 팀원 변형은 팀장이 PR을 합친 뒤 배포합니다. 아래는 원래 설계입니다.

1. 트리거: `variant/**` push. 권한 `id-token: write`, `contents: read`. `concurrency: { group: deploy-<variant>, cancel-in-progress: true }`.
2. 브랜치에서 `<variant>` 추출, `variants/<variant>/` 존재 확인.
3. (실수 방지) 이 브랜치가 `main`과 비교해 바꾼 파일이 모두 `editor/variants/<variant>/`(저장소 루트 기준) 안인지, `OWNER`·`MEMBER_GITHUB_USERS`와 `github.actor`가 맞는지 확인.
4. `MEMBER_GITHUB_USERS`에서 `github.actor`에 해당하는 `member_id`를 찾아 `DEPLOY_ROLE_ARN_<MEMBER_ID>`로 OIDC 로그인. 실제 권한 판단은 AWS가 합니다.
5. `pnpm check`(해당 변형 기준).
6. `sdk-hash.mjs` → `next build` → 빌드 결과 검사(8.1) → `build-info.json` 생성.
7. `upload-variant.mjs`: 두 번으로 나눠 올립니다.
   - ① `out/_next/static/`을 먼저 `s3://$SITE_BUCKET/v/<variant>/_next/static/`에 **`--delete` 없이** 업로드(`public, max-age=31536000, immutable`). 이미 열려 있는 페이지가 옛 파일을 계속 불러올 수 있도록 옛 정적 파일은 지우지 않습니다. 파일 이름에 해시가 있어 덮어쓰기 충돌도 없습니다.
   - ② 나머지(`*.html`, `build-info.json` 등)를 `--delete --exclude "_next/static/*"`로 sync(`*.html`은 `Cache-Control: no-cache`). 새 HTML이 새 정적 파일보다 먼저 보이는 일이 없도록 ①이 끝난 뒤에 실행합니다.
   - 쌓이는 옛 정적 파일은 1단계 규모에서는 정리하지 않습니다(용량이 작음). 정리가 필요해지면 `build-info.json` 기록으로 최근 3개 빌드 외 파일을 지우는 스크립트를 따로 둡니다.
8. `buttons.yaml`을 7.3 스키마로 검증 → `s3://$CONFIG_BUCKET/config/<variant>/buttons.yaml`.
9. `smoke-routes.mjs`(배포 직후 HTML 캐시가 남아 있을 수 있어 최대 60초 재시도): `/v/<variant>/` 200 HTML, `/v/<variant>` 301 → `/v/<variant>/`, HTML이 참조하는 `_next/static` 파일 하나 200, `/v/<variant>/__nope__/` 404.
10. 실패하면 어느 단계에서 왜 실패했는지 한국어로 Job Summary에 출력(지금의 로컬 스크립트는 터미널에 출력).

`deploy-template.yml`은 `main` push 중 `variants/_template/` 변경 시 같은 5~9단계를 `DEPLOY_ROLE_ARN_LEAD`로 실행합니다. `sdk-allowlist.yml`은 `main` push 중 `packages/editor-sdk/` 변경 시 `DEPLOY_ROLE_ARN_LEAD`로 allowlist에 해시를 추가합니다.

### 8.7 미리보기 배포 (팀장 로컬 배포 스크립트, 예전 `deploy-preview.yml`·`cleanup-preview.yml`)

팀원이 PR을 합치기 전에 같은 변형의 여러 버전을 파일럿 사이트에 올려 써 보는 길입니다. 파일럿과 함께 2026-12-05에 운영을 마쳐 지금은 쓰지 않고, 아래는 운영하던 때의 설계입니다.

- **브랜치 → 주소:** `preview/<변형>/<버전>`을 push하고 팀장에게 요청하면, 팀장이 로컬 배포 스크립트(`deploy-local.sh --preview <변형>/<버전>`)로 그 브랜치 머리 커밋의 그 변형 하나만 빌드해 `https://<사이트>/p/<변형>/<버전>/`에 올립니다. 버전은 소문자·숫자·하이픈 1~32자(앞뒤 하이픈 없음). 같은 브랜치에 다시 push한 뒤 다시 배포하면 덮어씁니다. 2026-11-26까지는 push만으로 `deploy-preview.yml`이 배포했지만 GitHub Actions를 쓰지 않으면서 팀장 배포로 바뀌었습니다(워크플로 파일은 남겨 두되 팀장이 꺼 둠. 켜져 있으면 push만으로 아래 확인 없이 배포되므로 server SPEC 3.2대로 `gh workflow disable`). 배포 역할 `deploy-preview`(S3 `p/*`·`config/preview/*`와 캐시 무효화만)도 쓰지 않으므로, 스크립트가 그 경계를 대신 지킵니다: 브랜치 코드는 팀장 `main` 체크아웃 밖의 임시 worktree에서 AWS 환경 변수 없이 설치·검사·빌드하고, 팀장 자격 증명으로 도는 `editor/scripts/`의 `upload-variant.mjs`·`smoke-routes.mjs`·`sdk-hash.mjs`·`build-info.mjs`는 브랜치 것이 `main`과 같을 때만 씁니다(다르면 `main`을 받아 다시 push). 브랜치 코드(설치 스크립트, `next build`)가 같은 worktree에서 돈 뒤라 디스크의 파일이 바뀌었을 수 있으므로, 업로드 직전에 네 파일을 `main` 커밋의 내용으로 다시 씁니다. 다만 브랜치 코드는 팀장 PC에서 팀장 사용자로 돌므로 이 경계는 실수와 단순한 바꿔치기를 막을 뿐, 자격 증명 캐시까지 막지는 못합니다(빌드 전 확인이 그래서 필요). 빌드 전에 `main`과 다른 파일을 보여 주고, `--yes`로도 건너뛸 수 없는 확인을 받습니다.
- **보관 태그(점검 S12):** 미리보기를 배포할 때마다 업로드 전에 `archive/preview/<변형>/<버전>/<커밋 40자>`(annotated) 태그를 만들어 origin에 올립니다. 올리지 못하면 배포하지 않습니다. 미리보기 세션은 META `channel`(`preview:<변형>/<버전>`)과 `client_build_git_sha`(5.16)를 남기므로, 브랜치를 지운 뒤에도 이 태그로 그 화면 코드를 찾을 수 있습니다. 이미 배포된 커밋(`/p/<변형>/<버전>/build-info.json`의 `git_sha`)이 브랜치 머리와 다르고 태그가 없으면 그 커밋도 함께 태그합니다. 태그는 `editor/scripts/preview-archive.sh`(팀장 스크립트는 `main` 체크아웃의 것을 씀)로 만듭니다.
  ```bash
  editor/scripts/preview-archive.sh status                        # origin의 미리보기 브랜치마다 머리 커밋이 보관됐는지 (읽기만)
  editor/scripts/preview-archive.sh can-delete <변형>/<버전>       # 지워도 되면 종료 코드 0
  editor/scripts/preview-archive.sh tag <변형>/<버전> <커밋> --push  # 태그를 만들어 origin에 올림 (팀장)
  ```
- **지우기:** 미리보기 브랜치는 **머리 커밋의 보관 태그가 origin에 있을 때만** 지웁니다. 정리도 팀장이 합니다(`deploy-local.sh --remove-preview <변형>/<버전>`): 태그를 확인하고(없으면 멈춤, `--archive-preview <변형>/<버전>`으로 배포 없이 태그만 남길 수 있음) `p/<변형>/<버전>/`, `config/preview/<변형>/<버전>/`, 캐시를 지운 뒤, 따로 확인을 받아 브랜치를 지웁니다. 팀원이 브랜치를 직접 지우지 않습니다(정리 워크플로를 꺼 두어 파일이 남고, 태그 없이 지우면 그 코드를 잃을 수 있음). 그 미리보기의 세션 기록은 테이블에 남습니다. 태그는 지우지 않습니다.
- **기존 브랜치:** 이 규칙 전에 만든 미리보기 브랜치(예: `preview/seungwoo-rubric-copyright/v1`–`v5`, `preview/junhyun-review/chapter-replay-52`)는 팀장이 `preview-archive.sh status`로 확인하고 `--archive-preview`로 머리 커밋과 배포된 커밋을 태그합니다.
- **빌드:** `COWRITE_PREVIEW_VERSION=<버전>`으로 변형의 `build`를 돌리면 `next.config.ts`의 `variantBasePath(VARIANT)`(SDK `@whomade/editor-sdk/build`)가 basePath를 `/p/<변형>/<버전>`으로, `NEXT_PUBLIC_PREVIEW`를 버전으로 정합니다. 비어 있으면 지금과 같은 `/v/<변형>`. `check-rules --built`도 같은 값으로 에셋 경로를 봅니다. 업로드는 `upload-variant.mjs --preview <버전>`(`p/<변형>/<버전>/`, `config/preview/<변형>/<버전>/buttons.yaml`), 확인은 `smoke-routes.mjs --preview <버전>`.
- **기록:** 같은 API·테이블에 기록되고 세션 META의 `channel`이 `preview:<변형>/<버전>`입니다(server SPEC 5.2). 본 빌드와 미리보기, 다른 버전끼리는 서로의 세션을 열 수 없습니다(`409 channel_mismatch`). SDK의 현재 세션 키도 빌드마다 따로입니다(`cowrite:current_sid:<변형>@<버전>`). 로그인 토큰은 같은 사이트라 함께 씁니다. 사용량은 `usage_report`의 채널별 표와 `--channel`로 나눠 봅니다.
- **한계:** 서버는 파일럿 서버 하나라 서버 변경은 미리볼 수 없습니다. 브랜치 SDK의 계약 버전이 파일럿 서버보다 높으면 배포가 이유를 적고 멈춥니다. 미리보기를 지원하는 `next.config.ts`(`basePath: variantBasePath(VARIANT)`)가 없는 브랜치도 멈추고 `main`을 받으라고 안내합니다. 브랜치 코드는 팀장 PC에서 빌드되므로(AWS 환경 변수만 뺌) 팀장이 바뀐 파일을 보고 배포합니다. 로컬 개발 서버(`pnpm dev`)는 API가 다른 포트라 브라우저가 페이지 경로를 보내지 않아, 로컬에서 만든 세션은 모두 `main`으로 저장됩니다.

## 9. 테스트

**명령** (`editor/`에서)

| 명령 | 내용 |
|---|---|
| `pnpm check` | `pnpm typecheck`(모든 패키지 `tsc --noEmit`) → `pnpm test` → `pnpm check-rules` → `pnpm build`(모든 변형 정적 빌드) → `pnpm check-rules --built`. 올리기 전에 항상 |
| `pnpm check <변형>` | 그 변형만: SDK·변형 타입 검사 → `pnpm test` → `check-rules --only` → 그 변형 빌드 → 빌드 결과 검사 (약 10초) |
| `pnpm test` | SDK Vitest(`packages/editor-sdk/test/*.test.ts`, 개수는 루트 AGENTS.md) |
| `pnpm e2e [<변형>] [--mock]` | 그 변형의 Playwright E2E(기본 `_template`). `--mock`은 mock 프로젝트만, 개발 서버도 3001번만 띄움(`E2E_ONLY=mock`) |
| `pnpm check-setup` | 준비물 확인(Node 24, pnpm 12, git 사용자, Chrome, 패키지 설치, gh 로그인, Docker, uv). `node scripts/check-setup.mjs`로도 |
| `pnpm dev:all <변형> [--mock]` | `scripts/dev-all.mjs`: (live) DynamoDB Local(Docker, `server/`의 `docker compose up -d`) → 테이블 생성 → API `:8010`(이미 켜져 있으면 재사용) → 변형 `:3000`. `--mock`이면 변형만 `:3001`. 포트가 이미 쓰이면 안내 후 종료. Ctrl+C로 이 명령이 켠 것만 끔(DynamoDB Local은 Docker에 남음) |
| `pnpm copyright-sheet` | 저작권 변형 세션의 코더 시트(5.9). 입력은 서버 `scripts.export` 결과 |
| `pnpm verify-sessions` | 기록 재현 검증(5.9). 전체 순서: 서버 `scripts.export` → `verify-sessions` → 서버 `scripts.reconcile --apply-verification`(dry run, `--yes`로 씀). 한 번에: 서버 `scripts.verify_apply` |

CI(`.github/workflows/check.yml`)는 PR은 PR 전체의 바뀐 파일로, `main` push는 그 push가 바꾼 파일(`before`..`sha`, 모르면 전체)로 범위를 정합니다(`.github/scripts/ci-scope.sh`). 범위 안에서 `pnpm check`, 변형의 `pnpm e2e <변형> --mock`, 서버 ruff·pytest를 돌립니다. 설치는 공통 action `.github/actions/editor-setup`(pnpm store와 변형별 Next 빌드 캐시, 서버는 uv 캐시)을 씁니다.

| PR에서 바뀐 것 | 돌리는 것 |
|---|---|
| 문서만(`*.md`, `docs/`) | 없음. 예외: Judge 지시문 `editor/scripts/experiments/issue15/JUDGE_PROMPT_V1.md`(V1 방법 `judge-v1-2x2`)는 SDK·서버·대시보드가 데이터로 읽으므로 editor 전체, 서버, 대시보드. B6 방법(`judge-b6-pnoexample-2x2`, 계약 2.30.0)의 vendoring한 `server/backend/judge_worker/bottom_up/handoff/`(지시문 `prompts/P-noexample.system.txt`, `*.py`, 해시가 고정된 `*.md`도 데이터)는 아직 `ci-scope.sh`에 줄이 없어 지금은 `*.md`는 아무 검사도, 그 밖(`*.txt`·`*.py`)은 서버 검사만 돎. 지시문을 읽고 어댑터를 띄우는 SDK 테스트(`judge-b6.test.ts`, `chapter-report-b6.test.ts`, `build:judge-worker` 번들)와 `f07f7bdc`를 고정한 대시보드 픽스처는 CI에서 빠지므로, 팀장이 `ci-scope.sh`의 `*.md` 줄 앞에 `server/backend/judge_worker/bottom_up/handoff/*) editor=all; server=true; dashboard=true ;;`를 더해야 함. 그 전에는 다시 vendoring할 때 `judge_worker/bottom_up/README.md` 5번의 로컬 명령을 돌림 |
| `editor/variants/<변형>/`만 | 그 변형의 `pnpm check <변형>`, `pnpm e2e <변형> --mock` |
| 그 밖의 `editor/`(SDK, 스크립트, lock 파일), 지운 변형 | editor 전체 |
| `server/`(`server/infra/` 제외) | 서버 ruff·pytest |
| `research-dashboard/`, `editor/scripts/verify-export-session.mts`, `editor/apps/research-dashboard/` | 대시보드 검사(SDK·`editor/package.json`·lock 파일·`contract/`·`_template/package.json`이 바뀌어도 함께). `editor/apps/research-dashboard/`(Astryx 버전)는 변형 검사·배포 범위에 들지 않음 |
| `.github/`, 루트 파일, 처음 보는 경로 | 전부 |

작업은 `changes`(범위 정하기), `editor`, `dashboard`(연구 대시보드 타입 검사와 단위 테스트, Astryx 버전의 타입 검사와 빌드), `server`(서버 테스트와 `server/infra` 검사를 한 작업에서) 넷입니다. 무료 플랜 시간을 아끼려고(작업마다 1분 단위로 올려 셈) PR에 새로 push하면 그 PR의 이전 실행을 취소하고, Draft PR은 "Ready for review"로 바꿀 때까지 검사하지 않습니다. 브랜치 보호를 켜면 `editor`와 `server`를 필수로 지정합니다(건너뛴 작업은 통과로 봄). ESLint는 아직 없습니다.

**Vitest (주요 항목)**

- lease(`lease.test.ts`): 첫 lease는 항상 서버 확인, 한 번에 한 시도, 실패 뒤 서버 확인, 짧은 갱신은 확인 없음, 긴 공백 뒤 새 탭 ID는 공백당 한 번(확인·lease 재시도는 같은 ID), 이벤트 저장도 lease 연장으로 셈, 늦은 응답은 보낸 시각 기준, 늦게 성공한 첫 lease도 확인, 확인 중 기록·편집 멈춤, 답 없는 확인은 시간 제한 후 재시도, 다른 탭이 썼으면 새로고침, 실패 시 전송 멈춤 유지, 겹친 갱신의 늦은 응답 무시.
- 큐와 복구(`queue.test.ts`): 저장 공간 초과(한 번만 기록하고 반복되지 않음, 편집은 멈추고 메모리 기록은 보냄, 메모리에만 남은 미전송 이벤트 알림, 보내기가 완전히 실패하면 멈춤), 저장된 큐와 서버 기록이 갈라진 seq 찾기(`firstDivergence`), 복구 사유 보관(서버 저장 확인 뒤에만 삭제, 저장소가 차면 sessionStorage).
- 해시: 서버와 같음(이벤트 내용 해시: 한글·이모지·중첩·null·bool / 문서 해시 키 순서 무관 / 문자열 해시는 정규화 없는 UTF-8).
- 출처: 입력은 human, AI 글 안 입력 = 사례 3, 일부 삭제 = 사례 4, undo 복원 = 사례 10. 실제 에디터와 기록기로 돌리는 `prov-edits.test.ts`: 경계 입력·문단 나눔·옆 사람 글자 지우기·같은 글자 덮어쓰기는 `edited` 아님(사례 11, 15), 바뀐 AI 글자는 그 자리의 이어진 글자만 `edited`, AI 글 위 붙여넣기(사례 9), 한글 조합 다시 읽기(AI 글 유지, 같은 글자가 이어지면 커서로 자리 정함, 사례 16), 흐름마다 기록 재생 결과가 같음.
- 기록과 재생: 모으는 중인 입력은 문서에는 있지만 seq가 없음(스냅샷 조건), lease 없는 기록기·비활성(읽기 전용) 기록기는 기록 안 함, 이어 치기는 글자당 step 1개, AI 글 바로 뒤 입력은 human+after_ai(AI 글은 `edited` 아님), 기록 재생 = 같은 문서·mark, `payload.chars` 계산, seq 누락·잘못된 step은 재생 실패.
- `computeMetrics` = 서버 지표(실제 기록 세션 1개 + fixture 사례들).
- AI 영향 표시: `influence`는 별도 mark, origin 유지, 끝에 이어 쳐도 늘어나지 않음, 재생으로 재현, `provenanceCounts`.

**E2E (변형마다 mock + live)**

모든 변형(`_template`, `rubric-copyright`, `junhyun-review`)이 `e2e/`에 `mock.spec.ts`·`live.spec.ts`를 가집니다. 아래 mock·live 목록은 기본 구성(mock 4 + live 6, 보관한 `seung-*` 변형이 이 구성)입니다. `_template`은 여기에 테스트가 더 있고, `rubric-copyright`·`junhyun-review`는 자기 기능에 맞춘 테스트 세트를 따로 가집니다(예: `rubric-copyright`의 `ime-mock.spec.ts`는 AI 글 옆 한글 조합 입력(7.5 사례 16), `junhyun-review`의 `chapter-pilot.spec.ts`는 글뭉치 누적 재생과 Judge 공개). 변형별 개수는 루트 AGENTS.md를 봅니다. `playwright.config.ts`는 `mock` 프로젝트(`:3001`, `pnpm dev:mock`)와 `live` 프로젝트(`:3000`, `pnpm dev`)를 두고 개발 서버를 스스로 켭니다(이미 떠 있으면 재사용, 3000번에 **다른** 변형이 떠 있으면 실패). live는 로컬 API(`:8010`)와 DB가 필요합니다. 화면 문구는 `e2e/labels.ts`(`SCREEN`/`FIXED`), 공통 동작은 `e2e/helpers.ts`(로그인 `dev-member3`, 주제, 입력, 선택, 저장 대기, 어휘 변경 수락, 연구 흐름 끝까지).

- mock: 전체 흐름(입력 → AI 수락 중 편집 잠금 → 제출 → PRE → 결과 → POST, 출처 숨김 `expectProvenanceHidden` 포함) / 단축키(Esc 그대로 두기, ⌘·Ctrl+Enter 바꾸기, 포커스가 [바꾸기]에서 시작) / 기여도 입력은 값 없이 시작하고 방향키로 값이 정해지지 않음 / 모든 화면의 역할·접근성 이름
- live: 전체 흐름 후 `verify-sessions` = `verified` / 두 번째 탭은 읽기 전용 / 도중 새로고침 후 글과 seq 이어짐 / 오프라인 중 기록이 연결 복구 후 모두 저장 / 잃어버린 AI 응답을 같은 `request_id`로 재시도 / 새로고침으로 남은 제안 정리 후 AI 다시 사용 가능
- 기본 구성 변형은 자기 기능 테스트를 이 10개 안에서 바꿔 넣습니다(예: 보관한 `seung-coauthor`는 Tab 이어쓰기, `seung-hallmark`는 답 카드·AI 영향 표시였음).
- `_template`의 live에는 느린 테스트 2개가 더 있고 `E2E_SLOW=1`일 때만 돕니다(약 3분): 다른 탭이 쓴 뒤 lease를 다시 얻으면 서버 문서로 다시 시작 / 다른 기기가 쓰는 동안 오프라인으로 쓴 편집은 이어 붙이지 않고 버리며 표시.

**아직 없는 테스트 (계획)**

- Vitest: 7.5 출처 사례 12가지 전부(계약 fixture와 비교), 수락 시 바뀐 글자만 AI mark, 이벤트 큐 응답별 처리(413 분할, 401 큐 유지 후 이어서 전송, 400 중지, `seq_gap`·`seq_conflict`, 90개·900 KB 배치 분할, 재전송 시 같은 `event_id`·해시), 손상된 큐·뒤처진 큐·이어지지 않는 큐·미확인 500개, 스냅샷 해시 = 그 seq까지 재생한 문서 해시, AI 상태 기계 단위 테스트(편집 잠금, `ai_stale`, 502·`ai_busy`·`rate_limited`·재시도, 남은 제안 정리, 미확인 50개 초과 시 버튼 비활성), 제출 `unsynced_events`, `ai_accept.steps`를 바꾸면 재생 검증 실패, undo/redo 뒤 출처 mark 복원, 입력 가드(붙여넣기·`blur`/`focus`), 결과 화면 새로고침 뒤 `resultsShownAt` 유지.
- E2E(live): AI 응답 대기 중 백엔드 재시작 → 재시도로 결과 수신.
- **(배포 단계)** 계약: `CONTRACT_VERSION` = `server/contract/CONTRACT_VERSION`, SDK가 만드는 이벤트가 `event.schema.json`을 통과(Ajv), 해시·지표가 `contract/fixtures/` 기대값과 일치.
- **(배포 단계)** 정적 배포: `smoke-routes.mjs`(8.6 9단계), 재배포 후 옛 HTML이 참조하던 `_next/static` 파일이 여전히 200, 배포된 변형에서 CSP 위반 콘솔 오류 없음(Playwright).
- **(배포 단계)** 권한 오용(실제 AWS): 팀원 A 계정으로 팀원 B prefix에 업로드 / `config/_sdk/`에 쓰기 / CloudFront 무효화 / 워크플로를 고쳐 `workflow_dispatch`로 실행해 역할 획득 → 모두 AWS에서 거부. 팀원 A가 팀원 B의 변형 브랜치에 push → A의 역할로 실행되어 B prefix 업로드 거부.

## 10. 남은 마일스톤

로컬 범위(SDK, 6장 화면, mock 모드, live API 연동, 새로고침 복구, `verify-sessions`, 팀원 안내와 `new-variant`)는 동작합니다. 남은 큰 흐름은 `docs/ROADMAP.md`(2단계 AWS에 올리기, 3단계 팀원이 써 보기)를 따릅니다. editor 쪽에서 남은 것:

| 범위 | 완료 기준(모두 실제 실행으로 확인) | 의존 |
|---|---|---|
| CI 첫 실행 | push 후 `check.yml` 녹색, GitHub에서 `main` 브랜치 보호(검사 통과·코드 소유자 리뷰 필수) 켬 | push 승인 |
| 계약 원본 연결 **(배포 단계)** | `server/contract/` fixture가 Ajv 검증 통과, 생성 타입이 최신, `spec-sync-check.yml` 통과 | server `contract/` |
| 배포 **(배포 단계)** | `deploy-variant.yml`·`deploy-template.yml`·`sdk-allowlist.yml`·`upload-variant.mjs`·`smoke-routes.mjs`. 테스트 변형 push → 2분 안에 배포 + `smoke-routes` 통과. OIDC `sub`에 `event_name`·`actor` 포함 확인 후 신뢰 정책 확정. 9장 권한 오용 테스트 전부 **AWS에서 거부**. CSP 위반 없음. 비개발자 팀원 1명이 안내서만 보고 변형 생성·배포 성공 | 인프라 구축, server 배포 |

## 11. TODO (팀장이 채울 값)

- [ ] server SPEC 11장의 저장소·OIDC 항목(인프라 구축 전)
- [ ] 4장 배포 값을 등록(`MEMBER_GITHUB_USERS` 포함. 2026-12-05부터는 팀장 PC 로컬 파일과 저장소 시크릿)
- [ ] 팀원별 토큰 발급(SSM은 server 쪽)
- [ ] 배포 IAM prefix를 변형 이름 규칙(`<만든 사람>-<아이디어>`)에 맞게 정하기(8.5)
- [ ] 이 문서의 **아직 없음** 항목(ESLint, `doc_changed` 판정, `processing` 제안 정리, 저장소 정리 규칙 등)을 만들지, 설계에서 뺄지 정하기
