# server 작업 규칙

저장소 루트 `AGENTS.md`의 규칙에 더해, `server/` 안에서는 아래를 지킵니다. 둘이 다르면 이 문서가 우선합니다.

## 범위

- 공용 백엔드입니다. 모든 에디터 변형이 이 서버 하나를 씁니다.
- 팀원도 변형 PR에서 고칠 수 있습니다(`editor/variants/AGENTS.md` 10장). 팀장이 리뷰하며 기존 코드와 새 코드가 함께 동작하게 일반화한 뒤 합칩니다(루트 `AGENTS.md` 3장). `server/infra/`(AWS)는 팀장만 고칩니다.
- 참고 설계: `server/docs/SPEC.md`

## 규칙

- API 요청·응답 형식을 바꾸면, 그 API를 쓰는 `editor/` 코드도 같은 커밋에서 함께 고칩니다.
- 상태 코드·오류 코드·검사 순서를 바꾸면 저장소 루트 `contract/cases.json`에 줄을 더하거나 고치고, SDK mock(`editor/packages/editor-sdk/src/mock.ts`)도 같은 커밋에서 맞춥니다. `tests/test_contract.py`(서버)와 SDK `test/contract.test.ts`(mock)가 같은 표를 돌립니다.
- 로그에 토큰이나 글 내용을 남기지 않습니다(메타데이터만).
- Chapter 나누기(`app/chapter_segment.py`)는 SDK `chapterManifest`와 같아야 합니다. 둘 중 하나를 바꾸면 `editor/`에서 `pnpm exec tsx packages/editor-sdk/test/gen-chapter-segmentation-cases.ts`로 공유 픽스처(SDK `test/fixtures/`와 `tests/fixtures/`의 `chapter-segmentation-cases.json`)를 다시 만들고 양쪽 테스트를 돌립니다.

## 실행 명령

실제로 동작을 확인한 명령만 적습니다.

```bash
# server/ 에서: DynamoDB Local (포트 8001, 데이터는 server/.dynamodb-data/에 남음)
docker compose up -d

# server/backend/ 에서
uv sync
uv run python -m scripts.create_table          # 테이블 생성 (이미 있으면 그대로)
uv run uvicorn app.main:app --port 8010         # API: http://localhost:8010/api/v1
uv run pytest                                   # DynamoDB Local이 켜져 있어야 함 (테스트용 테이블을 따로 만들고 지움)
uv run ruff check . && uv run ruff format --check .
uv run python -m scripts.show_session [<sid>] [--steps] [--member member1]   # 저장된 기록 확인 (기본: member1의 가장 최근 세션)
uv run python -m scripts.export --out <폴더>                    # 모든 세션 내보내기 + manifest.json(파일 sha256, 세션별 event_count, exported_at·env·table·git_sha). --out은 새 폴더나 빈 폴더만(아니면 거절)
uv run python -m scripts.usage_report [--days 7] [--by day] [--json] [--include-smoke] [--channel main|preview|preview:<변형>/<버전>]   # 사용량 표(팀원별·변형별·채널별, smoke 제외). 스캔 전 예상 비용을 보여 주고 --max-cost(기본 0.05달러)를 넘으면 --yes 없이는 멈춤
uv run python -m scripts.reconcile                              # 보고만: 24시간 넘은 writing 세션, 참조 없는 blob과 참조는 있는데 없는 blob(DATA_BUCKET이 있으면 그 버킷, 없으면 로컬 폴더. verification/은 보지 않음), 만료된 processing AI 요청
uv run python -m scripts.reconcile --apply                      # 위 보고 + 만료된 processing AI 요청 정리(쓰기)
uv run python -m scripts.reconcile --apply-verification <폴더> [--export <export 폴더>]   # 보고만(dry run): 재현 검증 결과(<폴더>/*.json)로 replay_status가 어떻게 바뀔지. 결과마다 provenance(export manifest 앵커, 세션 status·final_seq·last_seq·final_doc_sha256)가 있어야 하고 앵커가 하나여야 함
uv run python -m scripts.reconcile --apply-verification <폴더> --yes [--overwrite]   # 실제 기록. 세션이 검증한 상태 그대로이고 replay_status가 unverified(또는 없음)일 때만 조건부로 씀(다르면 "stale, skipped"). 이미 다른 verified/failed가 있으면 --overwrite 없이는 건너뜀. provenance의 앵커·해시는 sha256, seq는 정수, verifier는 verify-sessions 버전 2여야 함. stale·not found·invalid가 하나라도 있으면 종료 코드 1
uv run python -m scripts.verify_apply --env local [--yes]                      # export → pnpm verify-sessions → apply(기본 dry run)을 한 번에. 임시 폴더는 끝에(오류·Ctrl+C·SIGTERM·SIGHUP에도) 지움. 개수 요약(검증·실패·쓸 것·이미 기록·stale). verify-sessions가 0·1 밖으로 끝나거나 결과 수가 제출 세션 수와 다르면 아무것도 쓰지 않음. local은 빈 DDB_ENDPOINT_URL이나 cowrite-pilot/study 테이블을 거절. export에서 빠진 세션이나(--yes) 기록 못 한 결과가 있으면 종료 코드 1
uv run python -m scripts.reconcile --check-chapters             # 보고만: 확정된 Chapter manifest를 서버 나누기(app/chapter_segment.py)로 다시 계산해 다른 세션을 보여 줌(있으면 종료 코드 1, 아무것도 고치지 않음)
uv run python -m scripts.withdraw_member --member <userN> [--session <sid> ...]   # 참가자 탈퇴·기록 삭제. 기본은 보고만(항목 종류별 개수, blob 키·버전·삭제 마커 수와 크기). --apply는 지움(--yes가 없으면 참가자 ID를 입력해 확인). lead·memberN은 --allow-team 없이는 거절. M#<member>·RATE#<member>를 키로 찾고(스캔 없음), Judge 자동 실행의 JW#<member>#<sid>(JOB·ATTEMPT·CALL, 세션마다 Query)와 이 참가자의 JUDGEQ#study 큐 포인터(member가 이 참가자)도 지움(JUDGECTL#study CONTROL은 지우지 않음). 순서: 탈퇴 기록 → 접두사 밖 참조 blob → META → 큐 포인터 → 접두사 blob → JW# 항목(JOB 마지막) → 나머지 항목 → 탈퇴 기록 마감. blob은 snapshots/·blobs/events/·blobs/ai/·events/·blobs/judge/·verification/의 <member>/ 아래와 참조 키를 모든 버전까지(JW# 항목의 참조는 그 세션의 blobs/judge/<member>/<sid>/ 아래만). WITHDRAWAL#<member> 탈퇴 기록(글 없음, JW#를 Query한 세션 ID judge_session_ids 포함: 다시 실행할 때 이전 기록의 session_ids·judge_session_ids와 큐 포인터의 세션도 Query. 테이블·blob 저장소 이름 포함)을 남김. 중간에 실패하면 같은 명령을 다시 실행. --apply가 멈추는 경우(종료 코드 2, 아무것도 지우지 않음): 쓰는 중인 세션이 있음(SSM 토큰 맵에서 해시를 빼고 5분 뒤 --token-revoked), 워커가 잡고 있거나 잡을 수 있는 Judge JOB이 있음(lease가 남은 running, 또는 deadline 전 열린 워커 JOB: 워커를 멈추거나 CONTROL로 일시 정지한 뒤 --judge-stopped), 참조 blob이 접두사 밖(--delete-outside-refs), 다른 참가자·세션 접두사이거나 키 형식이 이상하거나 JW# 항목의 참조가 그 세션의 blobs/judge/<member>/<sid>/ 밖임(항상 멈춤), 참조 blob을 찾지 못함(DATA_BUCKET 확인, 맞으면 --allow-missing-blobs. 이 참가자의 이전 실행이 끝나지 않았으면 멈추지 않음). 실제 테이블인데 DATA_BUCKET이 없으면 --apply와 상관없이 보고 전에 종료 코드 2로 멈춤. --scan-check는 키 전체 스캔(키로 못 찾은 JW#<member>#<sid>는 sid와 함께 보여 줌: --session <sid>로 지움. 예상 비용·--max-cost는 usage_report와 같고, 기준을 넘으면 --accept-cost. --yes는 입력 확인만 건너뜀)
curl -H "Authorization: Bearer dev-member1" localhost:8010/api/v1/me   # → {"member_id":"member1"}

# server/backend/ 에서: 컨테이너 이미지 (ECS용은 linux/amd64)
docker build --platform linux/amd64 -t cowrite-api .
docker run --rm -p 18000:8000 -e APP_ENV=pilot -e DDB_ENDPOINT_URL= cowrite-api   # → curl localhost:18000/api/v1/health

# server/backend/ 에서: 배포 환경 (팀장)
uv run python -m scripts.issue_tokens --out /tmp/member-tokens.json   # 토큰 발급: 원문은 화면에 한 번만, 해시 맵만 파일로(SSM에 넣고 파일은 지움)
uv run python -m scripts.render_taskdef --env pilot --outputs <terraform output -json env 파일> --image <ECR>:<sha> --git-sha <sha>   # taskdef.template.json 채우기. 배포(팀장 로컬 스크립트, 2026-11-27부터 Actions 대신)는 --bedrock-model-id, --bedrock-model-choices, --research-viewers에 저장소 변수 값을 그대로 넘김(빼면 각각 mock, 모델 선택 없음, 열람 목록 []로 돌아감)
uv run python -m scripts.render_taskdef --env study --outputs <STUDY_ENV_OUTPUTS 파일> --image <본 연구 ECR>:<sha> --git-sha <sha> --bedrock-model-id deepseek.v3.2 --study-variants '["junhyun-review","rubric-copyright"]' --judge-disclosure-enabled true --required-consent-version '' --study-test-members '["lead","member1","member2","member3","member4"]'   # 본 연구(Actions 밖, 팀장 PC). 모델 필수(카탈로그 모델), 네 study 전용 인자는 빼면 [] / false / ""(동의 강제 안 함. 온보딩 화면을 올릴 때 승인된 동의문 버전을 넣음, app/consent_version.py APPROVED_CONSENTS에 없으면 거절) / 기본 테스트 계정 다섯. 전체 순서는 server/infra/README.md "본 연구 배포"
SMOKE_TOKEN_FILE=<토큰 파일> uv run python -m scripts.smoke --base https://<사이트> [--expect-sha <sha>]   # 배포 확인 (토큰은 파일·환경 변수로만)

# server/backend/ 에서: 배포 환경 기록 내보내기 (팀장, 읽기만). 결과 폴더는 팀원 글이 들어 있으니 저장소 밖에 둠. 매번 새 폴더(비어 있지 않으면 거절)
export AWS_REGION=ap-northeast-2
eval "$(aws configure export-credentials --format env)"   # aws login 자격 증명을 이 셸에만 넣음 (boto3는 login 방식을 직접 못 읽음)
DDB_TABLE=cowrite-pilot DDB_ENDPOINT_URL= DATA_BUCKET=<terraform output env의 task_settings.data_bucket> \
  uv run python -m scripts.export --out <폴더>
DDB_TABLE=cowrite-pilot DDB_ENDPOINT_URL= DATA_BUCKET=<위와 같은 버킷> \
  uv run python -m scripts.reconcile   # 보고만: 버킷 목록과 테이블 참조 비교(s3:ListBucket 필요. 팀장 자격 증명으로, 태스크 역할에는 없음). --apply는 쓰지 않음
DDB_TABLE=cowrite-pilot DDB_ENDPOINT_URL= uv run python -m scripts.usage_report [--days 7] [--by day] [--json]   # 사용량 표 (읽기만, 글 내용은 읽지 않음)
DDB_TABLE=cowrite-study DDB_ENDPOINT_URL= DATA_BUCKET=<study 데이터 버킷> \
  uv run python -m scripts.withdraw_member --member <userN>   # 탈퇴 요청: 먼저 보고만 보고, 토큰을 막은 뒤 --apply (s3:ListBucketVersions·DeleteObjectVersion 필요, 팀장 자격 증명). APP_ENV는 붙이지 않음(study는 BEDROCK_MODEL_ID까지 요구하고, 도구는 쓰지 않음)
# 이어서 editor/에서 pnpm verify-sessions --input <폴더> --output <결과 폴더> (제출된 세션만 검증)
```

- **컨테이너 환경 변수:** `DDB_ENDPOINT_URL`의 기본값이 로컬 DynamoDB(`http://localhost:8001`)라, AWS에서는 빈 값(`DDB_ENDPOINT_URL=`)을 꼭 넘깁니다. 이미지에는 설정이나 비밀 값을 넣지 않습니다(SPEC 4.7).

- **인증:** `/health` 외 모든 요청에 `Authorization: Bearer <token>`. `APP_ENV=local`(기본)이고 `TOKENS_LOCAL_JSON`이 없으면 로컬 전용 개발 토큰을 씁니다: `dev-member1`~`dev-member4`, `dev-lead` → `member1`~`member4`, `lead`. 다른 맵은 `TOKENS_LOCAL_JSON='{"<토큰 sha256 hex>": "member1"}'`. 배포 환경(`APP_ENV`가 `local`이 아님)은 `TOKENS_PARAM_NAME`의 SSM 값을 5분 캐시하고, 읽지 못하면 `503 retry_later`(개발 토큰은 쓰이지 않음).
- **비밀 헤더:** `APP_ENV`가 `local`이 아니면 `X-Origin-Verify`가 `ORIGIN_VERIFY_HEADER`와 다른 요청은 `403 forbidden`(health 제외, 값이 없으면 모두 거절).
- **buttons.yaml:** 세션 생성 시 `BUTTONS_LOCAL_DIR/<variant>/buttons.yaml`(`CONFIG_BUCKET`이 있으면 `s3://<버킷>/config/<variant>/buttons.yaml`, 미리보기 채널은 `config/preview/<variant>/<version>/buttons.yaml`)을 읽어 검증하고 META에 복사합니다. 기본 `BUTTONS_LOCAL_DIR`는 저장소의 `editor/variants`.
- **채널:** 세션 META `channel`은 요청 페이지 주소(`Referer`)로 정합니다(`/p/<variant>/<version>/` → `preview:<variant>/<version>`, 그 밖 `main`). 채널이 다른 페이지가 세션을 열면 `409 channel_mismatch`(SPEC 5.2).
- **blob:** `DATA_BUCKET`이 있으면 S3, 없으면 `DATA_LOCAL_DIR`(기본 `server/.local-blobs/`, git 제외). 키는 같음: 스냅샷 `snapshots/<member>/<sid>/<seq>-<sha12>.json`.
- **공유용 연구 대시보드 스냅샷:** `GET /api/v1/research/dashboard`는 blob 저장소의 `research/dashboard/snapshot.json`(로컬은 `DATA_LOCAL_DIR` 아래 같은 키)을 바이트 그대로 돌려줍니다. `RESEARCH_VIEWERS='["member1"]'`(JSON 목록, 기본 `[]` = 아무도 없음)에 있는 계정만 볼 수 있고 그 밖은 `403 research_forbidden`, 파일이 없으면 `404 not_found`, 8 MiB를 넘으면 `503 retry_later`. 서버는 `research/` 아래에 쓰지 않습니다. 파일은 팀장이 `research-dashboard/`에서 만들어 올립니다(SPEC 5.14).
- **본 연구(`APP_ENV=study`, 계약 2.25.0):** `BEDROCK_MODEL_ID`가 비었거나 `app/model_catalog.py`에 없으면 서버가 시작하지 않습니다(`deepseek.v3.2`는 us-east-1로 호출). `POST /sessions`는 `STUDY_VARIANTS='["junhyun-review","rubric-copyright"]'`(JSON 목록, 기본 `[]` = 아무도 시작 못 함)에 있는 변형만 받고, 그 밖은 요청 형식 검사(`400 invalid_request`) 다음, 다른 모든 생성 규칙보다 먼저 `403 variant_not_allowed`입니다. Chapter v6와 그 Judge A/B 동의(`JUDGE_DISCLOSURE_ENABLED`)도 본 연구에서 받습니다. `study`가 아니면 `STUDY_VARIANTS`는 읽지 않습니다.
- **참가자 동의·온보딩(계약 2.26.0, SPEC 5.15):** `PUT /api/v1/participant/consent`(`consent_version`·`consent_text_sha256`·`agreed: true`, 참가자·버전마다 처음 기록 유지, 같은 버전에 다른 해시는 `409 conflict`), `PUT /api/v1/participant/onboarding`(그 버전의 동의 뒤에만, 없으면 `409 consent_required`. 동의 버전마다 처음 선택 유지, 다른 선택은 `409 conflict`. `shown_at`·`chosen_at`은 ISO 8601 시각만), `GET /api/v1/participant/consent`(자기 기록, 쿼리 `consent_version` 선택. SDK `api.getParticipantConsent(consentVersion)`). 기록은 `M#<member>`의 `CONSENT#<버전>`·`ONBOARDING#<버전>`이고, 세션을 만들 때 META에 `consent_version`·`consent_agreed_at`·`onboarding_*`를 복사합니다. 본 연구의 동의는 승인된 동의문만 저장합니다(원문 `contract/consent/<버전>.txt`, 해시 표 `app/consent_version.py` `APPROVED_CONSENTS`와 SDK `src/consent.ts`에 승인 문구를 넣는 커밋에서 함께 넣음, `tests/test_consent_texts.py`. "초안 — 승인 전 문구"로 시작하는 자리표시 파일은 표에 넣지 않고, 승인된 파일은 고치지 않고 새 버전으로. 그 밖은 `400 invalid_request`, `details.rule` `consent_not_approved`·`consent_text_mismatch`). 본 연구에서 `REQUIRED_CONSENT_VERSION`(기본 `""` = 강제 안 함, 형식이 틀리거나 승인 표에 없으면 서버가 시작하지 않음)이 있으면 `POST /sessions`는 `STUDY_VARIANTS` 검사 다음 그 버전의 승인된 동의·온보딩이 없으면 `403 consent_required`(`details.rule` `consent_missing`·`consent_text_mismatch`·`onboarding_missing`), 고른 방식과 다른 변형이면 `403 variant_not_allowed`(`details.rule: onboarding_variant_mismatch`). `STUDY_TEST_MEMBERS`(기본 `lead`·`member1`–`member4`, 참가자 ID `user<숫자>`는 거절)는 이 검사를 건너뛰고 본 연구 세션 META에 `is_test: true`(행은 남고 표시만). export는 기록이 있는 참가자마다 `<member>/participant.json`(세션 폴더 옆, `manifest.json`에 포함). 로컬에서 확인: `curl -X PUT -H "Authorization: Bearer dev-member1" -H "Content-Type: application/json" -d '{"consent_version":"study-consent-v1","consent_text_sha256":"<64 hex>","agreed":true}' localhost:8010/api/v1/participant/consent`.
- **코드 버전과 화면 표시(계약 2.27.0, SPEC 5.16):** 세션 META(만들 때)·AI REQ·METRICS에 `server_git_sha`(설정 `GIT_SHA`, 로컬 기본 `local`이면 `""`). `POST /sessions`의 선택 필드 `build_git_sha`(소문자 hex 40자)·`variant_tree_sha256`(64자)은 META `client_build_git_sha`·`variant_tree_sha256`(형식이 틀리면 `400 invalid_request`). `POST /api/v1/sessions/{sid}/display` `{"kind":"results_shown"|"post_opened"|"comparison_shown","results_ui_version","summary"(results_shown만, 정규 JSON 8 KB 이하),"summary_sha256"(선택),"build_git_sha"·"variant_tree_sha256"·"sdk_tree_sha256"(선택, 화면을 그린 빌드, `POST /sessions`와 같은 형식)}`: 세션 주인만(그 밖 `404 not_found`), `results_shown`·`post_opened`는 `revealed`·`post_done`, `comparison_shown`은 `post_done`(그 밖 `409 conflict` + `details.status`), 요약 규칙은 `400 invalid_request` + `details.rule`(`summary_not_allowed`·`summary_not_canonical`·`summary_too_large`·`summary_sha256_mismatch`·`summary_sha256_without_summary`). `S#<sid>#DISPLAY#<kind>`에 종류마다 처음 기록 유지(서버 시각 `shown_at`). 처음 기록에 `server_git_sha`와 보낸 빌드도 저장. 재요청은 처음 기록 + `repeat: true`, 요약·화면 버전이 다르면 `differs: true`(덮어쓰지 않고 항목에 더하기만: `repeat_count`, 재요청마다 서버 시각·빌드 `repeats`(처음 50개), `differs_count`, 다른 요약 해시 전부와 처음 3개의 내용 `differing_summaries`). META는 바꾸지 않습니다. 로컬에서 확인: `curl -X POST -H "Authorization: Bearer dev-member1" -H "Content-Type: application/json" -d '{"kind":"post_opened","results_ui_version":"results-v1"}' localhost:8010/api/v1/sessions/<sid>/display`(세션이 `revealed`일 때).
- **Judge 자동 실행 대기(계약 2.28.0, `app/judge_job.py`):** 결과 UI `junhyun-review-pilot-chapter-judge-ab-v7`(로컬, 그리고 `JUDGE_ENQUEUE_ENABLED=true`인 본 연구만. `JUDGE_DISCLOSURE_ENABLED` + 동의. 이 값을 `render_taskdef`에 넣기 전에는 본 연구 v7이 `400 judge_disabled`)의 `POST /sessions/{sid}/chapters`는 동결 트랜잭션 안에서 JOB(`PK JW#<member>#<sid>`, `SK JOB`, `attempts`·`handoffs`·`lease_epoch` 0, deadline = 동결 + `JUDGE_DEADLINE_SEC`(기본 300, 1–3600))을 쓰고, `JUDGE_ENQUEUE_ENABLED=true`일 때만 큐 포인터 `PK JUDGEQ#study`, `SK <deadline_at>#<sid>`도 씀. `POST /api/v1/sessions/{sid}/judge-preparation`(본문 `{}`)은 `{"status":"waiting","deadline_at","progress_percent"}` 또는 `{"status":"done"}`(A·B 같음. `progress_percent` = `progress_percent(C, N)`: C는 JOB `validated_units`(SS)의 크기로, `call_finish_items`가 `succeeded` CALL과 같은 트랜잭션에서 fencing 조건의 JOB Update `ADD`로 더함. 그래서 조회당 추가 읽기가 없고 상태와 C가 같은 JOB 읽기에서 나옴. CALL `CALL#` Query `validated_units()`는 감사·테스트용. N은 JOB `chapters`, 0.5 올림·최대 99)이고 `S#<sid>#JUDGE#WAIT`(첫 대기·끝 시각, `end_status` `ready`/`closed`, `close_reason`)을 남김(대기 시작은 한 번만 씀: 이미 `wait_started_at`이 있으면 쓰지 않음. prep으로 시작한 대기가 `GET /metrics`로 공개되면 그 관문 통과 시각을 끝으로 씀). 대기 중 `GET /metrics`는 `409 judge_preparing`. deadline이 지난 JOB은 `settle_job`이 `closed`(`deadline`, 큐가 꺼져 있으면 `worker_disabled`)로 닫고 포인터를 지움. 워커 쪽 조건부 쓰기(잡기·heartbeat·해제·게시, CALL 시작·끝 `call_start_items`·`call_finish_items`, lease 잃은 뒤 `call_late_request`(fencing 없이 그 epoch의 `started`만 바꿈, 끝난 CALL은 못 바꿈), 추가 라운드 대상 `extra_round_slots(calls, unit_ids, epoch)`)는 같은 모듈의 요청 빌더로만 있고 워커 프로세스는 아직 없음. CALL은 `try` ≤ `SLOT_MAX_TRIES`(2, 최초 포함), `round` `initial`/`extra`(추가 라운드는 그 슬롯의 try 2). 끝·late 쓰기의 `fields`는 시작 때 정한 식별·분석 필드(`CALL_FIXED_FIELDS`)를 덮어쓸 수 없음. 추가 라운드 대상: 네 슬롯 모두 CALL이 있고 어느 라운드에도 `succeeded`가 없고 현재 epoch의 `started`가 없는 글뭉치의, try를 하나만 쓴 슬롯(이전 epoch의 `started`는 버려진 시도로 끝난 것으로 봄. 중간에 끊긴 추가 라운드는 남은 슬롯만 다시 나옴). export: v7 세션에 `judge_worker.json`(JOB·ATTEMPT·CALL)과 `judge_disclosure.json`의 `WAIT`.
- **CORS:** 기본 `http://localhost:3000`만 허용. 다른 포트를 더하려면 `CORS_ALLOW_ORIGINS='["http://localhost:3000","http://localhost:3002"]'`(JSON 목록)으로 API를 켭니다.
- AI 요청 한도: `AI_RATE_PER_MIN`(기본 10), `AI_RATE_PER_DAY`(기본 200). `BEDROCK_MODEL_ID`가 있으면 로컬에서는 `502 llm_error`(실제 Bedrock 호출 없음), 배포 환경에서는 Bedrock Converse(`app/llm.py`, 태스크당 동시 `BEDROCK_MAX_CONCURRENCY`개, 재시도 없음, 실패는 `failed` + `error_code`로 기록하고 `502 llm_error`). 비어 있으면 어디서나 mock.
- **export 파일 구성:** 참가자 단위 파일 `<member>/participant.json`(동의·온보딩 기록이 있을 때만) 말고는 모두 세션 폴더 `<member>/<sid>/` 안입니다. 모든 세션 공통 파일(계약 2.27.0부터 `event_times.jsonl` `{"received_at","seq"}`와 `display.json`도. `events.jsonl`은 그대로) 뒤에, 프로토콜별 파일은 `scripts/export_protocols.py`의 `PROTOCOL_EXPORTS`(이름, `applies(meta)`, `write`)가 정합니다(`review` → `baseline.json`·`reviews.json`, `keyword-seed` → `seed.json`·`adoption_reviews.json`, `chapter` → `chapter_manifest.json`·`chapter_reviews.json`). 바꿀 때는 `tests/test_export.py`의 골든 테스트(`tests/export_legacy.py`와 바이트 비교)가 통과해야 합니다. `reconcile --apply-verification`은 결과 파일의 `protocol_audit`, `ai_audit`(AI 기록 검사, 점검 S9), `input_audit`(빠른 입력·테스트 세션 표시, 점검 S11)을 `replay_checked`에 넣지 않습니다(서버에 기록하지 않음, `scripts/reconcile.py`의 `NOT_RECORDED`). `provenance`도 `replay_checked`에서 빼고 META `replay_provenance`(JSON 문자열)에 따로 둡니다.
- 64 KB 넘는 이벤트 payload는 `blobs/events/<member>/<sid>/<seq>-<sha12>.json`에 저장(이벤트 항목에는 참조만. 예전 로컬 기록의 `events/...` 키는 저장된 키 그대로 읽음). 트랜잭션 작업 100개 또는 3.5 MB를 넘는 배치는 seq 순으로 나눠 커밋.

- 로컬 API 포트는 **8010**입니다(8000은 이 컴퓨터의 다른 프로젝트가 사용 중).
- 로컬 데이터를 모두 지우려면 `docker compose down` 후 `server/.dynamodb-data/`를 지웁니다.
