# whomadethis (CoWrite) 작업 규칙

인간-AI 공동 글쓰기에서 작성·수정 이력과 사용자의 자기 기여도 평가를 비교하는 연구용 에디터입니다.
이 문서는 이 저장소에서 일하는 에이전트(Codex, Claude Code)가 작업 전에 읽는 규칙입니다. Claude Code는 `CLAUDE.md`의 `@AGENTS.md`로 이 문서를 읽습니다. 사람용 소개는 `README.md`입니다.

## 0. 팀원의 변형 작업이라면 (먼저 확인)

함께 일하는 사람이 팀장이 아니고 에디터 변형을 만들거나 고치려는 경우(예: "내 변형 만들어 줘", "버튼 바꿔 줘", "올려 줘"):

- **지금 바로 `editor/variants/AGENTS.md`를 읽고 그 문서를 따릅니다.** Codex처럼 작업 폴더까지의 AGENTS.md만 자동으로 읽는 도구도 이 파일은 직접 열어서 읽습니다.
- 그 사람은 개발자가 아닐 수 있습니다. 쉬운 한국어로 말하고, 고치는 곳은 그 사람의 변형 폴더(`editor/variants/<변형>/`)뿐입니다.
- 이 문서의 1장(계획 승인 방식), 3장 중 SPEC·로드맵 변경, 7장(결정 기록)은 팀장 작업용입니다. 팀원 작업에서는 읽기만 하고 고치지 않습니다. 2장(연구 데이터 원칙)과 5장은 똑같이 지킵니다.
- SPEC(`server/docs/SPEC.md`, `editor/docs/SPEC.md`)은 설계 참고 자료입니다. 팀원 작업에는 필요할 때만 찾아봅니다.

## 1. 진행 방식

**요청받은 기능을 한 번에 끝까지 만듭니다.** 중간 단계마다 멈추고 승인을 받지 않습니다.

- 전체 큰 흐름은 `docs/ROADMAP.md`에 있습니다.
- `server/docs/SPEC.md`, `editor/docs/SPEC.md`는 **참고 자료**입니다. 필요한 부분을 가져와 쓰고, 다르게 정한 것은 아래 "결정 기록"에 남깁니다.
- 이 문서와 SPEC이 다르면 이 문서가 우선합니다.

**작업 흐름**

1. 시작할 때 전체 계획을 한 번 보여 주고 승인을 받습니다: 만들 것, 확인 방법(실행할 명령과 기대 결과), 정해야 할 것.
2. 승인 후에는 멈추지 않고 요청 범위 전체를 구현하고 테스트합니다.
3. 정해지지 않은 것은 합리적인 기본값으로 정하고 진행한 뒤, "결정 기록"에 남깁니다. 다음 경우에만 멈추고 질문합니다.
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
- **이름:** 계정·토큰·기록의 사용자 ID에는 실제 사람 이름을 쓰지 않습니다(`member1`~`member4`, `lead`). 예외: 변형 이름은 `<만든 사람>-<아이디어>`(소문자·숫자·하이픈, 예: `seung-wmt`)로 만든 사람이 정한 이름을 쓸 수 있고, 이 이름은 세션 기록에 남습니다.

## 3. 승인이 필요한 것

- GitHub에 push, GitHub Actions 실행. 팀원 변형 작업에서는 "승인"이 함께 일하는 팀원 본인의 확인이고, 자기 브랜치(`variant/<변형>`)에만 push합니다(`editor/variants/AGENTS.md` 9장). `main`은 PR과 팀장 리뷰로만 바뀝니다
- AWS 리소스 생성·삭제, 실제 Bedrock 호출 등 비용이 생기는 작업(예상 비용과 함께)
- 2장 항목 변경
- 새 주요 의존성 추가
- 로드맵 단계 변경, 참고 문서(SPEC) 수정

## 4. 저장소 구조

```text
whomadethis/
├── README.md              # 사람용 소개: 무엇인지, 팀원은 어디서 시작하는지, 문서 안내
├── AGENTS.md              # 이 문서 (작업 규칙 원본)
├── CLAUDE.md              # 한 줄: @AGENTS.md
├── .github/               # CI(workflows/check.yml: pnpm check, 모든 변형 mock E2E, 서버 pytest), CODEOWNERS(팀장 리뷰)
├── docs/ROADMAP.md        # 전체 큰 흐름
├── server/                # 백엔드 (Python, FastAPI, 팀장만 수정)
│   ├── AGENTS.md          # server 규칙 (CLAUDE.md는 @AGENTS.md)
│   ├── docs/SPEC.md       # 참고: 백엔드 설계
│   ├── docker-compose.yml # DynamoDB Local :8001
│   └── backend/
│       ├── app/           # main, config, auth, store, blobs, buttons, mock_ai, continuation, metrics, routes/(sessions·events·ai·surveys)
│       ├── scripts/       # create_table, show_session, export, reconcile
│       └── tests/         # pytest
└── editor/                # 에디터 (Next.js, TipTap, pnpm 워크스페이스)
    ├── AGENTS.md          # editor 규칙 (CLAUDE.md는 @AGENTS.md)
    ├── docs/              # SPEC.md(참고: 에디터 설계), UX-PROPOSAL.md(화면 원칙)
    ├── scripts/           # check-setup, new-variant, dev-all, check, e2e, check-rules, sdk-hash, verify-sessions
    ├── packages/editor-sdk/   # 공통 SDK: 기록·출처·서버 통신·연구 흐름·공통 UI (팀장만 수정)
    └── variants/          # 팀원별 에디터 변형
        ├── AGENTS.md      # 팀원용 안내
        ├── _template/     # 기본 틀 (Astryx). pnpm new-variant가 복사
        └── <만든 사람>-<아이디어>/   # 각 변형: app/, buttons.yaml, e2e/, OWNER, AGENTS.md(변형 노트)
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
(cd editor && pnpm --filter seung-wmt dev)                             # http://localhost:3000/v/seung-wmt/ (변형은 3000번에서 한 번에 하나씩)

# 위 단계를 한 번에 (DB + API + 변형, Ctrl+C로 함께 끔)
(cd editor && pnpm dev:all <변형>)

# 준비물 확인, 변형 하나 검사·테스트
(cd editor && node scripts/check-setup.mjs)
(cd editor && pnpm check <변형> && pnpm e2e <변형> --mock)

# 변형 두 개를 동시에: API가 3002번도 허용하게 켜고, 두 번째 변형을 3002번에
CORS_ALLOW_ORIGINS='["http://localhost:3000","http://localhost:3002"]' uv run uvicorn app.main:app --port 8010   # server/backend에서
(cd editor && pnpm --filter seung-coauthor dev -p 3002)                # http://localhost:3002/v/seung-coauthor/
```

## 7. 결정 기록

| 날짜 | 결정 | 이유 |
|---|---|---|
| 2026-11-08 | SPEC은 참고 자료. 이 문서가 우선 | 실행해 보기 전에 정한 결정이 많음 |
| 2026-11-08 | 로컬 저장소는 처음부터 DynamoDB Local | 배포 시 저장소 이전 작업을 없앰 |
| 2026-11-08 | 버전별 REVIEW 문서 삭제(git 기록에 남음) | 저장소를 단순하게 유지 |
| 2026-11-08 | 규칙 원본은 `AGENTS.md`, `CLAUDE.md`는 `@AGENTS.md` 한 줄 | Codex와 Claude Code가 같은 규칙을 읽게 함 |
| 2026-11-08 | 로드맵은 큰 흐름만 남김 | 세부는 단계를 시작할 때 정함 |
| 2026-11-08 | `server/`·`editor/`에 폴더별 `AGENTS.md`. 팀원 규칙은 4단계에서 `editor/variants/AGENTS.md`로 | 팀원은 `variants/` 안에서만 작업하므로 범위를 정확히 맞춤 |
| 2026-11-08 | editor는 처음부터 `packages/editor-sdk` + `variants/_template` (pnpm 워크스페이스) | 연구 데이터 코드는 SDK에만 두고 팀원 폴더는 화면만. 나중에 코드를 옮길 일이 없음 |
| 2026-11-08 | 로컬 API 포트 8010 | 8000은 이 컴퓨터의 다른 프로젝트가 사용 중 |
| 2026-11-08 | DynamoDB Local은 파일 저장(`server/.dynamodb-data/`, git 제외) | 컨테이너를 재시작해도 로컬 기록이 남게 함 |
| 2026-11-08 | 기본 버튼 5개(SPEC 7.3)와 개요 패널. 세션 시작 시 주제 필수(1~100자) | 개요 제안이 주제를 입력으로 씀 |
| 2026-11-08 | 글꼴은 npm으로 사이트에 포함(외부 폰트 금지). 디자인은 여러 번 바뀜: 원고지·교정지 → 모던 미니멀(차가운 회색, 역할색 3개, 버튼별 아이콘 색) → 지금은 기본 틀이 Astryx(아래 줄). 이전 디자인은 `seung-wmt`에 남아 있고, 과정은 git 기록 | 배포 후 CSP가 외부 폰트를 막음. 디자인은 사용자 의견에 따라 바꿈 |
| 2026-11-08 | AI 버튼은 여러 문단 선택도 허용. 문단 사이는 `\n`으로 보내고, 제안의 `\n`은 문단 나눔으로 되돌림 | 여러 줄을 한 번에 고치는 사용 흐름 |
| 2026-11-08 | 쓰는 동안 사람/AI 글자는 똑같이 보임(`[data-origin]`에 스타일 금지) | 출처가 보이면 자기평가가 영향을 받음. 출처 색은 결과 화면에서만 |
| 2026-11-08 | `next dev`의 AGENTS.md 자동 생성 끔(`agentRules: false`) | 변형 폴더 문서와 섞이지 않게. Next 문서 안내는 `editor/AGENTS.md`에 |
| 2026-11-08 | 작은 단계마다 멈추는 방식에서 한 번에 끝까지 만드는 방식으로 변경. 시작할 때 계획만 한 번 승인 | 사용자 요청 |
| 2026-11-08 | 로컬 전체 연구 흐름 구현: 토큰 로그인, 탭 lease, 이벤트·문서 해시(RFC 8785), 새로고침 복구, 스냅샷, AI 상태 기계·한도, 제출, PRE/POST, 지표, export·재현 검증 | SPEC의 로컬 범위 전부 |
| 2026-11-08 | 문서를 바꾸는 이벤트의 payload에 `chars: {inserted, deleted}`를 SDK가 넣음. 서버 지표의 입력·삭제 글자 수는 이 값을 합산 | 서버(Python)는 ProseMirror step을 재생할 수 없음. 재현 검증은 SDK(Node)가 함 |
| 2026-11-08 | lease가 없는 탭(읽기 전용)은 아무 이벤트도 기록하지 않고, lease를 다시 얻으면 서버 문서로 새로 시작 | 두 탭의 seq가 겹치지 않게 |
| 2026-11-08 | AI 수락은 바뀐 글자만 `ai`(앞뒤 공통 부분 유지), 수락·개요 넣기는 각각 하나의 되돌리기 단위 | SPEC 7.5 사례 2·7 |
| 2026-11-08 | 변형 이름은 폴더 이름 하나로 정함(`next.config.ts`의 `basename(process.cwd())` → basePath, `NEXT_PUBLIC_VARIANT`, Playwright 주소). `check-rules`가 이 설정을 검사 | `Start.tsx`에 `_template`이 고정돼 있어 새 변형의 세션이 `_template`으로 기록되고 그 변형의 buttons.yaml이 무시되던 문제 |
| 2026-11-08 | 2장 이름 규칙 변경(승인): 변형 이름은 `<만든 사람>-<아이디어>`로 만든 사람이 정한 이름을 쓸 수 있음. 서버·`new-variant`는 형식(소문자·숫자, 하이픈 1개 이상)만 검사 | 사용자 요청(`seung-wmt`). 사용자 ID는 계속 `member1`~`member4`, `lead` |
| 2026-11-08 | 지금까지 만든 디자인을 `variants/seung-wmt`로 복사. `_template`은 팀원이 복사해 시작하는 기본 틀로 유지 | 사용자 요청 |
| 2026-11-08 | "지금 쓰는 글" 저장값을 변형별로(`cowrite:current_sid:<변형>`). SDK는 다른 변형에서 시작한 세션을 열지 않고(기록 안 함), 화면은 그 세션 대신 자기 변형의 글이나 주제 화면으로 감 | 모든 변형이 같은 주소(origin)를 써서, 다른 변형의 글이 열려 다른 화면으로 기록될 수 있었음 |
| 2026-11-08 | `seung-meta-template` 변형: Meta Astryx 0.7.10(neutral 테마, 버전 고정)로 화면을 처음부터 작성. 새 의존성 `@astryxdesign/core`, `@astryxdesign/theme-neutral`, `@stylexjs/stylex`는 이 변형에만 설치 | 사용자 요청·의존성 추가 승인. 연구 흐름·기록은 SDK 그대로, E2E 10개로 확인 |
| 2026-11-08 | pnpm의 "나온 지 하루 안 된 버전 설치 금지"(minimumReleaseAge) 예외를 두지 않음: Astryx는 0.7.10 사용. 실행하지 않는 설치 스크립트(`@astryxdesign/core` 안내 문구, `esbuild`)는 `pnpm-workspace.yaml`의 `allowBuilds`에 false로 명시 | 공급망 보호 설정을 느슨하게 하지 않기 위해. 명시하지 않으면 `pnpm install`이 실패(exit 1) |
| 2026-11-08 | 화면 순서를 SDK `useResearchFlow()`로 옮김. 화면 전환은 순서를 지키는 함수(submitted, preDone, reassess, postDone)만 제공 | 변형마다 흐름 코드를 복사하면 팀원이 순서를 바꿀 수 있음(자기평가 전 결과 공개 등) |
| 2026-11-08 | `pnpm check`에 `[연구]` 검사 추가: useResearchFlow·useCowriteEditor·EditorContent·SyncStatus·PercentField(2곳)·결과 화면 SDK 컴포넌트·SPEC 6 문구·markOnce 기록 필수, data-origin 스타일·SDK 내부 import 금지 | 화면을 처음부터 새로 짜도 연구 조건이 지켜지는지 자동으로 확인 |
| 2026-11-08 | E2E가 찾는 화면 문구를 `e2e/labels.ts`로 모음: `SCREEN`(변형이 바꿔도 됨) / `FIXED`(연구 조건·SDK) | 문구만 바꿔도 실패하던 테스트를, 문구 변경과 연구 조건 위반으로 구분 |
| 2026-11-08 | `pnpm dev:all <변형> [--mock]`: DynamoDB Local + API + 변형을 한 번에 켜고 Ctrl+C로 함께 끔 | 비개발자 팀원이 여러 창에서 서버를 켜지 않게 |
| 2026-11-08 | 팀원용 안내서 `editor/variants/AGENTS.md` 작성(로드맵 4단계 일부 앞당김) | 팀원이 화면을 크게 바꿔도 혼자 진행할 수 있게 |
| 2026-11-08 | 기본 틀(`_template`)을 Astryx 화면(`seung-meta-template`과 같은 코드)으로 교체, Astryx 0.7.10을 `_template` 의존성으로. SDK `--cw-*` 기본값을 Astryx neutral(주요 동작=거의 검정, AI=파랑 #0067CE, 주의=빨강 #C0262C)로 | 사용자 요청(Astryx 화면이 더 좋음). 새 변형은 Astryx로 시작 |
| 2026-11-08 | `seung-wmt`는 그대로 유지: 이전 SDK 색 값(차가운 회색·남색·하늘색·주홍)을 이 변형의 `globals.css` `:root`에 고정 | 사용자가 따로 만든 디자인이라 SDK 기본값 변경에 영향받지 않게 |
| 2026-11-08 | 새 AI 방식 `output: continue`(CoAuthor, CHI 2022): Tab → 커서 앞 글을 이어 쓸 후보 1~5개(`candidates`), 첫 문장만·중복 제거. 고른 후보는 커서 위치에 AI 글로 들어감 | `seung-coauthor` 변형(논문 구현). 다른 변형도 `buttons.yaml`로 쓸 수 있음 |
| 2026-11-08 | continue 제안의 상태: 닫으면 `dismissed`(다시 열기 `ai_reopen` 가능), 후보가 없으면 `empty`. 수락은 고른 후보(`candidate_index`·`candidate_sha256`)로 검증하고, 커서 위치에 넣으므로 요청 뒤 글이 바뀌어도 유효. 한 묶음 안의 여러 상태 변화는 한 번의 업데이트로 기록 | 논문의 "계속 쓰기·다시 열기" 흐름. DynamoDB는 한 트랜잭션에서 같은 항목을 한 번만 바꿀 수 있음 |
| 2026-11-08 | 지표 `ai_suggestions`에 `dismissed`, `empty` 추가. 수락률 = accepted ÷ (accepted + rejected + dismissed). 기존 세션 값은 그대로 | 닫은 이어쓰기 제안도 "수락 안 함"으로 셈 |
| 2026-11-08 | continue 요청 중·선택 중에는 편집을 잠그지 않음. 기다리는 동안 타이핑하면 그 요청은 `dismissed`(reason `typed_while_waiting`)로 기록 | 사용자 결정(타이핑하면 취소) |
| 2026-11-08 | mock 모드가 변형 자신의 버튼을 씀: `next.config.ts`가 SDK `@whomade/editor-sdk/build`의 `publicButtonsJson()`으로 `NEXT_PUBLIC_BUTTONS`를 넣음. SDK에 `yaml`(2.9.1, 저장소에서 이미 쓰던 패키지) 의존성 추가 | 전에는 mock이 항상 기본 버튼 5개를 보여 줘서 buttons.yaml을 바꾼 변형을 서버 없이 볼 수 없었음 |
| 2026-11-08 | 기록 재현 검증(verify-sessions): continue 수락은 적용한 글자를 고른 후보의 해시와 비교 | 후보 묶음 전체 해시와 비교하면 항상 실패 |
| 2026-11-08 | 역할색은 "역할과 구분"을 지키고 색 값은 변형이 정할 수 있음(예: Astryx 변형은 주요 동작=거의 검정, AI=파랑, 주의=빨강) | 디자인 시스템마다 기본 색이 달라서. 결과 화면의 사람/AI 구분은 밑줄 모양으로도 유지 |
| 2026-11-08 | 제안 검토는 SPEC 5.6대로 인라인 diff(본문 안 취소선·밑줄) + 문단 아래 결정 막대, ⌘/Ctrl+Enter 바꾸기·Esc 그대로 두기 | UX 설계안 승인 |
| 2026-11-08 | 공통 UI(저장 상태, 제안 검토, 출처 표시·범례·검증 배지, 기여도 입력)와 디자인 토큰은 SDK가 제공(`@whomade/editor-sdk/ui.css`) | 팀원 변형에서도 모양·동작이 같게 |
| 2026-11-08 | 기여도 슬라이더는 값 없이 시작(손잡이·채움 없음), 첫 방향키는 값을 정하지 않고 안내 | 기준점 효과 방지(SPEC 6) |
| 2026-11-08 | SDK `computeMetrics`(7.6)는 서버 `metrics.py`와 같은 규칙. 서버가 만든 기대값 fixture로 테스트 | 화면 비교·mock 모드용. 공식 값은 서버 |
| 2026-11-08 | mock 모드는 SDK 안의 메모리 서버(`src/mock.ts`). 별도 빌드 폴더 `.next-mock`, 포트 3001 | 일반 dev 서버와 동시에 실행 |
| 2026-11-08 | 변형 훅(SPEC 5.2)은 `variants/<변형>/app/hooks.ts`의 `variantHooks`(postprocess, computeMetrics). 변형 정의 이벤트는 `logEvent(name, payload)` → `x_<name>` | 팀원이 화면 밖 동작을 SDK를 건드리지 않고 바꿀 수 있게 |
| 2026-11-08 | `GET /sessions/{sid}/doc?from_start=true`: 초기 문서와 모든 이벤트 | 제출 후 변형 자체 지표 계산용(최종 스냅샷 뒤에는 이벤트가 없음) |
| 2026-11-08 | 64 KB 넘는 이벤트 payload는 로컬 blob으로 분리, 100작업 넘는 배치는 트랜잭션을 나눠 커밋, 만료된 AI 요청은 같은 request_id 재시도가 attempt 2로 인계 | SPEC 5.5·5.7 그대로 |
| 2026-11-08 | E2E는 Playwright + 이 컴퓨터의 Chrome(`channel: chrome`) | 브라우저를 따로 내려받지 않음 |
| 2026-11-08 | `prov` mark를 `inclusive: true`로: 사람 글 뒤에 이어 친 글자는 표시를 물려받아 추가 step이 없음(한 글자당 step 1개) | 기록 크기를 절반으로. AI 글 옆 입력은 플러그인이 human+after_ai로 고침 |
| 2026-11-08 | 64 KB 넘는 AI 프롬프트·응답 원문은 로컬 blob(`blobs/ai/...`)에 두고 참조만 저장, `pnpm check`가 buttons.yaml(7.3)도 검사 | SPEC 5.7 7단계, 8.6 |
| 2026-11-08 | 2장 출처 표시 변경(승인): 작가가 직접 정하는 "AI 영향" 표시를 `influence` mark(선택: 연결한 제안 ID)로 추가. `prov`(기록된 출처)는 그대로이고 AI 글에는 붙이지 않음. 붙이고 지우는 편집은 `label_mark` 이벤트(문서를 바꾸는 이벤트, mark step)로 기록, ⌘Z로 되돌릴 수 있음. 없는 제안 ID를 연결하면 `label_conflict` 표시 | 사용자 결정(HaLLMark 논문대로 쓰는 동안 표시). 자기 보고를 기록된 출처와 섞지 않아야 비교 연구가 됨 |
| 2026-11-08 | 연구 조건 3번(쓰는 동안 출처 숨김) 예외(승인): `seung-hallmark`만 쓰는 동안 AI 글(주황)·AI 영향(초록)·비율·타임라인을 보여 줌. 예외 목록은 `editor/scripts/check-rules.mjs`의 `PROVENANCE_VISIBLE`(팀장만 추가) | 사용자 결정. 이 변형의 자기평가는 "출처를 보고 쓴" 다른 조건이므로 분석 때 다른 변형과 따로 봄 |
| 2026-11-08 | `output: panel`을 모든 단계에서 허용(전에는 idea만). 패널 답은 카드로 쌓이고 "커서 위치에 넣기"(선택한 글이 있으면 그 자리)로 AI 글이 됨(`outline_copy`, 단계는 그 버튼의 단계). 패널 응답의 `original`에 보낸 선택 글(맥락)을 넣음 | HaLLMark의 프롬프트 카드. 개요 패널도 같은 방식 |
| 2026-11-08 | `GET /sessions/{sid}/ai`: 세션의 AI 요청 기록(버튼, 단계, 상태, 맥락, 답; 프롬프트 원문 제외). SDK `api.listAI`, 새로고침 뒤 패널 카드 복원 | 프롬프트 기록·타임라인. 전에는 새로고침하면 받은 개요가 사라졌음 |
| 2026-11-08 | 지표에 `self_label.ai_influenced_chars`(내 글 중 AI 영향으로 표시한 글자, 공백 제외) 추가. 텍스트 출처 비율 계산은 그대로 | 자기 보고는 공식 출처 비율에 섞지 않음 |
| 2026-11-08 | SDK 추가: `markInfluence`·`clearInfluence`·`selectText`·`docVersion`·`onEvent`(useCowriteEditor), `provenanceCounts()` | 쓰는 동안 출처 비율·타임라인을 그리는 변형용 |
| 2026-11-08 | 로컬 개발 토큰 `dev-member1`~`dev-member4`, `dev-lead` (APP_ENV=local일 때만) | 로컬 테스트용 값. 배포 환경은 SSM 토큰 |
| 2026-11-09 | 두 SPEC을 지금 코드에 맞게 고침(승인). 코드에 없는 설계는 "아직 없음/배포 단계"로 표시 | 처음 커밋 뒤로 기능이 늘었는데 SPEC은 그대로였음 |
| 2026-11-09 | push 전 커밋 기록을 초기 커밋 하나로 합침(이전 기록은 로컬 `backup/pre-init-v2` 브랜치) | 팀원에게 처음 공개하는 상태를 한 커밋으로 |
| 2026-11-09 | 공개 전 정리: 계약 버전 2.1.0(추가만이라 minor). 제출 글자 수 120~200자를 SDK `submit()`과 서버도 검사(`400 invalid_request` + `details: {chars, min, max}`, 글자 = 텍스트 노드 코드 포인트). `outline_copy`가 이 세션의 panel 답이 아니면 `ai_conflict`. `reconcile`은 기본이 보고만, `--apply`로 정리, 큰 AI 원문 blob도 참조로 셈. 브라우저 저장 공간이 차면 한 번만 기록하고 편집은 멈추되 메모리 기록은 서버로 보냄 | SPEC 정리 중 찾은 코드 문제. 변형이 범위 밖 글을 제출하거나, 저장 공간 초과 때 SDK가 끝없이 재귀하던 문제 |
| 2026-11-09 | 비개발자 팀원(바이브 코딩) 지원: `editor/variants/AGENTS.md`에 "함께 일하는 AI에게" 장(쉬운 말, 작업 범위, 우회 금지 목록, 연구 조건과 부딪힐 때 설명하는 법, 끝낼 때 할 일), 준비물, `buttons.yaml` 값 표, mock AI의 한계, 색 변수 두 묶음, 올리기 순서를 넣음. 도구: `pnpm check-setup`, `pnpm check <변형>`, `pnpm e2e <변형> --mock`, `new-variant --branch`가 브랜치로 바꿈·`OWNER` 비면 경고 | 문서만 보고 변형을 만들어 본 시험에서 준비물·테스트 포트·올리기 순서에서 막힘 |
| 2026-11-09 | 연구 조건 3번을 브라우저에서도 검사: SDK `@whomade/editor-sdk/testing`의 `expectProvenanceHidden(page)`가 출처별 span을 같은 CSS 아래 그려 보이는 스타일 전체를 비교. 모든 변형(예외 제외)의 mock 테스트에 필수(`check-rules`가 확인). `check-rules`는 출처 속성 전체·`dataset` 접근·`packages/` 상대 경로·범위 버전 새 패키지도 막음 | 시험에서 `[data-suggestion-id]{opacity}` 같은 우회가 코드 검사와 테스트를 모두 통과했음. 막힌 AI가 시도할 수 있는 우회는 문서만으로 막을 수 없음 |
| 2026-11-09 | CI 파일(`.github/workflows/check.yml`)과 `CODEOWNERS`(`* @leo-im`)를 만들어 둠. 실제 실행은 push 후(승인 필요), main 브랜치 보호(검사 통과·코드 소유자 리뷰 필수)는 GitHub 설정에서 켬 | PR마다 같은 검사를 강제하고 팀장 리뷰 없이 합쳐지지 않게 |
| 2026-11-09 | (Codex 리뷰) 스냅샷은 기록기가 모으는 중인 입력이 없을 때만 찍음. 편집과 AI 요청·수락·후보 넣기는 lease를 가진(기록 중인) 동안에만 허용하고, 처음 lease 요청이 일시적으로 실패하면 편집을 막고 5초 뒤 다시 시도 | 모으는 중인 타이핑이 든 문서가 앞선 seq의 스냅샷으로 저장되거나, lease 없이 쓴 글이 기록에서 빠져 재현이 깨질 수 있었음 |
| 2026-11-09 | (Codex 리뷰) lease 공백(처음 lease 지연, 55초 넘게 갱신 못 함) 뒤 다시 얻으면 전송을 멈춘 채 서버 `last_seq`를 확인하고, 다르면 새로고침해 서버 문서로 시작. 남는 경우(다른 기기에서 동시에, 한쪽은 60초 넘게 오프라인)는 SPEC 5.5 "알려진 한계"로 기록. 느린 회귀 테스트는 `E2E_SLOW=1`일 때만(약 3분) | 다른 탭이 쓴 뒤 오래된 문서로 기록을 시작하면 `seq_conflict`로 세션이 멈췄음. lease·동기화의 더 드문 경우는 실제 팀원 사용에서 확인 |
| 2026-11-09 | (Codex 리뷰) 서버는 이벤트 배치에서 lease를 겹치는 seq 비교보다 먼저 확인(lease 없는 탭은 `lease_held`, 플래그 없음). SDK는 lease·세션 확인이 실패하면 전송을 멈춘 채 유지. 새로고침 때 저장된 미전송 큐가 서버의 같은 seq와 해시가 다르면 큐를 버리고 `client_recovery(queue_lost)`(seq만 보고 이어 붙이지 않음). 느린 회귀 테스트 2개(`E2E_SLOW=1`) | 오래된 탭의 이벤트가 `seq_conflict`를 남기거나, 다른 기기의 기록 위에 오프라인 step이 조용히 이어 붙을 수 있었음 |
| 2026-11-09 | (Codex 리뷰) lease 처리를 SDK `lease.ts`(`LeaseKeeper`)로 분리: 한 번에 한 시도, 대체된 시도의 늦은 응답 무시, "서버 확인 필요"는 확인 성공으로만 해제. 복구 사유(`client_recovery`)는 브라우저 저장소에 먼저 적고 lease를 얻을 때 보냄 | 겹친 갱신이 전송을 영구히 멈추게 하거나, lease 실패 뒤 복구 사유가 사라져 기록 유실이 숨겨질 수 있었음 |
| 2026-11-09 | (Codex 리뷰) lease 없이 65초 넘게 지난 뒤 다시 얻으면 탭 ID를 새로 만들어, 그 전에 보내 아직 도착하지 않은 요청을 서버가 거절하게 함(API 형식은 그대로). 공백 기준을 55초에서 65초(서버 lease + 여유)로. 저장 공간 부족으로 복구 사유를 못 적으면 버릴 큐를 먼저 지우고 다시 적거나 메모리에 보관 | 늦게 도착한 옛 요청이 `seq_conflict`를 남기거나, 저장 공간 부족 때 기록 유실이 표시 없이 숨겨질 수 있었음 |
| 2026-11-09 | (Codex 리뷰) lease 공백은 서버가 이 탭의 lease를 마지막으로 확인한 때(lease 성공 또는 이벤트 저장 성공)부터 잼. 탭 ID 교체는 공백당 한 번 | 서버 확인만 실패한 뒤 재시도에서 ID를 또 바꿔 자기 lease와 충돌하던 문제 |
| 2026-11-09 | (Codex 리뷰) 서버는 이미 저장된 배치의 재전송에도 lease를 연장(쓰기와 같게) | SDK가 저장 성공을 lease 연장으로 세는데, 재전송은 연장하지 않아 lease 공백을 짧게 잘못 판단할 수 있었음 |
| 2026-11-09 | (Codex 리뷰) lease 공백은 확인 요청을 보낸 시각부터 잼(응답 받은 시각이 아님) | 늦게 도착한 옛 저장 응답이 공백을 숨겨 서버 확인 없이 오래된 기록을 보낼 수 있었음 |
| 2026-11-09 | (Codex 리뷰) 탭 ID 교체는 공백당 한 번(lease 응답이 유실된 재시도는 같은 새 ID) | 재시도마다 ID를 바꿔 방금 얻은 자기 lease와 충돌하던 문제 |
| 2026-11-09 | (Codex 리뷰) 복구 사유는 `localStorage`가 차면 `sessionStorage`에 적고, 메모리에만 남은 사유는 자동 새로고침 직전에 다시 저장 시도 | 저장 실패 뒤 lease 재획득·새로고침이 겹치면 복구 사유가 사라질 수 있었음 |
| 2026-11-09 | (Codex 리뷰) lease 공백은 문서를 불러온 때부터도 세고, lease 응답 뒤 다시 판단(늦게 성공한 첫 lease도 서버 확인) | 첫 lease 요청이 오래 지연된 사이 다른 기기가 쓰면 오래된 문서로 기록을 시작할 수 있었음 |
| 2026-11-09 | (Codex 리뷰) 복구 사유는 읽을 때 지우지 않고, 그 `client_recovery` 이벤트를 서버가 저장한 것을 확인한 뒤 지움 | 저장 공간 부족으로 큐가 저장되지 않은 채 새로고침하면 사유와 이벤트가 함께 사라질 수 있었음 |
| 2026-11-09 | (Codex 리뷰) lease 공백 뒤 서버를 확인하는 동안 기록·편집도 멈춤(묶던 입력은 이벤트로 닫아 큐에 저장) | 확인 중 입력한 내용이 새로고침으로 표시 없이 사라질 수 있었음 |
| 2026-11-09 | (Codex 리뷰) 첫 lease 뒤에는 항상 서버 `last_seq`를 확인(페이지당 요청 1개). 어디에도 저장하지 못한 복구 사유가 있으면 자동 새로고침하지 않고 편집을 멈춤 | 문서 응답이 늦은 사이 다른 기기가 쓰면 오래된 문서로 기록을 시작하거나, 새로고침이 유실 표시를 지울 수 있었음. 경우별로 막는 대신 "첫 lease는 항상 확인"으로 단순화 |
| 2026-11-09 | (Codex 리뷰) lease·서버 확인 요청에 10초 시간 제한(넘으면 실패로 보고 재시도). 제출은 기록 중(lease·확인 완료)일 때만 | 응답 없는 확인 요청이 첫 로딩을 멈추게 하거나, 확인 전에 제출해 복구 사유 없이 세션이 닫힐 수 있었음 |
| 2026-11-09 | (Codex 리뷰) 자동 새로고침 전에 큐에 메모리로만 남은 미전송 이벤트(저장 공간 부족)가 있으면 그 유실을 복구 사유로 먼저 적고, 못 적으면 새로고침하지 않음 | 저장 공간 부족 때 새로고침이 미저장 편집과 유실 표시를 함께 지울 수 있었음 |
| 2026-11-09 | 디자인 기준은 Astryx 하나: `editor/docs/UX-PROPOSAL.md`를 Astryx 기준 UX 원칙으로 다시 씀(HIG·WCAG·UI UX Pro Max를 근거로 든 부분, 자체 점검표, Astryx 이전 디자인 기록 정리). 다른 디자인 시스템용 Claude Code 스킬(`.claude/skills/`, UI UX Pro Max 묶음) 삭제 | Astryx로 통일한 뒤에도 다른 기준이 섞여 있어 AI와 팀원이 어느 것을 따를지 헷갈릴 수 있었음. 컴포넌트의 모양과 접근성은 Astryx가 맡음 |
| 2026-11-09 | 변형 두 개를 동시에 볼 때는 설정 파일을 바꾸지 않고 `CORS_ALLOW_ORIGINS` 환경 변수로 3002번을 허용 | 기본 CORS는 3000번만. 배포 설정에 영향 없게 |

## 8. 현재 상태

- 로컬에서 연구 흐름 전체가 동작: 로그인 → 주제 → 글쓰기(AI 버튼 5개, mock) → 제출 → PRE → 지표 공개 → POST → 완료, 기록 export → 재현 검증 → 결과 기록
- 서버 없이 화면만 작업하는 mock 모드: `cd editor && pnpm dev:mock` (SPEC 5.12)
- 변형 5개: `_template`(기본 틀, Astryx), `seung-wmt`(모던 미니멀, 직접 CSS), `seung-meta-template`(Astryx, 기본 틀의 원본), `seung-coauthor`(CoAuthor 논문 구현: Tab 이어쓰기 후보), `seung-hallmark`(HaLLMark 논문 구현: 프롬프트 카드, 쓰는 동안 출처 표시·AI 영향 표시·타임라인. 연구 조건 3번 예외). 팀원용 안내: `editor/variants/AGENTS.md`, 한 번에 실행: `cd editor && pnpm dev:all <변형>`
- 자동 테스트: 서버 pytest 82개, SDK Vitest 45개, 브라우저 E2E 변형마다 10개(`cd editor/variants/<변형> && npx playwright test`), `pnpm check`(`[연구]` 조건·buttons.yaml 검사 포함)
- 로컬 범위 밖(배포 단계): AWS(S3·SSM·Bedrock·CloudFront), GitHub Actions 배포, 비밀 헤더
- git: 초기 커밋 하나, 아직 push 안 함(원격 비어 있음). CI 파일과 CODEOWNERS는 있으나 아직 실행된 적 없음, 브랜치 보호는 GitHub에서 켜야 함
