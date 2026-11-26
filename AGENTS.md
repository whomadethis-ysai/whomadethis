# whomadethis (CoWrite) 작업 규칙

인간-AI 공동 글쓰기에서 작성·수정 이력과 사용자의 자기 기여도 평가를 비교하는 연구용 에디터입니다.
이 문서는 이 저장소에서 일하는 에이전트(Codex, Claude Code)가 작업 전에 읽는 규칙입니다. Claude Code는 `CLAUDE.md`의 `@AGENTS.md`로 이 문서를 읽습니다. 사람용 소개는 `README.md`입니다.

## 0. 팀원의 변형 작업이라면 (먼저 확인)

함께 일하는 사람이 팀장이 아니고 에디터 변형을 만들거나 고치려는 경우(예: "내 변형 만들어 줘", "버튼 바꿔 줘", "올려 줘"):

- **지금 바로 `editor/variants/AGENTS.md`를 읽고 그 문서를 따릅니다.** Codex처럼 작업 폴더까지의 AGENTS.md만 자동으로 읽는 도구도 이 파일은 직접 열어서 읽습니다.
- 그 사람은 개발자가 아닐 수 있습니다. 쉬운 한국어로 말하고, 고치는 곳은 그 사람의 변형 폴더(`editor/variants/<변형>/`)와, 필요할 때 SDK·서버(`editor/variants/AGENTS.md` 10장)입니다.
- 이 문서의 1장(계획 승인 방식), 3장 중 SPEC·로드맵 변경, 7장(정해 둔 것)은 팀장 작업용입니다. 팀원 작업에서는 읽기만 하고 고치지 않습니다. 2장(연구 데이터 원칙)과 5장은 똑같이 지킵니다.
- SPEC(`server/docs/SPEC.md`, `editor/docs/SPEC.md`)은 설계 참고 자료입니다. 팀원 작업에는 필요할 때만 찾아봅니다.
- 화면 부품은 Astryx로만 만듭니다(7.6). 다른 UI 라이브러리는 쓰지 않습니다.

## 1. 진행 방식

**요청받은 기능을 한 번에 끝까지 만듭니다.** 중간 단계마다 멈추고 승인을 받지 않습니다.

- 전체 큰 흐름은 `docs/ROADMAP.md`에 있습니다.
- `server/docs/SPEC.md`, `editor/docs/SPEC.md`는 **참고 자료**입니다. 필요한 부분을 가져와 쓰고, 다르게 정한 것은 아래 7장 "정해 둔 것"에 남깁니다.
- 이 문서와 SPEC이 다르면 이 문서가 우선합니다.

**작업 흐름**

1. 시작할 때 전체 계획을 한 번 보여 주고 승인을 받습니다: 만들 것, 확인 방법(실행할 명령과 기대 결과), 정해야 할 것.
2. 승인 후에는 멈추지 않고 요청 범위 전체를 구현하고 테스트합니다.
3. 정해지지 않은 것은 합리적인 기본값으로 정하고 진행한 뒤, 7장 "정해 둔 것"에 남깁니다. 다음 경우에만 멈추고 질문합니다.
   - 2장 항목을 바꿔야 할 때
   - 3장의 승인 대상에 해당할 때
   - 기본값을 정하기 어렵고, 잘못 정하면 되돌리기 어려울 때
4. 모두 끝나면 실제로 실행해 본 결과로 한 번 보고합니다.
   - 만든 것 / 실행한 명령과 결과 / 확인하지 못한 것 / 새로 정한 것
   - 실행하지 않았거나 실패한 것을 "완료"라고 하지 않습니다.

## 2. 처음부터 지키는 것

나중에 바꾸기 어려운 것들입니다. 바꾸려면 먼저 승인을 받습니다.

- **이벤트 기록:** 문서를 바꾸는 모든 편집은 ProseMirror step으로, 세션별 `seq`(1부터 빈틈없이)를 붙여 기록합니다. 저장된 이벤트를 재생하면 최종 문서가 재현되어야 합니다(참고: SPEC 7.1·7.2).
- **출처 표시:** 글자마다 `prov` mark(사람/AI, 제안 ID, 단계)를 붙입니다(참고: SPEC 7.5). 작가가 직접 정하는 "AI 영향" 표시는 `prov`와 따로 `influence` mark(연결한 제안 ID)로 두고, `prov`의 출처는 바꾸지 않습니다.
- **연구 데이터:** 기록이 의심스러우면 조용히 정상 처리하지 않습니다. 거절하거나 표시를 남깁니다.
- **저장소:** 로컬 개발도 DynamoDB Local을 씁니다.
- **보안:** 토큰·키 같은 비밀 값은 저장소에 넣지 않습니다(예시는 값 없는 `.env.example`). 장기 AWS Access Key는 쓰지 않습니다.
- **이름:** 계정·토큰·기록의 사용자 ID에는 실제 사람 이름을 쓰지 않습니다(팀원·팀장 테스트 계정 `member1`–`member4`, `lead`, 본 연구 참가자 `user1`–`user10`. 참가자 코드와 실제 사람의 대응표는 팀장이 저장소 밖에 둡니다). 예외: 변형 이름은 `<만든 사람>-<아이디어>`(소문자·숫자·하이픈, 예: `seung-wmt`)로 만든 사람이 정한 이름을 쓸 수 있고, 이 이름은 세션 기록에 남습니다.

## 3. 승인이 필요한 것

- GitHub에 push, GitHub Actions 실행. 팀원 변형 작업에서는 "승인"이 함께 일하는 팀원 본인의 확인이고, 자기 브랜치(`variant/<변형>`)에만 push합니다(`editor/variants/AGENTS.md` 9장). `main`은 PR과 팀장 리뷰로만 바뀝니다(아래 "브랜치와 PR")
- AWS 리소스 생성·삭제, 실제 Bedrock 호출 등 비용이 생기는 작업(예상 비용과 함께)
- 2장 항목 변경
- 새 주요 의존성 추가
- 로드맵 단계 변경, 참고 문서(SPEC) 수정

### 브랜치와 PR (팀장 작업 포함, 에이전트는 항상)

- **`main`에 직접 push하지 않습니다.** 팀장 작업도 브랜치(`<종류>/<짧은 설명>`, 예: `fix/lease-timeout`, `docs/spec-cleanup`)를 만들어 push하고 PR을 엽니다. 팀원 변형은 `variant/<변형>`.
- PR은 CI(`.github/workflows/check.yml`)가 통과하고 팀장이 리뷰한 뒤 합칩니다. 에이전트는 PR을 만들 수는 있지만 **합치지(merge) 않습니다.**
- 커밋은 사람이 요청할 때만 합니다. push와 PR 만들기는 무엇을 올리는지 보여 주고 확인을 받은 뒤 합니다.
- 조직이 GitHub 무료 플랜이라 비공개 저장소의 브랜치 보호가 강제되지 않습니다. 쓰기 권한이 있으면 `main`에 직접 push가 **가능하므로**, 이 규칙이 실제 방어입니다.

### 팀원의 SDK·서버 변경 PR (리뷰·일반화)

팀원은 변형 PR에서 SDK(`editor/packages/editor-sdk/`)와 서버(`server/backend/`)를 고칠 수 있습니다(팀원 쪽 규칙: `editor/variants/AGENTS.md` 10장). 팀장이 에이전트와 함께 리뷰하고, 기존 코드도 신규 코드도 쓸 수 있게 일반화한 뒤 합칩니다.

1. **범위:** `server/infra/`, `.github/`, `editor/scripts/`, SDK `src/testing.ts`, 다른 사람 변형, 규칙·설계 문서가 바뀌었으면 되돌리거나 팀장 작업으로 따로 만듭니다.
2. **기존 동작:** 기본값으로 다른 변형·지금 흐름·기존 API 응답·기록이 그대로인지 봅니다. 이름·뜻이 바뀐 필드나 지워진 것이 있으면 되살리고 새 것을 옆에 둡니다.
3. **2장·연구 조건:** `seq`·재현·`prov`·"조용히 정상 처리하지 않음"이 지켜지는지, 쓰는 동안 출처가 보일 길, 화면 순서·`PercentField`에 영향이 없는지 코드로 봅니다. 바꾸는 제안이면 2장 변경 승인으로 다루고, 정한 것은 7장에 남깁니다.
4. **일반화:** 한 변형에만 맞춘 이름·문구·값을 옵션·설정·`buttons.yaml` 항목으로 바꾸고, 새 기능은 켜야만 동작하게 합니다. API는 추가만(`CONTRACT_VERSION` minor), SDK·서버 테스트를 더하고, 공통 UI면 `editor/docs/UX-PROPOSAL.md`, 서버 명령이면 `server/AGENTS.md`, 결정이면 7장에 남깁니다. SDK가 바뀌면 변형의 `build` 스크립트(editor에서 `pnpm --filter ./variants/<변형> --fail-if-no-match build`. `NEXT_PUBLIC_SDK_TREE_SHA256`을 넣음. 배포 빌드도 이 스크립트로)로 빌드한 사이트의 `sdk_tree_sha256`이 바뀌어 이후 세션이 새 SDK로 구분됩니다. 같은 스크립트가 `scripts/build-info.mjs`로 `NEXT_PUBLIC_BUILD_GIT_SHA`(빌드한 커밋)와 `NEXT_PUBLIC_VARIANT_TREE_SHA256`(변형 폴더 해시)도 넣어, 세션 META의 `client_build_git_sha`·`variant_tree_sha256`과 화면 표시 기록(계약 2.27.0)에 남습니다. `next build`를 직접 돌리거나 개발 서버(`pnpm dev`·`dev:all`)로 만든 세션은 SDK 해시가 `"dev"`로 저장되고 `client_build_git_sha`·`variant_tree_sha256`이 없어 버전을 구분하지 못하므로, SDK·변형 전후 비교에 쓰지 않습니다.
5. **올리는 곳:** 일반화 커밋은 팀원에게 알리고 그 PR 브랜치(`variant/<변형>`)에 바로 올립니다. 크면 SDK·서버 부분만 `feat/<설명>` 브랜치로 떼어 먼저 합치고, 팀원 PR은 `main`을 받아 이어 갑니다.
6. **확인과 합치기:** `pnpm check`(전체), 바뀐 것을 쓰는 변형과 `_template`의 `pnpm e2e --mock`, 서버를 고쳤으면 `uv run pytest`. SDK나 서버를 고쳤으면 8010번의 API를 끄고 PR 코드로 다시 켠 뒤(`dev:all`은 켜져 있는 API를 그대로 씀) 새 기능을 켠 변형의 live E2E. 서버와 주고받는 새 기능은 live 테스트가 그 기능을 실제로 실행하고 서버 저장까지 확인해야 합니다(CI와 mock은 서버 검사를 하지 않음. 없으면 리뷰에서 더함). 기록·문서에 닿으면 `E2E_SLOW=1 pnpm e2e _template`와, 새 기능을 쓴 세션의 export → `pnpm verify-sessions`. CI 통과 후 팀장이 합칩니다(에이전트는 합치지 않음).

## 4. 저장소 구조

```text
whomadethis/
├── README.md              # 사람용 소개: 무엇인지, 팀원은 어디서 시작하는지, 문서 안내
├── AGENTS.md              # 이 문서 (작업 규칙 원본)
├── CLAUDE.md              # 한 줄: @AGENTS.md
├── .github/               # CI(workflows/check.yml: PR도 main push도 바뀐 곳만. scripts/ci-scope.sh가 범위를 정함. 공통 설치·캐시는 actions/editor-setup), CODEOWNERS(팀장 리뷰)
├── docs/ROADMAP.md        # 전체 큰 흐름
├── contract/cases.json    # mock ↔ 서버 계약 표(상태 코드·오류 코드). SDK Vitest와 서버 pytest가 함께 돌림
├── contract/consent/      # 본 연구 동의문 원문 <버전>.txt (승인된 해시 표는 서버 app/consent_version.py·SDK src/consent.ts, 7.7)
├── research-dashboard/    # 읽기 전용 연구 대시보드 (팀장). 팀장 PC에서 export를 검증해 보고, 집계 전용 공유 스냅샷을 만들어 사이트 /dash/로 팀원과 공유 (7.7). Astryx 버전은 같은 서버의 /astryx/와 사이트 /dash/astryx/ (화면 코드는 editor/apps/research-dashboard)
├── server/                # 백엔드 (Python, FastAPI. 팀원 PR 가능, infra/는 팀장만)
│   ├── AGENTS.md          # server 규칙 (CLAUDE.md는 @AGENTS.md)
│   ├── docs/SPEC.md       # 참고: 백엔드 설계
│   ├── docker-compose.yml # DynamoDB Local :8001
│   └── backend/
│       ├── app/           # main, config, auth, store, blobs, buttons, mock_ai, continuation, metrics, protocols, reveal, rubric, chapter_segment, research_viewers, study_variants, consent_version, routes/(sessions·events·ai·surveys·display·chapters·research·participant)
│       ├── scripts/       # create_table, show_session, export(+export_protocols), reconcile, usage_report, render_taskdef(pilot·study 태스크 정의)
│       └── tests/         # pytest
└── editor/                # 에디터 (Next.js, TipTap, pnpm 워크스페이스)
    ├── AGENTS.md          # editor 규칙 (CLAUDE.md는 @AGENTS.md)
    ├── docs/              # SPEC.md(참고: 에디터 설계), UX-PROPOSAL.md(화면 원칙)
    ├── scripts/           # check-setup, new-variant, dev-all, check, e2e, check-rules, sdk-hash, verify-sessions
    ├── packages/editor-sdk/   # 공통 SDK: 기록·출처·서버 통신·연구 흐름·공통 UI (팀원 PR 가능)
    ├── apps/research-dashboard/  # 연구 대시보드의 Astryx 버전 (팀장. Next.js 정적 export, 변형이 아니라 CI가 배포하지 않음)
    └── variants/          # 팀원별 에디터 변형
        ├── AGENTS.md      # 팀원용 안내
        ├── _template/     # 기본 틀 (Astryx). pnpm new-variant가 복사
        └── <만든 사람>-<아이디어>/   # 각 변형: app/, buttons.yaml, e2e/, OWNER, AGENTS.md(변형 노트). 지금은 junhyun-review, rubric-copyright
    archive/variants/      # 보관한 변형(7.6): 워크스페이스·pnpm check·CI·자동 배포 밖. 평소 작업에서 읽지 않음(editor/archive/AGENTS.md)
```

**규칙 파일의 단계:** 루트 `AGENTS.md`(공통) → `server/`·`editor/`의 `AGENTS.md`(폴더별) → `editor/variants/AGENTS.md`(팀원용 안내). 하위 문서는 상위 규칙에 더해 적용되고, 서로 다르면 하위가 우선합니다. 각 폴더의 `CLAUDE.md`에는 `@AGENTS.md` 한 줄만 둡니다.

## 5. 기타

- 사용자에게는 한국어로 보고합니다.
- 커밋에 AI 공동 작성자 표시(`Co-Authored-By`)를 넣지 않습니다.

## 6. 실행 명령

실제로 동작을 확인한 명령만 적습니다. 자세한 명령은 `server/AGENTS.md`, `editor/AGENTS.md`에 있습니다.

```bash
# 로컬 전체 실행 순서
(cd server && docker compose up -d)                                    # DynamoDB Local :8001
(cd server/backend && uv run python -m scripts.create_table)
(cd server/backend && uv run uvicorn app.main:app --port 8010)         # API :8010
(cd editor && pnpm dev)                                                # http://localhost:3000/v/_template/ (토큰: dev-member1)
(cd editor && pnpm --filter rubric-copyright dev)                      # http://localhost:3000/v/rubric-copyright/ (변형은 3000번에서 한 번에 하나씩)

# 위 단계를 한 번에 (DB + API + 변형, Ctrl+C로 함께 끔)
(cd editor && pnpm dev:all <변형>)

# 준비물 확인, 변형 하나 검사·테스트
(cd editor && node scripts/check-setup.mjs)
(cd editor && pnpm check <변형> && pnpm e2e <변형> --mock)

# 변형 두 개를 동시에: API가 3002번도 허용하게 켜고, 두 번째 변형을 3002번에
CORS_ALLOW_ORIGINS='["http://localhost:3000","http://localhost:3002"]' uv run uvicorn app.main:app --port 8010   # server/backend에서
(cd editor && pnpm --filter junhyun-review dev -p 3002)                # http://localhost:3002/v/junhyun-review/
```

## 7. 정해 둔 것

지금 유효한 결정만 주제별로 적습니다. 결정이 바뀌면 그 줄을 고쳐 씁니다(날짜·경위는 적지 않고, 바뀐 과정은 git 기록에 남습니다). 새 결정은 맞는 주제에 한 줄로 더합니다.

### 7.1 문서와 작업 방식

| 결정 | 이유 |
|---|---|
| 규칙 원본은 `AGENTS.md`, 각 폴더의 `CLAUDE.md`는 `@AGENTS.md` 한 줄 | Codex와 Claude Code가 같은 규칙을 읽게 함 |
| 규칙 문서는 루트 → `server/`·`editor/` → `editor/variants/`(팀원용 안내) 순서로 나눔 | 팀원은 `variants/` 안에서만 작업하므로 읽을 범위를 맞춤 |
| SPEC은 참고 자료이고 이 문서가 우선. 로드맵은 큰 흐름만 | 실행해 보기 전에 정한 설계가 많음. 세부는 단계를 시작할 때 정함 |
| SPEC 10장의 단계 C(`server/contract/`, `spec-sync-check.yml`) 대신 `server/backend/tests/test_spec_sync.py`(와 SDK `test/version-sync.test.ts`)가 `CONTRACT_VERSION`이 `config.py`·`api.ts`·이 문서 7.3에서 같은지, 두 SPEC의 7장이 같은지 확인. 두 SPEC은 계약 2.27.0까지 코드에 맞췄으므로(팀장 승인 2026-11-25, 본 연구 준비와 참가자 동의·온보딩, 기록 보강) SPEC 검사 2개도 그대로 돎. 7장이나 계약 버전을 바꾸면 두 SPEC을 함께 고침(SPEC 수정은 승인 필요) | 따로 워크플로를 두면 Actions 시간과 관리가 드는데 쓰는 곳이 없음 |
| 문서는 "지금 기준" 한 버전만 둠. 아직 만들지 않은 설계는 `(배포 단계)`로 표시 | 팀원이 읽을 때 무엇이 지금 사실인지 헷갈리지 않게 |
| 요청받은 기능은 계획을 한 번 승인받고 끝까지 만듦(1장) | 작은 단계마다 멈추면 진행이 느림 |
| `next dev`의 AGENTS.md 자동 생성 끔(`agentRules: false`) | 변형 폴더 문서와 섞이지 않게. Next 문서 안내는 `editor/AGENTS.md`에 |

### 7.2 로컬 환경

| 결정 | 이유 |
|---|---|
| 로컬 저장소도 DynamoDB Local. 데이터는 `server/.dynamodb-data/`(git 제외)에 파일로 남김 | 배포 때 저장소를 옮기는 일을 없앰. 컨테이너를 다시 켜도 기록이 남음 |
| 로컬 API 포트 8010 | 8000은 이 컴퓨터의 다른 프로젝트가 사용 중 |
| 로컬 개발 토큰 `dev-member1`~`dev-member4`, `dev-lead`(`APP_ENV=local`일 때만) | 로컬 테스트용. 배포 환경은 SSM 토큰 |
| 변형 두 개를 동시에 볼 때는 설정 파일을 바꾸지 않고 `CORS_ALLOW_ORIGINS` 환경 변수로 3002번을 허용 | 기본 CORS는 3000번만. 배포 설정에 영향 없게 |
| `pnpm dev:all <변형> [--mock]`: DynamoDB Local + API + 변형을 한 번에 켜고 Ctrl+C로 함께 끔 | 비개발자 팀원이 여러 창에서 서버를 켜지 않게 |
| mock 모드는 SDK 안의 메모리 서버(`src/mock.ts`), 빌드 폴더 `.next-mock`, 포트 3001. 변형 자신의 `buttons.yaml`을 씀(`next.config.ts`가 `publicButtonsJson()`으로 넣음) | 서버 없이 화면을 보고, 일반 dev 서버와 동시에 실행 |
| mock과 서버가 같은 요청에 같은 상태·오류 코드를 주는지는 표 하나로 확인: `contract/cases.json`(시나리오 이름 + 요청 + 기대 `status`·`code`·`details` 일부. 메시지 문구와 전체 응답은 비교하지 않음). SDK `test/contract.test.ts`가 mock에, 서버 `tests/test_contract.py`가 API에 돌림. 시나리오는 양쪽에 코드로 한 번씩. 한쪽만 도는 줄(인증·출처 헤더 등 mock이 다루지 않는 것)은 `reason`이 있어야 함. mock은 서버와 같은 순서로 검사(제출: 문서 해시 → 같은 문서 재제출은 200, 다른 문서는 `409 conflict` → 문서 검사 → 글자 수 → `baseline_required` → lease → `unsynced_events`), 상태 `409 conflict`에 `details.status` | 손으로 맞추던 mock이 서버와 어긋나 있었음(제출 재시도가 mock에서만 `session_closed` 등). 어긋나면 한쪽 테스트가 실패함 |
| 글꼴은 npm으로 사이트에 포함(외부 폰트·CDN 금지) | 배포 후 CSP가 외부 리소스를 막음 |
| pnpm의 "나온 지 하루 안 된 버전 설치 금지"(minimumReleaseAge)에 예외를 두지 않음. 실행하지 않을 설치 스크립트는 `pnpm-workspace.yaml`의 `allowBuilds`에 false로 적음 | 공급망 보호 설정을 느슨하게 하지 않음. 적지 않으면 `pnpm install`이 실패 |
| E2E는 Playwright + 이 컴퓨터의 Chrome(`channel: chrome`) | 브라우저를 따로 내려받지 않음 |

### 7.3 연구 기록 (2장의 세부)

| 결정 | 이유 |
|---|---|
| 문서를 바꾸는 이벤트의 payload에 SDK가 `chars: {inserted, deleted}`를 넣고, 서버 지표는 이 값을 합산 | 서버(Python)는 ProseMirror step을 재생할 수 없음. 재현 검증은 SDK(Node)가 함(`pnpm verify-sessions`) |
| `prov` mark는 `inclusive: true`: 이어 친 글자는 앞 글자의 표시를 물려받음(AI 글 옆에 친 글자는 플러그인(`src/prov.ts`)이 human+after_ai로 고침. AI 글은 그대로, 아래 줄) | 한 글자당 step 1개로 기록 크기를 절반으로 |
| 출처 플러그인은 실제로 바뀐 글자만 셈(팀장 승인, 2장 변경): ① step마다 바뀐 부분만: 기존 글자를 새 글로 바꾸는 replace는 옛 글과 새 글의 앞뒤 공통 부분을 빼고 가운데만 넣은/지운 글자로 봄. 빼낸 부분은 옛 문서의 mark를 다시 씌움(브라우저가 조합 중인 한글 글자 노드를 통째로 다시 읽으면 AI 카드 전체가 새로 넣은 글로 보여 사람 글이 되었음. 다시 읽은 조각의 mark가 낡았을 수 있음). 같은 글자로 덮어쓰면 바뀐 것이 없음. 같은 글자가 이어져 있어 넣거나 지운 자리가 여러 곳으로 맞으면 바뀌기 전 커서 자리로 정함(지운 글자는 커서 바로 앞 → 바로 뒤 → 가장 가까운 곳, 넣은 글자는 커서 자리. 조합 중이던 `바`가 사라질 때 옆의 AI `바`를 지운 것으로 보지 않게) ② `edited: true`는 AI 글자가 바뀌었을 때만: AI 글자를 지우거나 덮어씀(잘라내기, AI 글을 선택하고 붙여넣기 포함), 또는 아무것도 덮어쓰지 않고 같은 제안의 AI 글자 사이에 글자(문단 나눔만은 아님)를 넣음(치기·붙여넣기 모두). AI 글 앞뒤 경계에 친 글자는 human+after_ai만(SPEC 7.5 사례 11·15·16), 문단 나눔·옆의 사람 글자 지우기·같은 답의 두 카드 사이에 있는 사람 글을 선택해 덮어쓰기는 표시 없음 ③ `edited`는 그 자리의 같은 제안의 이어진 글자(같은 문단 안)만. 문서 전체의 같은 제안 글자에 퍼뜨리지 않음. 붙여넣은 글자는 자기 mark를 유지하고 "남은 글"로 세지 않음 ④ undo/redo와 SDK 트랜잭션(`COWRITE_META`: AI 수락·카드 넣기·AI 영향 표시)은 예전처럼 건너뜀. 붙여넣기(`paste_internal`)는 예전에는 건너뛰었지만 이제 위 ②를 따름: AI 글 위에 붙여넣거나 같은 제안의 AI 글자 사이에 붙여넣으면 그 자리의 남은 이어진 글자가 `edited`. mark 고침은 같은 이벤트에 step으로 기록(재생하면 같은 mark). 바뀌기 전 SDK로 쓴 세션은 `sdk_tree_sha256`로 구분하고, 그 세션에 이미 보여 준 결과(지표·결과 화면)는 그대로 둠. 예전 세션을 새 규칙으로 다시 계산할지는 나중에 정함(이벤트로 재생해 다시 매길 수 있음). 테스트: SDK `test/prov-edits.test.ts`, `rubric-copyright` `e2e/ime-mock.spec.ts`(Chrome CDP `Input.imeSetComposition`) | 예전 규칙은 AI 글에 닿기만 해도(경계의 공백·Enter, 옆 사람 글자 지우기, 잘라내기) 그 제안의 모든 글자를 문서 전체에서 `edited`로 바꾸고 되돌리지 않아 "AI 글을 사람이 고침"이 부풀었고(`text_source`의 ai_edited 어절, `post_ai_edit.ai_chars_edited`), 한글 입력 중 AI 카드가 통째로 사람 글(`after_ai`)이 되어 저작권 분석까지 AI 글을 사람 글로 셈 |
| AI 수락은 바뀐 글자만 `ai`(앞뒤 공통 부분 유지). 수락·답 넣기는 각각 되돌리기 한 번에 취소 | SPEC 7.5 사례 2·7 |
| 기록은 lease를 가진 탭 하나만 함. 편집·AI 요청·수락·제출은 기록 중일 때만 허용. 첫 lease 뒤와 lease 공백(65초 초과) 뒤에는 서버 `last_seq`를 확인하고 다르면 서버 문서로 다시 시작. 요청 시간 제한 10초 | 두 탭·두 기기의 seq가 겹치거나, 오래된 문서 위에 기록이 이어 붙지 않게. 세부는 editor SPEC 5.5 |
| 서버는 이벤트 배치에서 lease를 먼저 확인(lease 없는 탭은 `lease_held`). 이미 저장된 배치의 재전송도 lease를 연장 | 오래된 탭의 이벤트가 `seq_conflict`를 남기지 않게. SDK가 저장 성공을 lease 연장으로 셈 |
| 한 항목 쓰기가 같은 항목을 쓰는 트랜잭션(이벤트 배치 등)과 겹쳐 `TransactionConflictException`이 나면, lease는 서버가 짧게 기다렸다 2번 더 시도하고(그래도 겹치면 `503 retry_later`), 다른 경로는 모두 `503 retry_later` | 쓰기 전체가 거절된 것이라 다시 보내도 안전함. 처리하지 않으면 500으로 보여 장애와 구분되지 않음(파일럿에서 lease 500 1건) |
| 새로고침 때 저장된 미전송 큐가 서버의 같은 seq와 해시가 다르면 큐를 버리고 `client_recovery(queue_lost)`를 남김. 복구 사유는 브라우저 저장소에 먼저 적고 서버가 저장한 것을 확인한 뒤 지움. 사유를 어디에도 적지 못하면 자동 새로고침하지 않고 편집을 멈춤 | 기록 유실이 표시 없이 숨겨지지 않게(2장 "조용히 정상 처리하지 않음") |
| 브라우저 저장 공간이 차면 한 번 기록하고 편집을 멈추되, 메모리에 있는 기록은 서버로 보냄 | 기록을 잃지 않으면서 무한 재시도를 막음 |
| 스냅샷은 기록기가 모으는 중인 입력이 없을 때만 찍음 | 모으는 중인 타이핑이 앞선 seq의 스냅샷에 섞이지 않게 |
| 64 KB 넘는 payload와 AI 원문은 blob으로 분리(로컬은 파일), 100작업 넘는 배치는 트랜잭션을 나눠 커밋, 만료된 AI 요청은 같은 `request_id` 재시도가 attempt 2로 이어받음 | SPEC 5.5·5.7 |
| 제출 글자 수 120~200자는 SDK `submit()`과 서버가 모두 검사(`400 invalid_request`). 범위를 바꾸려면 세션을 만들 때 저장하고, 허용되는 값은 표 하나(서버 `app/protocols.py`, SDK `protocols.ts`): 키워드 씨앗이 없는 세션은 기본값 또는 저작권 변형(`COPYRIGHT_VARIANTS`: `rubric-copyright`, `seungwoo-rubric-copyright`. 뒤의 것은 `rubric-copyright` 결과 v9가 된 미리보기 이름으로, 그 세션을 읽으려고 남김. 서버·SDK 각자 목록 하나, `protocols.json`으로 같은지 확인)만 120~700(`NO_SEED_SUBMIT`) | 변형이 범위 밖 글을 제출하지 못하게. 저장된 범위가 없는 예전 세션은 120~200 그대로 |
| 계약 버전 2.28.0(`CONTRACT_VERSION`). 추가만 하면 minor, 호환이 깨지면 major. 2.20.0은 쓰지 않음(#53이 2.20.0 후보로 시작했다가 #72(2.21.0) 뒤에 2.22.0으로 합쳐짐). 2.23.0은 #79(공유 대시보드), 2.24.0은 그 뒤에 합친 #78(Chapter v6), 2.25.0은 본 연구 준비(`STUDY_VARIANTS`·`403 variant_not_allowed`, 본 연구의 Chapter v6와 Judge A/B, 7.7), 2.26.0은 참가자 동의·온보딩(`/participant/*`, `consent_required`, `REQUIRED_CONSENT_VERSION`, 본 연구의 승인된 동의문·온보딩 방식 일치·테스트 계정 `STUDY_TEST_MEMBERS`와 `is_test`, 7.7), 2.27.0은 기록 보강(코드 버전 `server_git_sha`·클라이언트 빌드 정보, 화면 표시 `POST /sessions/{sid}/display`, export `event_times.jsonl`·`display.json`, 아래 세 줄), 2.28.0은 Judge 자동 실행 대기(결과 UI `-judge-ab-v7`, `POST /sessions/{sid}/judge-preparation`, `GET /metrics`의 `409 judge_preparing`, export `judge_worker.json`과 `judge_disclosure.json`의 `WAIT`, 7.5) | 서버와 SDK가 같은 계약을 쓰는지 확인 |
| 세션마다 코드 버전을 남김(계약 2.27.0, 팀장 승인): 서버는 `GIT_SHA`를 세션 META(만들 때)·AI REQ·METRICS에 `server_git_sha`로(로컬은 `""`), 변형 `build` 스크립트(`editor/scripts/build-info.mjs`)로 빌드한 사이트는 세션을 만들 때 `build_git_sha`(커밋, 소문자 hex 40자)·`variant_tree_sha256`(변형 폴더 해시, 64자)을 보내 META `client_build_git_sha`·`variant_tree_sha256`. 형식이 틀리면 `400 invalid_request`, 보내지 않으면(예전 클라이언트, 개발 서버) 키가 없음. `backend_version`(상수)과 `sdk_tree_sha256`은 그대로. 설문 요청에는 `instrument_version`을 따로 보내지 않음: 설문 문항은 변형과 결과 화면 버전에 따라 정해지므로 `results_ui_version` + `sdk_tree_sha256` + `variant_tree_sha256`(과 `client_build_git_sha`)으로 식별함 | `backend_version`이 상수라 모든 세션이 같았고 git sha는 `/health`에만 있었음. 변형은 SDK 해시만 보내 화면 코드가 바뀐 세션을 배포 시각으로만 추정했음(본 연구는 모두 main 채널) |
| 결과·POST 화면 표시는 서버가 기록(계약 2.27.0, 팀장 승인): `POST /sessions/{sid}/display` `{kind: results_shown\|post_opened\|comparison_shown, results_ui_version, summary?(results_shown만, 화면이 보여 준 값, 정규 JSON 8 KB 이하)}`. 세션 주인만, `results_shown`·`post_opened`는 `revealed`·`post_done`, `comparison_shown`은 `post_done`(그 밖 `409 conflict`). `S#<sid>#DISPLAY#<kind>`에 종류마다 처음 기록 유지(서버 시각 `shown_at`, `summary_sha256`). 요청은 화면을 그린 빌드(`build_git_sha`·`variant_tree_sha256`·`sdk_tree_sha256`, 선택)도 보냄(배포 뒤 다시 연 화면은 세션을 만든 빌드와 다름). 재요청은 처음 기록을 돌려주고 덮어쓰지 않으며(`repeat: true`, 요약·화면 버전이 다르면 `differs: true`), 항목에는 더하기만 함: 횟수, 재요청마다 서버 시각·빌드(`repeats`, 처음 50개), 다른 요약의 해시 전부와 처음 3개의 내용(`differing_summaries`). 변형은 결과 화면의 값이 바뀌면(다시 불러오기 뒤 등) 새 요약을 다시 보냄. META·설문·클라이언트 `results_shown_at`·`post_opened_at`(markOnce)은 그대로. 분석의 노출 기준은 `results_shown.shown_at`, 없으면 `metrics_first_served_at`이고, 클라이언트 `results_shown_at`이 그 기준과 60초 넘게 다르거나 `results_shown.shown_at`이 `metrics_first_served_at`보다 60초 넘게 늦으면(처음 기록이 나중 방문일 수 있음, 하한은 `metrics_first_served_at`) `exposure_uncertain`(server SPEC 5.13·5.16) | 결과 화면은 볼 때마다 다시 계산해 참가자가 본 값이 남지 않았음. markOnce는 탭마다 따로이고 POST 때만 보내 다시 연 탭은 노출 시간이 틀렸고(이틀 전 처음 본 결과가 "2–4초 봄"), POST 전에 멈춘 세션에는 값이 없었음 |
| export에 서버 시각 파일 추가(계약 2.27.0, 팀장 승인): 세션마다 `event_times.jsonl`(이벤트 seq별 서버 수신 시각 `{"received_at","seq"}`)과 `display.json`(위 화면 표시 기록, 없으면 `{}`)을 쓰고 `manifest.json`에 넣음. `events.jsonl`을 포함한 기존 파일은 바이트까지 그대로(`tests/test_export.py`). 시간 분석(세션 사이 비교, 서버 기록과의 비교)은 서버 시각이 기준이고 이벤트의 클라이언트 `ts`는 한 세션 안의 간격에만 씀 | `received_at`은 저장만 되고 export되지 않아 기기 시계 오차(몇 분)를 보정할 수 없었음. 해시·재현 검증이 읽는 `events.jsonl`은 바꾸지 않음 |
| `reconcile`은 기본이 보고만, `--apply`일 때만 정리(`--check-chapters`는 항상 보고만) | 실수로 기록을 바꾸지 않게 |
| `reconcile`의 blob 보고는 `app.blobs`가 고르는 저장소(DATA_BUCKET이 있으면 S3 버킷)를 `snapshots/`·`blobs/`·`events/`(예전 로컬 키) 접두사로 나열해, 참조 없는 blob과 참조는 있는데 없는 blob을 보여 줌. 목록만 보고 내용은 읽지 않으며(해시 비교 없음) 버킷에 쓰지 않음. `verification/`은 보지 않음. 찾은 것이 있어도 종료 코드는 0 | 배포 환경에서 돌리면 로컬 폴더를 보고 잘못된 결과를 냈음. 해시 비교(GET 전부), `verification/` 사본 쓰기, `incomplete` 플래그는 따로 승인 |
| export의 프로토콜별 파일은 등록 목록 하나(`scripts/export_protocols.py`의 `PROTOCOL_EXPORTS`: review, keyword-seed, chapter, judge-disclosure, judge-worker 순서. judge-disclosure는 Judge 공개에 동의한 세션의 `judge_disclosure.json`(배정·영수증·게시 기록, v7은 대기 기록 `WAIT`도), 계약 2.22.0. judge-worker는 `-judge-ab-v7` 세션의 `judge_worker.json`(JOB·ATTEMPT·CALL, 원응답 본문 없음), 계약 2.28.0)로 정하고, 출력은 등록 전과 바이트까지 같음(`tests/test_export.py`가 등록 전 코드의 고정 사본 `tests/export_legacy.py`와 비교). 지금의 두 특이점은 그대로 둠: Chapter 세션도 빈 `adoption_reviews.json`(`[]`), 확정 전 Chapter 세션은 `chapter_manifest.json`이 `null` | 새 프로토콜은 한 줄로 더함. 분석과 검증이 읽는 파일 구성을 바꾸려면 따로 승인 |
| `pnpm verify-sessions`는 재현 검증 뒤 프로토콜별 검사(`@whomade/editor-sdk/audit`의 `PROTOCOL_AUDITS`, 지금은 `keyword-chapter-v1/v2`: 증거 재계산·`evidence_sha256`·coverage·평가)를 세션마다 돌려 결과 파일에 `protocol_audit`(`verified`/`failed`/`skipped`, `reason`, `checks`. 검사가 없는 프로토콜은 `null`, 재현 실패면 `replay_failed`)을 더함. 검사 실패도 종료 코드 1, 요약 줄에 개수. 한 세션의 실패가 다른 세션 검사를 멈추지 않음. SDK 검사 코드는 `node:fs`를 쓰지 않고(파일 읽기는 `editor/scripts/export-dir.mts`), 브라우저 번들에 들어가지 않게 별도 진입점. `reconcile`은 아직 `protocol_audit`을 기록하지 않고 `replay_checked`에서 뺌 | 예전 Chapter 검사는 첫 실패에서 전체가 멈추고 세션별 결과가 없었으며 e2e에서만 돌았음. 저장되는 `replay_checked`는 예전 모양 그대로 |
| export는 blob으로 빠진 큰 이벤트 payload와 AI 원문(`rendered_prompt`, `raw`, `form_probe_raw`)을 원래 필드 이름으로 채워 넣음(참조·해시 필드도 남김). blob이 없거나 해시가 다르면 export 전체를 멈춤 | 분석 파일만으로 원문을 볼 수 있게. 깨진 기록을 조용히 내보내지 않음(2장) |

### 7.4 AI 버튼

| 결정 | 이유 |
|---|---|
| 기본 버튼 5개(SPEC 7.3)와 개요 제안. 세션을 시작할 때 주제 필수(1~100자) | 개요 제안이 주제를 입력으로 씀 |
| 여러 문단 선택 허용. 문단 사이는 `\n`으로 보내고, 제안의 `\n`은 문단 나눔으로 되돌림 | 여러 줄을 한 번에 고치는 사용 흐름 |
| 제안 검토는 인라인 diff(본문 안 취소선·밑줄) + 결정 막대. ⌘/Ctrl+Enter 바꾸기, Esc 그대로 두기 | SPEC 5.6. 화면 원칙은 `editor/docs/UX-PROPOSAL.md` |
| `output: panel`은 모든 단계에서 허용. 답은 카드로 쌓이고 "커서 위치에 넣기"로 AI 글이 됨(`outline_copy`). 이 세션의 panel 답이 아닌 요청을 가리키면 `ai_conflict` | 프롬프트 카드(HaLLMark). 다른 세션의 답을 넣는 기록을 막음 |
| `GET /sessions/{sid}/ai`: 세션의 AI 요청 기록(프롬프트 원문 제외). 새로고침 뒤 카드 복원에 씀. 요청 하나를 이 기록(AiRecord)으로 바꾸는 규칙은 한곳: 서버 `routes/ai.py`의 `ai_record`(저장 항목), SDK `src/ai-record.ts`의 `aiRecordFromExportRow`(export의 `ai.jsonl` 행. Chapter export 검증과 mock이 씀). 둘이 같은지는 `server/backend/tests/fixtures/ai_record_cases.json`으로 서버·SDK 테스트가 확인 | 받은 답이 새로고침으로 사라지지 않게. Chapter 증거 v1은 이 기록 전체를 해시하므로, 화면이 받은 기록과 export에서 다시 만든 기록이 조금만 달라도 검증이 모두 실패함 |
| `output: continue`(CoAuthor): Tab → 커서 앞 글을 이어 쓸 후보 1~5개(첫 문장만, 중복 제거). 고른 후보는 커서 위치에 AI 글로 들어감. 수락은 고른 후보(`candidate_index`·`candidate_sha256`)로 검증 | `seung-coauthor`(논문 구현, 지금은 보관 7.6). `junhyun-review` 등 다른 변형도 `buttons.yaml`로 씀 |
| continue 제안: 닫으면 `dismissed`(`ai_reopen`으로 다시 열기), 후보가 없으면 `empty`. 기다리는 동안 편집을 잠그지 않고, 타이핑하면 그 요청은 `dismissed`(`typed_while_waiting`) | 논문의 "계속 쓰기·다시 열기" 흐름 |
| 수락률 = accepted ÷ (accepted + rejected + dismissed) | 닫은 이어쓰기 제안도 "수락 안 함"으로 셈 |
| `GET /sessions/{sid}/doc?from_start=true`: 초기 문서와 모든 이벤트 | 제출 후 변형 자체 지표 계산용 |
| 모델 선택은 파일럿 전용: `BEDROCK_MODEL_CHOICES`(`*` 또는 `app/model_catalog.py`의 ID, 모르는 ID는 서버가 시작하지 않음)가 있고 `BEDROCK_MODEL_ID`도 있을 때만 켜짐. `GET /models`, AI 요청의 선택 `model`(목록 밖이면 `400 invalid_request`), 변형은 SDK `<ModelPicker>`(목록이 비면 안 보임). REQ에 실제로 부른 `model_id`와, `model`을 보낸 요청만 `model_choice`(Bedrock을 실제로 부를 때는 `temperature_sent`·`max_tokens_sent`도). RES의 `raw`는 모델이 준 그대로. 본 연구(`study`)는 끔(서버가 시작하지 않고 `render_taskdef`도 거절). 로컬은 목록만 보이고 답은 mock | 팀원이 계정에서 쓸 수 있는 모델을 돌려 가며 써 보게. 모델이 요청마다 달라지므로 연구 조건이 아님(본 연구에 쓰지 않고, 파일럿 기록은 모델별로 나눠 봄). 끄면 요청·기록이 예전과 같음 |
| `phase: review` 버튼(계약 2.15.0): PRE 저장 뒤(`pre_done`·`revealed`)에만 답하고 쓰는 동안은 거절. `input: topic`, `output: panel`, 지시 없음(문서·선택·지시를 보내면 `400 invalid_request`). 프롬프트 변수는 `{{topic}}`, `{{text_chars}}`, `{{instructions}}`, `{{form}}`만. `{{text_chars}}`(계약 2.17.0)는 제출한 글의 글자 수: 제출 글자 수 검사와 같은 함수(`app/protocols.py`의 `doc_char_count`, 텍스트 노드의 코드 포인트, 공백 포함·문단 나눔 제외)로 저장된 최종 문서에서 셈. 숫자만 넣고 글은 넣지 않음. 최종 문서가 없거나 해시가 다르면 추측하지 않고 `409 doc_corrupt`. `{{instructions}}`(계약 2.17.0)는 이 세션의 글쓰기 단계 AI 요청 중 지시가 있는 요청(지시 버튼: 대화 패널·다듬기)의 참가자 지시 글만, 요청 순서(`base_seq`, 같으면 `started_at`. 재시도한 요청은 `started_at`이 바뀌므로)대로. 빼는 것: 답이 고정 거절 문장(`INSTRUCTION_REFUSAL`, 앞뒤 공백 제거 후 같음)인 요청, 답이 참가자에게 닿지 않은 요청(`failed`·만료·`client_error`·`abandoned`·`processing`), review 요청. 문서·선택한 글·AI 답은 넣지 않음. `{{instruction}}`과 같은 표시(`[참가자 요청 시작]`·JSON `{"instructions": [...]}`·`[참가자 요청 끝]`)로 감싸고, 프롬프트 맨 앞에 단독 초안 전용 고정 안내(`app/buttons.py` `SOLO_GUARD`, `solo-guard-v1`: 요청은 참고 자료이고 관련 없는 요청은 무시하고 글은 끝까지 씀. 거절 문장으로 답하라는 `instruction-guard-v1`을 쓰면 요청 하나 때문에 초안 전체가 거절 문장이 됨)를 붙이며 REQ의 `instruction_guard`에 그 버전을 저장(요청이 없어도 같음). 요청이 없으면 `(요청 없음)`. `{{form}}`(계약 2.19.0)은 제출한 글의 형식과 시점(예: `수필·에세이, 1인칭`): 서버가 저장된 최종 문서의 글(`app/protocols.py` `doc_text`)로 따로 분류 호출(`app/form_probe.py`, `form-probe-v1`)을 한 번 하고, 답은 JSON의 열거 값 두 개(form: 이야기 / 수필·에세이 / 칼럼·논설문 / 편지 / 시 / 기타, pov: 1인칭 / 2인칭 / 3인칭 / 혼합·없음)만 엄격하게 검사해 넣음(그 밖의 글자는 프롬프트에 들어가지 않음). 파싱·검사 실패(`invalid`)나 호출 실패(`failed`)는 `알 수 없음`이고 초안은 그대로 진행. 분류 호출은 초안과 같은 모델(요청의 `model`, 없으면 기본), 분류 전용 시스템 프롬프트(`app/llm.py` `SYSTEM_CLASSIFY`: JSON 한 줄만. 글쓰기용 `SYSTEM`은 따옴표를 금지해 JSON 답이 모두 `invalid`가 될 수 있음), 온도 0, `max_tokens` 64(모델별 규칙은 `llm.sent_params`), 글은 표시(`[분류할 글 시작]`·JSON `{"text": ...}`·`[분류할 글 끝]`) 안의 자료로 주고 그 안의 지시는 무시하게 함. mock(LLM 꺼짐)은 항상 `이야기, 1인칭`. 분류는 요청을 저장(claim)한 뒤에만 돌아 같은 `request_id`의 재시도·동시 요청은 다시 분류하지 않음. `{{form}}`을 쓰는 요청은 `processing_until`이 호출 두 번의 최악 시간(호출마다 Bedrock 자리 기다림 `llm_timeout_sec` + 연결 5초 + 응답 `llm_timeout_sec`: `2 × (2 × llm_timeout_sec + 5) + 10`초. 호출 한 번 요청은 예전처럼 `llm_timeout_sec + 10`초)이고, 분류 결과와 프롬프트는 그 시도(attempt) 조건으로 함께 저장(저장 전에 멈춘 요청을 attempt 2가 이어받으면 그때 한 번 분류, 이미 저장됐으면 다시 하지 않음. 이어받기 전에 최종 문서를 먼저 읽어, 없거나 깨졌으면 만료된 attempt 1을 `failed`(`abandoned_processing`)로 닫고 AI 자리를 푼 뒤 `409 doc_corrupt`). REQ 감사 기록: `form_probe`(버전), `form_probe_status`(`ok`/`invalid`/`failed`, 분류 전 `pending`), `form_probe_form`·`form_probe_pov`(검사한 값 또는 `알 수 없음`), `form_probe_model_id`, `form_probe_latency_ms`, `form_probe_raw`(모델 답 그대로, 64 KB 넘으면 blob), `form_probe_text_sha256`(분류한 글의 해시), 실패면 `form_probe_error_code`, 고른 모델이면 `form_probe_temperature_sent`·`form_probe_max_tokens_sent`. 화면용 기록(`GET /sessions/{sid}/ai`)과 mock의 답은 그대로. writing 단계 버튼에 쓰면 `buttons.yaml` 검사(서버, `pnpm check`)가 거절. review 요청은 지표·채택 대상에서 빠짐 | AI 단독 초안(`rubric-copyright` E4)을 참가자 글과 비슷한 길이로, 참가자가 AI에게 한 요청(팀장 승인 ①)을 따라 쓰게 하되 글 내용은 AI에 주지 않음. 참가자가 쓴 요청 글이 들어가므로 고정 안내로 막음. REQ의 `rendered_prompt`에 그 숫자와 요청 글이 남아 감사 기록이 됨(요청 글은 각자의 REQ에도 이미 있음). `{{form}}`: 참가자는 칼럼을 썼는데 과제 문구대로 초안이 이야기가 되어 비교가 무의미해진 일이 있어, 내용은 주지 않고 형식만 맞춤(팀장 승인 ②). 겹침 점수가 부풀지 않게 글은 분류 호출에만 가고 단독 초안 프롬프트에는 열거 값만 |
| 단독 초안의 `{{instructions}}`에는 참가자가 요청에 붙여 넣은 자기 글을 넣지 않음(`app/solo_instructions.py`, `quote-strip-v1`, 단독 초안을 요청할 때 서버가 계산하므로 예전 세션에도 적용). 요청마다 기준 글: 요청 시점 문서(새 지시 요청은 REQ에 저장한 `request_document`: 보낸 `document` 그대로, 8000자 이하라 항상 인라인. 그 전 요청은 `base_seq`가 같거나 앞선 모든 글쓰기 요청의 `rendered_prompt`에서 자기 지시 블록·`INSTRUCTION_GUARD`·`role_prompt`·키워드 재료 블록·버튼 프롬프트의 고정 문구(15자 이상 조각)를 뺀 것), 그 요청들의 선택한 글, 순서상 앞선 글쓰기 요청의 답(`proposed`와 후보, 거절 답 제외), 모든 요청에 세션의 키워드 재료 중 참가자가 쓴 것(`intent`·`keywords`. 화면의 고정 질문 `question`은 아님). 비교: NFC + 공백 묶음을 한 칸으로(앞뒤 제거) 정규화하고, 기준 글과 15 코드 포인트(`QUOTE_MIN_CHARS`) 이상 겹치는 부분을 모두 찾아 `(참가자 글 인용 생략)` 하나로 바꿈(사이에 공백·문장부호만 있으면 한 덩어리, 맞닿은 문장부호도 함께). 주제 안에서 겹치는 15자 창은 지우지 않음. 겹침이 없는 요청은 원문 그대로(정규화하지 않음). 남은 글자(문자·숫자)가 2개 미만이면 그 요청을 빼고, 모두 빠지면 `(요청 없음)`. 최종 글은 기준으로 쓰지 않음. 순서·제외 규칙(거절·미응답·review)은 그대로. solo REQ 감사 기록(추가만, 글은 넣지 않음): `instructions_filter`(`quote-strip-v1`), `instructions_quote_min_chars`(15), `instructions_count`(넣기 전 요청 수), `instructions_quoted`(지운 부분이 있는 요청 수), `instructions_dropped`(뺀 요청 수), `instructions_stripped_chars`(지운 코드 포인트 수, 덩어리 양 끝 공백 제외). 코더 시트 `solo_instructions_*`. `SOLO_GUARD`·계약 버전은 그대로(표시 문구가 스스로 뜻을 말함). 15자 미만으로 붙여 넣은 조각, 어느 기준 글에도 없던 글(예: 지시가 있는 이어쓰기 버튼은 커서 앞 글만 보내므로 커서 뒤 본문. 지금 그런 버튼을 `{{instructions}}`와 함께 쓰는 변형은 없음)은 남음(한계) | 파일럿에서 참가자가 대화·다듬기 요청에 본문 문장을 붙여 넣어("…이 중간에 들어갈 말 써 줘") 단독 초안이 참가자 문장을 그대로 쓰고 겹침 점수가 다른 세션의 3–4배가 됨(비교 기준 오염, 참가자 기여가 작게 보임). 요청의 뜻은 남기고 붙여 넣은 글만 뺌. 15자: 파일럿 35개 요청에서 자연스러운 표현 재사용은 최대 14자, 붙여넣기는 69자 이상. 최종 글을 기준으로 쓰면 참가자가 요청한 표현을 나중에 글에 넣은 요청이 통째로 지워짐. 주제 문구는 단독 초안에 어차피 들어감 |

### 7.5 출처 표시와 자기평가

| 결정 | 이유 |
|---|---|
| 쓰는 동안 사람/AI 글자는 똑같이 보임. 출처 속성은 스타일·코드에서 쓰지 않고, 모든 변형의 mock 테스트에 `expectProvenanceHidden(page)`(그려진 모양 전체 비교) | 출처가 보이면 자기평가가 영향을 받음. 코드 검사만으로는 우회를 막지 못했음 |
| 예외 목록은 `editor/scripts/check-rules.mjs`의 `PROVENANCE_VISIBLE`(팀장만 추가). 지금은 비어 있음: 쓰는 동안 출처를 보여 준 `seung-hallmark`는 보관(7.6)해 검사하지 않음 | 그 변형의 파일럿 세션은 "출처를 보고 쓴" 다른 조건이므로 분석 때 따로 봄 |
| 작가가 직접 정하는 "AI 영향" 표시는 `influence` mark(선택: 연결한 제안 ID). `prov`는 바꾸지 않음. 편집은 `label_mark` 이벤트, ⌘Z로 되돌림. 없는 제안 ID를 연결하면 `label_conflict` | 자기 보고를 기록된 출처와 섞지 않아야 비교 연구가 됨(2장 변경 승인) |
| 지표 `self_label.ai_influenced_chars`(내 글 중 AI 영향으로 표시한 글자) 추가. 텍스트 출처 비율 계산은 그대로 | 자기 보고는 공식 비율에 섞지 않음 |
| 기여도 슬라이더는 값 없이 시작(손잡이·채움 없음), 첫 방향키는 값을 정하지 않고 안내. POST에서 PRE 값을 보여 주지 않음. 예외(선택 옵션): `PercentField`의 `step={5}`(5% 간격)와 `firstKey="min"`(첫 방향키가 최솟값 0, End는 100)은 `junhyun-review` Chapter v6만 씀. 다른 변형·버전은 기본 1% 간격과 첫 방향키 안내 그대로 | 기준점 효과 방지(SPEC 6). v6의 5%: 79%와 80%를 구분하기 어려운 주관적 판단과 모바일에서 1% 위치를 고르는 부담을 줄임. 관측 해상도가 낮아지는 절충이고 정확도가 높아진다고 보지 않음 |
| 예외: `rubric-copyright` 결과 v9(`rubric-copyright-results-v9`. 미리보기 `seungwoo-rubric-copyright`로 승인된 화면을 정식 이름으로 가져옴, 7.6)는 결과 화면(POST 전)에서 PRE 값(내가 고른 기여도, 저작권 등록 예상)을 서버에서 읽어 기준 결과와 나란히 보여 줌(팀장 승인, 안 A). PRE 저장 뒤에만 읽음: `GET /sessions/{sid}/survey/pre`(계약 2.21.0, 자기 세션만, `pre_done`·`revealed`·`post_done`, 그 밖 `409 conflict` + `details.status`, 읽기만). PRE를 읽는 SDK 함수(`survey.getPre`·`api.getSurveyPre`)는 `editor/scripts/check-rules.mjs`의 `PRE_SHOWN_ON_RESULTS`(팀장만 추가)에 있는 변형만 씀(`pnpm check` `[연구]`) | 내 예상과 기준을 바로 비교하게 하는 다른 연구 조건. POST가 PRE에 끌릴 수 있음(기준점 효과)을 받아들임. PRE도 결과 v1–v8과 다름(PRE 안내가 결과에서 "실제 AI 사용 기여도"를 보여 준다고 미리 알림, 등록 예상 앞 규범 문장 없음, AI 기여도·공동 저자 문항이 사이에 있음, 이유가 고정 선택지). 그래서 PRE·POST 모두 결과 v9(와 미리보기 `seungwoo-rubric-copyright`) 세션은 결과 v1–v8 세션과 따로 분석하고 합치지 않음(같은 `variant`라도 `results_ui_version`으로 구분) |
| PRE·POST 선택 항목(계약 2.21.0, `rubric-copyright` 결과 v9와 미리보기 `seungwoo-rubric-copyright`, 보낸 때만 저장. 서버는 변형 이름을 보지 않음): `ai_pct`("AI의 기여도는 몇 %라고 생각하나요?", 0~100 정수, `PercentField`로 값 없이 시작, "내 기여도"와 다른 묶음에 둬 100−x가 되지 않게), `coauthor`("이 글을 발표할 때 AI를 공동 저자로 표기해야 한다", 1~5), `reason_tags`(이유 여러 개 선택, 고정 코드 `idea_topic`·`wrote_most`·`selected_arranged`·`edited_ai`·`directed_by_prompts`·`ai_wrote_most`·`other`, 겹치지 않게 1~7개), `reason_other`(`other`를 골랐을 때만 필수, 앞뒤 공백을 지운 뒤 1~200자, 안 골랐으면 보내면 거절. 지우는 공백은 서버 `REASON_OTHER_TRIM`·SDK `trimReasonOther`의 같은 목록: JS `trim()`과 Python `strip()`이 다르게 지우는 글자(U+FEFF, U+001C–U+001F, U+0085)까지 모두). `reason_tags`가 있으면 PRE의 자유 글 `reason`도 빈칸 허용(없으면 예전처럼 1자 이상). POST 저장 때 PRE에도 있으면 `ai_pct_changed_computed`·`coauthor_changed_computed`. 서버 `routes/surveys.py`, SDK mock 같은 규칙(`contract/cases.json`). 코더 시트 `copyright-sessions.csv` 맨 끝에 `variant`, `ai_pct_*`, `coauthor_*`, `reason_tags_*`(공백으로 이음), `reason_other_*`, `pct_sum_*`(내 기여도 + AI 기여도, PRE `self_pct`, POST `new_pct`) | 이유를 고정 코드로 모아 세션끼리 비교하고, 내 몫과 AI 몫을 따로 물어 합이 100인지도 봄. 다른 변형의 요청·저장은 그대로 |
| SDK `computeMetrics`는 서버 `metrics.py`와 같은 규칙, 서버가 만든 기대값으로 테스트. 공식 값은 서버 | 화면 비교·mock 모드용 |
| 키워드 시작·채택도 평가(이슈 #10, PR #13)는 세션을 만들 때 `review_enabled`(+ 선택 `keyword_seed`)를 켠 경우에만 동작. API `GET·POST /sessions/{sid}/baseline`, `GET·POST /sessions/{sid}/review`, `POST /sessions/{sid}/adoption-review`. 평가 대상(AI 수락 사건 최대 5개)과 구간은 작성이 끝난 뒤 처음 계산할 때 META(`adoption_targets`)에 한 번만 저장. `final_seq`를 넘는 AI 요청은 경계로 쓰지 않고 `adoption_request_beyond_final_seq` 표시 | 다른 변형은 그대로. 평가 저장 뒤 구간이 바뀌어 결과 공개가 막히지 않게(2장 "조용히 정상 처리하지 않음") |
| `junhyun-review`는 PRE 뒤, 결과 공개 전에 채택도 평가 단계가 있는 다른 연구 조건. 분석 때 따로 봄 | 화면 순서가 다른 변형과 다름(팀장 승인) |
| Judge 공개(계약 2.22.0, PR #53, `junhyun-review` Chapter v2): 동의는 지정 Judge UI 버전(`junhyun-review-replay-judge-ordinal-v2`. v6는 아래 줄)으로 만든 세션에서만, 서버 `JUDGE_DISCLOSURE_ENABLED`(기본 false)와 로컬·파일럿 미리보기일 때만 받음(ordinal-v2 기준 일반 파일럿 페이지와 본 연구는 받지 않음. 변형 빌드는 `NEXT_PUBLIC_JUDGE_DISCLOSURE=1`이어야 체크박스가 보임). 동의자는 참가자·범위마다 한 번 A/B로 배정(조건부 쓰기, 다시 뽑지 않음). A는 점수·상태·원문을 받지 않고(`facts_only`), B는 모델 이름·근거 원문 없이 상태와 점수만 받음(칸 순서는 고정이라 위치로 모델 계열을 짐작할 수 있음: 이름만 숨김). 결과는 `revealed`에서만 보이고, 처음 보여 준 화면의 해시로 영수증(`POST judge-exposure`)을 남겨야 POST가 열림(없으면 `409 judge_exposure_required`). 결과가 없을 때 본 `unavailable` 영수증은 나중에 결과가 게시돼도 바뀌지 않음. 결과 게시는 `scripts.publish_judge`(되돌릴 수 없는 조건부 쓰기), 유료 호출은 `scripts.judge_converse`(가드 필요). 동의하지 않은 세션의 Chapter·POST 흐름은 Judge API에 의존하지 않음. 운영 순서는 `editor/packages/editor-sdk/JUDGE_RUNNER.md`. Chapter v6의 Judge 공개는 아래 줄 | 기계 평가를 보여 준 집단(B)과 아닌 집단(A)의 자기평가 변화를 비교. 동의자는 평가 도구가 달라 비동의자와 섞어 분석하지 않음. 참가자가 실제로 본 화면을 바꿀 수 없게 기록. 파일럿 활성화·유료 호출·본 실험 적용은 각각 따로 결정 |
| Chapter v6(계약 2.24.0, PR #78, `junhyun-review`. 본 연구는 2.25.0부터): 로컬·파일럿·본 연구의 새 세션(일반 /v와 미리보기)은 `junhyun-review-pilot-chapter-v6`(Judge 동의 시 `-judge-ab-v6`), 저작권 변형과 같은 창작 과제(`junhyun-review-chapter-creative-v1`), PRE 뒤 글뭉치 Replay. 변형은 `GET /sessions/judge-consent`의 `chapter_v6`(`local`·`pilot`·`study`에서 true. 본 연구는 계약 2.25.0부터, 팀장 승인 2026-11-25)로 고름. 본 연구의 역할 배정은 실험 ID `chapter-v2-study-v1`이라 파일럿과 섞이지 않고, 파일럿 미리보기 전용 버튼 프롬프트는 쓰지 않음(일반 /v와 같음). 서버는 예전 Chapter v3(`junhyun-review-cowrite-chapter-v3`)의 새 세션도 그대로 받음. 이 요청이 실패하면 변형은 세션을 시작하지 않고 재시도를 안내. 철회한 `junhyun-review-pilot-chapter-v4`·`-judge-b-v4`·`-v5`·`-judge-ab-v5`의 새 세션은 `400 invalid_request`(`details.rule: retired_chapter_ui`), 이미 만든 세션·설문·응답·영수증은 저장된 META 그대로 이어 쓰고 보존. 생성 검사 순서는 철회 → 환경 → 루브릭 → 동의 → 활성 조건(서버·mock 같음, `contract/cases.json`). 세부는 server SPEC 5.6 | 일반 파일럿에서 과제와 판단 근거를 분명히 함. 저작권 변형과 주제는 이어지지만 실험별 자극·척도는 따로 해석하고 변형 간 인과 비교는 하지 않음. 철회한 화면으로 새 기록이 섞이지 않게 하되 과거 기록은 지우지 않음 |
| Chapter v6 PRE·POST는 서로 독립: 둘 다 값 없이 시작하는 5% 간격(5의 배수, 이유는 공백만이면 거절), POST는 PRE 값을 보여 주지 않고 `changed`를 받지 않음(보내면 400). 서버가 불변 PRE와 비교해 `changed_computed`만 저장. PRE·POST 비교는 두 설문을 저장한 뒤 본인 세션만 `GET /sessions/{sid}/survey/comparison`으로 받고(남의 세션 404, v6 밖 404, `post_done` 전 409), 화면에 그린 뒤 `POST /sessions/{sid}/survey/comparison-view`가 META `survey_comparison_first_viewed_at`을 처음 한 번만 기록(재시도해도 처음 값). v6의 `GET survey/pre`도 `post_done`에서만. 다른 변형·버전의 설문 규칙은 그대로. 세부는 server SPEC 5.13 | PRE에 끌리지 않은 POST를 받고, 비교는 두 판단이 모두 끝난 뒤에만 보여 줌. 실제로 비교를 본 시점을 분석에 씀 |
| Chapter v6 Judge 공개: Judge UI `junhyun-review-pilot-chapter-judge-ab-v6`, 공개 버전 `chapter-judge-disclosure-ab-v4`(철회한 v5 A/B와 같은 배정 키라 환경·채널별 기존 군 유지, 분석은 v6를 따로 측정 코호트로 셈), B 화면 `bar-dots-v1`. 로컬과 파일럿 미리보기는 위 Judge 공개 줄의 조건(`JUDGE_DISCLOSURE_ENABLED` + 빌드 플래그 + 동의) 그대로. 일반 파일럿 /v는 여기에 `JUDGE_STANDARD_PILOT_ENABLED`(기본 false)도 켜져야 동의를 받음. 운영 값은 꺼 둔 채로 두고, 켜려면 팀장의 별도 결정. 본 연구(`study`)는 `JUDGE_DISCLOSURE_ENABLED`(+ 빌드 플래그 + 동의)만으로 받음(`JUDGE_STANDARD_PILOT_ENABLED`는 보지 않음. 계약 2.25.0, 팀장 승인 2026-11-25). 배정 범위 `chapter-judge-disclosure-ab-v4#study#main`이라 파일럿 군과 섞이지 않고, 결과 게시(`scripts.publish_judge`)도 본 연구에서 됨. ordinal-v2는 본 연구에서 받지 않음. 변형은 서버의 `GET /sessions/judge-consent` `enabled`와 빌드 플래그가 모두 참일 때만 체크박스를 보임 | 일반 파일럿 참가자에게 기계 평가를 보여 줄지는 연구 정책이라 코드 병합과 따로 정함. 기본이 꺼져 있어 병합만으로 일반 /v의 동작이 바뀌지 않음 |
| Judge 자동 실행 대기(계약 2.28.0, 설계는 #83 2판): 결과 UI `junhyun-review-pilot-chapter-judge-ab-v7`은 로컬과, `JUDGE_ENQUEUE_ENABLED=true`인 본 연구만 받고(꺼진 본 연구와 파일럿은 미리보기도 `400 judge_disabled`, v6 유지. 워커가 없는 본 연구에서 참가자 모두가 deadline까지 기다리지 않게 하려는 것. `render_taskdef`에 이 환경 변수가 아직 없으므로 본 연구 v7은 워커·인프라 작업 전까지 꺼져 있음), 동의·배정·설문·루브릭·B 화면은 v6와 같음(배정 키 `chapter-judge-disclosure-ab-v4`, 분석 코호트 `#independent-post-v7-wait`). v7 동의 세션은 `POST /sessions/{sid}/chapters`의 동결 트랜잭션 안에서 Judge JOB(`JW#<member>#<sid>`/`JOB`, deadline = 동결 시각 + `JUDGE_DEADLINE_SEC`(기본 300초))을 함께 쓰고, `JUDGE_ENQUEUE_ENABLED`(기본 false)일 때만 큐 포인터(`JUDGEQ#study`)도 씀(꺼져 있으면 워커가 잡지 않고 deadline에 `worker_disabled`로 닫힘). 관문 `results_locked_by`는 그대로이고, 글뭉치 평가 뒤 `POST /sessions/{sid}/judge-preparation`(본인 세션, 본문 `{}`)이 `{status: "waiting", deadline_at, progress_percent}` 또는 `{status: "done"}`만 주며(A·B 같은 JOB·CALL 상태에서 같은 바이트. `progress_percent`는 대기 응답에 필수인 정수 `round(100*C/(N+1))`(반올림은 0.5 올림, 최대 99), C = 검증된 평가(CALL `status = "succeeded"`, 워커가 Runner 검증·봉인 뒤 fencing 트랜잭션에서만 쓰고 같은 트랜잭션에서 JOB `validated_units`에 그 글뭉치를 더함)가 하나 이상인 글뭉치 수(API는 JOB 한 번 읽기로 상태와 C를 함께 봄), N = JOB의 확정 글뭉치 수 `chapters`. done에는 없고 화면이 100으로 보여 줌. 점수·모델·슬롯·실패 상세는 보내지 않음. #83 D05, `revealed`·`post_done`은 항상 done, v7 아님 `409 wrong_protocol`, 평가 전 `409 review_required` + `details.locked_by`, 겹친 쓰기 `503 retry_later`), 대기 중에는 `GET /metrics`가 `409 judge_preparing`(details 없음). deadline이 지난 JOB은 prep·`/metrics`·워커가 함께 쓰는 `app/judge_job.py` `settle_job`이 조건부로 닫고(먼저 끝을 쓴 쪽이 이김) 포인터를 같은 트랜잭션에서 지움. 서버 `S#<sid>#JUDGE#WAIT`에 처음 대기·끝 시각과 연구용 결과(`ready`/`closed` + `close_reason`)를 남김(끝 시각은 prep이 처음 done을 준 때, 또는 prep으로 시작한 대기를 `GET /metrics` 관문이 통과시킨 때. `/metrics`는 WAIT를 새로 만들지 않음). v7 세션은 `scripts.publish_judge`가 거절하고(`worker-managed session`) 워커가 JOB 종료와 같은 트랜잭션으로 게시(워커·Terraform·`JUDGE_RUNNER.md` 규칙 변경은 아직 없음). 워커 호출(#83 D02): 글뭉치마다 모델 2 × 반복 2 최초 평가를 모두 한 뒤, 유효 평가가 0건인 글뭉치에만 추가 라운드 1회(형식·인용 검증 실패 포함). `SLOT_MAX_TRIES=2`는 최초 포함이라 기술 재시도를 쓴 슬롯은 다시 부르지 않고, 추가 라운드 호출은 그 슬롯의 try 2에 CALL `round = "extra"`로 남김(최초 라운드와 기술 재시도는 `"initial"`). 워커가 죽어 이전 epoch에 `started`로 남은 CALL은 끝난 것으로 보고, lease가 넘어가 중간에 끊긴 추가 라운드는 다음 소유자가 남은 슬롯만 이어서 부름. 같은 deadline·예산·fencing, 게시는 모두 끝나거나 publish_cutoff에 한 번(`app/judge_job.py`의 `call_start_items`·`call_finish_items`·`call_late_request`·`extra_round_slots`). **연구 조건:** v7에서는 A군도 `progress_percent`로 Judge 성공 커버리지를 간접적으로 알 수 있고, 이것을 v7 조건의 일부로 받아들임. v7 세션은 v6와 합치지 않고 따로 분석하고(코호트 `#independent-post-v7-wait`), 추가 라운드 결과는 `round`로 최초 라운드와 나눠 봄 | 참가자에게는 Judge 성공 여부·군이 드러나지 않게 대기 응답과 관문을 A/B에서 같게 함. JOB을 동결과 한 트랜잭션에 두어 재시도·동시 요청에도 JOB이 하나뿐. 워커가 없어도 deadline에 끝나 참가자가 막히지 않음 |
| Chapter 소유감 역방향 루브릭 `chapter-contribution-ownership-inverse-v2`(v6만, 필수): 1 = 나, 5 = AI(앞의 네 AI 영향 문항처럼 높을수록 AI 쪽, 모바일에도 양 끝 표시). 원점수와 루브릭 버전을 그대로 저장·export. 분석의 소유감 강도는 inverse-v2에만 `6 − 원점수`(높을수록 내 글처럼 느낌, SDK `src/chapter-review.ts`의 `chapterOwnershipStrength`, index에서 내보내지 않는 tools 전용). 글뭉치 평가의 `rubric_version`은 세션 루브릭과 같아야 함(META 저장값, 없으면 예전 세션으로 보고 `chapter-contribution-v1`). Judge 지시문의 기준은 v1 그대로. RQ2는 사람 평가 `rubric_version`이 세션 루브릭과 같고 Judge 결과가 v1인 글뭉치만 쓰고, 아니면 `human_rubric_mismatch`(세션 루브릭을 정할 수 없을 때 포함)·`judge_rubric_mismatch`로 뺌 | 다섯 문항의 방향을 맞춰 응답 실수를 줄임. 원점수를 바꿔 저장하면 버전 사이 비교와 감사가 어려움 |
| 키워드 프로토콜(`keyword-adoption-v1`·`-v2`, `keyword-chapter-v1`·`-v2`)의 규칙은 표 하나: 서버 `app/protocols.py`의 `PROTOCOLS`와 SDK `src/protocols.ts`의 `PROTOCOLS`(평가 종류 `adoption`/`chapter`, 선정 방식, 만들 때 허용하는 제출 글자 수 정책과 변형, 제출 때 문서 검사). 둘이 같은지는 `editor/packages/editor-sdk/test/fixtures/protocols.json`으로 서버·SDK 테스트가 모두 확인. 모든 판단은 저장된 META(`review_enabled`, `keyword_seed.protocol`, `submit_min_chars`/`submit_max_chars`, 없으면 120~200)로 하고, 모르는 프로토콜이 저장된 세션은 `500 unknown_protocol`. 평가 방식은 저장 필드에서 이끌어 냄(`review_mode`/`reviewMode`: `review_enabled` 없음 = `none`, 씨앗 없음 = `baseline-v1`(초안 확정 전 AI·제출 막음, 결과 공개 뒤 평가), 씨앗 있음 = `keyword`(결과 공개 전 평가)). 씨앗은 계속 `review_enabled`가 있어야 만들 수 있음 | 서버와 mock에 같은 규칙이 다른 모양으로 흩어져 있었음. 규칙을 바꾸지 않고 한곳에 모아, 새 프로토콜은 표에 한 줄로 더함. 씨앗만 따로 켜게 하면 export 폴더 구성(`seed.json`이 `review_enabled` 아래)이 달라짐 |
| 결과 공개 관문은 규칙 하나: 서버 `app/reveal.py`의 `results_locked_by`(씨앗 없음 = 잠금 없음, `adoption` = 선정된 사건을 모두 평가하기 전 `adoption_review`, `chapter` = 확정된 manifest의 `manifest_sha256`에 묶인 평가가 모든 글뭉치에 있기 전 `chapter_review`). `GET /metrics`는 같은 메시지의 `409 review_required`에 `details.locked_by`를 더하고, `GET /sessions/{sid}`는 `results_locked_by`(`pre_done`에서만 계산, 공개 뒤 `[]`, 그 전 `null`). 세션 조회는 META에 쓰지 않음: 평가 대상이 저장돼 있지 않으면 메모리에서만 고르고, `adoption_targets`는 예전처럼 `GET /metrics`·`GET·POST /review`·`POST /adoption-review`에서만 저장. SDK는 `useRevealGate(sid)`(`loading`/`locked`/`open`/`error`, `lockedBy`, `refresh()`), mock도 같은 규칙(Chapter도 해시 일치로 셈) | 서버·mock·변형 화면이 각자 판단하던 것을 한곳에. 세션 조회가 대상을 저장하면 `submitted`에서 굳어 reopen 뒤 새 `final_seq`로 다시 고르지 못함(2장). 화면용 값은 안내일 뿐 공개는 계속 `GET /metrics`가 막음 |
| Chapter 나누기(`document-grounded-v1`)는 서버도 직접 계산: `app/chapter_segment.py`의 `chapter_manifest`는 SDK `chapterManifest`를 한 줄씩 옮긴 것(반올림은 JS `Math.round`처럼 0.5 올림, 문장 끝 공백은 JS `\s`와 같은 글자 목록, PM 위치는 UTF-16). 둘이 같은지는 SDK가 만든 `test/fixtures/chapter-segmentation-cases.json`(`test/gen-chapter-segmentation-cases.ts`로 다시 만듦)과 서버 `tests/fixtures/`의 같은 바이트 사본으로 양쪽 테스트가 확인. 새로 확정하는 manifest는 서버 계산과 같아야 함(다르면 `400 invalid_manifest`, mock은 원래 그랬음). 이미 확정된 세션의 재전송은 다시 검사하지 않고 예전처럼 receipt만 비교. 확정 항목에 `segmentation_checked`(receipt 밖)를 저장하고, `GET /sessions/{sid}/chapters`는 `segmentation_server_checked`(예전 항목은 `false`)와 `proposed_manifest`(`pre_done`에서 확정 전일 때 서버 계산, 그 밖 `null`)를 더함(2.11.0에 함께). 예전 세션 확인은 `reconcile --check-chapters`(보고만, 고치지 않음). 서버가 확인하는 것은 나누기뿐이고 증거(`evidence_verified`)는 여전히 SDK 재현 검증 몫 | 서버는 구조만 보고 같은 정책 이름의 다른 나누기도 받아 mock과 달랐음. 저장되는 manifest·receipt·해시는 그대로 |
| 네 가지 평가 척도의 답(`adoption-v1`, `chapter-contribution-v1`)의 공통 모양은 서버 `app/rubric.py`(`RATING_VALUES`, `FourLevelRatings`, `Ownership`(1~5 정수), `Reason`(1~2000자, 빈칸만은 안 됨, 앞뒤 공백을 지워 저장))와 SDK `src/rubric.ts`(`RATING_VALUES`, `FOUR_LEVEL_DIMENSIONS`, `RubricAnswer`, `validRubricAnswer`). 문항·선택지 문구는 프로토콜마다 따로(`ADOPTION_RUBRIC`/`ADOPTION_OPTIONS`, `CHAPTER_RUBRIC`/`CHAPTER_OPTIONS`). 저장되는 답(`response`, `response_sha256`)은 예전과 바이트까지 같음(`tests/test_rubric.py`) | 같은 척도를 서버·SDK에서 두 번씩 다른 방식으로 검사하고 있었음. 문구는 연구 도구의 일부라 합치지 않음. 기본값 있는 필드를 더하면 기존 기록과 재전송 비교가 깨짐 |
| 이벤트 종류 목록(서버 `routes/events.py`의 `EVENT_TYPES`·`DOC_CHANGING`·`CUSTOM_TYPE`, `routes/review.py`의 `TEXT_REVISION` / SDK `types.ts`의 `EVENT_TYPES`·`DOC_CHANGING`·`CUSTOM_EVENT_TYPE`, `review.ts`의 `TEXT_REVISION`)은 `test/fixtures/event-types.json`으로 서버·SDK가 같은지 테스트. `label_mark`는 문서를 바꾸지만 글자 수정(`TEXT_REVISION`)은 아님. mock도 서버처럼 모르는 종류의 이벤트 배치를 `400 invalid_request`로 거절 | 한쪽만 바뀌면 실행해 봐야 알 수 있었음. mock에서 오타 난 이벤트 종류가 통과하지 않게 |
| 이전 단계로는 두 곳만: POST → 결과(화면만), PRE → 글쓰기(PRE 저장 전, `POST /sessions/{sid}/reopen`: `submitted → writing`, 이벤트는 이어서 기록, 지운 최종 문서 정보는 META `reopens`에, `reopen_count`). `ALLOW_REOPEN`(비면 `study`가 아닐 때만 켜짐). 브라우저 뒤로가기도 같은 일을 하고, 세션 화면에서는 앱을 벗어나지 않음(SDK `useResearchFlow().back`) | 파일럿에서 제출 뒤 글을 더 고치고 싶다는 요청. 결과를 보기 전이라 결과 정보는 새지 않지만, 자기평가 질문을 본 뒤 고친 글이라 분석 때 `reopen_count`로 나눠 봄. 결과 → PRE는 결과를 본 뒤 자기평가를 바꾸게 되므로 막음. 본 연구에서 켤지는 따로 정함 |

### 7.6 변형과 팀원

| 결정 | 이유 |
|---|---|
| editor는 `packages/editor-sdk` + `variants/`(pnpm 워크스페이스). 기록·출처·서버 통신은 SDK에만, 변형은 화면만 | 팀원 폴더에 연구 데이터 코드가 없게 |
| 변형 이름은 폴더 이름 하나로 정함(`<만든 사람>-<아이디어>`, 소문자·숫자·하이픈). basePath, `NEXT_PUBLIC_VARIANT`, Playwright 주소가 모두 여기서 나옴 | 변형마다 이름을 따로 적으면 다른 변형 이름으로 기록될 수 있음(2장 이름 규칙 승인) |
| "지금 쓰는 글"은 변형별로 저장(`cowrite:current_sid:<변형>`, 미리보기 빌드는 `<변형>@<버전>`). 다른 변형에서 시작한 세션은 열지 않음 | 모든 변형이 같은 주소(origin)를 씀 |
| 화면 순서는 SDK `useResearchFlow()`가 정함. 화면 전환은 순서를 지키는 함수만 제공 | 팀원이 순서를 바꿀 수 없게(자기평가 전 결과 공개 등) |
| `pnpm check`의 `[연구]` 검사: 필수 SDK 부품·문구, 출처 속성·`dataset`·SDK 내부 import·`packages/` 상대 경로·범위 버전 새 패키지 금지, `buttons.yaml` 검사 | 화면을 처음부터 새로 짜도 연구 조건이 지켜지는지 자동으로 확인 |
| E2E가 찾는 문구는 `e2e/labels.ts`: `SCREEN`(변형이 바꿔도 됨) / `FIXED`(연구 조건·SDK) | 문구 변경과 연구 조건 위반을 구분 |
| 변형만의 동작은 `app/hooks.ts`의 `variantHooks`(postprocess, computeMetrics)와 `logEvent(name, payload)` → `x_<name>` | SDK를 건드리지 않고 바꿀 수 있게 |
| 공통 UI(저장 상태, 제안 검토, 출처 표시·범례·검증 배지, 기여도 입력)와 `--cw-*` 토큰은 SDK가 제공(`@whomade/editor-sdk/ui.css`) | 변형마다 모양·동작이 같게 |
| 화면 UI는 Astryx 0.7.10(`@astryxdesign/core` + `@astryxdesign/theme-neutral`, 정확한 버전 고정, SDK와 변형이 같은 버전)으로만 만듦. SDK 공통 부품(`SyncStatus`, `PercentField`, `ProvenanceText`/`ProvenanceLegend`, `VerificationBadge`, 제안 검토 막대, `ModelPicker`)도 SDK 안에서 Astryx로 그려지고, 변형은 `app/providers.tsx`에서 SDK `CowriteProviders`로 Theme를 감쌈. 기본 틀, 팀장 변형, 팀원 변형 모두 같음. 버튼·입력·선택·라디오·표·배너·대화상자·진행 막대·접기는 Astryx 컴포넌트를 쓰고, 같은 역할의 HTML 요소(`<button>` `<input>` `<select>` `<textarea>` `<table>` `<dialog>` `<progress>` `<meter>` `<details>`)를 직접 꾸미거나 다른 UI 라이브러리를 쓰지 않음. 예외: ① 연구 조건 때문에 Astryx로 표현할 수 없는 부분(에디터 본문과 인라인 diff, `PercentField`의 값 없이 시작하는 슬라이더 본체, 결과 화면의 어절 출처 표시)은 SDK가 Astryx 토큰으로 그림, ② 대응 부품이 없는 시각화는 `editor/scripts/check-rules.mjs`의 `ASTRYX_RAW_ALLOWED`(팀장만 추가), ③ 연구 대시보드 Astryx 버전(`editor/apps/research-dashboard/app/globals.css`)은 Astryx에 인쇄 모드와 표 번짐 끄기 prop이 없어, 인쇄할 때 AppShell 머리글·사이드 메뉴를 테마 클래스(`.astryx-app-shell-header`, `.astryx-app-shell-sidenav`)로 숨기고 표가 카드 여백으로 번지지 않게 `--container-padding-*` 토큰을 0으로 둠(Astryx를 올리면 인쇄와 390px 표 가로 스크롤을 다시 확인). `pnpm check`의 `[디자인]` 검사가 확인함(`editor/apps/*`도 `[디자인]`만, `--apps`). 아직 옮기지 않은 변형은 `ASTRYX_PENDING`에 있어 경고만 나옴(목록은 `check-rules.mjs`) | 변형마다 부품의 모양·키보드·스크린리더 수준이 다르면 화면 품질이 비교 연구의 또 다른 변수가 됨. 사람이나 AI가 잊어도 검사가 잡게. 화면 원칙은 `editor/docs/UX-PROPOSAL.md` |
| 역할색은 "역할과 구분"만 지키고 값은 변형이 정함(`[data-astryx-theme]`의 `--color-*`, SDK `--cw-*`). 대비 4.5:1 이상 | 디자인 시스템은 하나지만 변형마다 분위기는 다르게 |
| 팀원은 변형 PR에서 SDK·서버(`server/backend/`)도 고칠 수 있음. 기존 동작은 그대로, 새 동작은 켜야만(기본값 유지, API는 추가만). `server/infra/`·CI·검사 도구·규칙 문서는 팀장만. 팀장이 (에이전트와) 리뷰하며 기존·신규 코드가 함께 동작하게 일반화한 뒤 합침(3장 "팀원의 SDK·서버 변경 PR", `editor/variants/AGENTS.md` 10장) | 기능이 필요할 때마다 팀장 요청을 기다리지 않게(예: 이슈 #10). 2장 원칙과 연구 조건은 CI와 팀장 리뷰·승인으로 지킴 |
| 제출 조건은 SDK가 한곳에서 정함: `useCowriteEditor`의 `submitRange`(세션 값, 없으면 120~200), `submitChecks`(글자 수 → 연결 → AI 진행 중 → 글뭉치 문단(Chapter만) → 초안 확정 → 기록 준비), `submitBlockReason`(첫 이유). 앞의 셋은 변형들이 쓰던 문구·순서 그대로이고, `submit()`도 같은 문구. Chapter 판정은 `isChapterSession`(씨앗의 프로토콜, 없으면 저장된 400~700). `_template`과 `junhyun-review`가 씀(다른 변형은 주인이 옮김). 오류 코드의 한국어 문장은 SDK `errorMessage`(`src/errors.ts`) 하나 | 변형마다 120/200과 이유 순서를 복사하고 있었고, Chapter 줄바꿈·lease 대기는 누른 뒤에만 알 수 있었음(UX-PROPOSAL "제출 조건을 미리 알려 줌"). 화면 문구는 연구 기록이 아니므로 데이터는 그대로 |
| 팀원용 안내(`editor/variants/AGENTS.md`)는 함께 일하는 AI가 읽고 따르는 형식. 도구: `check-setup`, `check <변형>`, `e2e <변형> --mock`, `new-variant --branch` | 비개발자 팀원이 문서와 AI만으로 변형을 만들 수 있게 |
| SDK `login()`은 토큰 앞뒤 공백을 지우고, 출력 가능한 ASCII가 아니면(한글·중간 공백·빈 값) 요청 없이 `ApiError(401)` → 모든 변형이 "토큰이 맞지 않아요". mock 모드도 같음 | 브라우저가 ASCII 아닌 헤더에서 예외를 내 "서버에 연결하지 못했어요"로 잘못 보였음 |
| `main`은 PR + 팀장 리뷰로만 바뀜(팀원은 `variant/<변형>`, 팀장 작업도 브랜치 → PR, 에이전트는 merge하지 않음). CI(`.github/workflows/check.yml`)와 `CODEOWNERS`(`* @leo-im`)는 만들어 둠. 브랜치 보호는 GitHub 설정에서 켬(비공개 저장소는 GitHub Pro·Team 이상에서만 강제됨, editor SPEC 8.5) | PR마다 같은 검사를 강제하고 팀장 리뷰 없이 합쳐지지 않게 |
| 쓰지 않는 변형은 지우지 않고 `editor/archive/variants/<변형>/`으로 `git mv`(팀장 결정). pnpm 워크스페이스·`pnpm check`·CI(`ci-scope.sh`)·파일럿 자동 배포(`deploy-variants.yml`)에서 빠지고, 이미 배포된 파일럿 화면(`/v/<변형>/`)과 설정은 그대로. 이름은 세션 기록에 남으므로 같은 이름으로 다시 만들지 않음. 지금 보관: `seung-coauthor`, `seung-hallmark`, `seung-meta-template`, `seung-wmt`, 결과 v1–v8의 `rubric-copyright`. 기존 기록을 읽는 데 쓰는 서버·SDK 이름 목록(`COPYRIGHT_VARIANTS` 등)은 남기고, 옮긴 폴더의 검사에만 쓰던 목록(`PROVENANCE_VISIBLE`의 `seung-hallmark`, `ASTRYX_RAW_ALLOWED` 항목)은 뺌. 서버 테스트는 변형 폴더 대신 임시 `BUTTONS_LOCAL_DIR`을 써서 옮겨도 영향 없음 | 평소 작업(에이전트 포함)이 쓰지 않는 코드를 읽거나 고치지 않게 하면서 기록과 이력은 남김 |
| 정식 이름 `rubric-copyright`(팀장 결정): 미리보기 `seungwoo-rubric-copyright`(`preview/seungwoo-rubric-copyright/v5`)의 변형 폴더를 `editor/variants/rubric-copyright/`로 가져오고 변형 안의 자기 이름(`VARIANT`, `package.json`, `AGENTS.md`, E2E, basePath)을 모두 `rubric-copyright`로 바꿈(OWNER는 `leo-im`). 새 결과 UI 버전 `rubric-copyright-results-v9`로, 예전 정식 `rubric-copyright`(결과 v1–v8)와 미리보기(`seungwoo-rubric-copyright-results-v1`) 세션과 구분. 세 코호트 모두 저장된 META·규칙 그대로 이어 쓰고 분석함: 결과 v9 화면은 세션의 `results_ui_version`을 읽어 결과 v1–v8 세션에는 예전 PRE·POST 항목을 묻고 PRE를 다시 보여 주지 않음(서버의 설문 항목·`GET survey/pre`는 변형·버전을 보지 않으므로 화면이 가름). 다음 파일럿 배포가 `/v/rubric-copyright/`를 결과 v9 화면으로 바꿈(세션마다 `buttons.yaml`은 META에 고정) | 본 연구에 쓸 화면을 정식 이름으로. 같은 `variant` 안에서 화면이 바뀌므로 `results_ui_version`이 코호트를 가르는 기준 |

### 7.7 배포 환경 (서버)

| 결정 | 이유 |
|---|---|
| 서버는 `APP_ENV`가 `local`이 아니면 배포 환경으로 동작: 토큰은 SSM(5분 캐시, 못 읽으면 `503`), 비밀 헤더 검사(health 제외, 값이 없으면 모두 거절), `DATA_BUCKET`·`CONFIG_BUCKET`이 있으면 S3 | 인프라가 `pilot`·`study`를 넘김. 설정이 빠졌을 때 조용히 열리거나 모두 401이 되지 않게 |
| 큰 이벤트 payload도 `blobs/events/...`(다른 blob과 같은 `blobs/` 아래) | 태스크 역할의 `blobs/*` 권한 하나로 씀. 인프라 변경 없음 |
| Bedrock은 `BEDROCK_MODEL_ID`가 있을 때만(비면 mock). 서버는 재시도하지 않고, 실패는 REQ `failed` + `error_code`(`timeout`·`throttled`·`model_error`)와 RES로 기록 후 `502 llm_error`. continue 후보는 후보마다 한 번씩 동시에 부르고 하나라도 실패하면 요청 전체 실패 | SPEC 5.7 10단계. 일부 후보만 보여 주면 기록과 화면이 어긋남 |
| 배포 태스크 정의는 `server/backend/taskdef.template.json` + `scripts/render_taskdef.py`(값은 `terraform output -json env`) | 계정 ID·버킷 이름을 저장소에 넣지 않음 |
| 팀원 토큰은 팀장이 `scripts/issue_tokens.py`로 발급하고 SSM에 해시만 넣음. 원문은 각자에게 따로 전달, 에이전트 대화·저장소에 남기지 않음 | 2장 보안 |
| 토큰 맵은 SSM Parameter Store SecureString(`/cowrite/<env>/member-tokens`), CloudFront 비밀 헤더는 Secrets Manager(Terraform이 만들고 ECS `secrets`로 주입) | 토큰 맵은 해시라 원문 비밀이 아니고, 교체 주기가 없고, 표준 파라미터는 무료이며, 손으로 바꾸면 재배포 없이 5분 안에 다시 읽힘. 비밀 헤더는 진짜 비밀 값이라 Secrets Manager |
| 보안·비용(인프라, `server/infra`): 응답 헤더 HSTS(1년, preload 없음), `/api/*`는 `nosniff` + `Cache-Control: no-store`(앱 값 덮어씀). AWS WAF(IP별 `/api` 요청 한도, IP 평판, Core 규칙, 처음엔 count 모드, `SizeRestrictions_BODY`는 항상 count) + 경보 3개 → SNS 메일. IAM Access Analyzer(외부 액세스). 예산에 예측 100% 알림, 비용 이상 감지 구독(5달러 이상, 매일). 알림 받을 이메일은 git 제외 `account/terraform.tfvars` | 스캔·폭주·예상 밖 비용을 빨리 알기 위함. 이벤트 배치가 8 KB를 자주 넘어 본문 크기 규칙은 막지 않음. 세부는 `server/infra/README.md` |
| `scripts/smoke.py`는 팀장 토큰(`lead`)으로 돌리고 `[smoke]` 주제의 세션을 하나 남김 | 팀원 기록과 섞이지 않게 |
| 사용량은 CloudWatch가 아니라 DynamoDB를 읽기만 해서 로컬 명령으로 집계(`scripts.usage_report`: 팀원별·변형별·날짜별, `[smoke]` 세션 제외. 글 내용·프롬프트·AI 응답은 읽지 않고, 주제는 smoke 판정에만 읽고 보여 주지 않음). 실행 전 DescribeTable로 예상 스캔 비용을 보여 주고 기준(기본 0.05달러, `--max-cost`)을 넘거나 프로비저닝 모드 테이블이면 `--yes` 없이는 멈춤 | 대시보드·경보 없이 팀원 사용을 바로 확인. 스캔은 테이블 전체를 읽어 크기에 비례해 비용이 들고(0.5 RRU/4 KB, 서울 온디맨드 백만 RRU당 0.1355달러), 프로비저닝 모드에서는 실제 API의 읽기 용량을 씀. 테이블 크기 값은 약 6시간마다 갱신되어 추정이 늦을 수 있음 |
| 배포는 `main` push로만(GitHub Actions): 서버는 `backend-deploy.yml`(`server/backend/` 변경 시. 수동 실행은 롤백, 또는 저장소 변수만 바꿨을 때 같은 이미지로 다시 배포), 변형은 `deploy-variants.yml`(바뀐 변형만, SDK가 바뀌면 전체. 서버 계약 버전이 SDK보다 낮으면 올리지 않고 기다림). 팀원 변형은 팀장이 PR을 합칠 때 배포 | 인프라의 배포 역할이 팀장의 `main` push만 받음. 팀원별 배포 역할은 아직 없음 |
| 미리보기 배포: 누구나 `preview/<변형>/<버전>` 브랜치를 push하면 그 변형만 `/p/<변형>/<버전>/`에 배포(`deploy-preview.yml`, 역할 `deploy-preview`는 `p/*`·`config/preview/*`만), 브랜치를 지우면 정리(`cleanup-preview.yml`). 같은 API·테이블을 쓰고 세션에 `channel`(`main` / `preview:<변형>/<버전>`)을 페이지 주소로 남기며, 채널이 다른 세션은 `409 channel_mismatch`. 서버 변경은 미리볼 수 없음(계약 버전이 서버보다 높으면 멈춤). 세부는 editor SPEC 8.7 | 팀원이 PR 전에 여러 버전을 실제 사이트에서 써 보게. 파일럿이라 기록이 섞여도 되지만 채널로 나눠 볼 수 있게 하고, SDK가 다른 두 빌드가 한 세션에 기록하면 재현 검증이 깨지므로 막음. 주소를 나누지 않아 로그인이 공유되는 대신 본 변형 파일은 배포 역할 권한으로 보호 |
| 배포 빌드의 API 주소는 같은 사이트의 `/api/v1`(`NEXT_PUBLIC_API_BASE`) | CSP `connect-src 'self'`. 로컬 개발은 그대로 `localhost:8010` |
| 배포 값은 GitHub 저장소 변수 `PILOT_ENV_OUTPUTS`(`terraform output -json env`), `PILOT_BEDROCK_MODEL_ID`, `PILOT_BEDROCK_MODEL_CHOICES`(비면 모델 선택 끔. 고르는 모델은 모두 `envs/pilot/main.tf`의 `bedrock_model_arns`에 있어야 함), `PILOT_RESEARCH_VIEWERS`(공유용 연구 대시보드를 볼 `member_id`의 JSON 목록, 비면 아무도 없음). CI smoke는 토큰 없이(health `git_sha`, 경로) | 계정 ID·토큰을 저장소와 GitHub 비밀 값에 두지 않음 |
| 팀원이 파일럿 사이트에서 연구 대시보드를 봄(계약 2.23.0). export와 검증은 그대로 팀장 PC에서 하고, 팀장이 만든 공유 스냅샷(`research-dashboard-share-v1`, JSON 파일 하나)만 데이터 버킷 `research/dashboard/snapshot.json`에 올림. `GET /api/v1/research/dashboard`가 그 바이트를 그대로 돌려줌: `RESEARCH_VIEWERS`(`member_id`의 JSON 목록, 기본 `[]` = 아무도 없음. `lead`도 넣어야 봄)에 있는 계정만, 그 밖은 `403 research_forbidden`. 스냅샷이 없으면 `404 not_found`(목록 권한이 없어 S3가 주는 `AccessDenied` 포함), 8 MiB 초과와 그 밖의 저장소 오류는 `503 retry_later`. 서버는 쓰지 않고 태스크 역할도 `research/*`는 읽기만. 스냅샷은 집계만 담음: 세션별 행, 세션·참가자 목록, 세션 상세, 설문 이유 원문, 가명·`member_id`·`session_id` 없음. 사이트 화면(`dash/`, 화면 틀만 올림)에서는 코호트와 영역만 바꿔 봄(다른 필터, 참가자·세션 화면, 세션별 내보내기는 없음). 세부는 server SPEC 5.14 | 팀원이 팀장 PC 없이 진행 상황을 보게 함. 변형과 같은 origin이라 변형 스크립트가 로그인한 사람의 토큰으로 이 API를 부를 수 있으므로(editor SPEC 5.11), 새어 나가도 개인 기록이 드러나지 않게 집계만 올림. 스냅샷에는 코호트별로 미리 계산한 집계만 있어 더 좁게 거를 수 없고, 좁히면 한 사람의 값이 드러날 수 있음. 기본이 꺼져 있어 팀장이 계정을 넣기 전에는 아무도 못 봄. 서버가 쓰지 못하므로 내용은 팀장이 올린 파일 그대로 |
| 연구 대시보드 Astryx 버전을 따로 둠, 기존 버전 유지: `editor/apps/research-dashboard`(pnpm 패키지 `@whomade/research-dashboard-ui`, Next.js 정적 export)가 같은 자료와 기능을 Astryx로 그림. 로컬은 같은 `server.mts`의 `/astryx/`(빌드 결과 `out/`, 같은 `/api/report`·`/api/session`), 공유는 사이트 `/dash/astryx/`(같은 스냅샷 API와 같은 공유 규칙). CI는 타입 검사와 빌드만 하고 배포하지 않음(`ci-scope.sh`에서 `dashboard=true`, 변형 아님). 사이트에는 팀장이 `build-hosted-astryx.mts`로 만들어 손으로 올림 | 다른 화면처럼 Astryx로 맞춰 보되, 검증된 기존 화면(`/`, `/dash/`)을 바꾸지 않고 나란히 비교. 데이터 경로가 같아 공유 범위가 넓어지지 않음 |
| 본 연구 환경 `study`(사이트 `study.whomadethis.dev`)는 `junhyun-review`(Chapter v6)와 `rubric-copyright`(결과 v9) 두 변형만 운영(팀장 결정 2026-11-25). 서버 `STUDY_VARIANTS`(JSON 목록, 기본 `[]`)에 없는 변형의 `POST /sessions`는 요청 형식 검사(`400 invalid_request`) 다음, 다른 모든 생성 규칙보다 먼저 `403 variant_not_allowed`(`details.variant`, 계약 2.25.0). 빈 목록이면 아무도 시작하지 못함. 이미 만든 세션은 목록과 무관하게 이어 씀. `study`가 아니면 이 설정을 읽지 않음. 형식이 틀리거나 겹치는 이름이면 서버가 시작하지 않음(`app/study_variants.py`) | 참가자가 다른 변형 주소로 들어가 섞인 조건의 기록을 남기지 않게. 기본이 닫혀 있어 설정을 빠뜨려도 열리지 않음 |
| 본 연구 참가자 동의·온보딩(계약 2.26.0, PR #81, 팀장 결정 2026-11-25): 흐름은 공통 진입 토큰 로그인 → 동의(서버 저장) → 글쓰기 방식 선택(`rubric-copyright` = 대화형, `junhyun-review` = 이어쓰기형, 보이는 순서는 50:50 무작위) → 튜토리얼 → 에디터. 화면은 `docs/proposals/PARTICIPANT_ONBOARDING_RFC.md`를 바탕으로 나중에 만듦. `PUT /participant/consent`(`consent_version`·`consent_text_sha256`·`agreed: true`)는 참가자·버전마다 기록 하나(`CONSENT#<버전>`, 서버 `agreed_at`): 같은 해시 재요청은 처음 기록, 다른 해시는 `409 conflict`. 동의하지 않으면 들어오지 않을 뿐 아무것도 기록하지 않고 토큰도 그대로(`agreed: false`는 `400`). `PUT /participant/onboarding`(`display_order`·`chosen_variant`, 클라이언트 시각 선택)은 그 버전의 동의가 있어야 하고(없으면 `409 consent_required`) 동의 버전마다 처음 쓴 것이 남음(`ONBOARDING#<버전>`, 다른 선택은 `409 conflict`. 새 동의문 버전에 다시 동의하면 그 버전의 방식을 새로 고름). 클라이언트 시각은 ISO 8601 시각만(자유 글 금지). 본 연구에서는 두 변형이 `STUDY_VARIANTS`에 있어야 함(`403 variant_not_allowed`, mock도 같음). `GET /participant/consent`(쿼리 `consent_version` 선택)는 자기 기록만, 그 동의 버전의 온보딩과 함께. 세션 META에 동의 버전·시각과 고른 방식·표시 순서를 복사하고, export는 참가자마다 `<member>/participant.json`. 국외 처리 동의는 따로 받지 않고 동의문에서 AI 요청이 Bedrock `us-east-1`에서 처리되고 기록은 서울에 저장된다고 알림. 세부는 server SPEC 5.15 | 정식 IRB 연구가 아닌 비공식 연구라 동의는 한 번, 버전과 해시로 무엇에 동의했는지 남김. 표시 순서와 선택은 동의 뒤에 생기므로 기록하고, 분석은 처음 선택을 씀. 직접 고른 방식이라 두 방식의 차이를 무작위 배정 효과로 해석하지 않음 |
| 본 연구 동의 강제 `REQUIRED_CONSENT_VERSION`(기본 `""` = 강제 안 함): `APP_ENV=study`이고 값이 있으면 테스트 계정이 아닌 참가자의 `POST /sessions`는 `STUDY_VARIANTS` 검사 다음에 그 버전의 동의 기록(`403 consent_required`, `details.rule: consent_missing`), 기록의 해시가 승인된 해시인지(`consent_text_mismatch`), 그 버전의 온보딩 기록(`onboarding_missing`)을 차례로 보고(모두 `details.consent_version`), 요청 변형이 고른 방식과 다르면 `403 variant_not_allowed`(`details.rule: onboarding_variant_mismatch`, `details.chosen_variant`). 온보딩이 없을 때도 새 코드 대신 `consent_required` + `details.rule`로 둠. `study`가 아니면 읽지 않음(로컬·파일럿은 고른 방식과 다른 세션도 만들어지고 선택은 META에 복사만). 강제는 세션 생성 때만 보므로 켜기 전에 만든 세션은 그대로 쓰고 제출할 수 있음(META에 강제 여부를 남기지 않아, 분석은 켠 리비전의 배포 시각과 `created_at`으로 나눔). 켠 동안 `STUDY_VARIANTS`에서 참가자가 이미 고른 방식을 빼지 않음(빼면 그 참가자는 어느 변형으로도 시작 못 하고 다시 고를 수 없음, 바꾸려면 새 동의 버전). 형식(버전 ID)이 틀리면 서버가 시작하지 않고, `study`에서는 `APPROVED_CONSENTS`에 없는 버전이어도 시작하지 않음(`app/consent_version.py`, `render_taskdef`도 거절). 태스크 정의는 `render_taskdef --env study --required-consent-version <버전>`(study 전용, 기본 `""`). mock에는 이 설정이 없어 이 강제만 서버에 있음(`contract/cases.json`의 서버 전용 줄. 동의·온보딩의 나머지 규칙과 본 연구 변형 목록 검사는 mock도 같음) | 온보딩 화면이 나오기 전까지 지금 본 연구 흐름이 그대로 동작하게 빈 값으로 두고, 화면을 올릴 때 팀장이 값을 넣어 동의 없는 세션을 막음. 참가자가 변형 주소로 직접 들어가 고르지 않은 방식으로 쓰지 못하게 함. 화면은 `consent_required`면 규칙과 무관하게 온보딩으로 돌려보내면 되므로 코드 하나로 묶음 |
| 본 연구 승인 동의문(팀원 리뷰 반영, 팀장 결정 2026-11-25): 동의문 원문은 저장소의 파일 하나 `contract/consent/<버전>.txt`(UTF-8)이고, 승인된 버전과 그 파일 바이트의 SHA-256을 서버 `APPROVED_CONSENTS`(`app/consent_version.py`)와 SDK `APPROVED_CONSENTS`(`src/consent.ts`)에 같은 값으로 둠. 첫 줄이 "초안 — 승인 전 문구"인 자리표시 파일은 표에 넣지 않아 본 연구가 그 버전을 저장하지도 요구하지도 않음. 승인 문구를 넣는 커밋에서 두 표에 해시를 넣음(서버 `tests/test_consent_texts.py`, SDK `test/consent.test.ts`가 파일과 비교. `contract/cases.json`은 실제 해시 대신 `$approved_consent_sha256`). 파일은 BOM 없는 UTF-8·LF(`.gitattributes`). 승인된 파일은 본 연구 기록이 생길 수 있게 된 뒤 고치지 않고, 문구를 바꾸면 새 버전 ID(`study-consent-v2`)로 만들어 `REQUIRED_CONSENT_VERSION`을 옮김(버전마다 처음 동의가 남아 같은 버전의 글을 바꾸면 앞 동의자가 막힘). 화면은 파일의 글을 그대로 보여 주고 `sha256Text(글)`을 보냄. `APP_ENV=study`의 `PUT /participant/consent`는 표에 없는 버전(`400 invalid_request`, `details.rule: consent_not_approved`)과 그 버전의 승인된 해시가 아닌 글(`consent_text_mismatch`)을 저장하지 않음. 그 밖 환경은 형식만 맞으면 받음(로컬·파일럿·테스트가 자유롭게). 지금 `study-consent-v1.txt`는 자리표시 문구라 두 표가 비어 있고 팀원이 승인된 문구로 바꾸면서 해시를 넣음. mock은 표를 검사하지 않음(서버 전용 계약 줄) | 참가자가 실제로 본 글이 승인된 글인지 서버가 확인. 원문이 한 곳이라 화면과 서버 표가 어긋나면 테스트가 실패. 자리표시 글에 동의한 참가자가 생기지 않게 |
| 본 연구 테스트 계정 `STUDY_TEST_MEMBERS`(JSON 목록, 기본 `["lead","member1","member2","member3","member4"]`, 팀장 결정 2026-11-25): `study`에서 이 계정은 동의·온보딩·방식 일치 검사를 건너뛰고(`STUDY_VARIANTS`는 적용), 만든 모든 세션 META에 `is_test: true`(export `meta.json`에 그대로). 세션은 지우지 않고 표시만: 코더 시트 `copyright-sessions.csv`는 행을 두고 맨 끝 열 `is_test`(`true`/`false`, 분석에서 `true` 행을 거름), 연구 대시보드는 `is_test` 세션을 코호트 키 끝에 `테스트 계정`을 붙여 따로 된 비교 코호트로 두고 기본 코호트로 고르지 않음(`totals.test`에 개수. 세션을 지우거나 숨기지는 않음). `study`가 아니면 읽지 않고 META도 그대로(파일럿 기록 유지). 2.26.0 전에 테스트 계정이 본 연구에서 만든 세션에는 `is_test`가 없으므로 분석은 `member_id`로도 거르거나 팀장이 META를 한 번 채움. 형식이 틀리거나 겹치거나 참가자 ID(`user<숫자>`)가 있으면 서버가 시작하지 않음(`render_taskdef`도 거절). 태스크 정의는 `render_taskdef --env study --study-test-members '<JSON>'`(study 전용, 빼면 기본 다섯 계정) | 팀장·팀원이 본 연구 환경에서 동의 화면 없이 확인할 수 있게 하되, 그 기록이 참가자 분석에 섞이지 않게. 대시보드는 기존 코호트 키와 테스트를 바꾸지 않는 가장 작은 변경으로 분리 |
| 본 연구 모델 가드(감사 S15): `APP_ENV=study`는 `BEDROCK_MODEL_ID`가 비었거나 `app/model_catalog.py`에 없으면 서버가 시작하지 않고, `render_taskdef --env study`도 `--bedrock-model-id` 없이(또는 목록 밖 모델이면) 거절. 본 연구 모델은 `deepseek.v3.2`(us-east-1 온디맨드), 모델 선택은 쓰지 않음(7.4). `BEDROCK_MODEL_ID` 호출은 카탈로그 리전이 `AWS_REGION`과 다를 때만 그 리전으로 보냄(`app/llm.py` `default_region`. 파일럿의 서울 모델 호출은 그대로). 태스크 역할의 `bedrock_model_arns`(`infra/envs/study`)에 그 리전의 ARN이 필요 | 본 연구 참가자가 mock 답이나 검토하지 않은 모델을 받지 않게 |
| 본 연구 배포는 GitHub Actions 밖에서 팀장이 직접(저장소 밖의 로컬 배포 스크립트). 워크플로는 파일럿 전용으로 두고 study용을 만들지 않음. 태스크 정의는 같은 `render_taskdef.py --env study`(값은 `STUDY_ENV_OUTPUTS` = `terraform -chdir=server/infra/envs/study output -json env`): `--bedrock-model-id` 필수, `--study-variants`·`--judge-disclosure-enabled`·`--required-consent-version`·`--study-test-members`는 study 전용이고 study 태스크 정의에만 `STUDY_VARIANTS`·`JUDGE_DISCLOSURE_ENABLED`·`REQUIRED_CONSENT_VERSION`·`STUDY_TEST_MEMBERS`로 들어감(pilot에 주면 거절, 파일럿 렌더는 바이트까지 그대로: `tests/fixtures/taskdef-pilot.json`). 명령은 `server/infra/README.md`의 "본 연구 배포" | 본 연구는 참가자 기록이라 바뀌는 때를 팀장이 정함. 파일럿 배포 흐름은 그대로 |

## 8. 현재 상태

- 단계: 로드맵 2단계(AWS) 완료, 3단계(팀원이 써 보기) 시작. 파일럿 환경 `pilot`이 AWS(서울)에 있음: https://pilot.whomadethis.dev/v/<변형>/ (토큰 로그인, SSM). `main`에 합치면 GitHub Actions가 서버·변형을 자동 배포(7.7). AI는 Bedrock Amazon Nova 2 Lite(`global` 추론 프로필, Claude 승인 대기). 인프라 코드는 `server/infra`(Terraform. plan·apply는 팀장 PC, 운영 대시보드 CloudWatch `cowrite-pilot`). 본 연구 환경 `study`(https://study.whomadethis.dev, 변형 `junhyun-review`·`rubric-copyright`만, 모델 `deepseek.v3.2`)는 인프라를 만드는 중이고, 서버·계약(2.26.0, 참가자 동의·온보딩 API 포함. 온보딩 화면은 아직 없음)·배포 명령은 준비됨(7.7)
- 로컬과 파일럿에서 연구 흐름 전체가 동작: 로그인 → 주제 → 글쓰기(AI 버튼 5개, mock) → 제출 → PRE → 지표 공개 → POST → 완료, 기록 export → 재현 검증 → 결과 기록
- 서버 없이 화면만 작업하는 mock 모드: `cd editor && pnpm dev:mock`
- 변형 3개: `_template`(기본 틀, Astryx), `junhyun-review`(팀원 변형: 키워드로 시작하는 이어쓰기 + 채택도·Chapter 평가. 다른 연구 조건, 7.5), `rubric-copyright`(결과 v9: 미리보기 `seungwoo-rubric-copyright` v5를 정식 이름으로 가져옴. 자유 프롬프트 대화 + 문장 카드, PRE·POST 저작권 등록 예상·소유감·AI 기여도·공동 저자·이유 여러 개 선택, 결과에 안내서 기준 잠정 계산과 PRE 값 비교(7.5 예외)·AI 단독 초안 비교). 보관(7.6, `editor/archive/variants/`): `seung-wmt`, `seung-meta-template`, `seung-coauthor`, `seung-hallmark`, 결과 v1–v8의 `rubric-copyright`
- 자동 테스트: 서버 pytest 1066개, SDK Vitest 838개(둘 다 `contract/cases.json` 포함), 브라우저 E2E 변형마다 mock + live(`_template` mock 8개 + live 8개(느린 2개는 `E2E_SLOW=1`), `junhyun-review` mock 34개(1개는 live 전용으로 건너뜀) + live 18개(모델이 둘 이상인 API가 필요한 것 등 5개는 조건에 따라 건너뜀), `rubric-copyright` mock 22개(한글 입력 8개 포함) + live 13개(느린 2개는 `E2E_SLOW=1`)), `pnpm check`(`[연구]` 조건·buttons.yaml 검사 포함)
- git: GitHub `whomadethis-ysai/whomadethis`(비공개, 무료 플랜). 브랜치 보호가 강제되지 않으므로 3장 "브랜치와 PR"을 지킴
