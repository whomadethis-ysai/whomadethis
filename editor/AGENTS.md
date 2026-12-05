# editor 작업 규칙

저장소 루트 `AGENTS.md`의 규칙에 더해, `editor/` 안에서는 아래를 지킵니다. 둘이 다르면 이 문서가 우선합니다.

## 범위

- 글쓰기 에디터 화면과, 화면이 서버와 주고받는 공통 코드입니다.
- 참고 설계: `editor/docs/SPEC.md` (팀장과 AI용. 팀원은 `editor/variants/AGENTS.md`만 읽으면 됩니다)
- 팀원별 에디터 변형은 `editor/variants/<변형>/`에 만듭니다. 팀원용 안내(바꿔도 되는 것, 연구 조건, 막혔을 때)는 `editor/variants/AGENTS.md`.

## 구조

```text
editor/
├── packages/editor-sdk/   # 공통 SDK (팀원도 PR로 고칠 수 있음. 팀장이 리뷰·일반화, 루트 AGENTS.md 3장)
│   ├── src/               # api, session(로그인), flow(화면 순서 useResearchFlow), editor(훅), recorder, queue, prov(출처 mark와 플러그인: 실제로 바뀐 AI 글자만 `edited`, 경계 입력은 human+after_ai, 한글 조합 다시 읽기는 바뀐 가운데만. 루트 `AGENTS.md` 7.3, 테스트 `test/prov-edits.test.ts`), replay, hash, schema, protocols(키워드 프로토콜 표), reveal(결과 공개 관문 useRevealGate), rubric(평가 척도 답의 공통 모양), ai-record(export 행 → AiRecord), submit-checks(제출 조건과 이유 문구, `useCowriteEditor`의 `submitRange`·`submitChecks`·`submitBlockReason`), errors(오류 코드 → 한국어 문장 `errorMessage`), answer-parts(답을 문장 카드로 나누기), copyright-analysis(저작권 변형 `COPYRIGHT_VARIANTS`(`protocols.ts`): 최종 문서의 문장별 출처 분류(분석 `copyright-analysis-v5`: 내 글을 다듬은 문장은 내 원래 글이 남아 있을 때만 "내 글을 AI가 다듬음", 다듬기가 새로 쓴 문장은 AI 글로 셈. `polish-retention-v1`, 상수 `POLISH_KEEP_LCS`·`POLISH_KEEP_SHARE3`·`POLISH_CLAIM_MIN_LCS`·`POLISH_MIN_PIECE_LETTERS`)·임시 범위·K4 힌트·AI 단독 초안 겹침(`textOverlap`)·네 칸 분류(`ownershipCell`: 코더 시트와, POST 저장 뒤 rubric-copyright 완료 화면)·코더 시트 행. 순수 함수, `node:fs` 없음), copyright-compare(`rubric-copyright` 결과 v9(처음엔 미리보기 `seungwoo-rubric-copyright`) 결과 화면용 순수 함수: `registrationByRange`(잠정 범위 → 등록 예상 코드), `selfVsRange`(PRE 기여도와 범위 비교), `uniqueWords`(내 글에만 있는 낱말, 고정 조사·어미 목록 `UNIQUE_WORD_SUFFIXES`, AI 호출 없음)), display(서버가 기록하는 화면 표시 `recordDisplay`·`useRecordDisplay`, 계약 2.27.0: 세션·종류마다 한 번, 실패해도 화면을 막지 않음), exposure(export의 `display.json` 읽기와 노출 기준 `exposureTiming`: 서버 `results_shown` 시각, 없으면 `metrics_first_served_at`. 탭의 `results_shown_at`이 60초 넘게 다르면 `exposure_uncertain`. 순수 함수), audit(export 세션의 프로토콜별 검사, 별도 진입점 `@whomade/editor-sdk/audit`. `node:fs` 없음), testing(변형 E2E용 [연구] 검사)
│   └── test/              # Vitest (contract.test.ts는 저장소 루트 contract/cases.json을 mock에 돌림. fixtures/chapter-segmentation-cases.json은 gen-chapter-segmentation-cases.ts가 만들고 서버 tests/fixtures/에 같은 바이트로 복사)
├── apps/onboarding/      # 본 연구 공통 온보딩(`@whomade/onboarding`, /onboarding/: 로그인 → 동의 → 방식 선택 → 사용법 → /v/continue/·/v/chat/). 변형이 아님: buttons.yaml·기록 없음, 미리보기 빌드 없음, check-rules는 `[디자인]`(`--apps`). `pnpm check onboarding`, `pnpm e2e onboarding`(mock만, API 응답을 테스트가 직접 줌), 배포는 `upload-variant.mjs onboarding`·`smoke-routes.mjs onboarding`(루트 AGENTS.md 7.7)
├── apps/research-dashboard/  # 연구 대시보드의 Astryx 버전(팀장, `@whomade/research-dashboard-ui`). 변형이 아님: 배포 대상이 아니고 check-rules는 `[디자인]` 검사(raw 요소·다른 UI 라이브러리·Astryx 버전)만 함(`--apps`), `/astryx/`(로컬)·`/dash/astryx/`(손으로 올림)에서 열림. 사용법은 research-dashboard/README.md
├── scripts/               # check-setup, new-variant, dev-all, check, e2e, check-rules, sdk-hash, build-info(변형 빌드의 git 커밋과 변형 폴더 해시), verify-sessions(+export-dir: export 폴더 읽기), copyright-sheet(코더 시트), upload-variant·smoke-routes(배포용), preview-archive.sh(미리보기 보관 태그)
├── variants/
│   ├── AGENTS.md          # 팀원용 안내 (바꿔도 되는 것, 연구 조건, 막혔을 때)
│   ├── _template/         # 기본 틀: Astryx(neutral)로 만든 에디터 (Next.js 정적 사이트, /v/_template/), buttons.yaml
│   ├── junhyun-review/    # 글뭉치 평가(Chapter) 변형
│   ├── rubric-copyright/  # 저작권 비교 변형 (결과 v9: 미리보기 seungwoo-rubric-copyright의 화면을 정식 이름으로)
│   └── <만든 사람>-<아이디어>/   # 각자의 변형 (pnpm new-variant로 _template 복사)
└── archive/variants/      # 보관한 변형: seung-coauthor, seung-hallmark, seung-meta-template, seung-wmt, rubric-copyright(결과 v1–v8). pnpm 워크스페이스·`pnpm check`·CI·파일럿 자동 배포에서 빠짐(이미 배포된 파일럿 화면과 설정은 그대로). 평소 작업에서는 읽지 않음. 세션 기록이 섞이지 않게 같은 이름으로 새 변형을 만들 수 없음(`pnpm new-variant`가 거절)
```

화면 순서: 로그인(토큰) → 주제 → 글쓰기 → 자기평가(PRE) → 결과 공개 → 재평가(POST) → 완료. 어느 화면을 보여 줄지는 서버의 세션 상태로 정하고, `?sid=`나 브라우저에 저장한 현재 세션으로 새로고침 뒤에도 이어집니다.

pnpm 워크스페이스입니다. 변형은 SDK를 `@whomade/editor-sdk`로 가져다 씁니다(외부에 배포하지 않는 내부 패키지).

## 규칙

- 이 폴더에는 서버 코드를 두지 않습니다. 서버 기능이 필요하면 `server/`에서 만듭니다.
- 편집 기록(이벤트)과 출처 표시(`prov` mark)를 건너뛰거나 우회하는 코드를 만들지 않습니다. 연구 데이터가 깨집니다.
- 기록·출처·서버 통신 코드는 SDK에만 둡니다. 변형에는 화면만 둡니다.
- `src/mock.ts`는 서버와 같은 상태·오류 코드를 같은 순서로 줍니다. 바꾸면 저장소 루트 `contract/cases.json`에 줄을 더해 서버(`server/backend/tests/test_contract.py`)와 함께 확인합니다.
- 글 쓰는 화면에서 사람/AI 글자를 다르게 보이게 하지 않습니다. 출처 속성(`data-prov`, `data-origin`, `data-suggestion-id`, `data-stage`, `data-edited`, `data-after-ai`, `data-influence`)을 스타일·코드에서 쓰지 않고, 변형의 mock 테스트에 `await expectProvenanceHidden(page);`(SDK `@whomade/editor-sdk/testing`, 실제로 그려진 모양을 비교)를 둡니다. 출처가 보이면 자기평가 연구가 깨집니다. 예외는 승인된 변형만(`scripts/check-rules.mjs`의 `PROVENANCE_VISIBLE`, 지금은 없음. 유일한 예외였던 `seung-hallmark`는 `archive/variants/`에 보관).
- 외부 폰트·이미지·스크립트(CDN)를 쓰지 않습니다. 필요하면 npm 패키지나 변형 폴더 안의 파일로 넣습니다.
- 화면 부품은 Astryx 0.7.10으로만 만듭니다. SDK도 Astryx 위에 있어서 `@whomade/editor-sdk`와 변형의 Astryx 버전이 같아야 합니다. 변형은 `app/providers.tsx`에서 SDK `CowriteProviders`로 감쌉니다. `<button>`·`<input>`·`<select>`·`<textarea>`·`<table>`·`<dialog>`·`<progress>`·`<meter>`·`<details>` 대신 Button·IconButton·ToggleButton·ClickableCard / TextInput·NumberInput·RadioList·CheckboxInput·Switch / Selector / TextArea / Table / Dialog·AlertDialog / ProgressBar / Collapsible을 씁니다. 다른 UI 라이브러리와 직접 만든 부품 CSS는 쓰지 않습니다. `globals.css`에는 배치와 토큰 값만 둡니다. `pnpm check`의 `[디자인]` 검사가 확인합니다(아직 옮기지 않은 변형은 `ASTRYX_PENDING`에 있어 경고만 나옴).
- SDK에 새 화면 부품을 더할 때는 Astryx 컴포넌트로 만들고, 연구 조건 때문에 Astryx로 표현할 수 없는 부분만 Astryx 토큰으로 직접 그립니다. 그 부분은 루트 `AGENTS.md` 7.6 예외 목록에 적습니다.
- 디자인 토큰(색, 글꼴, 간격)은 SDK `packages/editor-sdk/src/ui/styles.css`의 `--cw-*` 변수입니다. 기본값은 기본 틀과 같은 Astryx neutral 팔레트입니다. 변형은 자기 `globals.css`의 `:root`에서 값만 바꿉니다. 역할(주요 동작 / AI / 주의)은 서로 구분되게 지키고, 색 값은 변형이 정할 수 있습니다(기본: 거의 검정=주요 동작, 파랑=AI, 빨강=주의).
- 저장 상태, 제안 검토(인라인 diff), 출처 표시·범례·검증 배지, 기여도 입력은 SDK 컴포넌트(`SyncStatus`, 제안 검토는 에디터에 내장, `ProvenanceText`, `ProvenanceLegend`, `VerificationBadge`, `PercentField`, `ModelPicker`)를 그대로 씁니다. 배치만 바꿉니다(SDK가 Astryx로 그림. 변형에서 다시 만들지 않음).
- UX 원칙과 화면 구조: `editor/docs/UX-PROPOSAL.md`.
- 변형만의 동작은 `app/hooks.ts`의 `variantHooks`(AI 응답 후처리, 자체 지표)와 `logEvent`(변형 정의 이벤트)로 넣습니다. 여러 변형이 쓸 만한 공통 기능은 SDK에 더합니다(팀원 PR은 루트 `AGENTS.md` 3장 "팀원의 SDK·서버 변경 PR").
- Next.js 16은 학습 데이터와 API가 다를 수 있습니다. Next.js 코드를 쓰기 전에 `variants/_template/node_modules/next/dist/docs/`의 해당 문서를 확인합니다.

## 실행 명령

실제로 동작을 확인한 명령만 적습니다. `editor/`에서 실행합니다.

```bash
pnpm check-setup         # 준비물 확인 (pnpm이 없으면 node scripts/check-setup.mjs)
pnpm install
pnpm dev                 # 기본 에디터: http://localhost:3000/v/_template/ (API는 localhost:8010, 토큰 dev-member1 등)
pnpm dev:all <변형>      # DynamoDB Local + API + 변형을 한 번에 (이미 켜진 것은 재사용, Ctrl+C로 함께 끔). --mock: 서버 없이 :3001
pnpm --filter <변형> dev  # 변형만: http://localhost:3000/v/<변형>/ (예: _template. 본 연구 두 변형은 공개 이름 /v/chat/(rubric-copyright)·/v/continue/(junhyun-review), SDK PUBLIC_VARIANT_PATHS). 서버 CORS가 3000번만 허용하므로 한 번에 하나씩(동시에 둘: 루트 AGENTS.md 6장)
pnpm dev:mock            # 서버 없이 화면만: http://localhost:3001/v/_template/ (영문·숫자로 된 아무 토큰, 기록은 콘솔, 새로고침하면 사라짐)
pnpm check               # 타입 검사 + SDK 테스트 + 규칙 검사 + 빌드 + 빌드 결과 검사 (모든 변형, push 전에 항상)
pnpm check <변형>        # 그 변형만 (약 10초)
pnpm test                # SDK 테스트 (Vitest)
pnpm e2e [<변형>] [--mock]   # 브라우저 E2E (Playwright, 설치된 Chrome, 기본 _template). _template은 mock 8개 + live 8개(느린 2개는 `E2E_SLOW=1`), live는 API(:8010)가 켜져 있어야 함. --mock은 3001번만 씀
pnpm typecheck           # 타입 검사만
pnpm build               # 정적 빌드 (variants/<변형>/out/)
pnpm check-rules         # 정적 export 금지 항목 검사 (--built: out/ 구조도 검사)
pnpm sdk-hash            # SDK 트리 해시 (빌드 때 NEXT_PUBLIC_SDK_TREE_SHA256으로 넣음)
# 변형의 build 스크립트는 scripts/build-info.mjs로 NEXT_PUBLIC_BUILD_GIT_SHA(GITHUB_SHA, 없으면 git HEAD)와
# NEXT_PUBLIC_VARIANT_TREE_SHA256(변형 폴더에서 git이 추적하는(추적할) 파일의 sdk-hash식 해시, 작업 트리 내용)도 넣음.
# SDK는 이 값을 세션 생성 때 build_git_sha·variant_tree_sha256으로 보내고 META에 client_build_git_sha·variant_tree_sha256으로 남음(계약 2.27.0).
# 개발 서버와 next build 직접 실행은 넣지 않아 보내지 않음(예전 클라이언트와 같음). git이 없으면 빈 값으로 빌드는 계속됨
pnpm new-variant <만든 사람>-<아이디어> [--owner <GitHub 사용자명>] [--branch]   # _template 복사로 새 변형 만들기 (예: myname-quiz. `archive/variants/`의 이름과 예전 미리보기 이름 `seungwoo-rubric-copyright`는 거절)
pnpm verify-sessions --input <export 폴더> --output <결과 폴더>         # 기록 재현 검증 + 프로토콜별 검사(결과의 protocol_audit, 실패하면 종료 코드 1) + AI 기록 검사(결과의 ai_audit: REQ/RES 짝, 응답 해시, 상태와 이벤트, 수락마다 실제 넣은 글의 해시와 수락 전후 AI 표시 글자의 해시. 실패하면 종료 코드 1, replay_status는 그대로) + 입력 표시(점검 S11, 결과의 input_audit v2: human_input 묶음(간격 3초 이하)마다 시간·입력 수·초당 순 글자 수와 첫 이벤트 속도 하한(앞 이벤트 뒤부터, seq 1은 META created_at과 event_times.jsonl 수신 시각, 같은 시계만), 초당 10자 이상이면 fast, 지운 글자 없는 50자 이상 한글 이벤트는 IME 없는 한글, 둘 중 하나면 automatic_suspect, 세션의 is_test와 그 이유. 표시만 하고 종료 코드는 그대로) + provenance(export 앵커·세션 상태·검증 도구). export가 manifest와 다르거나(해시, manifest에 없는 파일·폴더, 세션별 이벤트 수) 예상 못 한 오류로 멈추면 종료 코드 3(결과가 빠졌을 수 있으니 기록하지 않음). --output은 새 폴더나 빈 폴더, export 밖(아니면 종료 코드 2)
pnpm copyright-sheet --input <export 폴더> --output <결과 폴더>         # 저작권 변형(`rubric-copyright`, `seungwoo-rubric-copyright`) 세션의 코더 시트(`rubric-copyright`의 결과 v9와 예전 v1–v8은 세션 시트의 `results_ui_version`으로 나눔): copyright-sheet.csv(README 줄 + 문장마다 임시 분류·연결된 AI 요청 글, 빈 coder1_code·coder2_code(K1–K7), 맨 끝 `provisional_detail`: AI를 고침의 이유 typed·polished·deleted, 그리고 다듬기가 내 글 없이 새로 쓴 문장 `ai_new_in_polish`, 분석 `copyright-analysis-v5`), copyright-sessions.csv(세션별 개수·임시 범위·K4 힌트·프롬프트 수, AI 단독 초안과 겹침 점수(3-gram Jaccard·최장 공통 부분 문자열 비율), 단독 초안 프롬프트에 들어간 내 글의 형식(`solo_form`·`solo_pov`, 서버 분류 `solo_form_probe` = `<버전>/<ok|invalid|failed>`, 계약 2.19.0), PRE·POST 설문 항목과 임시 네 칸 분류, POST에서 고른 칸(`self_quadrant`)과 계산 칸 일치 여부(`quadrant_match`), 세션에 기록된 연구 버전, 그 뒤에 단독 초안 요청의 인용 빼기 감사 기록 `solo_instructions_*`(서버 `quote-strip-v1`, 그 전에 요청한 초안은 빈칸), 그 뒤 계약 2.21.0 열 `variant`, PRE·POST `ai_pct`·`coauthor`·`reason_tags`(공백으로 이음)·`reason_other`, `pct_sum_pre`·`pct_sum_post`(내 기여도 + AI 기여도. 없는 항목은 빈칸), `is_test`(본 연구 테스트 계정의 세션이면 `true`, 계약 2.26.0), 그 뒤 계약 2.27.0 열 `server_results_shown_at`·`server_post_opened_at`(export `display.json`의 서버 시각, 없으면 빈칸)과 `exposure_uncertain`(POST의 탭 시각 `results_shown_at`이 노출 기준(서버 `results_shown` 시각, 없으면 `metrics_first_served_at`)과 60초 넘게 다르거나 읽을 수 없으면 `true`, 60초 안이면 `false`, 한쪽이 없으면 빈칸. 노출 시간은 기준 시각으로 셈), 그 뒤 export 때의 세션 상태(점검 S10) `status`·`channel`(없으면 `main`)·`reopen_count`(없으면 `0`)·`contract_version`·`sdk_tree_sha256`·`replay_status`(없으면 `unverified`), 그 뒤 출처 `export_manifest_sha256`(앵커)·`export_git_sha`(manifest `git_sha`)·`sheet_git_sha`(시트를 만든 커밋), 맨 끝에 입력 표시(점검 S11, verify-sessions와 같은 `auditHumanInput`으로 직접 계산) `input_automatic_suspect`·`input_fast_bursts`·`input_ime_free_hangul`, 맨 끝 `input_test_reasons`: `meta_is_test`·`test_member`·`rehearsal_member`(study의 user1–user10)·`smoke_topic`, 이유가 있는 행은 분석에서 뺌), copyright-excluded.csv(시트에서 뺀 세션마다 `reason`: `no_meta`·`other_variant`·`not_submitted`·`replay_failed`와 `detail`), copyright-run.json(앵커, export 출처 `env`·`exported_at`·`git_sha`·`git_dirty`, 시트를 만든 체크아웃의 git sha·SDK·분석 버전, 이유별 개수, 뺀 세션 목록). 참가자 글은 출력하지 않음. 재현이 최종 문서 해시와 다른 세션은 빼고 종료 코드 1(다른 이유로 뺀 세션은 종료 코드를 바꾸지 않음)
```

**배포:** 파일럿은 2026-12-05에 운영을 마쳐 지금은 변형을 배포하지 않습니다(본 연구 study는 릴리즈 태그로만). 아래는 파일럿을 운영하던 때의 절차입니다. `main`에 `editor/` 변경이 합쳐지면 팀장이 로컬 배포 스크립트(저장소 밖, 2026-11-27부터 파일럿 배포는 GitHub Actions 대신)로 바뀐 변형만 파일럿에 배포합니다(본 연구 study는 릴리즈 태그로 배포, 루트 AGENTS.md 7.7)(SDK·스크립트·잠금 파일이 바뀌면 모든 변형, 판단은 예전 `deploy-variants.yml`과 같은 `.github/scripts/ci-scope.sh`). 문서(`*.md`)만 바뀐 변경은 배포하지 않습니다. `editor/archive/`의 문서 아닌 파일이 바뀌면(변형을 보관으로 옮기는 `git mv`는 `git diff`에 보관 경로로만 나옴) 모든 변형을 검사·배포합니다(`.github/scripts/ci-scope.sh`). 배포 대상은 `editor/variants/*/`뿐입니다. 서버 계약 버전이 SDK보다 낮으면 변형 배포가 멈추고 서버를 먼저 배포합니다(루트 AGENTS.md 7.7). 미리보기(`preview/<변형>/<버전>`)도 팀장이 배포하며, 배포마다 보관 태그 `archive/preview/<변형>/<버전>/<커밋>`을 남깁니다(`scripts/preview-archive.sh`, SPEC 8.7).

**기록 재현 검증 전체 순서:** `server/backend`에서 `uv run python -m scripts.export --out <A>`(A는 새 폴더나 빈 폴더) → `editor`에서 `pnpm verify-sessions --input <A> --output <B>` → `server/backend`에서 `uv run python -m scripts.reconcile --apply-verification <B>`(dry run, 쓰려면 `--yes`). 세 단계를 한 번에: `server/backend`에서 `uv run python -m scripts.verify_apply --env local`. 결과 파일의 `provenance`(export 앵커·세션 상태·검증 도구 버전과 git sha)가 있어야 서버에 기록됩니다.
