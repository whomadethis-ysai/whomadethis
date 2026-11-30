# M6: Judge 워커 유료 실측 (합성 세션, 기본 2개)

팀장이 자기 터미널에서 한 번 돌리는 도구입니다(토큰과 실제 AWS를 쓰므로 CI·팀원은 실행하지 않음). 세 파일이 함께 움직입니다.

| 파일 | 하는 일 |
|---|---|
| `server/backend/scripts/m6/judge-m6-run.sh` | 전체 순서. `--dry-run`은 계획만 출력(네트워크·AWS·uv·node 호출 없음) |
| `editor/scripts/m6-client.mts` | 공개 API 쪽: 확인(`/health`·`/me`·`/sessions/judge-consent`), 합성 v7 세션 만들기, `judge-preparation` 폴링. 증거는 편집기 `ChapterReview`와 같은 SDK 함수(`replay`·`chapterEvidence`·`sha256Json`)로 계산 |
| `server/backend/scripts/m6/m6_stats.py` | DynamoDB 읽기 전용: 결과 요약(META `is_test`, JOB·ATTEMPT·CALL·WAIT의 개수·상태·시각·토큰, 토큰 × 검증 요금표 USD), 글뭉치별 유효 평가 0–4 분포·모델별 확보율·모델별 무효 사유 코드·`after_stop`·공개 missing(`coverage`), `--check-is-test`(만든 세션), `--check-queue`(큐 포인터가 모두 테스트 세션인지). 글·판정·원본 응답은 읽지도 출력하지도 않음 |

## 선행 조건

1. PR #99(`feat/judge-worker-shell`, 계약 2.29.0)와 Judge 방법 선택(계약 2.30.0) 머지. 실행하는 저장소(기본은 스크립트가 있는 저장소, `--repo`로 바꿈)도 그 커밋 이후여야 합니다(스크립트가 `CONTRACT_VERSION` ≥ 2.30.0, `scripts/judge_control.py`, `judge_worker/prices.verified.json`, 위 세 파일을 확인).
2. 먼저 워커 배포는 **`--worker-paused false` 리비전 + CONTROL paused**로 둡니다.
   - 태스크 정의 기본값 `JUDGE_WORKER_PAUSED=true`는 CONTROL과 상관없이 잡지 않으므로, 그대로면 `judge_control --resume`을 해도 아무 일도 일어나지 않습니다(폴링이 deadline까지 `waiting`, JOB은 `deadline`으로 닫힘. 비용은 0).
   - 순서: `judge_control --pause` → `deploy-study.sh`의 `WORKER_PAUSED=false`로 `--worker`(CONTROL이 paused가 아니면 거절) → 3의 API 배포 → 이 스크립트. 스크립트는 시작할 때 CONTROL이 `paused=yes`가 아니면 멈춥니다.
3. 그다음 study API를 `--judge-enqueue-enabled true`로 배포(`JUDGE_ENQUEUE_ENABLED=true`). 이것이 없으면 v7 세션이 `400 judge_disabled`로 막히고 큐 포인터도 생기지 않습니다. `--judge-enqueue-test-only`는 빼거나 `true`(서버 기본 `JUDGE_ENQUEUE_TEST_ONLY=true`): 이 동안 v7 세션을 만들고 큐에 들어가는 것은 테스트 계정(`STUDY_TEST_MEMBERS`, META `is_test`)뿐이고, 참가자는 v7을 요청해도 `400 judge_disabled`, 동결해도 큐에 들어가지 않습니다(참가자 화면은 아직 v6). 스크립트는 큐에 테스트가 아닌 세션의 포인터가 하나라도 있으면 묻지 않고 멈춥니다.
3a. 잴 방법은 study API의 `--judge-method`로 정합니다(`JUDGE_METHOD`, 새로 동결하는 JOB에만 적용). B6(`judge-b6-pnoexample-2x2`, #106 팀원 결정 11/29)를 재려면 `--judge-method judge-b6-pnoexample-2x2`로 배포하고, 빼면 V1(`judge-v1-2x2`)입니다. 두 방법의 결과는 합치지 않으므로 실행마다 한 방법만 씁니다. `--judge-enqueue-test-only`는 그대로 true입니다.
   - **배포 순서(B6): 워커 먼저, API 나중.** 이 변경 전의 워커 이미지는 B6 JOB을 잡은 뒤 Runner가 `job_binding`(결정적)으로 멈춰 그 JOB을 호출 없이 `job_failed`로 닫습니다. 그래서 ① 이 커밋의 워커 이미지를 먼저 올리고, 그 이미지에서 `python -m judge_worker --check`의 출력에 `methods`의 `judge-b6-pnoexample-2x2`와 `b6_vendor`가 있는지 확인한 뒤 ② API를 `--judge-method judge-b6-pnoexample-2x2`로 렌더·배포합니다. `judge-m6-run.sh`는 저장소 계약과 API `/health`만 보고 실행 중인 워커가 B6를 아는지는 보지 않으므로, 이 확인은 팀장이 합니다.
   - **되돌리기는 거꾸로:** API를 먼저 V1로(`--judge-method`를 빼고) 다시 렌더하거나 `--judge-enqueue-enabled false`로 끈 뒤, 큐에 있거나 처리 중인 B6 JOB이 게시·닫힘에 이를 때까지 기다리고(`judge_control --show`의 JOB `method`·상태로 확인), 그다음에 워커 이미지를 되돌립니다. B6 JOB이 남은 채 워커를 되돌리면 그 JOB은 결과 없이 `job_failed`로 닫히고 B6 실패처럼 보입니다.
4. 별도 승인: 기본 프로필은 유료 호출 약 40번(글뭉치 5개 × 모델 2 × 반복 2 × 세션 2, 추가 라운드가 생기면 최대 80번), real-size 5세션은 최초 76번(글뭉치 19개), 최대 152번. `editor-sdk/JUDGE_RUNNER.md`의 가정(호출마다 입력 10,000 / 출력 1,000 토큰)이면 글뭉치당 약 0.027달러라 세션 2개 약 0.27달러이고, 상한은 CONTROL 예약(세션 예산 `JUDGE_SESSION_BUDGET_USD`, 하루 30달러)이 막습니다. B6는 호출마다 P-noexample 지시문 4,886바이트와 B6 wire(실제 크기 합성 기준 중앙값 약 24.6 KB, 큰 글뭉치 약 38.5 KB)를 보내고 예약도 그 길이에서 나옵니다. 측정한 real-size 최악 예약은 R5(글뭉치 5개, wire 약 38.7 KB)의 세션당 약 1.11달러(1.1084, 아래 "실제 크기 프로필")로, 세션 예산 기본값 1.00달러보다 큽니다. 그래서 B6 M6 배포 때는 워커를 `--judge-session-budget-usd 1.50`(`JUDGE_SESSION_BUDGET_USD=1.50`)으로 올립니다. 실제 값은 이 실측으로 정합니다.
5. 팀장 PC: `server/backend`에서 `uv sync`, `editor`에서 `pnpm install --frozen-lockfile`이 되어 있어야 합니다(`node --import tsx`로 SDK를 씀). AWS 자격 증명은 평소 `judge_control`을 돌리는 것과 같습니다(`DDB_TABLE=cowrite-study DDB_ENDPOINT_URL=`는 스크립트가 넣음).

## 실행

```bash
cd ~/work/whomadethis                                     # PR #99 이후의 저장소
server/backend/scripts/m6/judge-m6-run.sh --dry-run       # 계획 확인

read -rs M6_STUDY_TOKEN && export M6_STUDY_TOKEN          # lead 토큰. 화면·기록에 남지 않게
export M6_DATA_BUCKET=<study 데이터 버킷>                   # 정리 명령에 들어갈 값(선택)
server/backend/scripts/m6/judge-m6-run.sh                 # 실제 실행
unset M6_STUDY_TOKEN
```

옵션: `--profile default|real-size`(기본 default. real-size는 아래 "실제 크기 프로필"), `--sessions N`(기본 2. default는 1–2, real-size는 1–5이고 계획 순서대로 R1부터), `--timeout SEC`(resume 뒤 기다리는 최대 시간, 기본 420), `--out DIR`(기본 `~/m6-runs/<UTC 시각>`, 권한 700). API 주소는 `M6_API_BASE`(기본 `https://study.whomadethis.dev/api/v1`).

## 순서

1. `GET /health`(계약 2.30.0 이상, 같은 2.x: 저장소 확인과 같은 규칙) · `GET /me`(테스트 계정만 통과: `M6_TEST_MEMBERS`, 기본 `lead`·`member1`–`member4` = study 기본 `STUDY_TEST_MEMBERS`. 배포 목록이 다르면 같은 값으로 설정) · `GET /sessions/judge-consent`(켜짐).
2. `judge_control --show`: CONTROL `paused=yes` 확인. `m6_stats.py --check-queue`: 큐에 META `is_test`가 아닌 세션의 포인터가 하나라도 있으면 묻지 않고 멈추고 원복 안내를 출력합니다(resume하면 참가자 JOB도 처리되므로. API의 `JUDGE_ENQUEUE_TEST_ONLY`가 꺼졌거나 배포가 잘못된 것). 다른 테스트 세션 포인터만 있으면 `yes`를 입력해야 계속합니다.
3. 세션마다(유료 호출 없음). 모든 세션을 증거 계산까지 먼저 준비하고, 동결부터는 세션을 연달아 처리해 deadline이 몇 초 안에 함께 시작합니다(하나씩 동결하면 앞 세션이 resume 전에 잡기 한계 85초 안으로 들어가 워커가 잡지 못함, 11/30 실측): `POST /sessions`(`junhyun-review`, `results_ui_version` `junhyun-review-pilot-chapter-judge-ab-v7`, 루브릭 inverse-v2, `judge_disclosure_consent: true`, `keyword-chapter-v2`) → `lease` → 고정 합성 글 이벤트 1건 → `submit` → `survey/pre` → `GET doc?from_start=true`·`GET ai`로 증거 계산 → `POST /chapters`(동결: JOB과 큐 포인터, deadline = 동결 + 300초) → `chapter-reviews` 5번 → `judge-preparation` 첫 대기. 만든 세션 ID는 `POST /sessions` 직후 `state.json`(`created_sids`)에 남고, 만들기가 중간에 멈춰도 종료 처리가 `cleanup.txt`를 쓰고 출력합니다(제출 전에 멈춘 `writing` 세션은 `--token-revoked`가 붙은 명령과 설명이 함께 나옴).
3b. 실제 DynamoDB면 `m6_stats.py --check-is-test`: 만든 세션의 META `is_test`가 모두 true가 아니면 resume 전에 멈춥니다(유료 호출 없음, 정리 명령 출력). 로컬 리허설은 `APP_ENV=local`이라 건너뜁니다.
3c. resume 바로 전에 `--check-queue`를 다시 합니다(그 사이 테스트가 아닌 포인터가 생겼으면 멈춤). 로컬 리허설은 `is_test`가 없으므로 `--local`로 이번 실행이 만든 세션만 허용합니다.
4. `judge_control --resume` ← 여기서부터 유료. 이 뒤로는 오류·Ctrl+C·종료 신호에도 스크립트가 `--pause`를 다시 겁니다. 종료 처리 중에는 Ctrl+C·종료 신호를 무시하고(두 번째 Ctrl+C가 pause를 죽이지 않게), 실패하면 한 번 더 시도한 뒤 `judge_control --show`로 `paused=yes`를 확인하고, 아니면 "직접 실행하세요" 경고를 냅니다. 종료 코드가 0이 아니면(오류·중단·폴링 시간 초과) 원복 안내 `rollback.txt`도 씁니다: CONTROL은 paused 유지, API는 `--judge-enqueue-enabled false`로 다시 배포(`--judge-enqueue-test-only`는 true 그대로), 합성 세션은 `cleanup.txt`로 정리.
5. `judge-preparation`을 2초마다 폴링(편집기와 같은 본문 `{}`), 모두 `done`이거나 시간 초과까지. 진행률이 바뀔 때만 한 줄 출력.
6. `judge_control --pause`.
7. 세션마다 `judge_control --show --member <m> --session <sid>`, 그리고 `m6_stats.py`.
8. 요약(동결→done, resume→done, 진행률 변화), 체크리스트, 정리 명령 출력.

워커는 세션을 하나씩 처리하므로 두 번째 세션의 대기에는 첫 세션 처리 시간이 들어갑니다(동시 참가자 2명의 최악에 가까운 경우). deadline까지는 약 300초이고, 첫 세션이 오래 걸리면 두 번째가 `deadline`으로 닫힐 수 있습니다. 그것도 실측 결과로 적습니다.

## 합성 자료와 연구 자료 분리

- 글·설문 이유·글뭉치 평가 이유는 모두 `m6-client.mts` 안의 고정 합성 문장입니다(도서관·분식집 회상, 각 600자 남짓, 문단 5개 → 글뭉치 5개). 실제 참가자 자료는 읽지 않습니다.
- 테스트 계정 토큰만 받습니다. study의 `STUDY_TEST_MEMBERS`(기본 `lead`·`member1`–`member4`)는 세션 META에 `is_test: true`가 붙고 동의·온보딩 검사를 건너뜁니다. 그 밖의 `memberN`은 `is_test`가 붙지 않아 preflight에서 멈추고, 그래도 만든 세션에 `is_test`가 없으면 resume 전 확인(3b)에서 멈춥니다. `m6_stats.py`도 세션마다 `is_test`를 보여 주고, true가 아니면 경고합니다(이 경우 정리 전까지 export에서 빼야 함).
- 주제는 `M6 합성 측정 1`·`2`, `sdk_version`은 `m6-synthetic`이라 export에서도 구분됩니다.
- 출력·기록 파일에는 ID·개수·상태·시각·토큰 수·USD만 있습니다. 토큰은 환경 변수로만 읽고(`node`에만 전달, `uv`에는 `env -u`로 뺌) 출력하지 않습니다. `set -x`도 끕니다.

## 결과 폴더(`--out`)

| 파일 | 내용 |
|---|---|
| `run.log` | 화면 출력 전체 |
| `state.json` | 세션 ID, 만든·동결·평가·첫 대기 시각, 폴링 타임라인(진행률 변화·done 시각·오류 수) |
| `stats.json` | `m6_stats.py` 결과(세션별·합계) |
| `show.txt` | `judge_control --show --member --session` 출력 |
| `checklist.txt` · `cleanup.txt` | 아래 두 절 |
| `rollback.txt` | 실패·중단했을 때만: CONTROL paused 확인, enqueue 끄기, 정리 |

## 기록할 것

- 대기 시간: 세션별 resume→done, 동결→done(`stats.json`의 `wait.sec`). 세션 2개로는 세션 P95를 낼 수 없으므로 호출 단위 p95(`call_sec`, n≈40)를 적고, 세션 P95는 본 연구 초기 세션으로 다시 잽니다.
- 평가 확보율(`stats.json`의 `coverage`, 합계는 `total`, #99 재검증 제안): 글뭉치별 유효 평가 수(0–4) 분포, 유효 평가가 0건인 글뭉치 수, 모델별 유효 슬롯 ÷ 기대 슬롯, `after_stop` CALL 수, 게시된 JOB에서 공개 결과의 missing 슬롯 수. CALL의 상태·키로만 셉니다(판정은 읽지 않음). 0건 글뭉치가 반복될 때만 P1a(멈춘 뒤 응답 재사용) 개선을 다시 봅니다.
- 호출 시간 p50/p95/max(모델별), deadline까지 남은 시간(`end_before_deadline_sec`).
- CALL 상태 분포(`succeeded` 밖의 `failed`·`timeout`·`invalid_response`·`unknown_billing`), `round=extra` 수, try 2 수.
- 모델별 입력·출력 토큰, 토큰 × 검증 요금 USD, CONTROL 예약 합과의 차이(예약은 상한이라 더 큼).
- ECS 메모리·CPU: CloudWatch `AWS/ECS` `MemoryUtilization`·`CPUUtilization`(`ClusterName=cowrite-study`, `ServiceName=cowrite-study-judge-worker`, 1분 Maximum, resume–pause 구간). 태스크 1024 MB 기준 최대 사용률을 MB로.
- 충돌 비율: 로그 그룹 `/ecs/cowrite-study-judge-worker` Logs Insights에서 `kind`가 Conflict인 줄과 `start_retry_later`·`publish_condition` 수 ÷ `call_started` + `call_finished` 수.
- 경보 `cowrite-study-judge-worker-*` 4개가 울렸는지.
- 최초 RESULT와 실제 노출은 따로 대조합니다. 스크립트는 `judge-preparation`이 `done`이 될 때까지만 기록하고 EXPOSURE를 만들지 않습니다. 결과 화면을 실제로 열어 EXPOSURE를 만든 뒤, 그 세션 export의 Judge 공개 기록과 `stats.json`의 게시 상태를 맞춰 봅니다.
- A/B: 같은 계정의 두 세션은 참가자 단위 배정을 공유해 같은 쪽으로 갑니다. A·B가 모두 필요한 측정이면 서로 다른 테스트 계정으로 세션을 만들고, 각 계정의 배정을 확인합니다.
- 다음 날: Cost Explorer(Bedrock, 사용 유형별 Nova 2 Lite 서울 global·DeepSeek V3.2 us-east-1 입력·출력 토큰)와 위 토큰·USD 대사. 차이가 있으면 이유(재시도·늦은 응답·추가 청구).

## 정리

청구 대사가 끝난 **다음 날 이후**에 지웁니다(CALL 항목의 토큰이 대사 근거). `cleanup.txt`에 세션 ID가 채워진 명령이 있습니다.

```bash
cd <repo>/server/backend
# 1) 보고만
DDB_TABLE=cowrite-study DDB_ENDPOINT_URL= DATA_BUCKET=<study 데이터 버킷> \
  uv run python -m scripts.withdraw_member --member lead --allow-team --session <sid1> --session <sid2>
# 2) 지우기 (워커는 CONTROL paused, JOB은 이미 닫힘)
DDB_TABLE=cowrite-study DDB_ENDPOINT_URL= DATA_BUCKET=<study 데이터 버킷> \
  uv run python -m scripts.withdraw_member --member lead --allow-team --session <sid1> --session <sid2> --judge-stopped --apply
```

`--session`이 있으면 그 세션만 지우고 lead의 동의·배정 같은 계정 항목은 남깁니다. `JW#`(JOB·ATTEMPT·CALL)와 `blobs/judge/lead/<sid>/` 원본 응답도 함께 지웁니다. CONTROL의 그날 예약 합은 남습니다(탈퇴자 몫과 같음). 1)에서 "탈퇴 준비"가 아직이면 lease가 끝날 때까지(약 2분) 기다립니다.

## 끝난 뒤

실측이 괜찮으면 `server/infra/README.md` "켜는 순서"의 다음 단계(`judge_control --resume`, API를 `--judge-enqueue-test-only false`로 다시 배포해 참가자 v7을 연 뒤 변형 v7 배포)로 갑니다. 문제가 있으면 CONTROL은 paused로 두고 API는 `--judge-enqueue-enabled false`로 되돌린 뒤 결과 폴더를 공유합니다(글·토큰 없음).

## 실제 크기 프로필(real-size, B6)

기본 프로필은 고정 글 5문단을 이벤트 1건으로 보내므로 B6 wire가 작습니다(글뭉치당 수 KB). B6(`judge-b6-pnoexample-2x2`)의 크기·시간·비용을 재려면 실제 세션에 가까운 합성 세션을 씁니다.

| 파일 | 하는 일 |
|---|---|
| `editor/scripts/m6-real-size.mts` | 시드 고정 생성기. `cd editor && node --import tsx scripts/m6-real-size.mts ../server/backend/scripts/m6/real-size-plan.json`(두 번 돌려도 같은 바이트) |
| `server/backend/scripts/m6/real-size-plan.json` | 계획(합성 한국어만, 참가자 자료 없음): 세션 5개, 각 3–5문단(400–700자, SDK가 글뭉치 3–5개로 나눔), 타이핑 이벤트 150–300개(클라이언트 ts 간격이 3초 아래·위인 묶음, 오타를 치고 지우기), AI 요청 8–15개(이어쓰기 후보 5개 중 하나 수락·닫기·stale·수락 뒤 AI 글 일부 지우기(`edited`)·마지막 요청은 pending, 선택 다시 쓰기 수락·거절). R5는 가장 큰 글뭉치 쪽으로 키운 세션(요청을 글 뒤쪽에, 짧은 입력 묶음) |
| `editor/scripts/m6-client.mts` | `create <out-dir> <count> --profile real-size`: 계획을 공개 API로 그대로 재생(위치는 계획이 아니라 받은 AI 글로 다시 계산). `plan <out-dir>`: 오프라인(환경 변수·네트워크 없음), 계획의 개수·비율만 출력하고 `plan-summary.json`을 씀(`current=no`면 생성기와 다른 계획이라 종료 코드 1). 기본 프로필은 지금의 작은 글 그대로 |
| `server/backend/tests/test_judge_b6_real_size.py` | 오프라인 확인(`uv run pytest -q -m real_size tests/test_judge_b6_real_size.py -s`, 평소 `pytest`에서는 건너뜀): 로컬 mock AI로 재생 → 동결 → export → V1 Packet → 어댑터 build. 개수·바이트·ms·USD만 출력 |

오프라인 확인의 기준(로컬 mock AI): `b0_build` 0건, 전체 글뭉치 B6 wire 중앙값 22,100–27,100 B(팀원 일반 세션 중앙값 24.6 KB)·최대 36,600–40,400 B(B0 중앙값 38.5 KB 수준), 어댑터 build(+verify)의 자식 CPU 시간 ÷ 0.5 vCPU가 Runner build 한도(60초)의 3분의 1 미만(벽시계가 아니라 CPU 시간이라 다른 작업과 겹쳐도 흔들리지 않음, 한도 대비 비율을 출력), 호출 예약이 Converse 본문 바이트 공식((본문 + 256) × 입력 단가 + 2048 × 출력 단가)과 같고 셸 하한(`reserve_floor`) 이상, 세션 최악 예약(글뭉치 × 슬롯 4 × try 2) 1.50달러 이하, 가장 큰 세션에서 vendoring한 CLI(`bottom_up.py generate`)와 B0·근거 ID가 같음. 2026-11-29 작업 트리에서 중앙값 25,117 B, 최대 38,670 B, 글뭉치 19개(3·4·3·4·5), 최악 예약 1.11달러(R5)였습니다.

study에서의 차이:

- **크기는 대략값입니다.** study의 AI 답(DeepSeek V3.2 이어쓰기 후보 60–100자, 실제 모델의 다시 쓰기)이 로컬 mock보다 길어 AI 요청 맥락과 후보가 커지므로 wire가 오프라인 값보다 클 수 있습니다. 700자를 넘지 않게 690자를 넘길 타이핑은 건너뛰고(뒤따르는 오타 지우기도), 넘길 수락은 닫기로 바꾸며, 세션마다 건너뛴 수를 출력합니다. study `junhyun-review`에는 선택 다시 쓰기 버튼이 없어 선택 요청은 건너뜁니다(개수 출력). 이어쓰기 후보가 없는(`empty`) 요청도 셉니다. 분당 AI 한도(`AI_RATE_PER_MIN`, 기본 10)에 걸리면(429) 15초 기다리고 lease를 다시 잡아 이어 갑니다.
- **설정이 phase1과 다릅니다.** 팀원 phase1은 maxTokens 8192·150초·재시도 없음이었고, 워커는 운영 설정 그대로 2048·60초·기술 재시도와 추가 라운드입니다(바꾸지 않음). 그래서 잘림(`max_tokens`)과 시간 초과가 phase1보다 많을 수 있고, 그것을 이 실측으로 봅니다.
- 클라이언트 `ts`는 계획의 간격을 지금 시각에서 거꾸로 맞춰(미래 시각 없음) 넣습니다. 이벤트는 50개씩 묶어 보내고 AI 요청 전에 모두 보냅니다.

모을 지표(세션별, 모델별. `m6_stats.py`·`judge_control --show`·로그로, 판정과 글은 읽지 않음):

- 확보율: 세션마다 유효 봉인 수 ÷ 기대 슬롯(글뭉치 × 4, 5글뭉치면 20).
- 모델별 `RAW_STRICT` 통과와 `SINGLE_FENCE_NORMALIZED` 통과 수(CallRecord v2의 `dual_modes`), 정규화를 적용한 수(`normalization.applied`).
- 잘림(`stopReason` `max_tokens`) 수, 재시도(try 2)·추가 라운드(`round = "extra"`) 수.
- 호출 지연 p50/p95(모델별), 세션 큐 등록(동결)→게시 시간.
- 부분 게시(`missing` 슬롯)·deadline 마감 비율.

다시 팀원과 볼 기준(하나라도 해당하면 결과 폴더를 공유하고 B6 확대를 멈춤):

- `b0_build` 또는 `wire_drift`가 한 건이라도 있음.
- 모델별 `SINGLE_FENCE_NORMALIZED` 확보율이 50% 미만.
- 잘림이 호출의 10% 초과.
- deadline 마감이나 부분 게시가 한 건이라도 있음.

실행: `judge-m6-run.sh --profile real-size --sessions 5`(`--dry-run`으로 먼저 확인). 스크립트가 `create … --profile real-size`로 계획의 R1부터 세션을 만들고, 계획과 확인에 글뭉치 수(오프라인 3·4·3·4·5 = 19개), 최초 호출 76번·최대 152번, 위 예산 안내를 출력합니다. 워커는 세션을 하나씩 처리하고 deadline은 동결 + 300초라, 세션이 많으면 뒤 세션이 `deadline`으로 닫힐 수 있습니다(그것도 기록, 필요하면 `--sessions`를 줄여 나눠 돌림). 대기 한도 `--timeout`(기본 420초)도 세션 수에 맞춰 늘립니다.

여기서는 study에 아무것도 실행하지 않습니다. 유료 M6 실행, 새 승인 ID, 배포 때 `JUDGE_SESSION_BUDGET_USD=1.50`과 `JUDGE_METHOD`(`--judge-method judge-b6-pnoexample-2x2`, 위 3a의 순서대로 워커 먼저)는 팀장이 정합니다.

어댑터 시간(워커 이미지, `docker run --platform linux/amd64 --cpus 0.5 --memory 1g`, 2026-11-29): R5 build 10.1초, R4 3.9초, R5 wire의 validate 약 1초. Runner 한도는 build 60초·validate 15초(`tools/bottom-up-adapter.ts` `ADAPTER_TIMEOUT_MS`)이고, 한도를 넘거나 자식이 `{error}` 줄 없이 죽으면 결정적 실패가 아니라 `adapter_timeout`·`adapter_unavailable`입니다: build이면 lease를 풀고 한 번 다시 잡으며, 유료 응답 뒤의 validate이면 그 CALL을 `failed`(`b6_validate_error`)로 끝내 비용을 남기고 나머지 슬롯은 게시합니다. 다시 재려면 `M6_REAL_SIZE_DUMP=<빈 폴더> uv run pytest -q -m real_size tests/test_judge_b6_real_size.py -s`로 세션별 export와 build 요청을 남긴 뒤, 그 폴더를 워커 이미지에 읽기 전용으로 붙여 `python -I -B /srv/server/backend/judge_worker/bottom_up/adapter.py build < R5.request.json`의 시간을 잽니다(`-w`를 그 폴더로).

## 로컬 리허설(AWS·유료 호출 없음)

DynamoDB Local과 fake 워커로 같은 스크립트를 끝까지 돌려 볼 수 있습니다. 2026-11-27에 PR #99 작업 트리로 확인했습니다(세션 2개 × 글뭉치 5개, CALL 40개 `succeeded`, 신호를 받으면 `--pause`).

```bash
# server/backend에서: 새 테이블, API(포트 8093), fake 워커
export APP_ENV=local DDB_ENDPOINT_URL=http://localhost:8001 DDB_TABLE=m6-rehearsal-<임의> \
  DATA_LOCAL_DIR=/tmp/m6/blobs JUDGE_DISCLOSURE_ENABLED=true JUDGE_ENQUEUE_ENABLED=true
uv run python -m scripts.create_table
uv run uvicorn app.main:app --port 8093 &
uv run python -m scripts.judge_control --pause
JUDGE_TRANSPORT=fake JUDGE_WORK_ROOT=/tmp/m6/work uv run python -m judge_worker &
# 저장소 루트에서
M6_STUDY_TOKEN=dev-lead M6_API_BASE=http://127.0.0.1:8093/api/v1 \
  M6_DDB_TABLE=$DDB_TABLE M6_DDB_ENDPOINT=$DDB_ENDPOINT_URL server/backend/scripts/m6/judge-m6-run.sh
```

B6를 리허설하려면 API에 `JUDGE_METHOD=judge-b6-pnoexample-2x2`를 더하고, 워커에 `JUDGE_FAKE_ANSWER`(기본 `plain`, `fenced`면 mock 답을 ```` ```json ```` 펜스 하나로 감쌈. fake transport·로컬만, 그 밖의 값이나 bedrock에서는 시작 거절)를 주면 `SINGLE_FENCE_NORMALIZED` 경로(`normalization.applied`)까지 돌려 볼 수 있습니다.

로컬은 `APP_ENV=local`이라 `is_test`가 붙지 않습니다(경고가 나오는 것이 정상). 로컬 엔드포인트에는 `cowrite-pilot`·`cowrite-study` 테이블 이름을 쓸 수 없고, 정리 명령의 `DATA_BUCKET`은 비워 둡니다.
