# whomadethis server SPEC

> 공용 백엔드 `server/`의 설계 문서입니다. 팀장과 AI 에이전트(Claude Code, Codex)가 읽습니다.
> **팀원(변형 작업)은 이 문서를 읽지 않아도 됩니다.** 사람용 소개는 루트 `README.md`, 팀원 안내는 `editor/variants/AGENTS.md`입니다.
> **참고 문서입니다.** 작업 규칙과 정해 둔 결정은 저장소 루트 `AGENTS.md`가 우선합니다. 이 문서와 코드(`server/backend/app/`)가 다르면 코드를 기준으로 이 문서를 고칩니다.
> **7장 공통 계약은 `editor/docs/SPEC.md` 7장과 같은 글입니다.**
> 문서 안의 경로는 `server/` 기준입니다(예: `backend/app/main.py` → `server/backend/app/main.py`). `.github/`만 저장소 루트에 있습니다.

**아직 없는 것 (배포 단계)** — 설계는 이 문서에 있지만 코드는 아직 없습니다. 해당 절 제목과 항목에 `(배포 단계)`로 표시합니다.

- AWS 연동: S3(로컬은 파일), SSM 토큰(로컬은 개발 토큰·환경 변수), Bedrock(로컬은 mock), CloudFront, 비밀 헤더(`X-Origin-Verify`) 검사
- ECS 배포: `taskdef.template.json`, 배포 워크플로, `scripts/smoke.py`. `backend/Dockerfile`은 있음(처음 태스크 정의에 쓸 이미지용, 로컬에서 health 200 확인)
- AWS에 인프라 실제 구축(10장 I0). Terraform 코드(`infra/`, 사용법은 `infra/README.md`)는 있지만 `plan`·`apply` 전이고, 팀원별 배포 역할(`deploy-variant-<팀원>`, 4.6)은 코드에 아직 없습니다
- 기계가 읽는 계약 폴더 `server/contract/`와 두 SPEC 7장을 비교하는 `spec-sync-check.yml`

로컬 범위 안에서 아직 만들지 않은 몇 가지는 그 자리에 `(아직 없음)`으로 표시합니다.

## 0. 작업 규칙 (에이전트용)

- 진행 방식(계획 한 번 승인 → 요청 범위를 끝까지 구현, 정해지지 않은 것은 기본값으로 정하고 기록)은 루트 `AGENTS.md` 1장을 따릅니다. 완료 기준은 테스트로 확인합니다.
- `infra/`(Terraform)는 팀장이 관리합니다. 요청이 없으면 수정하지 않습니다. 4장은 인프라가 지켜야 할 계약이며, 코드는 4장의 값만 환경 변수로 받습니다.
- 사용자 ID에 실제 사람 이름을 쓰지 않습니다. 팀원은 `member1`~`member4`, 팀장은 `lead`. 예외: 변형 이름은 `<만든 사람>-<아이디어>`(예: `seung-wmt`)로 만든 사람이 정한 이름을 쓸 수 있고, 세션 기록(`variant`)에 남습니다(루트 `AGENTS.md` 2장).
- 비밀 값(토큰, 헤더 값 등)을 코드나 저장소에 넣지 않습니다.
- **연구 데이터 원칙:** 기록이 의심스러우면 조용히 정상 처리하지 않습니다. 거절하거나, 저장하되 세션에 무결성 표시(`integrity_flags`)를 남깁니다.
- 테스트를 실행하지 않았거나 실패한 항목을 "완료"로 보고하지 않습니다.

## 1. 목적과 범위

인간-AI 공동 글쓰기에서 작성·수정 이력과 사용자의 자기 기여도 평가를 비교하는 연구용 에디터의 백엔드입니다. 두 단계에 씁니다.

- **파일럿 단계:** 팀원들이 각자 만든 에디터 변형(variant)을 서로 써 보고 최종 에디터를 고릅니다. 모든 변형이 이 백엔드 하나를 공유합니다.
- **본 연구 단계:** 참여자가 최종 에디터로 글을 씁니다.

두 단계는 기간이 겹칠 수 있어, AWS에서는 같은 코드로 서로 완전히 분리된 환경 두 벌(`pilot`, `study`)을 씁니다(4장). 파일럿에서 무엇을 바꿔도 본 연구 환경은 바뀌지 않습니다.

이 백엔드가 하는 일:

1. 팀원 토큰 인증과 세션별 권한 확인
2. 편집 이벤트 저장: 순서 검증, 중복 방지, 단일 작성자(탭) 보장
3. 문서 스냅샷 저장과 해시 기록(로컬은 파일, 배포 단계에서는 S3)
4. AI 버튼 요청 처리: 세션 시작 시 고정한 `buttons.yaml`로 프롬프트를 만들고 모델을 호출하며(로컬은 mock, 배포 단계에서는 Bedrock), 요청·응답을 서버가 직접 기록. 바꾸기(replace), 카드(panel), 이어쓰기 후보(continue) 세 방식
5. 제출된 글의 **임시 텍스트 출처 기반 지표** 계산(검증된 기여도 측정이 아님)
6. 자기평가 설문(PRE/POST) 저장
7. 본 연구 참가자의 동의와 글쓰기 방식 선택 기록(5.15, 계약 2.26.0)

**범위 밖(본 연구 준비에서 따로 설계):** 정식 IRB 동의서(본 연구는 비공식 연구, 6.4), 정식 설문, 보상 배분, 관리자 페이지, 실험 조건 배정, ECS Gateway.

## 2. 저장소 구조

```text
server/
├── CLAUDE.md                    # 한 줄: @AGENTS.md
├── AGENTS.md                    # server 규칙 + 실제로 확인한 실행 명령
├── docs/SPEC.md                 # 이 문서
├── docker-compose.yml           # DynamoDB Local (포트 8001, 데이터는 server/.dynamodb-data/)
└── backend/
    ├── pyproject.toml, uv.lock  # uv
    ├── app/
    │   ├── main.py              # 앱 생성, 미들웨어(계약 버전·1 MB·CORS), health, 라우터 등록
    │   ├── config.py            # pydantic-settings, CONTRACT_VERSION, BACKEND_VERSION
    │   ├── auth.py              # 토큰 → member_id (로컬 개발 토큰 포함)
    │   ├── deps.py              # 세션 META 읽기, writing·lease 확인
    │   ├── errors.py            # 7.4 에러 형식
    │   ├── hashing.py           # RFC 8785 해시, 초기 문서
    │   ├── store.py             # DynamoDB 접근, 키 규칙
    │   ├── blobs.py             # 큰 데이터 저장(로컬 파일 DATA_LOCAL_DIR), 바이트 그대로 읽기 read_bytes(5.14)
    │   ├── buttons.py           # buttons.yaml 로딩·검증·공개 필드
    │   ├── mock_ai.py           # mock 응답 (5.9)
    │   ├── continuation.py      # continue 후보 정리 (5.7.1)
    │   ├── metrics.py           # 7.6 순수 함수
    │   ├── protocols.py         # 키워드 프로토콜·제출 글자 수 정책 표 (5.6, 7.1)
    │   ├── chapter_study.py     # Chapter v2 역할 배정·연구 META (5.6)
    │   ├── judge_disclosure.py  # Judge 공개 배정·결과·영수증 (5.13)
    │   ├── judge_job.py         # Judge 자동 실행 JOB·대기·진행률 (5.13, 6.1, 계약 2.28.0)
    │   ├── form_probe.py        # review 버튼 {{form}} 분류 호출 form-probe-v1 (5.7.3)
    │   ├── solo_instructions.py # 단독 초안 {{instructions}} 인용 빼기 quote-strip-v1 (5.7.3)
    │   ├── research_viewers.py  # RESEARCH_VIEWERS 목록 검사 (5.14. 의존성이 없어 배포 스크립트 render_taskdef.py도 씀)
    │   ├── study_variants.py    # STUDY_VARIANTS 목록 검사 (5.6, 계약 2.25.0. 의존성이 없어 render_taskdef.py도 씀)
    │   ├── consent_version.py   # 동의 버전 형식·승인된 동의문 표 APPROVED_CONSENTS·REQUIRED_CONSENT_VERSION·STUDY_TEST_MEMBERS 검사 (5.15, 계약 2.26.0. 의존성이 없어 render_taskdef.py도 씀)
    │   └── routes/              # sessions(me·세션·doc·buttons·lease·snapshots·submit), events, ai(요청·한도·기록 조회), surveys(PRE·metrics·POST, 저장된 PRE·POST 읽기), research(공유용 연구 대시보드 스냅샷 읽기, 5.14), participant(참가자 동의·온보딩, 5.15), display(서버가 기록하는 화면 표시, 5.16), chapters(Chapter 리뷰), review(기준선·작성 후 이벤트 리뷰), models(파일럿 모델 선택 목록)
    ├── scripts/                 # create_table, show_session, export(+export_protocols), reconcile, verify_apply(5.11), usage_report, issue_tokens(배포 환경 토큰 발급), withdraw_member(참가자 탈퇴·삭제, 6.4), publish_judge·judge_converse(5.13), judge_control·judge_cancel(Judge 워커 일시 정지·일 상한·상태·취소, 6.1·6.4), render_taskdef(pilot·study 태스크 정의), smoke(배포 환경 점검) (`uv run python -m scripts.<이름>`). `m6/`: Judge 워커 유료 실측 M6 도구(팀장 전용, `judge-m6-run.sh`·`m6_stats.py`·README, 짝인 API 클라이언트는 `editor/scripts/m6-client.mts`)
    ├── judge_worker/            # Judge 워커 셸(study 전용, 계약 2.29.0, 셸 설계 초안 2–6절): __main__(`python -m judge_worker [--once | --check]`, `--check`는 설정만 확인), config(설정·모델 허용 목록 대조), queue(큐 주기·잡기), session(lease 하나의 상태 기계), runner_ipc(Node 자식 ipc-v1), calls(invoke 관문·유료 호출·stop 뒤 응답 hook), transport(converse·예외 매핑, FakeTransport는 로컬만), ddb(결과 분류·classify_loss), publish(대사·게시·무료 닫기), obs(JSON 한 줄 로그), clock(주입 가능한 시계), bottom_up(계약 2.30.0, B6 방법: `handoff/`는 팀원이 동결한 B0/B6 Python·계약·P-noexample 지시문·phase1 golden을 바이트 그대로 vendoring한 것(수정 금지, `VENDOR.json`·`vendor_check.py`로 고정, `README.md`), `adapter.py`(`python -I -B adapter.py build|validate|selftest`, Node Runner가 부르는 얇은 어댑터))
    └── tests/                   # pytest (DynamoDB Local 사용, 테스트용 테이블을 만들고 지움), fixtures/buttons.yaml
```

저장소 루트 `.github/`: `workflows/check.yml`(에디터 검사, 연구 대시보드 검사, 서버 `ruff`·`pytest`. PR과 `main` push 모두 바뀐 곳만. editor SPEC 9장), `CODEOWNERS`.

**배포 단계에서 더하는 것 (배포 단계)**

```text
server/
├── contract/                    # 공통 계약의 기계 판독 원본 (7장을 옮김)
│   ├── CONTRACT_VERSION
│   ├── openapi.json             # FastAPI에서 생성, 커밋함
│   ├── schemas/                 # event, buttons, prov-mark, metrics 의 JSON Schema
│   └── fixtures/
│       ├── events/              # 정상·중복·간격·충돌 배치 예시
│       ├── prov/                # 7.5 사례별 ProseMirror JSON
│       ├── metrics/             # 7.6 입력 문서 → 기대 결과 (SDK 테스트도 이 폴더를 직접 읽음)
│       └── hash/                # 7.1 정규화·해시 기대값
├── backend/
│   ├── Dockerfile               # 있음. target api·worker(Judge 워커), 저장소 루트 컨텍스트(루트 .dockerignore). 코드를 /srv/server/backend에 둠(config.py가 저장소 루트를 세 단계 위로 찾음). worker는 번들에 V1·P-noexample 지시문을 함께 넣고 vendoring한 `judge_worker/bottom_up/`을 복사한 뒤 `adapter.py selftest`를 빌드 때 돌림(계약 2.30.0)
│   ├── taskdef.template.json    # ECS 태스크 정의 원본 (API, 배포가 채움, 3.2)
│   ├── taskdef.judge-worker.template.json  # Judge 워커 태스크 정의 원본 (study만, render_taskdef --service judge-worker)
│   ├── app/                     # + 비밀 헤더 미들웨어, Bedrock 호출(클라이언트 주입), 동시 호출 세마포어
│   └── scripts/
│       ├── export_contract.py   # openapi.json 생성 + 스키마 검사
│       └── smoke.py             # 배포 환경 smoke test
└── infra/                       # Terraform, 팀장 관리 (에이전트 수정 금지). 코드는 있음, apply 전

.github/workflows/               # 저장소 루트. paths 필터로 server/** 만
├── backend-deploy.yml           # (2026-11-27부터 실행 안 함) main push: 이미지(SHA 태그) → 새 태스크 정의 → ECS 배포. 지금은 팀장 로컬 스크립트, 3.2
├── spec-sync-check.yml          # 모든 push·PR: 두 SPEC의 7장 동일 여부, 계약 버전 확인
└── infra-ci.yml                 # infra/ 변경 시: terraform fmt -check, validate, plan
```

## 3. 기술 스택과 배포 방식

### 3.1 버전

| 항목 | 버전/도구 | 비고 |
|---|---|---|
| Python | 3.14 | |
| 패키지 관리 | uv (lock 고정) | |
| 웹 | FastAPI + uvicorn | 로컬 포트 8010(8000은 이 컴퓨터의 다른 프로젝트가 사용) |
| 설정 | pydantic-settings | |
| AWS SDK | boto3 | 로컬은 DynamoDB만 사용 |
| YAML | PyYAML | buttons.yaml |
| 해시 | rfc8785 | 7.1 |
| 테스트 | pytest, httpx(FastAPI TestClient), DynamoDB Local(docker) | 로컬은 S3 대신 파일, SSM 대신 환경 변수라 moto를 쓰지 않음. moto(S3·SSM)는 배포 단계 |
| Lint | ruff | |
| 컨테이너 | `python:3.14-slim`, 포트 8000, non-root | 배포 단계 |
| 리전 | `ap-northeast-2` | |

### 3.2 ECS 배포 방식과 Terraform 책임 경계 (배포 단계)

**선택: Git commit SHA 이미지 태그 + 배포마다 새 태스크 정의 리비전 등록.**

| 방식 | 재현성 | 롤백 | 판단 |
|---|---|---|---|
| 같은 태그(`latest`) + force new deployment | 낮음(태그가 가리키는 이미지가 바뀜) | 어려움 | 쓰지 않음 |
| SHA 태그 | 높음 | 이전 SHA로 재배포 | 채택 |
| 이미지 digest | 가장 높음 | 가능 | 태스크 정의에는 SHA 태그를 쓰고, digest는 배포 기록에 남김 |
| 새 태스크 정의 리비전 | 리비전별로 설정까지 고정 | 이전 리비전 지정 | 채택 |

- ECR 저장소는 **태그 변경 불가(immutable)**.
- **지금(2026-12-05):** 본 연구가 끝났고 파일럿 환경은 미리보기와 함께 운영을 마치고 내렸습니다(`terraform destroy` 완료, `envs/pilot` 코드는 기록). 저장소는 공개입니다. 파일럿 워크플로 4개(`backend-deploy`·`deploy-variants`·`deploy-preview`·`cleanup-preview`)는 자동 트리거를 지워 `workflow_dispatch`만 남긴 기록입니다. 배포 값(`terraform output -json env`)은 팀장 PC의 로컬 파일(저장소 밖 `env-outputs/pilot.json`·`study.json`)에 두어 로컬 스크립트가 읽고, 워크플로(`deploy-study.yml`)는 같은 내용의 저장소 시크릿(`STUDY_ENV_OUTPUTS`, 한 줄 JSON)을 읽으며 계정 ID·버킷·ALB·배포 ID를 로그에서 가립니다. 저장소 변수 `PILOT_ENV_OUTPUTS`·`STUDY_ENV_OUTPUTS`는 지웠습니다(변수는 공개 로그에 그대로 찍힘). 아래 "배포 주체"는 파일럿을 운영하던 때의 기록입니다.
- **배포 주체(파일럿 운영 때):** 2026-11-27부터 파일럿 배포에는 GitHub Actions를 쓰지 않습니다(무료 사용량 종료. 본 연구는 2026-12-01부터 릴리즈 태그와 `deploy-study.yml`). 서버·변형·미리보기 배포는 모두 팀장 PC의 로컬 배포 스크립트(저장소 밖, 팀장 전용. 파일럿 `deploy-local.sh`, 본 연구 `deploy-study.sh`)가 팀장의 `aws login` 자격 증명으로 합니다. `.github/workflows/backend-deploy.yml`·`deploy-variants.yml`·`deploy-preview.yml`·`cleanup-preview.yml`은 지우지 않고 남겨 두며, 로컬 스크립트가 같은 단계를 따릅니다. 파일의 트리거(`on:` main push·`preview/**` push·브랜치 삭제)와 인프라의 OIDC 배포 역할은 그대로라, 팀장이 저장소에서 꺼 두었습니다: `gh workflow disable backend-deploy`·`deploy-variants`·`deploy-preview`·`cleanup-preview`(2026-11-27, `gh workflow list --all`에서 모두 `disabled_manually`). PR 검사 `check`는 켜져 있습니다. 다시 켜진 채 사용량이 생기거나 요금제가 바뀌면 main에 합칠 때 로컬 배포와 같은 ECS 서비스·S3 경로에 두 배포가 겹치고, `preview/**` push는 editor SPEC 8.7의 팀장 확인·보관 태그 없이 브랜치 코드를 배포합니다. 다시 켜려면 로컬 스크립트와 겹치지 않게 먼저 정합니다. 배포 값은 2026-12-05까지 GitHub 저장소 변수(`PILOT_ENV_OUTPUTS` 등, 4.7)를 `gh variable get`으로 읽었습니다.
- **서버 배포 순서(로컬 스크립트):** `origin/main`과 같은 깨끗한 `main` 체크아웃에서만 → 이미지 빌드·push(`:<git_sha>`, 이 커밋의 이미지가 이미 있으면 다시 빌드하지 않고 그대로 씀) → `scripts/render_taskdef.py`로 `taskdef.template.json`에 이미지·환경값 채움 → 새 리비전 등록 → `update-service` → 안정화 대기(`aws ecs wait services-stable` 뒤 rollout이 `COMPLETED`인지 확인, 자동 롤백이면 실패) → `/api/v1/health`의 `git_sha`가 배포한 커밋인지 확인. 배포 전에 최근 30분 사용 현황을 읽기만 해서 보여 주고 묻습니다.
- 컨테이너 환경 변수 `GIT_SHA`로 커밋을 주입하고, `/api/v1/health`의 `git_sha`와 세션 META·AI REQ·METRICS의 `server_git_sha`(계약 2.27.0, 5.16)에 남깁니다. `backend_version`은 어디서나 코드 상수 `BACKEND_VERSION`(4.7)이라 배포를 구분하지 못합니다.
- **롤백·재배포:** 롤백은 팀장이 이전 태스크 정의 리비전으로 `aws ecs update-service --task-definition <family>:<리비전>`을 실행합니다. 저장소 변수만 바꿨을 때의 재배포는 로컬 스크립트의 서버 배포를 다시 돌립니다(같은 커밋의 이미지는 ECR 태그가 immutable이라 다시 빌드하지 않고 그대로 쓰고, 현재 저장소 변수로 새 리비전을 만듦). 예전 설계의 `workflow_dispatch`(`rollback`·`redeploy`)는 Actions와 함께 쓰지 않습니다.

| 대상 | 소유 |
|---|---|
| ECS 클러스터, 서비스(이름·네트워크·desired count·ALB 연결), IAM 역할, 로그 그룹, ECR 저장소 | Terraform |
| 태스크 정의 리비전(이미지, 환경 변수, 시크릿 참조, CPU/메모리) | 팀장 로컬 배포 스크립트 (`taskdef.template.json` + `render_taskdef.py`. 2026-11-26까지는 GitHub Actions) |
| 최초 부트스트랩 태스크 정의 1개 | Terraform이 만들고, 서비스에 `lifecycle { ignore_changes = [task_definition] }` 설정 |

Terraform은 서비스가 쓰는 태스크 정의를 바꾸지 않습니다. 다만 부트스트랩 태스크 정의 리소스 자체는 계속 Terraform이 관리하므로, 그 입력(`bootstrap_image_tag` 등)을 바꾸면 apply가 같은 family에 새 리비전을 만듭니다(서비스는 그 리비전으로 바뀌지 않음). 그래서 처음 apply 뒤에는 부트스트랩 입력을 바꾸지 않고, CPU/메모리 변경도 `taskdef.template.json`에서 합니다.

**변경 예시: 무엇을 바꿀 때 어떤 파일을 고치나**

| 바꾸려는 것 | 고칠 파일 | 반영 |
|---|---|---|
| 컨테이너 CPU·메모리 | `backend/taskdef.template.json` | main에 합친 뒤 로컬 서버 배포 → 새 리비전 |
| 일반 환경 변수(예: `LLM_TIMEOUT_SEC`) | `backend/taskdef.template.json` | main에 합친 뒤 로컬 서버 배포 → 새 리비전 |
| `BEDROCK_MODEL_ID` | GitHub 저장소 변수(파일럿 `PILOT_BEDROCK_MODEL_ID`, 로컬 스크립트가 읽어 `render_taskdef.py`에 넘김). 새 모델이면 먼저 `infra/envs/<env>/main.tf`의 `bedrock_model_arns`에 모델·추론 프로필 ARN을 넣고 `terraform apply`(태스크 역할의 호출 권한) | apply 뒤 로컬 서버 배포로 재배포 |
| 새 시크릿 | ① `infra/`에 Secrets Manager 리소스와 실행 역할 권한 → `terraform apply` ② `taskdef.template.json`의 `secrets`에 ARN 추가 | ①을 먼저, ②는 그다음 로컬 서버 배포 |
| 서브넷, 보안 그룹, ALB 연결 | `infra/` (`aws_ecs_service`) | `terraform apply` |
| desired count | 만들 때만 `infra/`(1). 그 뒤는 팀장의 실험 회차별 정적 조정(4.10) | `aws ecs update-service --desired-count` |
| 배포 회로 차단기 | `infra/` (`deployment_circuit_breaker`) | `terraform apply` |
| 롤백·재배포 | 팀장: 롤백은 `aws ecs update-service`로 이전 리비전, 재배포는 로컬 서버 배포(같은 이미지, 현재 저장소 변수) | Terraform은 `task_definition`을 무시하므로 충돌 없음 |

- `ignore_changes = [task_definition, desired_count]`는 `aws_ecs_service`의 이 두 속성에만 적용합니다. 서비스의 나머지 속성(네트워크, 로드밸런서, 회로 차단기)은 계속 Terraform이 관리합니다.
- 부트스트랩 태스크 정의는 Terraform의 `aws_ecs_task_definition`(family `cowrite-<env>-api`, 환경마다 하나)으로 만들고, 배포(지금은 로컬 스크립트)도 같은 family에 새 리비전을 등록합니다. 태스크 정의 리비전은 등록 후 바뀌지 않으므로 Terraform이 관리하는 첫 리비전은 그대로 남고, 서비스는 `task_definition`을 무시하므로 plan에 차이가 나오지 않을 것으로 예상합니다. **[I0에서 배포 후 `terraform plan`으로 확인]**
- 배포가 쓰는 실행 역할·태스크 역할 ARN, 로그 그룹 이름은 Terraform output(`terraform output -json env`)을 팀장 PC의 로컬 파일(저장소 밖 `env-outputs/pilot.json`·`study.json`)에 두고 로컬 스크립트가 읽습니다(워크플로는 같은 내용의 저장소 시크릿. 2026-12-05까지는 저장소 변수 `PILOT_ENV_OUTPUTS`).
- 오토스케일링은 쓰지 않습니다. desired count는 팀장만 실험 회차 전후에 바꾸고(4.10) Terraform은 무시하므로 둘이 충돌하지 않습니다.
- 배포는 팀장 한 사람이 PC에서 한 번에 하나씩 돌립니다(Actions를 쓰던 때는 `concurrency: { group: backend-deploy, cancel-in-progress: false }`).

## 4. 인프라 계약 (배포 단계)

팀장이 Terraform으로 구축합니다. 같은 코드(`infra/modules/cowrite-env`)로 파일럿(`infra/envs/pilot`)과 본 연구(`infra/envs/study`) 환경을 따로 만들고, 리소스 이름은 모두 `cowrite-<env>-…`입니다. 계정에 하나만 있는 GitHub OIDC 공급자와 월 예산은 `infra/account`에서 한 번 만듭니다. 사용 순서는 `infra/README.md`. 모든 리소스는 `hashicorp/aws` provider로 만듭니다(provider 최소 버전은 `aws_cloudfront_vpc_origin` 지원 버전 이상, `infra/`에서 고정). 수동 작업은 **Terraform state 버킷 최초 생성**과 **SSM 토큰 값 입력(데이터)** 두 가지뿐입니다.

### 4.1 구성

```text
브라우저 ──HTTPS──> CloudFront (기본 도메인 *.cloudfront.net)
   ├─ /v/*   → S3 사이트 버킷 (OAC, REST 엔드포인트)  + CloudFront Function(viewer-request)
   └─ /api/* → VPC origin → 내부(internal) ALB → ECS Fargate Service 1개
                                    └─ 태스크: Bedrock, DynamoDB, S3, SSM 호출
```

### 4.2 리소스와 Terraform 지원

| 리소스 | Terraform 리소스 | 비고 |
|---|---|---|
| CloudFront 배포 | `aws_cloudfront_distribution` | 기본 도메인, `default_root_object = "index.html"`(루트에는 올리지 않으므로 `/`는 404. 없으면 `/`가 버킷 키 목록을 돌려줌) |
| S3 OAC | `aws_cloudfront_origin_access_control` | 서명 always, sigv4 |
| URI 재작성 함수 | `aws_cloudfront_function` (`cloudfront-js-2.0`) | 4.4 |
| 응답 헤더(CSP 등) | `aws_cloudfront_response_headers_policy` | `/v/*`에 연결, 4.3 |
| VPC origin | `aws_cloudfront_vpc_origin` | 내부 ALB 연결(provider 5.82 이상) |
| 캐시·오리진 요청 정책 | `data "aws_cloudfront_cache_policy"`, `data "aws_cloudfront_origin_request_policy"` | Managed 정책 참조 |
| 사이트 버킷 | `aws_s3_bucket` + public access block + 버킷 정책(OAC) + versioning | `s3:GetObject`, `s3:ListBucket`(없는 경로를 404로) |
| 설정 버킷 | `aws_s3_bucket` + versioning | `config/<variant>/buttons.yaml` |
| 데이터 버킷 | `aws_s3_bucket` + versioning + SSE-S3 + public access block | 스냅샷·대용량 원문. `research/`는 팀장이 올리는 공유용 연구 대시보드 스냅샷(6.2, 태스크 역할은 읽기만) |
| S3 수명 주기 | `aws_s3_bucket_lifecycle_configuration` | 사이트 버킷 이전 버전 7일, 설정·데이터 버킷 이전 버전 30일 후 삭제(현재 버전은 삭제하지 않음) |
| DynamoDB | `aws_dynamodb_table` | `cowrite-<env>`(`cowrite-pilot`, `cowrite-study`), PAY_PER_REQUEST, `PK`/`SK`, `point_in_time_recovery { enabled = true }`, `ttl { attribute_name = "expires_at", enabled = true }`(요청 한도 카운터용), `deletion_protection_enabled = true`(destroy·교체로 기록이 지워지지 않게) |
| VPC | `aws_vpc`, 서브넷(퍼블릭 2, 프라이빗 2), `aws_internet_gateway`, 라우트 | NAT 없음. VPC origin은 IGW가 있는 VPC를 요구 |
| ALB | `aws_lb`(`internal = true`, 프라이빗 서브넷), `aws_lb_listener`(HTTP 80), `aws_lb_listener_rule`, `aws_lb_target_group`(target_type `ip`) | 4.5 |
| 보안 그룹 | `aws_security_group` ×2 + `aws_vpc_security_group_ingress_rule` | 4.5 |
| ECS | `aws_ecs_cluster`, `aws_ecs_service`, 부트스트랩 `aws_ecs_task_definition` | 태스크는 퍼블릭 서브넷 + public IP(아웃바운드용), 인바운드는 ALB SG만. `deployment_circuit_breaker { enable = true, rollback = true }` |
| ECR | `aws_ecr_repository` | immutable tags. 정리 규칙 없음(이전 리비전으로 롤백할 때 이미지가 남아 있게) |
| SSM 토큰 | `aws_ssm_parameter` (SecureString) | `lifecycle { ignore_changes = [value] }`, 값은 팀장이 입력 |
| 비밀 헤더 | `aws_secretsmanager_secret` + `aws_secretsmanager_secret_version` + `random_password` | CloudFront origin custom header와 ALB 규칙에 같은 값. 복구 기간은 변수 `secret_recovery_window_days`: 파일럿 0일(지운 뒤 같은 이름으로 다시 만들 수 있게), 본 연구 기본 30일 |
| GitHub OIDC | `aws_iam_openid_connect_provider`, `aws_iam_role`, `aws_iam_role_policy` | 4.6 |
| 로그 | `aws_cloudwatch_log_group` | 보존 30일 |
| 비용 알림 | `aws_budgets_budget` | 월 예산, 50%·80%·100% 이메일 알림(4.10) |

`random_password`는 `hashicorp/random` provider입니다. 비밀 값은 state에 남으므로 state 버킷은 암호화·접근 제한합니다.

### 4.3 CloudFront 동작

| 경로 | 오리진 | 캐시 정책 | 오리진 요청 정책 | 응답 헤더 정책 | 메서드 | 함수 |
|---|---|---|---|---|---|---|
| `/api/*` | VPC origin(ALB) | Managed-CachingDisabled | Managed-AllViewerExceptHostHeader | 없음 | GET, HEAD, OPTIONS, PUT, POST, PATCH, DELETE | 없음 |
| `/v/*` | S3(OAC) | Managed-CachingOptimized | 없음 | `cowrite-variant-headers` | GET, HEAD | `rewrite-index` |
| `/onboarding*` | S3(OAC) | Managed-CachingOptimized | 없음 | `cowrite-variant-headers` | GET, HEAD | `rewrite-index` (본 연구 공통 온보딩) |
| 기본(`*`) | S3(OAC) | Managed-CachingOptimized | 없음 | `cowrite-variant-headers` | GET, HEAD | 없음 (루트는 쓰지 않음) |

- `/api/*`에서 `Authorization`이 전달되는 근거: 캐싱을 끈 경우 AllViewer·AllViewerExceptHostHeader 오리진 요청 정책으로 Authorization 헤더를 전달할 수 있습니다(AWS re:Post 지식 센터).
- `/api/*` 오리진에 custom header `X-Origin-Verify: <secret>`.
- viewer protocol: `redirect-to-https`.
- **배포 전역 custom error response는 쓰지 않습니다.** 배포 전체에 적용되어 `/api` 오류 응답까지 바뀔 수 있기 때문입니다. 없는 정적 경로는 S3의 404 응답을 그대로 돌려줍니다.
- 연구 대시보드 화면 틀(사이트 버킷 `dash/`, 5.14)은 따로 동작을 두지 않고 기본(`*`) 동작으로 나갑니다. `rewrite-index`가 붙지 않으므로 `/dash/index.html`로 열고(`/dash/`는 404), 변형과 같은 응답 헤더 정책(CSP)이 붙습니다. 기본 동작도 캐시하므로 화면 파일을 다시 올리면 `/dash/*`를 무효화합니다. 이 경로에는 화면 틀만 올리고 데이터는 올리지 않습니다.
- `cowrite-variant-headers`(응답 헤더 정책):
  - `Content-Security-Policy: default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; font-src 'self' data:; frame-ancestors 'none'; form-action 'self'; base-uri 'self'`
  - `X-Content-Type-Options: nosniff`, `Referrer-Policy: same-origin`
  - 목적: 변형 코드가 토큰이나 글을 **외부 서버로 보내는 것**을 브라우저 단에서 막습니다(`connect-src`, `img-src`, `form-action`). 같은 origin 안에서 다른 팀원 토큰을 읽는 것은 막지 못합니다(editor SPEC 5.11).
  - `script-src`에 `'unsafe-inline'`이 있는 이유: Next.js 정적 export는 하이드레이션용 인라인 스크립트를 만들고, 정적 파일에는 요청마다 다른 nonce를 넣을 수 없기 때문입니다. **[V3에서 실제 빌드로 CSP 위반이 없는지 확인]**

### 4.4 정적 라우팅 (`rewrite-index` 함수)

CloudFront의 default root object는 배포 루트에만 적용되고 하위 디렉터리에는 적용되지 않으므로, 하위 경로의 `index.html`은 함수로 붙입니다.

```js
// cloudfront-js-2.0, viewer-request, /v/* 에 연결
function handler(event) {
  var req = event.request;
  var uri = req.uri;
  if (uri.endsWith('/')) {
    req.uri = uri + 'index.html';
    return req;
  }
  var last = uri.substring(uri.lastIndexOf('/') + 1);
  if (last.indexOf('.') === -1) {
    // 확장자 없는 경로는 슬래시를 붙여 301 (Next.js trailingSlash: true와 일치)
    var qs = Object.keys(req.querystring).map(function (k) {
      var v = req.querystring[k];
      return k + (v.value !== '' ? '=' + v.value : '');
    }).join('&');
    return {
      statusCode: 301,
      statusDescription: 'Moved Permanently',
      headers: { location: { value: uri + '/' + (qs ? '?' + qs : '') } }
    };
  }
  return req;
}
```

- S3 키 구조: `v/<variant>/index.html`, `v/<variant>/404.html`, `v/<variant>/_next/static/...`.
- 캐시 헤더(업로드 시 지정): `*.html` → `Cache-Control: no-cache`, `_next/static/*` → `public, max-age=31536000, immutable`.
- 함수 코드는 `infra/modules/cowrite-env/functions/rewrite-index.js`에 두고, 단위 테스트를 `infra/modules/cowrite-env/tests/rewrite-index.test.mjs`(Node 내장 test runner)로 둡니다. `infra/`를 바꾼 PR에서 CI가 이 테스트와 `terraform fmt -check`·`validate`(`-backend=false`, AWS 접속 없음)를 돌립니다. 배포 후 `aws cloudfront test-function`으로 한 번 더 확인합니다.

**캐시 무효화를 쓰지 않는 이유:** HTML은 `no-cache`라 CloudFront가 길게 캐시하지 않고(Managed-CachingOptimized의 최소 TTL만큼만), `_next/static/*` 파일은 이름에 내용 해시가 들어가 새 배포가 기존 파일을 덮어쓰지 않습니다. 따라서 변형 배포에 무효화가 필요 없고, 팀원 배포 역할에서 `cloudfront:CreateInvalidation` 권한을 뺍니다(4.6). 긴급할 때는 팀장 역할로만 무효화합니다. **[V3에서 배포 직후 새 HTML이 보이는 데 걸리는 시간 확인]**

### 4.5 ALB와 우회 차단 (다층 방어)

1. **내부 ALB + VPC origin:** ALB는 `internal = true`로 프라이빗 서브넷에 두며 공인 IP가 없습니다. CloudFront는 VPC origin이 만드는 서비스 관리 ENI로 프라이빗 연결을 합니다. 커스텀 도메인이 없어 ALB용 인증서를 만들 수 없으므로 CloudFront→ALB는 HTTP(80)이며, 이 구간은 AWS 네트워크 안을 지납니다.
2. **ALB 보안 그룹:** 인바운드 TCP 80, 소스는 **CloudFront 관리형 prefix list `com.amazonaws.global.cloudfront.origin-facing`**. AWS 문서의 Option 1이며 VPC origin을 만들기 전에도 설정할 수 있어 Terraform 생성 순서 문제가 없습니다.
   - Terraform: `data "aws_ec2_managed_prefix_list" "cloudfront" { name = "com.amazonaws.global.cloudfront.origin-facing" }` → `aws_vpc_security_group_ingress_rule { prefix_list_id = data.aws_ec2_managed_prefix_list.cloudfront.id, from_port = 80, to_port = 80, ip_protocol = "tcp" }`.
   - Option 2(CloudFront가 만드는 `CloudFront-VPCOrigins-Service-SG`만 허용)는 더 좁지만, 이 보안 그룹은 VPC origin 생성 후에야 생기고 AWS가 관리하므로 Terraform에서 생성 순서에 의존하게 됩니다. 지금은 두 환경 모두 Option 1을 쓰고, 본 연구 환경에 참여자를 받기 전에 전환을 검토합니다. 이 이름으로 시작하는 보안 그룹을 직접 만들지 않습니다.
   - prefix list는 보안 그룹 규칙 할당량을 여러 개 차지합니다. ALB SG에는 이 규칙 하나만 둡니다. **[I0에서 할당량 확인]**
   - 태스크 SG: 인바운드 TCP 8000, 소스는 ALB SG만. 아웃바운드 전체(Bedrock·DynamoDB·S3·SSM·ECR 호출).
3. **ALB 리스너 규칙:** `X-Origin-Verify` 헤더 값이 일치하면 대상 그룹으로 전달, 기본 동작은 `fixed-response 403`.
4. **FastAPI 미들웨어:** 같은 헤더를 다시 검사(5.2).
5. **FastAPI 인증:** 토큰과 세션 소유자 확인(5.1). 비밀 헤더는 인증이 아니며, 사용자 인증과 세션별 권한은 항상 FastAPI가 검사합니다.

- **VPC 요건:** VPC에 인터넷 게이트웨이가 있어야 하고, ALB가 있는 프라이빗 서브넷에 CloudFront 서비스 ENI용 가용 IPv4 주소가 있어야 합니다.
- **생성·삭제 순서:** ALB → `aws_cloudfront_vpc_origin`(`vpc_origin_endpoint_config.arn` = ALB ARN, `origin_protocol_policy = "http-only"`, `http_port = 80`) → `aws_cloudfront_distribution`(`origin.vpc_origin_config.vpc_origin_id`, `domain_name`은 스키마상 필요한 값). 삭제는 Terraform 의존성에 따라 역순이며, VPC origin은 배포에서 분리된 뒤에 지워집니다.
- **노출 확인(smoke):** ALB DNS 이름이 사설 IP로만 해석되는지, 인터넷에서 연결이 안 되는지 확인합니다.
- 대상 그룹 헬스체크(`/api/v1/health`)는 리스너 규칙을 거치지 않고 태스크로 바로 갑니다.

### 4.6 IAM 최소 권한과 GitHub OIDC

**근거가 되는 사실**

- AWS IAM 신뢰 정책에서 GitHub OIDC 토큰에 대해 조건으로 쓰는 키는 `token.actions.githubusercontent.com:aud`와 `token.actions.githubusercontent.com:sub`입니다. GitHub 문서는 AWS에서 OIDC 사용자 정의 클레임을 조건으로 쓸 수 없다고 밝힙니다. 따라서 `actor`·`event_name` 같은 값은 **`sub` 문자열 안에 넣어야만** AWS에서 강제할 수 있습니다.
- GitHub는 저장소 단위로 `sub`에 들어갈 클레임을 바꿀 수 있습니다(REST API `PUT /repos/{owner}/{repo}/actions/oidc/customization/sub`, `include_claim_keys`). 토큰에는 `actor`(워크플로 실행을 시작한 계정), `event_name`(실행을 일으킨 이벤트) 클레임이 있습니다.
- 2026-07-15 이후 만든 저장소는 기본 `sub`에 소유자·저장소의 불변 ID가 들어갑니다(예: `repo:octo-org@123456/octo-repo@456789:...`). 이 저장소도 이 형식으로 보고, 실제 형식은 아래 I0 선행 조건에서 확인합니다.

**OIDC sub 설정 (모노레포 `whomadethis` 하나에 적용)**

- `include_claim_keys = ["repo", "context", "event_name", "actor"]` (`context`는 `ref:refs/heads/<브랜치>` 또는 `pull_request` 부분). 저장소 단위 설정이므로 백엔드·프론트 워크플로 모두 이 형식을 씁니다.
- 예상 형식: `repo:<owner>@<id>/whomadethis@<id>:ref:refs/heads/variant/member1-outline:event_name:push:actor:<github-user>`
- `event_name`을 넣는 이유: `workflow_run`·`schedule` 같은 다른 이벤트로 다른 사람의 `actor`가 담긴 토큰을 얻는 경로를 막기 위해서입니다.
- **모노레포라 팀원도 `main`에 push할 수 있는 경우를 대비해**, 백엔드·인프라 역할도 반드시 `actor = 팀장`을 요구합니다.
- **I0 선행 조건:** sub 커스터마이징을 적용한 뒤, 임시 워크플로에서 OIDC 토큰의 `sub`를 출력해(토큰 자체는 출력하지 않고 디코딩한 `sub`만) 실제 형식을 확인합니다. 이 형식으로 아래 신뢰 조건을 확정한 다음 I0에서 IAM 역할을 만듭니다.

| 역할 | 신뢰 조건(`sub`, StringLike) | 권한 |
|---|---|---|
| ECS 태스크 역할 | ecs-tasks | `bedrock:InvokeModel`(선택한 모델·추론 프로필 ARN만), DynamoDB(테이블 ARN만: Get/BatchGet/Put/Update/Delete/Query/TransactWrite/ConditionCheck), 데이터 버킷 Get/Put(`snapshots/*`, `blobs/*`, `verification/*`), 데이터 버킷 Get만(`research/*`: 공유용 연구 대시보드 스냅샷, 5.14. Put·Delete·ListBucket 없음), 설정 버킷 Get(`config/*`), `ssm:GetParameter`(토큰 파라미터만) |
| ECS 실행 역할 | ecs-tasks | ECR pull, 로그 쓰기, 비밀 헤더 secret 읽기 |
| `deploy-backend` | `repo:<owner>@*/whomadethis@*:ref:refs/heads/main:event_name:push:actor:<팀장>` 또는 `...:ref:refs/heads/main:event_name:workflow_dispatch:actor:<팀장>`(롤백) | ECR push(저장소 하나), `ecs:RegisterTaskDefinition`, `ecs:UpdateService`/`DescribeServices`(서비스 하나), `ecs:DescribeTaskDefinition`, `iam:PassRole`(위 두 역할만) |
| `infra-plan` | `repo:<owner>@*/whomadethis@*:pull_request:event_name:pull_request:actor:<팀장>` | ReadOnly + state 버킷 목록·자기 환경 state 파일(`cowrite/<env>.tfstate`) 읽기. 그 밖의 S3 객체 읽기와 자기 환경 경로(`/cowrite/<env>/*`) 밖의 SSM 파라미터·경로 단위 조회(`ssm:GetParametersByPath`) 읽기는 명시적 Deny(다른 환경 state에 그 환경의 비밀 헤더 값이 있으므로. CloudFront·ALB 설정 조회로는 여전히 보임: `infra/README.md` 결정 8). 단 **데이터 버킷 객체 읽기와 DynamoDB 항목 읽기(`GetItem`·`Query`·`Scan`·`BatchGetItem`)는 명시적 Deny**(관리형 ReadOnly 정책은 연구 데이터도 읽을 수 있으므로) |
| `deploy-variant-<팀원>` | `repo:<owner>@*/whomadethis@*:ref:refs/heads/variant/<prefix>-*:event_name:push:actor:<그 팀원 GitHub 사용자명>` | 사이트 버킷 `v/<prefix>-*`, 설정 버킷 `config/<prefix>-*`에 Put/Delete, 같은 prefix에 대한 ListBucket(`s3:prefix` 조건). **CloudFront 권한 없음**. **[재설계 필요]** 변형 이름이 `<만든 사람>-<아이디어>`(7.1)라 이름 앞부분이 `member_id`가 아닙니다. 팀원별 `<prefix>`(만든 사람 이름 ↔ GitHub 사용자 대응)는 I0에서 정합니다 |
| `deploy-variant-lead` | `repo:<owner>@*/whomadethis@*:ref:refs/heads/*:event_name:push:actor:<팀장 GitHub 사용자명>` | 모든 변형 prefix + `v/_template/*`, `config/_template/*`, `config/_sdk/*` + `cloudfront:CreateInvalidation`(배포 하나) |

- 모든 역할은 `aud = sts.amazonaws.com`을 StringEquals로 함께 요구합니다.
- 위 패턴의 `@*`는 불변 ID 자리입니다. V3에서 실제 ID를 확인하면 와일드카드를 실제 값으로 바꿉니다.
- `cloudfront:CreateInvalidation`은 배포(distribution) 단위까지만 리소스를 지정할 수 있고 경로로 제한할 수 없습니다. 그래서 팀원 역할에는 주지 않습니다(4.4).
- 팀원 역할에는 백엔드·DynamoDB·데이터 버킷 권한이 전혀 없습니다. 워크플로를 고쳐도 연구 데이터 저장소에는 접근할 수 없습니다.

### 4.7 백엔드 환경 변수

"코드" 열: ✅ `app/config.py`가 읽음, — 배포 단계에서 더함.

| 변수 | 예시 | 코드 | 설명 |
|---|---|---|---|
| `APP_ENV` | `local` / `pilot` / `study` | ✅ | 기본 `local`. `local`이고 `TOKENS_LOCAL_JSON`이 없으면 로컬 개발 토큰 사용(5.1). `local`이 아니면 비밀 헤더 검사(5.2). Terraform이 환경 이름을 넣음 |
| `AWS_REGION` | `ap-northeast-2` | ✅ | |
| `DDB_TABLE` | `cowrite-pilot` / `cowrite-study` | ✅ | 로컬 기본 `cowrite-local` |
| `DDB_ENDPOINT_URL` | `http://localhost:8001` | ✅ | 로컬만(기본값이 이 값) |
| `DATA_LOCAL_DIR` | `server/.local-blobs` | ✅ | 로컬에서 데이터 버킷 대신 쓰는 폴더(기본값, git 제외) |
| `DATA_BUCKET` | `cowrite-data-xxxx` | ✅ | 스냅샷·대용량 원문. 비면 `DATA_LOCAL_DIR` |
| `CONFIG_BUCKET` | `cowrite-config-xxxx` | ✅ | `config/<variant>/buttons.yaml`. 비면 `BUTTONS_LOCAL_DIR` |
| `BUTTONS_LOCAL_DIR` | `editor/variants` | ✅ | 로컬에서 설정 버킷 대신. 기본은 저장소의 `editor/variants`(테스트는 `tests/fixtures`의 파일을 씀) |
| `TOKENS_PARAM_NAME` | `/cowrite/<env>/member-tokens` | ✅ | `local`이 아니고 `TOKENS_LOCAL_JSON`이 없을 때 토큰 맵 |
| `TOKENS_LOCAL_JSON` | `{"<sha256>":"member1"}` | ✅ | 로컬에서 SSM 대신 |
| `ORIGIN_VERIFY_HEADER` | (Secrets Manager → 태스크 정의 `secrets`) | ✅ | |
| `CORS_ALLOW_ORIGINS` | `["http://localhost:3000"]` | ✅ | JSON 목록. 기본 `http://localhost:3000`만. local과 배포 환경 모두 적용 |
| `BEDROCK_MODEL_ID` | (비어 있음) | ✅ | 비어 있으면 mock. 로컬에서 값이 있으면 `502 llm_error`, 배포 환경에서는 Bedrock Converse(5.7 6단계). 본 연구(`study`)는 비어 있거나 `app/model_catalog.py`에 없는 값이면 서버가 시작하지 않음(지금 값 `deepseek.v3.2`, 4.8) |
| `LLM_TIMEOUT_SEC` | `25` | ✅ | CloudFront 오리진 응답 제한(기본 30초)보다 짧게. 로컬에서는 `processing_until` 계산에만 씀 |
| `AI_RATE_PER_MIN` / `AI_RATE_PER_DAY` | `10` / `200` | ✅ | 팀원당 AI 요청 한도(4.10) |
| `BEDROCK_MAX_CONCURRENCY` | `4` | ✅ | 태스크당 동시 Bedrock 호출 |
| `JUDGE_DISCLOSURE_ENABLED` | `false` | ✅ | Chapter Judge 공개 동의·게시 허용(5.13). 기본 false. 로컬·파일럿 미리보기, 본 연구(`study`, Chapter v6 A/B만, 계약 2.25.0)에서 의미(일반 파일럿 /v의 Chapter v6는 아래 값도 필요) |
| `JUDGE_DEADLINE_SEC` | `300` | ✅ | Judge 자동 실행 JOB의 마감(글뭉치 확정 뒤 초, 계약 2.28.0, 5.13·6.1). 1–3600이 아니면 서버가 시작하지 않음. 유료 측정 전까지 임시값 |
| `JUDGE_ENQUEUE_ENABLED` | `false` | ✅ | JOB을 워커 큐(`JUDGEQ#study`, 6.1)에 넣는지(계약 2.28.0). 꺼져 있어도 JOB은 쓰고(`worker_expected: false`) 대기는 마감에 A/B 같게 끝남. 본 연구는 이 값이 켜져 있어야 `-judge-ab-v7` 세션을 받음(그 밖 `400 invalid_request`, `details.rule: judge_disabled`). 본 연구에서는 아래 `JUDGE_ENQUEUE_TEST_ONLY`도 봄 |
| `JUDGE_ENQUEUE_TEST_ONLY` | `true` | ✅ | 본 연구(`study`)에서 `JUDGE_ENQUEUE_ENABLED=true`인 동안 테스트 세션(`STUDY_TEST_MEMBERS`, META `is_test`)만 `-judge-ab-v7` 세션을 만들고(다른 계정 `400 judge_disabled`) 동결 때 큐에 들어감(`is_test`가 아닌 v7 세션의 JOB은 `worker_expected: false`, deadline에 `worker_disabled`). 기본 `true`. M6 유료 실측이 끝나고 참가자 v7을 열 때만 `false`(`render_taskdef --judge-enqueue-test-only false`, server/infra/README.md "켜는 순서", #99 검토). `study`가 아니면 읽지 않음 |
| `JUDGE_METHOD` | `judge-v1-2x2` | ✅ | 새로 동결하는 Judge JOB의 방법(계약 2.30.0, 5.13·6.1, JOB `method`·`job_key`의 일부). `judge-v1-2x2`(기본, V1 지시문 + V1 Packet) 또는 `judge-b6-pnoexample-2x2`(P-noexample 지시문 + B6 wire). 그 밖 값이면 서버가 시작하지 않음. 본 연구는 `render_taskdef --judge-method`로만 넣고 빼면 렌더 결과가 예전과 같음. 이미 동결된 JOB의 방법은 바뀌지 않음 |
| `JUDGE_STANDARD_PILOT_ENABLED` | `false` | ✅ | 일반 파일럿 /v의 Chapter v6 Judge 공개 동의 허용(계약 2.24.0, 5.13). `JUDGE_DISCLOSURE_ENABLED`도 켜져 있어야 의미. 기본 false이고, 켜려면 팀장의 별도 연구 결정이 필요. 로컬·미리보기·본 연구 정책은 이 값과 무관 |
| `STUDY_VARIANTS` | `["junhyun-review","rubric-copyright"]` | ✅ | 본 연구(`study`)에서 세션을 만들 수 있는 변형의 JSON 목록(계약 2.25.0, 5.6). 기본 `[]`(아무도 시작 못 함). 변형 이름 형식(7.1)이 아니거나 겹치면 서버가 시작하지 않음. `study`가 아니면 읽지 않음 |
| `REQUIRED_CONSENT_VERSION` | `study-consent-v4` | ✅ | 본 연구(`study`)에서 `POST /sessions` 전에 참가자가 동의하고 방식을 골라 두어야 하는 동의 버전(계약 2.26.0, 5.15). 기본 `""`(강제 안 함). 비어 있지 않은데 버전 ID 형식(소문자·숫자를 하이픈으로 이은 1–64자)이 아니면 서버가 시작하지 않고, `study`에서는 승인된 동의문 표 `APPROVED_CONSENTS`(`app/consent_version.py`)에 없는 버전(자리표시 파일의 버전 포함)이어도 시작하지 않음(`render_taskdef`도 거절). `study`가 아니면 읽지 않음 |
| `STUDY_TEST_MEMBERS` | `["lead","member1","member2","member3","member4"]` | ✅ | 본 연구(`study`)의 테스트 계정 JSON 목록(계약 2.26.0, 5.15). 기본이 이 다섯 계정. 이 계정은 동의·온보딩·방식 일치 검사를 건너뛰고(`STUDY_VARIANTS`는 그대로), 만든 세션 META에 `is_test: true`가 붙음. 빈 문자열·앞뒤 공백·겹치는 ID·참가자 ID(`user<숫자>`)면 서버가 시작하지 않음. `study`가 아니면 읽지 않음(META도 그대로) |
| `RESEARCH_VIEWERS` | `["lead","member2"]` | ✅ | 공유용 연구 대시보드 스냅샷(5.14)을 볼 수 있는 `member_id`의 JSON 목록. 기본 `[]`(아무도 못 봄. `lead`도 넣어야 봄). 파일럿 값은 GitHub 저장소 변수 `PILOT_RESEARCH_VIEWERS` |
| `SDK_ALLOWLIST_KEY` | `config/_sdk/allowlist.json` | — | 설정 버킷 안 경로(6.1 `sdk_unlisted`) |
| `GIT_SHA` | 배포 시 주입 | ✅ | 기본 `local`. `/health`의 `git_sha`. 세션 META·AI REQ·METRICS의 `server_git_sha`(계약 2.27.0, 5.16. `local`이면 `""`). `backend_version`은 코드 상수 `BACKEND_VERSION`(`app/config.py`) |

배포 값(배포 단계): Terraform output(JSON: ECR 저장소, ECS 클러스터·서비스, 실행·태스크 역할 ARN, 버킷, 사이트 주소)을 팀장 PC의 로컬 파일(저장소 밖 `env-outputs/pilot.json`·`study.json`)에 두고 팀장의 로컬 배포 스크립트가 읽습니다. `deploy-study.yml`은 같은 내용을 저장소 시크릿 `STUDY_ENV_OUTPUTS`로 읽고 로그에서 계정 ID 등을 가립니다(2026-12-05 저장소 공개. 그 전에는 저장소 변수 `PILOT_ENV_OUTPUTS`·`STUDY_ENV_OUTPUTS`를 `gh variable get`으로 읽었고, 지금은 지움). 저장소 간 PR이 없으므로 PAT 시크릿은 쓰지 않습니다.

### 4.8 Bedrock

- 서울 리전에서 Claude 모델을 리전 내 추론(in-region inference)으로 Converse API로 호출할 수 있습니다(AWS 발표). 모델 ID는 팀장이 콘솔에서 확인해 `BEDROCK_MODEL_ID`에 넣습니다.
- 태스크 역할은 `bedrock_model_arns`(환경별 `main.tf`)에 적은 ARN만 호출할 수 있습니다. 지금은 비어 있어 호출 권한이 없으므로, 모델을 정하면 ARN을 넣고 `terraform apply`한 뒤 `BEDROCK_MODEL_ID`를 바꿉니다.
- 모델 ID를 바꾸면 이후 세션부터 적용되며, 모든 AI 기록에 `model_id`가 남습니다.
- **본 연구 모델(계약 2.25.0):** 본 연구(`study`)는 모든 요청에 모델 하나를 씁니다. `BEDROCK_MODEL_ID`는 `app/model_catalog.py`에 있는 모델이어야 하고(비거나 목록 밖이면 서버가 시작하지 않음, `render_taskdef --env study`도 같은 검사), 모델 선택(`BEDROCK_MODEL_CHOICES`)은 쓰지 않습니다. 지금 값은 `deepseek.v3.2`(us-east-1 온디맨드)입니다. `BEDROCK_MODEL_ID`의 호출은 그 모델의 카탈로그 리전이 `AWS_REGION`과 다를 때만 그 리전으로 보냅니다(`app/llm.py`의 `default_region`. 파일럿의 서울 모델과 카탈로그 밖 ID는 예전처럼 `AWS_REGION`). 태스크 역할의 호출 권한(`infra/envs/study/main.tf`의 `bedrock_model_arns`)에도 그 리전의 ARN이 있어야 합니다.

### 4.9 Terraform 버전 고정

- `required_version`: 최소 1.10(S3 backend의 `use_lockfile` 도입 버전) 이상. 정확한 버전은 I0 시점의 최신 1.x 패치로 정하고 `infra/.terraform-version`에 적습니다. `use_lockfile`은 1.10에서 실험 기능으로 도입됐으므로, 고정한 버전에서의 상태를 I0에서 확인합니다.
- `required_providers`: `hashicorp/aws`는 `aws_cloudfront_vpc_origin`을 지원하는 5.82 이상이 필요하며, I0 시점 최신 메이저의 마이너로 고정합니다(예: `~> 6.71`). `hashicorp/random`도 마이너로 고정합니다.
- `infra/.terraform.lock.hcl`을 Git에 커밋합니다. 생성: `terraform providers lock -platform=linux_amd64 -platform=darwin_arm64`.
- backend:

```hcl
terraform {
  backend "s3" {
    bucket       = "<state 버킷>"           # infra/backend.hcl (세 곳이 같은 버킷)
    key          = "cowrite/<env>.tfstate"  # envs/pilot, envs/study. infra/account는 cowrite/account.tfstate
    region       = "ap-northeast-2"
    encrypt      = true
    use_lockfile = true
  }
}
```

- `terraform validate`·`plan`의 성공 여부는 I0에서 확인합니다.

### 4.10 운영·비용 보호

| 항목 | 설정 |
|---|---|
| ECS 배포 실패 | `deployment_circuit_breaker { enable = true, rollback = true }` + 배포 스크립트의 안정화 대기(`aws ecs wait services-stable`과 rollout 상태 확인) |
| 헬스체크 | 대상 그룹 `/api/v1/health`, 간격 15초, healthy 2회, unhealthy 3회. 서비스 `health_check_grace_period_seconds = 30` |
| 로그 | CloudWatch Logs 30일 보존. 요청 본문·토큰·글 내용은 로그에 남기지 않음(메타데이터만) |
| Bedrock 타임아웃 | `LLM_TIMEOUT_SEC = 25` |
| Bedrock 호출량 | 팀원당 분당 10회, 하루 200회(`AI_RATE_PER_MIN`, `AI_RATE_PER_DAY`). 초과 시 `429 rate_limited` |
| Bedrock 동시 실행 | 세션당 활성 제안 1개(5.7). 태스크당 동시 Bedrock 호출 4개(앱 내 세마포어). 태스크 수만큼 늘어남 |
| 출력 길이 | `max_tokens` 최대 2000(7.3) |
| 컴퓨팅 상한 | 평소 ECS desired count 1, 오토스케일링 없음. 본 연구 실험 회차에는 팀장이 회차 전에 API·Judge 워커 태스크 수를 정적으로 늘리고 끝나면 1로 되돌림(API 최대 8, 워커 최대 16. 계산은 이슈 #104). API는 상태를 DynamoDB에만 두므로 태스크를 늘려도 동작이 같음(태스크마다 다른 것은 토큰 캐시 5분과 Bedrock 세마포어뿐) |
| 중복 배포 | 팀장 PC의 로컬 배포 스크립트만 배포하고 한 번에 하나씩 돌림(Actions를 쓰던 때는 워크플로마다 `concurrency` 그룹) |
| 비용 알림 | `aws_budgets_budget` 계정 전체(두 환경 합계) 월 예산 100달러, 실제 비용 50·80·100%(50·80·100달러)에 이메일 알림. 금액과 받는 주소는 `infra/account/budget.tf`(커밋함) |
| 데이터 보호 | DynamoDB PITR, S3 versioning + 수명 주기(4.2) |

요청 한도 카운터는 로컬에서도 동작합니다(`routes/ai.py`): `PK = RATE#<member_id>`, `SK = MIN#<yyyyMMddHHmm>` 또는 `DAY#<yyyyMMdd>`, `UpdateItem`의 `ADD count :1`로 올리되 조건은 `attribute_not_exists(count) OR count < :limit`(첫 요청에는 항목이 없으므로 `count < :limit`만 쓰면 항상 실패함)로 하고 `expires_at`(TTL)을 2일 뒤로 둡니다. 로컬 `create_table`은 TTL을 켜지 않으므로 로컬 카운터 항목은 지워지지 않습니다. 429의 `details.retry_after_sec`는 다음 분(또는 다음 날 UTC 0시)까지 남은 초입니다.

## 5. 백엔드 기능 상세

### 5.0 API 목록 (v1)

모든 요청·응답은 JSON, 필드는 `snake_case`, 에러는 7.4 형식. 모든 경로의 접두사는 `/api/v1`.

| 메서드 | 경로 | 요청 | 성공 응답 | 허용 상태 |
|---|---|---|---|---|
| GET | `/health` | - | `{"status":"ok","git_sha","contract_version"}` | 인증·비밀 헤더 없음 |
| GET | `/me` | - | `{"member_id"}` | |
| POST | `/sessions` | `{"variant"(7.1),"topic"(앞뒤 공백 제거 후 1–100자),"sdk_version","sdk_tree_sha256","schema_version"}` + 선택: 연구 버전·과제 문구, `review_enabled`·`keyword_seed`, `submit_min_chars`·`submit_max_chars`, `judge_disclosure_consent`(5.6), 빌드 정보 `build_git_sha`(소문자 hex 40자)·`variant_tree_sha256`(소문자 hex 64자, 5.16, 계약 2.27.0) | `{"session_id","status":"writing","last_seq":0,"buttons_sha256"}` | 본 연구(`study`)는 `STUDY_VARIANTS`의 변형만(그 밖 `403 variant_not_allowed`, 5.6), `REQUIRED_CONSENT_VERSION`이 있으면 그 버전의 승인된 동의와 온보딩이 있어야 하고(그 밖 `403 consent_required`) 고른 방식의 변형이어야 함(그 밖 `403 variant_not_allowed`, 테스트 계정 `STUDY_TEST_MEMBERS`는 예외, 5.15) |
| GET | `/sessions/judge-consent` | - | `{"enabled","chapter_v6"}` (5.6, 계약 2.24.0): 이 환경·채널에서 Chapter v6 Judge 동의를 받는지, Chapter v6 세션을 만들 수 있는지(`local`·`pilot`·`study`, 본 연구는 계약 2.25.0부터) | 세션과 무관 |
| GET | `/sessions/{sid}` | 쿼리 `include_results_ui_version`(선택, 기본 false, 계약 2.14.0. true면 저장된 `results_ui_version`도) | `{"session_id","variant","channel","topic","status","submit_min_chars","submit_max_chars"(저장된 경우만),"last_seq","final_seq","final_doc_sha256"(제출 뒤),"lease_client","lease_until","buttons_sha256","active_suggestion":{"suggestion_id","status","button_id","base_seq","proposed_sha256"}\|null,"replay_status","integrity_flags","pre_submitted_at","metrics_first_served_at","post_submitted_at","reopen_count","can_reopen","results_locked_by"}` | 모든 상태 (새로고침 복구용) |
| GET | `/sessions/{sid}/doc` | 쿼리 `from_start`(선택, 기본 false) | `{"snapshot_seq","doc","doc_sha256","events":[커밋된 Event, seq > snapshot_seq]}`. 기본은 가장 최근 스냅샷부터, `?from_start=true`면 초기 문서(seq 0)와 모든 이벤트 | 모든 상태 (새로고침 복구용, `from_start`는 제출 후 변형 자체 지표 계산용) |
| GET | `/sessions/{sid}/buttons` | - | `{"buttons":[{"id","label","stage","input","output","candidates"(continue만),"instruction"(true만),"phase"(review만)}]}` | 모든 상태 (프롬프트 본문 제외) |
| GET | `/sessions/{sid}/ai` | - | 5.7.2 (`{"requests":[...]}`) | 모든 상태 (세션 주인만, 프롬프트 원문 제외) |
| POST | `/sessions/{sid}/lease` | `{"client_id"}` | `{"lease_until"}` | writing |
| POST | `/sessions/{sid}/events` | 5.5 | `{"last_seq"}` | writing |
| POST | `/sessions/{sid}/snapshots` | 5.6 | `{"ok":true}` | writing |
| POST | `/sessions/{sid}/ai` | 5.7 | 5.7 | writing (같은 `request_id` 재요청은 상태와 무관하게 저장된 결과) |
| POST | `/sessions/{sid}/submit` | 5.10 | `{"status":"submitted"}` | writing |
| POST | `/sessions/{sid}/reopen` | `{"via":"button"\|"browser"}` | `{"status":"writing"}` | submitted (5.3. 같은 요청 재시도는 writing에서도 200) |
| POST | `/sessions/{sid}/survey/pre` | 5.13 | `{"status":"pre_done"}` | submitted |
| GET | `/sessions/{sid}/metrics` | - | 7.6 (`verification` 포함) | pre_done, revealed, post_done |
| POST | `/sessions/{sid}/survey/post` | 5.13 | `{"status":"post_done"}` | revealed |
| GET | `/sessions/{sid}/survey/pre` | - | 저장된 PRE 설문 JSON (5.13, 계약 2.21.0) | pre_done, revealed, post_done (Chapter v6는 post_done만, 계약 2.24.0) |
| GET | `/sessions/{sid}/survey/post` | - | 저장된 POST 설문 JSON (5.13, 계약 2.16.0) | post_done |
| GET | `/sessions/{sid}/survey/comparison` | - | `{"pre":{"self_pct","author_claim","reason"},"post":{"new_pct","author_claim","reason","changed_computed"},"difference_pp"}` (5.13, 계약 2.24.0) | post_done (Chapter v6 세션만, 그 밖 `404 not_found`) |
| POST | `/sessions/{sid}/survey/comparison-view` | - | `{"first_viewed_at"}` (5.13, 계약 2.24.0. 재시도해도 처음 값) | post_done (Chapter v6 세션만) |
| POST | `/sessions/{sid}/display` | `{"kind":"results_shown"\|"post_opened"\|"comparison_shown","results_ui_version","summary"(선택, results_shown만, 정규 JSON 8 KB 이하),"summary_sha256"(선택, 보내면 서버 계산과 같아야 함),"build_git_sha","variant_tree_sha256","sdk_tree_sha256"(선택, 화면을 그린 빌드)}` | `{"kind","shown_at","results_ui_version","summary"\|null,"summary_sha256"\|null,"repeat","differs"}` (5.16, 계약 2.27.0). 종류마다 처음 기록 유지: 재요청은 처음 기록(`shown_at`도 처음 값)에 `repeat: true`, 요약·화면 버전이 다르면 `differs: true`(덮어쓰지 않음) | results_shown·post_opened는 revealed·post_done, comparison_shown은 post_done(그 밖 `409 conflict` + `details.status`). 세션 주인만(그 밖 `404 not_found`) |
| GET | `/sessions/{sid}/judge-results` | - | 5.13 Judge 공개(`{"arm":null}` 또는 배정된 화면 + `display_sha256`) | revealed, post_done (동의하지 않은 세션은 상태와 무관하게 `{"arm":null}`) |
| POST | `/sessions/{sid}/judge-exposure` | `{"display_sha256","status"}` | `{"confirmed_at"}` | revealed (같은 영수증의 재전송은 그 뒤에도 처음 값) |
| POST | `/sessions/{sid}/judge-preparation` | `{}` (다른 키는 `400 invalid_request`) | `{"status":"waiting","deadline_at","progress_percent"}` 또는 `{"status":"done"}` (계약 2.28.0, A/B 같은 바이트. `progress_percent`는 대기에 필수인 정수 `round(100*C/(N+1))`(0.5 올림, 최대 99), C = JOB `validated_units`(`succeeded` CALL과 같은 트랜잭션에서 더한 unit 집합)의 크기, N = JOB `chapters`. done에는 없음. 처음 대기·끝을 `S#<sid>#JUDGE#WAIT`에 남김) | `-judge-ab-v7` 세션만(그 밖 `409 wrong_protocol`). 글뭉치 평가가 끝난 pre_done(그 전 `409 review_required` + `details.locked_by`), revealed·post_done은 항상 done(기록 없음). 세션 주인만(그 밖 `404 not_found`), 겹친 쓰기 `503 retry_later`. 대기 중에는 `GET /metrics`가 `409 judge_preparing` |
| GET | `/participant/consent` | 쿼리 `consent_version`(선택) | `{"consent":{"consent_version","consent_text_sha256","agreed_at"}\|null,"onboarding":{"consent_version","display_order","chosen_variant","shown_at","chosen_at","received_at"}\|null}` (5.15, 계약 2.26.0) | 세션과 무관. 자기 기록만 |
| PUT | `/participant/consent` | `{"consent_version","consent_text_sha256","agreed":true}` | 동의 기록(위 `consent`). 같은 버전·같은 해시 재요청은 처음 기록 | 세션과 무관. 같은 버전에 다른 해시는 `409 conflict`. 본 연구는 승인된 동의문만(그 밖 `400 invalid_request`, `details.rule`, 5.15) |
| PUT | `/participant/onboarding` | `{"consent_version","display_order","chosen_variant","shown_at"(선택),"chosen_at"(선택)}` | 온보딩 기록(위 `onboarding`). 같은 선택 재요청은 처음 기록 | 그 버전의 동의 뒤(그 전 `409 consent_required`). 다른 선택은 `409 conflict` |
| GET | `/research/dashboard` | - | 팀장이 올린 공유용 집계 스냅샷 JSON을 바이트 그대로 (5.14, 계약 2.23.0) | 세션과 무관. `RESEARCH_VIEWERS`에 있는 계정만(그 밖 `403 research_forbidden`) |

- 요청 본문 모델은 모르는 필드를 받지 않습니다(`extra = forbid`). 형식 오류(pydantic 검증 실패)는 모두 `400 invalid_request` + `details.errors[{loc, msg}]`.

### 5.1 인증과 권한

- `/api/v1/health` 외 모든 요청은 `Authorization: Bearer <token>`.
- 토큰의 SHA-256 해시로 토큰 맵 `{"<sha256 hex>": "<member_id>"}`을 조회합니다.
  - 로컬: `TOKENS_LOCAL_JSON`이 있으면 그 맵, 없고 `APP_ENV=local`이면 로컬 개발 토큰 `dev-member1`~`dev-member4`, `dev-lead` → `member1`~`member4`, `lead`. 맵은 프로세스가 살아 있는 동안 캐시합니다.
  - 배포 단계: 맵을 SSM(SecureString, JSON)에서 읽고 5분 캐시합니다.
- 세션 데이터는 PK가 `M#<member_id>`이므로, 다른 팀원의 세션은 조회 자체가 안 되어 `404 not_found`.
- 실패: `401 unauthorized`.

### 5.2 미들웨어

- **비밀 헤더:** `APP_ENV`가 `local`이 아니면 `X-Origin-Verify`가 다를 때 `403 forbidden`(health 제외. `ORIGIN_VERIFY_HEADER`가 비어 있으면 모두 거절). 팀원 로컬 프론트도 CloudFront 주소를 호출하므로 정상 요청에는 항상 헤더가 붙습니다.
- **CORS:** `APP_ENV`와 무관하게 `CORS_ALLOW_ORIGINS`만 허용, 허용 메서드 `GET`, `POST`, `PUT`(5.15, 계약 2.26.0), `OPTIONS`, 허용 헤더 `Authorization`, `Content-Type`, `X-Contract-Version`, 노출 헤더 `X-Contract-Version`. 배포 단계에서는 preflight(`OPTIONS`)도 CloudFront를 거쳐 옵니다.
- **계약 버전:** 요청 헤더 `X-Contract-Version`의 major가 서버 `CONTRACT_VERSION`의 major와 다르면 `400 contract_mismatch`(`details.server`, `details.client`). 헤더가 없으면 허용합니다. 모든 응답(오류 포함)에 `X-Contract-Version` 헤더로 서버 버전을 넣습니다.
- **요청 크기:** 본문 1 MB 초과 시 `413 payload_too_large`.
- **채널(`app/channel.py`):** 미리보기 빌드(editor SPEC 8.7, `/p/<variant>/<version>/`)와 본 빌드(`/v/<variant>/`)는 같은 API를 씁니다. 서버는 요청을 보낸 페이지 주소(`Referer`. 사이트가 `Referrer-Policy: same-origin`이라 같은 사이트 요청에는 전체 주소가 옴)로 채널을 정합니다: `/p/<variant>/<version>/` 아래면 `preview:<variant>/<version>`, 그 밖(헤더 없음 포함)은 `main`. 세션을 만들 때 META에 `channel`로 저장하고(이전 세션은 `main`으로 봄), 미리보기 페이지는 자기 변형의 세션만 만들 수 있습니다(`400 invalid_request`). 세션을 여는 모든 요청(`load_session_meta`)은 요청 채널과 세션 채널이 다르면 `409 channel_mismatch`(`details.session_channel`, `details.page_channel`)입니다. 두 SDK 빌드가 한 세션에 번갈아 기록하지 못하게 하는 실수 방지이며, 페이지 코드가 `Referer`를 바꿀 수 있으므로 보안 경계는 아닙니다. 요청 밖(스크립트)에서는 검사하지 않습니다.

### 5.3 세션 상태와 전이

```text
writing ──submit──> submitted ──PRE──> pre_done ──GET metrics──> revealed ──POST──> post_done
   ^                    │
   └──────reopen────────┘   (PRE 저장 전, 다시 고치기. 본 연구 study에서는 기본으로 꺼짐)
```

- 상태를 어기는 요청은 `409 conflict`(code는 7.4).
- **다시 고치기(`reopen`):** PRE를 저장하기 전에만 `submitted → writing`으로 되돌립니다(조건부 쓰기: `status = submitted`이고 `final_doc_sha256`이 읽은 값과 같을 때). `final_seq`·`final_doc_s3_key`·`final_doc_sha256`·`final_text`·`submitted_at`을 지우고, 지운 값(`at`, `final_seq`, `final_doc_sha256`, `via`)을 META `reopens`(목록)에 더하고 `reopen_count`를 1 올립니다. 이벤트는 예전 `final_seq` 다음부터 이어지고, 예전 최종 문서는 그 seq의 스냅샷으로 남으며, 다시 제출하면 새 최종 문서가 저장됩니다. 결과(지표)를 보기 전이라 결과 정보는 새지 않지만, 자기평가 질문을 본 뒤 고친 글이므로 분석 때 `reopen_count`로 나눠 봅니다. 설정 `ALLOW_REOPEN`(비면 `APP_ENV`가 `study`가 아닐 때만 켜짐)이 꺼져 있으면 `403 reopen_disabled`. `GET /sessions/{sid}`의 `can_reopen`은 지금 `submitted`이고 켜져 있을 때 `true`.
- `writing`이 아닌 세션에는 이벤트·lease·AI·스냅샷 요청을 받지 않습니다(`409 session_closed`). 늦게 도착한 이벤트도 거절되며, SDK는 제출 전에 큐를 모두 비웁니다(editor SPEC 5.7).
- `writing` 상태로 24시간이 지난 세션은 `reconcile.py`가 보고합니다(6.3). 이런 세션에는 `incomplete` 플래그를 붙입니다(상태는 그대로) (아직 없음).

### 5.4 Lease (단일 작성자)

여러 탭이 같은 세션을 동시에 편집하면 순서가 섞이므로, 세션당 작성자(탭)를 하나로 제한합니다.

- `POST /sessions/{sid}/lease {"client_id"}`: lease가 없거나, 만료됐거나, 같은 `client_id`면 획득(만료 60초). 아니면 `409 lease_held` + `details.lease_until`. `writing`이 아니면 `409 session_closed`.
- lease가 필요한 요청: 이벤트, 스냅샷, 새 AI 요청, 제출. lease가 다르거나 만료됐으면 `409 lease_held`.
- 이벤트 배치 저장이 성공할 때마다(이미 저장된 배치의 재전송 포함) lease를 60초 연장합니다.
- lease를 다른 탭이 가져간 뒤 옛 탭이 보낸 배치는 `409 lease_held`로 거절됩니다. SDK는 편집을 막고 "다른 탭에서 편집 중"을 표시합니다.
- `client_id`는 탭마다 새로 만드는 UUID입니다(`sessionStorage`).

### 5.5 이벤트 저장 (순서·무결성)

**권위 있는 데이터:** 서버가 커밋한 이벤트 열(`seq` 1..`last_seq`)과 스냅샷이 원본입니다. 클라이언트 상태는 서버가 확인(ack)하기 전까지 임시입니다.

요청: `POST /sessions/{sid}/events`

```json
{"client_id": "uuid", "base_seq": 41, "events": [Event(seq=42), Event(seq=43), "..."]}
```

**요청 검증 (DynamoDB에 쓰기 전)**

- 이벤트 1~90개, 요청 본문 1 MB 이하(미들웨어). SDK는 90개 또는 본문 900 KB 중 먼저 닿는 쪽에서 배치를 자릅니다.
- `seq`는 `base_seq+1`부터 빈틈없이 연속. 아니면 `400 invalid_request`.
- 각 이벤트의 `content_sha256`을 서버가 다시 계산(7.1 RFC 8785). 다르면 `400 invalid_request`.
- `type`이 7.2 목록에 없으면 `400 invalid_request`.
- 그 밖의 `400 invalid_request`: 이벤트의 `session_id`가 경로의 `sid`와 다름, `event_id`·`session_id`가 UUID가 아님, payload에 실수(float)가 있음(7.1), `x_` 이벤트 payload가 정규화 JSON 8 KB 초과.

**DynamoDB 트랜잭션 제한과 이 설계의 대응**

| 제한(DynamoDB) | 이 설계 |
|---|---|
| 트랜잭션당 작업 100개 | META 1 + 이벤트 n + 제안 상태 갱신 r + 활성 제안 해제 a. 합이 100을 넘으면 서버가 seq 순서대로 여러 트랜잭션으로 나눠 차례로 커밋(각 트랜잭션이 자기 META 조건을 가짐) |
| 트랜잭션 전체 4 MB | 요청 본문이 1 MB 이하라 이벤트 항목 합도 그 범위. 서버는 항목 크기 추정치(속성 이름 + 값의 UTF-8 바이트) 합이 3.5 MB를 넘으면 나눔 |
| 항목 하나 400 KB | 정규화 JSON 64 KB 초과 이벤트는 payload를 blob으로 보내고 항목에는 참조만 둠. META의 `buttons_yaml` ≤ 32 KB, `final_text` ≤ 8 KB |
| 한 트랜잭션에서 같은 항목에 작업 1개 | META는 갱신 1회(플래그 추가도 같은 UpdateExpression 안에서). 같은 `suggestion_id`를 해소하는 이벤트가 한 배치에 두 개면 첫 번째만 상태 갱신, 두 번째는 상태 갱신 없이 저장 + `ai_conflict` 플래그. **예외 `output: continue`:** 한 배치 안에서 닫기 → 다시 열기 → 수락처럼 여러 번 바뀔 수 있으므로, REQ Update를 하나만 두고 그 목표 상태(`:new`)와 `resolved_seq`만 마지막 것으로 옮깁니다(조건은 저장된 상태). 분할 시 이벤트 하나와 그 이벤트가 만든 작업은 같은 트랜잭션에 둡니다 |

**처리 순서**

1. **META를 읽고 판단합니다** (순서대로):
   - `status ≠ writing` → `409 session_closed`.
   - `last_seq < base_seq`(중간 누락) → `409 seq_gap` + `details.expected_base_seq`.
   - **lease 확인:** lease가 다르거나 만료됐으면 `409 lease_held`(플래그 없음). 겹치는 seq를 비교하기 전에 확인하므로, 오래 오프라인이었다가 돌아온 탭이 그사이 다른 탭이 쓴 seq와 겹치는 이벤트를 보내도 `seq_conflict`가 남지 않습니다. 그 탭은 읽기 전용이 되고, lease를 다시 얻으면 서버 문서로 새로 시작합니다(editor SPEC 5.5).
   - `last_seq > base_seq`(이미 저장된 부분이 있음) → 겹친 부분의 저장된 `content_sha256`과 비교합니다. 하나라도 다르면 `409 seq_conflict` + `seq_conflict` 플래그. 모두 같고 `last_seq ≥` 배치의 마지막 seq면(응답 유실 후 재전송) 쓰기 없이 lease를 60초 연장하고 `200 {"last_seq"}`. SDK는 저장 성공 응답을 lease 연장으로 세므로(editor SPEC 5.5) 재전송도 쓰기와 같게 연장합니다. 모두 같고 일부만 저장됐으면 남은 부분만 아래 단계로 씁니다.
2. **큰 payload를 blob으로 먼저 저장:** 정규화 JSON 64 KB 초과 이벤트의 payload를 blob `blobs/events/<member>/<sid>/<seq>-<sha12>.json`으로 씁니다(로컬은 `DATA_LOCAL_DIR` 아래, 배포 환경은 데이터 버킷, 6.2). 키가 seq와 내용 해시로 정해지므로 재시도해도 같은 키·같은 내용입니다. 이벤트 항목에는 payload를 뺀 이벤트 JSON + `payload_s3_key`·`payload_sha256`.
3. **제안 해소 이벤트 사전 검증:** 배치 안에 `ai_accept`·`ai_reject`·`ai_stale`·`ai_error`·`ai_reopen`·`label_mark`·`outline_copy`가 있으면 해당 `AI#<id>#REQ`들과 `S#<sid>#AIACTIVE`를 `GetItem`으로 읽습니다. "`base_seq`와 해소 이벤트 사이에 문서 변경 이벤트가 없음" 판정을 위해, 이미 커밋된 구간(`base_seq+1`~`last_seq`)은 `Query SK BETWEEN EV#<base_seq+1> AND EV#<last_seq>`로 읽고 배치 안의 앞선 이벤트와 합쳐 봅니다. 그 뒤 5.7의 해소 규칙으로 판정합니다.
4. **트랜잭션 (`TransactWriteItems`, 필요하면 나눠서):**
   - META `Update`: 조건 `status = writing` AND `last_seq = :base_seq` AND `lease_client = :client_id` AND `lease_until > :now`. 설정 `last_seq = :new_last`, lease 연장, 3에서 위반이 있으면 `ADD integrity_flags :flags`.
   - 이벤트 `Put` ×n: 조건 `attribute_not_exists(SK)`.
   - 3에서 정상으로 판정된 해소마다 REQ `Update` ×r: 조건 `status = pending`(continue는 저장된 상태), 설정 새 상태·`resolved_seq`.
   - 해소된 제안이 3단계에서 읽은 활성 제안과 같으면 `AIACTIVE` `Delete` ×a: 조건 `suggestion_id = :id`.
   - `ai_error`로 `processing` 제안에 표시만 하는 경우: REQ Update(조건 `status = processing`, 설정 `client_gave_up = true`).
5. 성공 → `200 {"last_seq": new_last}`.
6. **트랜잭션 취소(`TransactionCanceledException`):** 그사이 다른 요청이 META·이벤트·REQ·AIACTIVE를 바꿨다는 뜻입니다. META를 다시 읽고 1단계부터 다시 판단합니다(전체 최대 3회). 다시 판단하면 상황에 따라 아래 결과가 됩니다. 3회 모두 취소되면 `503 retry_later`(데이터 무결성 오류가 아니므로 플래그 없음).

| 다시 판단했을 때 | 응답 |
|---|---|
| 그사이 다른 탭이 lease를 가져갔거나 만료됨 | `409 lease_held` + `details.lease_until` |
| 그사이 세션이 제출됨 | `409 session_closed` |
| 같은 배치가 그사이 저장됨(동시 재전송) | 해시가 같으면 `200`, 다르면 `409 seq_conflict` + 플래그 |
| REQ 상태가 그사이 바뀜 | 그 해소는 위반으로 판정해 이벤트는 저장 + `ai_conflict` |
| 나눠 커밋하다 뒤쪽 트랜잭션만 실패 | 앞쪽은 커밋된 채로 남고, "일부만 저장됨"으로 처리되어 남은 부분만 씀 |

- 무결성 오류(`seq_conflict`, `ai_conflict`, `label_conflict`)와 일시 오류(`retry_later`)는 응답 코드와 플래그로 구분합니다. 일시 오류는 플래그를 남기지 않습니다. `ai_conflict`·`label_conflict`·`client_recovery`는 이벤트를 저장하면서(200) 플래그만 남깁니다.
- 2단계에서 blob을 저장했는데 4단계가 최종 실패하면 blob만 남습니다. 재시도가 성공하면 같은 키를 다시 쓰므로 문제없고, 끝내 실패하면 `reconcile.py`가 "참조 없는 blob"으로 보고합니다.
- 이벤트 SK는 `S#<sid>#EV#<seq 8자리>`입니다. 같은 `seq` 자리에 다른 이벤트가 들어올 수 없습니다.

### 5.6 스냅샷

- `POST /sessions/{sid}/snapshots {"client_id", "seq", "doc", "doc_sha256"}`: 조건 `seq ≤ last_seq`(넘으면 `400 invalid_request`), `status = writing`, lease 일치. 같은 seq에 다른 내용의 스냅샷이 이미 있으면 `409 seq_conflict` + `seq_conflict` 플래그. `doc`은 정확히 `seq`까지의 이벤트를 적용한 문서여야 합니다(SDK는 미확인 이벤트가 없을 때만 보냄). SDK는 커밋된 이벤트 50개마다 보냅니다. 최종 스냅샷은 제출(5.10)이 저장합니다.
- 저장 순서: ① blob `snapshots/<member>/<sid>/<seq>-<sha256 앞 12자리>.json`(로컬은 `DATA_LOCAL_DIR` 아래, 배포 단계에서는 데이터 버킷. 키가 내용에 따라 정해지므로 재시도해도 같은 키) → ② DynamoDB `S#<sid>#SNAP#<seq 8자리>` 항목(`s3_key`, `doc_sha256`, `size`), 조건 `attribute_not_exists(SK) OR doc_sha256 = :h`. 서버는 저장 전에 `doc_sha256`을 다시 계산해 확인합니다.
- ①은 성공하고 ②가 실패하면 blob만 남습니다. 연구 데이터는 DynamoDB 참조를 기준으로 하므로 정합성은 깨지지 않으며, `reconcile.py`가 고아 blob을 보고합니다.
- 세션 생성 시 초기 문서(7.1)의 해시를 `seq = 0` 스냅샷으로 기록합니다.
- **본 연구의 변형 허용 목록(계약 2.25.0):** `APP_ENV=study`이면 `POST /sessions`는 요청 형식 검사(본문 모양·필드 형식, 어긋나면 `400 invalid_request`) 다음, 다른 모든 생성 규칙보다 먼저 `variant`가 `STUDY_VARIANTS`(4.7, 기본 `[]`)에 있는지 봅니다. 없으면 `403 variant_not_allowed`(`details.variant`)이고 버튼 설정·역할 배정을 읽지 않습니다. 빈 목록이면 아무도 세션을 시작할 수 없습니다. 이미 만든 세션은 목록이 바뀌어도 그대로 이어 씁니다(검사는 생성 때만). `study`가 아니면 이 설정은 읽지 않습니다. 본 연구는 `junhyun-review`(Chapter v6)와 `rubric-copyright`(결과 v9) 두 변형만 운영합니다(루트 `AGENTS.md` 7.7).
- **동의 확인과 META 연결(계약 2.26.0):** 변형 허용 목록 바로 다음에, 본 연구에서 `REQUIRED_CONSENT_VERSION`(4.7)이 비어 있지 않으면 테스트 계정(`STUDY_TEST_MEMBERS`)이 아닌 참가자에게 그 버전의 승인된 동의와 온보딩 기록을 요구하고(없으면 `403 consent_required`, `details.rule`), 그 참가자에게 사후 평가(POST)까지 마치지 않은 세션이 있으면 `409 session_in_progress`로 거절합니다(계약 2.31.0, 5.15. 두 방식 모두, 여러 편을 쓸 수 있되 한 번에 한 편). 본 연구 테스트 계정의 세션 META에는 `is_test: true`. 모든 환경에서 동의 기록이 있으면 META에 `consent_version`·`consent_agreed_at`(그리고 온보딩 기록이 있으면 `onboarding_chosen_variant`·`onboarding_display_order`)을 복사합니다(5.15).
- **연구 버전과 과제 문구(선택, 계약 2.15.0):** `POST /sessions`에 `results_ui_version`, `analysis_version`, `rubric_version`, `task_version`(각각 소문자·숫자를 하이픈으로 이은 1~64자), `task_text`(앞뒤 공백을 지운 1~500자, 참가자에게 보인 과제 문구 그대로)를 보낼 수 있습니다. `task_text`와 `task_version`은 함께 보내야 합니다. 어긋나면 `400 invalid_request`. 보낸 것만 같은 이름으로 META에 저장하고(`task_text`는 `task_text_sha256`도), export `meta.json`에 그대로 나갑니다. 응답과 `GET /sessions/{sid}`는 바뀌지 않습니다. Chapter v2의 `results_ui_version`은 예전처럼 연구 META(필수)에 들어가고, 그 밖의 세션은 보냈을 때만 저장합니다(예전에는 버림). 서버 안내문 버전은 AI 요청마다 `instruction_guard`로 남습니다(5.7).
- **키워드 프로토콜과 제출 글자 수 정책(선택):** `review_enabled`(불리언), `keyword_seed`(`{protocol, question, keywords(1–8개, 서로 다르고 각 100자 이하), intent}`, `protocol`은 `keyword-adoption-v1`·`-v2`, `keyword-chapter-v1`·`-v2`), `submit_min_chars`(120·180·400)·`submit_max_chars`(700)를 보낼 수 있습니다. 판단은 `app/protocols.py`의 `check_create` 하나입니다: 씨앗은 `review_enabled`가 있어야 하고, 글자 수 조합은 7.1 표에 있는 것만 받습니다(아니면 `400 invalid_request`). 보낸 값만 META에 저장하고, 이후의 모든 판단(제출 범위 5.10, 평가 방식, mock, SDK `submitRange`)은 저장된 META로 합니다. 저장된 범위가 없으면 120–200자이고, 모르는 프로토콜이 저장된 세션은 `500 unknown_protocol`입니다.
- **Chapter v2 세션(`keyword-chapter-v2`, `app/chapter_study.py`):** `results_ui_version`이 필수입니다(없으면 `400 invalid_request`). 서버가 참가자마다 작성 역할(`free`·`ai_ideas_human_writes`·`human_ideas_ai_writes`)을 세 개씩 섞은 블록 순서로 한 번 배정하고(실험 ID·채널별, 조건부 쓰기, `participant-permuted-block-3-v1`), `experiment_id`, `study_role`, 역할 안내 문구·버전·해시, 역할 프롬프트(`role_prompt`, 그 세션의 AI 요청 프롬프트 앞에 붙음)·버전·해시, `results_ui_version`을 META에 남깁니다. 씨앗의 `study_role`은 보낸 값을 버리고 배정 값으로 고정합니다. `junhyun-review`는 새 세션을 모두 이 프로토콜(400–700자)로 만들고, 화면의 과제 문구를 `task_version`·`task_text`로 보냅니다. 주제 화면은 `GET /sessions/judge-consent`의 `chapter_v6`로 화면을 고릅니다(이 요청이 실패하면 변형은 세션을 시작하지 않고 재시도를 안내합니다). `chapter_v6`이면(`local`·`pilot`·`study`, 일반 /v와 미리보기 모두. 본 연구는 계약 2.25.0부터) **Chapter v6**: `results_ui_version`은 `junhyun-review-pilot-chapter-v6`(Judge에 동의하면 `junhyun-review-pilot-chapter-judge-ab-v6`, 5.13), `rubric_version`은 `chapter-contribution-ownership-inverse-v2`(필수, 아래)입니다. 두 값은 서버가 강제합니다(아래 생성 규칙). 과제는 `task_version` `junhyun-review-chapter-creative-v1`(저작권 변형과 같은 창작 과제 문구, 씨앗 `question`도 같은 문구)이고, 이 둘은 변형이 보내는 값으로 서버는 검사하지 않습니다. `chapter_v6`이 false인 서버(계약 2.24.0까지의 `study`)에서는 예전 Chapter v3(`junhyun-review-cowrite-chapter-v3`, 과제 `junhyun-review-chapter-v2-default-v1`, Judge 동의 없음)였고, 서버는 이 UI 버전의 새 세션도 그대로 받습니다. 예전 재생 버전과 Judge 버전(`junhyun-review-replay-judge-ordinal-v2`)은 변형이 더 이상 만들지 않지만 서버는 아래 규칙 그대로 받습니다. 예전 `keyword-adoption-v1`·`-v2`, `keyword-chapter-v1` 세션은 저장된 규칙 그대로 이어 씁니다.
- **Chapter v6 생성 규칙(계약 2.24.0):** 서버가 아래 순서로 검사하고 첫 위반을 `400 invalid_request` + `details.rule`로 돌려줍니다(mock도 같은 순서, `contract/cases.json`). ① 철회한 UI(`junhyun-review-pilot-chapter-v4`, `-judge-b-v4`, `-v5`, `-judge-ab-v5`)의 새 세션 → `retired_chapter_ui`. 이미 만든 세션은 저장된 META 그대로 이어 쓰고 설문·응답·영수증·export를 보존합니다. ② v6 UI는 `local`·`pilot`·`study`(본 연구는 계약 2.25.0부터)의 `junhyun-review` + `keyword-chapter-v2`에서만 → `chapter_ui_environment`. 본 연구에서는 이 검사들보다 먼저 변형 허용 목록(위)을 봅니다. ③ v6 UI는 `rubric_version`이 `chapter-contribution-ownership-inverse-v2`여야 하고 이 값은 v6에서만 씀. Chapter 프로토콜의 그 밖 세션은 `rubric_version`이 없거나 `chapter-contribution-v1` → `chapter_rubric`. ④ `judge_disclosure_consent`는 Judge UI 버전과 짝 → `judge_consent`. ⑤ 동의를 받을 수 없는 환경·채널·설정(5.13) → `judge_disabled`. v6 세션은 미리보기 채널(5.2)이고 버튼에 `pilot_prompt`가 있을 때만 `pilot_button_prompts`와 파일럿 역할 문맥(아이디어 역할의 우선순위 문장)을 씁니다(재생 세션과 달리 로컬 일반 페이지는 해당 없음). 그 밖의 v6 세션(일반 /v, 로컬 일반 페이지, 본 연구)은 세 역할의 기존 지시 그대로입니다. 본 연구의 역할 배정 실험 ID는 `chapter-v2-study-v1`이라 파일럿 배정과 섞이지 않습니다.
- **Chapter 평가 루브릭(계약 2.24.0):** `POST /sessions/{sid}/chapter-reviews`의 `rubric_version`은 `chapter-contribution-v1` 또는 `chapter-contribution-ownership-inverse-v2`이고 세션의 루브릭과 같아야 합니다(아니면 `400 invalid_request`). 세션의 루브릭은 META `rubric_version`이고, 없으면 v1만 있던 예전 계약의 세션으로 보고 `chapter-contribution-v1`(v6는 저장값 필수)입니다. `GET /sessions/{sid}/chapters`는 이 값을 `rubric_version`으로 더해 줍니다. inverse-v2는 소유감(`ownership`)의 방향만 바꿉니다: 1 = 나, 5 = AI(앞의 네 AI 영향 문항처럼 높을수록 AI 쪽). 원점수와 루브릭 버전을 그대로 저장·export하고, 연구 비교용 소유감 강도는 inverse-v2에만 `6 − 원점수`를 적용합니다(높을수록 내 글처럼 느낌, SDK `src/chapter-review.ts`의 `chapterOwnershipStrength`, index에서 내보내지 않는 tools 전용 함수). 네 AI 영향 문항과 Judge 지시문의 기준은 v1과 같습니다.
- **글뭉치 누적 재생(Chapter Replay, 로컬·파일럿 미리보기만, 계약 2.14.0):** `results_ui_version`이 `junhyun-review-results-kpi-bars-acceptance-chapter-replay-v2`인 세션은 로컬(`APP_ENV=local`)이나 파일럿 서버의 미리보기 채널(5.2)에서 `keyword-chapter-v2`로만 만들 수 있고, 버튼에 `pilot_prompt`(7.3)가 있어야 합니다(아니면 `400 invalid_request`). 이 세션과 Judge 동의 세션(5.13), 로컬·파일럿 미리보기의 `keyword-chapter-v1` 세션은 버튼에 `pilot_prompt`가 있으면 META에 `pilot_button_prompts`를 켜고, 그 세션의 continue 요청은 로컬·파일럿에서 `pilot_prompt`(커서 앞 문장과 최근 전개를 먼저 보고 키워드는 2개까지만 참고)를 씁니다. 파일럿 문맥의 `ai_ideas_human_writes` 역할은 역할 프롬프트에 우선순위 문장을 더합니다(`chapter-v2-pilot-ideas-prompt-v1`). 재생 화면은 서버에 아무것도 쓰지 않는 표시용 계산입니다: 변형이 PRE 뒤 `GET /sessions/{sid}?include_results_ui_version=true`로 UI 버전을 확인하고, SDK `buildChapterReplay`가 기록된 이벤트를 초기 문서부터 재생해 확정된 글뭉치마다 사람·AI 차례를 쌓아 보여 줍니다(재생 결과가 확정된 manifest와 다르면 오류로 멈춤, AI로 표시하는 것은 수락 기록과 저장된 후보로 확인되는 AI 원어절만, 경계가 모호하면 그 seq를 알림). Chapter v6 세션은 일반 /v에서도 PRE 뒤 같은 재생을 보여 줍니다(표시용, 서버에 쓰지 않음).
- **Judge 공개 동의(선택, 계약 2.22.0, Chapter v6는 2.24.0):** `judge_disclosure_consent: true`. 조건과 배정은 5.13.

### 5.7 AI 요청 처리

요청: `POST /sessions/{sid}/ai`

```json
{
  "request_id": "uuid",
  "client_id": "uuid",
  "button_id": "vocab",
  "base_seq": 57,
  "selection": {"from": 12, "to": 30, "text": "..."},
  "selection_sha256": "hex",
  "document": "제안 시점의 본문 전체 텍스트"
}
```

- `selection`(`text` 1~2000자, `to > from`): `input: selection` 버튼에서 필수, 그 밖에는 무시. `selection_sha256`(선택): 보내면 서버가 `selection.text`의 문자열 해시와 비교합니다(3단계).
- `document`(최대 8000자): `input: document` 버튼에서 필수. **`output: continue`에서는 커서 앞까지의 글**이며 빈 문자열도 됩니다(글 첫머리에서 Tab). `instruction: true` 버튼도 빈 문자열이 됩니다(참가자 요청이 입력).
- `instruction`(선택, 원래 값은 최대 2000자, 계약 2.15.0): 참가자가 직접 쓴 요청. `instruction: true` 버튼(7.3)에서는 **필수**(앞뒤 공백을 지운 뒤 1~500자, 아니면 `400 invalid_request`. 500자에 앞뒤 공백이 붙어도 통과), 그 밖의 버튼에 보내면 `400 invalid_request`. 공백은 JS `String.prototype.trim()`과 같은 글자로 지우고(SDK와 같게), 서버는 지운 값을 씁니다.
- **`phase: review` 버튼(7.3, 계약 2.15.0):** PRE를 저장한 뒤(`pre_done`·`revealed`)에만 답합니다(예: 결과 화면에서 비교할 AI 단독 초안). 세션이 `writing`이 아니면 서버는 먼저 버튼을 찾고, review 버튼이 아니거나 모르는 버튼이면 예전처럼 `409 session_closed`입니다. review 버튼은 다음 순서로 검사합니다: 상태가 `pre_done`·`revealed`가 아니면 `409 conflict`(`details.status`) → `document`·`selection`·`selection_sha256`·`instruction` 중 하나라도 있으면 `400 invalid_request` → `base_seq`가 `last_seq`와 다르면 `400 invalid_request`(`details.last_seq`, `base_seq`) → `model` → 요청 한도 → 프롬프트에 `{{text_chars}}`·`{{form}}`이 있으면 저장된 최종 문서 확인(없거나 해시가 다르면 `409 doc_corrupt`). lease는 보지 않습니다(글은 이미 고정). 프롬프트에는 참가자의 글을 넣지 않습니다: 주제와, 버튼 프롬프트에 쓴 경우 글자 수·글쓰기 중 요청·글의 형식(`{{text_chars}}`·`{{instructions}}`·`{{form}}`, 계약 2.17.0·2.19.0, 5.7.3)만 넣고 씨앗·역할 머리말은 붙이지 않습니다. REQ에 `phase: "review"`를 저장합니다. 단일 진행 슬롯(AIACTIVE)·재시도(같은 `request_id`)·attempt 2 이어받기는 같고(`{{form}}`을 쓰면 처리 시간 한도가 다름, 5.7.3), META 조건은 `status IN (pre_done, revealed)`입니다(결과를 저장할 때도). 쓰는 동안(`writing`) review 버튼을 요청하면 lease 확인 뒤 `409 conflict`(`details.status = "writing"`)이고 아무것도 기록하지 않습니다. 이벤트는 제출 뒤 받지 않으므로 이 답은 본문에 들어갈 수 없습니다(`outline_copy` 불가). review 요청은 쓰기 과정이 아니므로 지표(`ai_suggestions`), 채택도 평가 대상, Chapter coverage 계산에서 뺍니다. `reconcile`은 만료된 review 요청을 세션이 `pre_done`·`revealed`이면 `failed`, 그 밖이면 `abandoned`로 닫습니다.

**보장 수준 (정확히 구분)**

| 항목 | 보장 |
|---|---|
| 요청 멱등성 | `request_id`가 같으면 같은 제안(`suggestion_id = request_id`)으로 취급. 결과가 저장된 뒤의 재요청은 **저장된 응답을 그대로** 돌려줌 |
| 모델 호출 횟수 | **정확히 한 번을 보장하지 않습니다.** DynamoDB 기록과 모델 호출을 하나의 원자적 작업으로 묶을 수 없기 때문입니다. `request_id`당 최대 2회(첫 시도 + 만료 후 1회 재시도)로 제한합니다 |
| 중복 실행이 생기는 경우 | ① 모델 응답 후 저장 전에 프로세스(태스크)가 종료됨 ② 첫 시도가 `processing_until`을 넘겨 계속 실행되는 동안 재시도가 처리를 넘겨받음 |
| 중복 과금 | 배포 단계에서 위 두 경우 Bedrock 요금이 두 번 나갈 수 있습니다. `attempt`가 2인 기록으로 사후 확인할 수 있습니다 |
| 결과 일관성 | 결과는 한 번만 확정됩니다. 늦게 끝난 쪽은 `attempt` 조건 때문에 결과를 덮어쓰지 못합니다 |

**처리 순서**

1. **인증·세션 확인:** 토큰과 세션 소유자 확인(5.1).
2. **기존 요청 확인(맨 먼저):** `AI#<request_id>#REQ`를 읽습니다. 있으면 **입력 검증·요청 한도를 다시 하지 않습니다**(같은 요청의 재시도이므로). 이때 요청 본문에서 `request_id`·`client_id` 외 필드는 무시합니다.
   - `status`가 `pending`·`panel`·`dismissed`·종료 상태면 저장된 응답(또는 저장된 오류)을 그대로 반환. 모델을 부르지 않습니다. 저장된 응답은 REQ의 `response`(9단계 응답 JSON)입니다. 응답이 없는 `abandoned`는 `409 session_closed`, `failed` 등은 `502 llm_error`.
   - `processing`이고 `processing_until > now`면 `409 ai_in_progress`(SDK는 3초 뒤 재시도).
   - `processing`이고 만료됐으며 세션이 `writing`이 아니면 `abandoned`로 확정(아래 8단계의 "제출된 세션" 경로)하고 저장된 상태 반환.
   - `processing`이고 만료됐으며 `attempt = 1`이고 세션이 `writing`이면 조건부 Update(`status = processing AND attempt = 1 AND processing_until = :seen_until AND processing_until ≤ :now`)로 `attempt = 2`, 새 `started_at`·`processing_until`을 잡고 6단계로(재시도 인계).
   - `processing`이고 만료됐으며 `attempt = 2`면 조건부 Update로 `status = failed`, `error_code = "abandoned_processing"`, AIACTIVE 삭제(한 트랜잭션) 후 `502 llm_error`.
3. **새 요청의 입력 검증(기록 전):** 세션 `status = writing`, lease(`client_id`) 일치, 세션 META에 고정된 `buttons.yaml`(5.8)에 `button_id`가 있음, `input: selection`이면 `selection`이 있음, `selection_sha256`을 보냈으면 `selection.text`의 해시와 같음, `instruction: true` 버튼이면 `instruction`이 공백을 지운 뒤 1~500자이고 아니면 `instruction`이 없음, `input: document`이면 `document`가 비어 있지 않음(`output: continue`와 `instruction: true` 버튼은 예외), `last_seq ≤ base_seq ≤ last_seq + 90`. 하나라도 실패하면 아무것도 기록하지 않고 `400 invalid_request`(또는 `409 session_closed`·`409 lease_held`). 로컬에서 `BEDROCK_MODEL_ID`가 설정돼 있으면 여기서 `502 llm_error`(Bedrock 호출은 배포 단계).
4. **요청 한도(새 요청만):** 4.10 카운터를 올립니다. 초과면 `429 rate_limited`(기록 없음).
5. **처리 표시 + 활성 제안 확보(한 트랜잭션):** `TransactWriteItems`로 ① `S#<sid>#AIACTIVE` Put(조건 `attribute_not_exists(SK)`, 값 `suggestion_id = request_id`) ② REQ Put(조건 `attribute_not_exists(SK)`; 필드 `status = processing`, `attempt = 1`, `started_at`, `processing_until = started_at + LLM_TIMEOUT_SEC + 10초`, `button_id`, `stage`, `output`, `base_seq`, `selection`(JSON 문자열, 없으면 `null`), `selection_sha256`(보냈을 때), `rendered_prompt`(64 KB 초과면 blob 참조 `rendered_prompt_s3_key`·`rendered_prompt_sha256`), `topic`, `model_id`(mock이면 `"mock"`), `backend_version`, `buttons_sha256`, `client_id`, continue면 `candidates`, `instruction: true` 버튼이면 `instruction`(공백을 지운 원문. 500자 이하라 항상 항목 안), `instruction_sha256`, `instruction_guard`(아래 안내문 버전, 지금 `instruction-guard-v1`), `instruction: true` 버튼이고 보낸 `document`가 비어 있지 않으면 `request_document`(요청 시점의 글 그대로. 8000자 이하라 항상 항목 안. 단독 초안의 인용 빼기 기준, 5.7.3)). 두 항목이 함께 생기거나 둘 다 생기지 않으므로 "REQ 없는 AIACTIVE"는 생기지 않습니다. 실패 시 원인을 구분합니다.
   - REQ 조건 실패: 같은 `request_id`의 동시 요청 → 2단계로(최대 1회).
   - AIACTIVE 조건 실패: 다른 제안이 활성 → 그 REQ를 읽어 판단합니다.
     - 종료 상태면 AIACTIVE를 지우고(조건 `suggestion_id = :그 id`) 5단계 재시도.
     - `processing`이고 만료됐으면 `failed`(`abandoned_processing`)로 확정하고 AIACTIVE를 지운 뒤(한 트랜잭션) 5단계 재시도(클라이언트가 재시도를 포기한 경우의 복구).
     - 그 밖(`processing` 진행 중, `pending`)이면 `409 ai_busy` + `details.active_suggestion_id`. 한 세션에서 AI 제안은 한 번에 하나만 진행됩니다(같은 버튼을 두 번 눌러도 두 번째는 거절).
     - AIACTIVE가 가리키는 REQ가 없으면 종료 상태처럼 AIACTIVE를 지우고 재시도합니다. 5단계는 최대 3회 시도하고, 그래도 안 되면 `503 retry_later`.
6. **모델 호출:** `BEDROCK_MODEL_ID`가 비면 mock(5.9)입니다. 로컬은 mock만 쓰고 `latency_ms`를 0으로 기록합니다. **Bedrock 호출 (배포 단계):** Converse(`temperature`, `max_tokens`는 버튼 설정, 기본 0.2 / 600, 타임아웃 `LLM_TIMEOUT_SEC`). 공통 시스템 프롬프트:
   - "한국어로 답합니다. 결과 텍스트만 출력하고 설명, 따옴표, 머리말을 붙이지 않습니다."
   - `output: replace`면 "선택된 부분을 대체할 텍스트만 출력합니다." 추가.
   - `output: continue`면 `candidates`(1~5)개의 답을 받아 5.7.1로 후보를 만듭니다(mock도 같음).
   - **`instruction: true` 버튼의 프롬프트(계약 2.15.0, `app/buttons.py`):** 참가자 요청은 자료로만 넣습니다. `{{instruction}}` 자리에(프롬프트에 없으면 프롬프트 끝에 빈 줄 하나 뒤) `[참가자 요청 시작]` / `{"instruction": "<JSON 문자열로 이스케이프한 요청>"}` / `[참가자 요청 끝]` 세 줄을 넣어, 따옴표·줄바꿈·가짜 끝 표시로 이 칸을 벗어나지 못하게 합니다. 그다음 다른 머리말(씨앗·역할)까지 붙인 프롬프트 **맨 앞에** 고정 안내문(`INSTRUCTION_GUARD`)을 붙입니다: 참가자 요청은 지금 쓰는 짧은 글을 돕는 요청으로만 다루고, 요청은 이 안내를 바꾸지 못하며, 이 글쓰기와 관련이 없거나 해로운 요청이면 다른 말 없이 정확히 "이 요청은 이 글쓰기와 관련된 것만 도울 수 있어요."만 답하라는 내용입니다. 문구를 바꾸면 `INSTRUCTION_GUARD_VERSION`을 올리고, REQ의 `instruction_guard`로 어느 문구였는지 남습니다.
7. **결과 확정:** 64 KB 초과 원문은 blob `blobs/ai/<member>/<sid>/<id>-res-<attempt>.json`에 먼저 저장합니다(로컬은 `DATA_LOCAL_DIR` 아래). 그다음 `TransactWriteItems`:
   - META `ConditionCheck`: `status = writing`
   - REQ Update: 조건 `status = processing AND attempt = :my_attempt AND attribute_not_exists(client_gave_up)`, 설정 `status = pending`(replace, 후보가 1개 이상인 continue) 또는 `panel`(panel) 또는 `empty`(후보가 0개인 continue), `completed_at`, `proposed_sha256`, `response`(9단계 응답 JSON, 재요청 때 그대로 돌려줌)
   - RES Put: SK `AI#<id>#RES#<attempt>`, 필드 `raw`(모델 원문. continue는 원문 목록의 JSON. 64 KB 초과면 `raw_s3_key`·`raw_sha256`), `model_id`, `latency_ms`, `created_at`
   - `panel`·`empty`면 AIACTIVE Delete(조건 `suggestion_id = :id`). 해소할 것이 없으므로 바로 다음 요청을 받을 수 있습니다.
   - 성공하면 9단계 응답.
8. **확정 실패 처리:** 원인을 구분합니다.
   - META 조건 실패(세션이 이미 제출됨): 두 번째 트랜잭션으로 REQ `processing → abandoned`(조건 `attempt = :my_attempt`), RES Put, AIACTIVE Delete → `409 session_closed`.
   - REQ 조건 실패이고 `client_gave_up`이 있음: REQ `processing → client_error`, RES Put, AIACTIVE Delete → 응답은 저장된 상태 반환(SDK는 이미 포기함).
   - REQ 조건 실패이고 `attempt`가 다름: 다른 시도가 처리를 넘겨받았다는 뜻 → 이 결과의 RES만 `RES#<my_attempt>`로 남기고(분석용) 2단계로.
9. **응답:** `{"suggestion_id","button_id","stage","output","original","proposed","proposed_sha256","base_seq"}`.
   - `original`: 보낸 `selection.text`. `replace`에서는 바꿀 글, `panel`에서는 카드에 함께 보여 줄 맥락(선택한 글). `input`이 `topic`·`document`이면 빈 문자열.
   - `output: continue`면 `"candidates": [{"text","sha256"}, ...]`(0~`candidates`개)가 더 붙고, `original`은 `""`, `proposed`는 첫 후보(없으면 `""`), `proposed_sha256`은 **후보 묶음 전체의 해시**(후보 텍스트를 `\n`으로 이은 문자열의 해시)입니다. 수락 이벤트는 고른 후보를 `candidate_index`·`candidate_sha256`으로 밝힙니다(7.2).
10. **Bedrock 오류 (배포 단계):** 타임아웃·일시 오류(스로틀·5xx)는 서버에서 재시도하지 않습니다. 조건부 Update(`attempt = :my_attempt`)로 `status = failed`, `error_code`(`timeout`·`throttled`·`model_error`), RES Put(`RES#<attempt>`, 오류 기록), AIACTIVE Delete를 한 트랜잭션으로 하고 `502 llm_error`. 사용자는 버튼을 다시 눌러 새 `request_id`로 요청합니다.

**만료 정리:** `reconcile.py`는 `processing_until`이 지난 `processing` 제안을 찾아, 세션이 `writing`이 아니면 `abandoned`, `writing`이면 `failed`(`abandoned_processing`)로 확정하고 AIACTIVE를 지웁니다.

- API의 복구 경로(2단계 인계)와 동시에 돌 수 있으므로, reconcile의 모든 갱신은 **읽은 값을 조건으로 건 트랜잭션**입니다: REQ Update 조건 `status = processing AND attempt = :seen_attempt AND processing_until = :seen_until`, AIACTIVE Delete 조건 `suggestion_id = :id`. 조건이 실패하면 API가 먼저 처리한 것이므로 그 제안은 건너뜁니다.
- 같은 이유로 API의 인계(2단계)도 `processing_until = :seen_until` 조건을 함께 씁니다.
- `reconcile.py`는 기본이 보고만 하는 모드이고, `--apply`일 때만 씁니다. 만료된 `processing` 제안은 기본 실행에서 목록만 보여 주고("would become …"), `--apply`로 정리합니다.

**제안 상태 기계와 해소 규칙:** 7.7(공통 계약).

**해소 이벤트 검증 (이벤트 저장 트랜잭션 안, 5.5의 3·4단계)**

| 사례 | 처리 |
|---|---|
| 정상 `ai_accept`(REQ `pending`, `base_seq`·`proposed_sha256` 일치, 사이에 문서 변경 이벤트 없음, `seq > base_seq`) | 이벤트 Put + REQ `pending → accepted` + AIACTIVE Delete를 **한 트랜잭션**으로 |
| 같은 제안을 두 번 수락 / 거절한 제안을 다시 수락 | 두 번째 이벤트는 저장, REQ는 그대로, `ai_conflict` 플래그 |
| 다른 세션의 `suggestion_id` | 이 세션 PK에서 REQ를 찾지 못함 → 저장 + `ai_conflict` |
| 수락 step과 제안 내용 불일치 | 서버는 step을 재생하지 않으므로 이 시점에는 판정하지 않음. 재현 검증(5.11)이 `applied_sha256`과 실제 적용 결과를 비교해 `failed` 처리 |
| AI 응답 후 사용자가 제출 | 제출 트랜잭션이 남은 `pending` 제안을 `abandoned`로 바꾸고 AIACTIVE를 지움(5.10) |
| 정상 수락 이벤트의 재전송 | 5.5 1단계에서 이미 저장된 것으로 판정 → 해시 비교만, REQ 재갱신 없음 |
| `ai_error`(클라이언트가 응답을 못 받음) | REQ가 `pending`이면 `client_error` + AIACTIVE Delete. `processing`이면 REQ에 `client_gave_up = true`만 표시(7단계에서 결과가 오면 `client_error`로 확정). `failed`·없음이면 상태 변경 없이 저장(정상) |
| 새로고침 후 남은 `pending` | SDK가 `ai_stale(reason: "resumed")`를 보내 정리(필요한 값은 `GET /sessions/{sid}`의 `active_suggestion`에 있음) |
| 해소 이벤트가 아직 전송 전인데 새 AI 요청 | SDK가 AI 요청 전에 큐를 비우므로 정상 흐름에서는 없음. 생기면 `ai_busy` → SDK가 큐를 비운 뒤 재시도 |
| `ai_reopen`이 continue가 아닌 제안을 가리킴 | 저장 + `ai_conflict` |
| `outline_copy`(패널 카드 → 본문) | 서버는 제안 상태를 바꾸지 않음(REQ는 `panel` 그대로). `suggestion_id`가 이 세션의 `panel` 상태 REQ가 아니면 `ai_conflict` 플래그. 넣은 글자는 `prov` mark로 남고 재현 검증이 확인 |
| `outline_copy`의 일부 넣기(`part_index`·`part_count`가 있음, 계약 2.15.0) | 위 조건에 더해 `part_index`·`part_count`가 정수(불리언 아님)이고 `0 ≤ part_index < part_count`, `text`가 비지 않은 문자열이며, 그 답(REQ `response.proposed`)을 `splitAnswerParts` 규칙(`app/answer_parts.py`)으로 나눈 문장 수가 `part_count`이고 `text`가 `part_index`번째 문장과 같아야 함. 아니면 저장 + `ai_conflict`. 둘 다 없으면(답 전체 넣기) 예전 그대로 `text`를 보지 않음 |
| `label_mark`의 `suggestion_id`가 `null` | 정상(연결한 제안 없는 "AI 영향" 표시) |
| `label_mark`의 `suggestion_id`가 이 세션의 REQ가 아님(다른 세션, 없는 ID, UUID 아님) | 저장 + `label_conflict` 플래그. REQ 상태는 보지 않음(어떤 상태의 요청이든 연결 가능) |

**`output: continue` 해소 규칙 (CoAuthor)** — 후보는 커서 위치에 들어가므로 "요청 뒤 문서가 바뀌었는지"는 보지 않습니다. 모든 경우 `base_seq`·`proposed_sha256`(후보 묶음 해시)가 REQ와 같고 `seq > base_seq`여야 합니다. 상태는 한 배치 안의 앞선 이벤트까지 반영한 현재 상태로 판단합니다.

| 이벤트 | 허용되는 현재 상태 | 결과 |
|---|---|---|
| `ai_accept` | `pending`, `dismissed` | `accepted`. 추가로 `candidate_index`가 정수이고 후보 범위 안이며 `candidate_sha256`이 그 후보의 `sha256`과 같아야 함 |
| `ai_reject`(닫기, `reason` 선택) | `pending`, `dismissed` | `dismissed`. 기다리는 동안 타이핑해 취소한 것도 `ai_reject`(`reason: "typed_while_waiting"`)로 기록 |
| `ai_reopen`(다시 열기) | `dismissed` | 상태 변화 없음(기록만) |
| `ai_stale` | `pending` | `stale` |
| 위 조건에 맞지 않음 | - | 저장 + `ai_conflict`, 상태 변화 없음 |

- `pending`에서 벗어날 때 AIACTIVE를 지웁니다. 따라서 `dismissed` 제안이 있어도 새 AI 요청을 할 수 있고, 닫았던 후보를 나중에 다시 열어 수락할 수 있습니다.
- `ai_error`는 continue도 일반 규칙(위 표)을 따릅니다.

#### 5.7.1 `output: continue` 후보 만들기 (`app/continuation.py`)

CoAuthor(Lee et al., CHI 2022, 부록 A.3)를 따릅니다. 커서 앞 글(`document`)로 버튼의 `candidates`개(1~5) 답을 받아:

1. 각 답에서 공백을 하나로 줄이고 **첫 문장만** 남깁니다(`. ! ? 。 …` 뒤에 닫는 따옴표·괄호가 올 수 있고, 그 뒤가 공백이나 끝). 최대 200자.
2. 빈 문장과 이미 나온 문장은 버립니다(중복 제거). 그래서 후보 수는 요청한 수보다 적을 수 있고, 0개면 상태가 `empty`입니다.
3. 커서 앞 글이 공백으로 끝나지 않으면 후보 앞에 공백 하나를 붙입니다.
4. 저장·해시하는 텍스트는 에디터가 실제로 넣는 텍스트와 정확히 같습니다(후보별 `sha256`).

#### 5.7.2 AI 요청 기록 조회 `GET /sessions/{sid}/ai`

프롬프트 기록·타임라인과 새로고침 뒤 패널 카드 복원용입니다(SDK `api.listAI`).

```json
{"requests": [
  {"suggestion_id": "uuid", "button_id": "elaborate", "stage": "sentence", "output": "panel",
   "status": "panel", "base_seq": 12, "started_at": "2026-11-08T10:31:22.123Z",
   "resolved_seq": null, "context": "보낸 선택 글(없으면 빈 문자열)",
   "suggestion": {"...": "POST /ai 9단계 응답과 같은 객체, 아직 없으면 null"}}
]}
```

- `instruction`(계약 2.15.0): `instruction: true` 버튼의 요청에만 있는 키(공백을 지운 참가자 요청). 다른 요청에는 키가 없어 예전 기록과 Chapter 증거 v1 해시가 그대로입니다.
- `phase`(계약 2.15.0): `phase: review` 버튼의 요청에만 있는 키(`"review"`). 같은 이유로 다른 요청에는 없습니다.

- 이 세션의 모든 REQ를 `started_at` 순서로. 세션 상태와 무관하게 조회할 수 있습니다.
- 세션 주인만 볼 수 있습니다(다른 팀원은 `404 not_found`, 5.1).
- 프롬프트 원문(`rendered_prompt`)과 RES 원문은 돌려주지 않습니다. 에디터는 프롬프트를 보지 않습니다.

#### 5.7.3 review 버튼의 프롬프트 변수 (AI 단독 초안)

review 버튼(7.3)의 답은 결과 화면에서 참가자 글과 비교하는 "AI가 같은 주제로 혼자 쓴 글"이므로 프롬프트에 참가자의 글을 넣지 않습니다. 쓸 수 있는 변수는 `{{topic}}`, `{{text_chars}}`, `{{instructions}}`, `{{form}}`뿐이고(`app/buttons.py`), 채운 프롬프트는 REQ의 `rendered_prompt`에 감사 기록으로 남습니다. 화면용 기록(`GET /sessions/{sid}/ai`)과 mock의 답(5.9)은 이 변수들과 관계없이 같습니다.

- **`{{text_chars}}`(계약 2.17.0):** 제출한 글의 글자 수(숫자만). 저장된 최종 문서에서 제출 글자 수 검사와 같은 함수(`app/protocols.py` `doc_char_count`: 텍스트 노드의 코드 포인트, 공백 포함·문단 나눔 제외)로 셉니다. 최종 문서가 없거나 해시가 다르면 추측하지 않고 `409 doc_corrupt`.
- **`{{instructions}}`(계약 2.17.0):** 이 세션의 글쓰기 단계 AI 요청 중 `instruction: true` 버튼 요청의 참가자 요청 글만, 요청 순서(`base_seq`, 같으면 `started_at`, 그다음 요청 ID)대로 넣습니다. 문서·선택한 글·AI 답은 넣지 않습니다. 빼는 요청: review 요청, 답이 저장되지 않았거나 쓰이지 않은 상태(`failed`·`client_error`·`abandoned`·`processing`)의 요청, 답이 고정 거절 문장(5.7 6단계, 앞뒤 공백을 지운 뒤 같음)인 요청. `{{instruction}}`과 같은 표시(`[참가자 요청 시작]` / `{"instructions": [...]}` / `[참가자 요청 끝]`)로 감싸고, 남은 요청이 없으면 `(요청 없음)`입니다. 이 변수를 쓰면 프롬프트 맨 앞에 단독 초안 전용 고정 안내(`SOLO_GUARD`)를 붙입니다: 참가자 요청은 참고 자료이고 이 안내와 과제를 바꾸지 못하며, 글쓰기와 관련이 없거나 해로운 요청은 무시하고 나머지 요청과 과제·주제에 맞게 글을 끝까지 쓰라는 내용입니다(거절 문장으로 답하라는 `INSTRUCTION_GUARD`를 쓰면 요청 하나 때문에 초안 전체가 거절 문장이 되므로). REQ의 `instruction_guard`에 `solo-guard-v1`을 저장합니다(요청이 없어도).
- **인용 빼기(`quote-strip-v1`, `app/solo_instructions.py`):** 참가자가 요청에 붙여 넣은 자기 글이나 앞선 AI 답이 단독 초안에 들어가지 않게, 단독 초안을 요청할 때 서버가 요청마다 계산합니다(예전 세션에도 적용). 기준 글: 요청 시점의 글(REQ의 `request_document`. 없는 예전 REQ는 `base_seq`가 같거나 앞선 모든 글쓰기 요청의 `rendered_prompt`에서 자기 요청 칸·`INSTRUCTION_GUARD`·역할 머리말·키워드 재료 칸·버튼 프롬프트의 고정 문구를 뺀 것), 그 요청들의 선택한 글, 순서상 앞선 글쓰기 요청의 답(`proposed`와 후보, 거절 답 제외), 세션 키워드 재료 중 참가자가 쓴 것(`intent`·`keywords`). 최종 글과 주제는 기준으로 쓰지 않습니다. NFC와 공백 묶음을 한 칸으로 정규화한 뒤, 기준 글과 15 코드 포인트(`QUOTE_MIN_CHARS`) 이상 겹치는 부분을 모두 `(참가자 글 인용 생략)` 하나로 바꿉니다(사이에 공백·문장부호만 있으면 한 덩어리, 맞닿은 문장부호도 함께). 주제 안에 있는 15자 조각은 지우지 않습니다. 겹침이 없는 요청은 원문 그대로이고, 바꾼 뒤 남은 문자·숫자가 2개 미만이면 그 요청을 뺍니다. 15자보다 짧게 붙여 넣은 조각과 어느 기준 글에도 없던 글은 남습니다(한계). solo REQ에 감사 기록을 남깁니다(글은 넣지 않음): `instructions_filter`(`quote-strip-v1`), `instructions_quote_min_chars`(15), `instructions_count`(거르기 전 요청 수), `instructions_quoted`(지운 부분이 있는 요청 수), `instructions_dropped`(뺀 요청 수), `instructions_stripped_chars`(표시로 바꾼 코드 포인트 수). 계약 버전은 바뀌지 않았습니다.
- **`{{form}}`(계약 2.19.0, `app/form_probe.py`, `form-probe-v1`):** 제출한 글의 형식과 시점(예: `수필·에세이, 1인칭`). 서버가 저장된 최종 문서의 글로 따로 분류 호출을 한 번 합니다. 글은 표시(`[분류할 글 시작]` / `{"text": ...}` / `[분류할 글 끝]`) 안의 자료로 주고 그 안의 지시는 무시하게 합니다. 답이 JSON 한 줄 `{"form", "pov"}`(정확히 이 두 키, ` ```json ` 울타리는 허용)이고 두 값이 목록(form: `이야기`·`수필·에세이`·`칼럼·논설문`·`편지`·`시`·`기타`, pov: `1인칭`·`2인칭`·`3인칭`·`혼합·없음`) 안에 있을 때만 그 값을 넣습니다. 파싱·검사 실패(`invalid`)나 호출 실패(`failed`)는 `알 수 없음`이고 초안은 그대로 진행합니다. 글은 분류 호출에만 가고 단독 초안 프롬프트에는 열거 값만 들어갑니다. 분류 호출은 초안과 같은 모델(요청의 `model`, 없으면 기본), 분류 전용 시스템 프롬프트(`app/llm.py` `SYSTEM_CLASSIFY`: JSON 한 줄만 출력. 5.7 6단계의 공통 시스템 프롬프트는 따옴표를 금지하므로 쓰지 않음), 온도 0, `max_tokens` 64로 합니다. 분류는 REQ를 저장(5.7 5단계)한 뒤에만 돌고, 분류 결과와 그 값으로 채운 프롬프트를 그 시도(`attempt`) 조건으로 함께 저장합니다. 그래서 같은 `request_id`의 재시도·동시 요청은 다시 분류하지 않고, 저장 전에 멈춘 요청은 attempt 2가 이어받을 때 한 번 분류합니다(이어받기 전에 최종 문서를 읽어, 없거나 깨졌으면 attempt 1을 `failed`(`abandoned_processing`)로 닫고 AIACTIVE를 지운 뒤 `409 doc_corrupt`). 호출이 두 번이므로 `{{form}}`을 쓰는 요청의 `processing_until`은 `started_at + 2 × (2 × LLM_TIMEOUT_SEC + 5) + 10초`입니다. REQ 감사 기록: `form_probe`(버전), `form_probe_status`(`ok`·`invalid`·`failed`, 분류 전 `pending`), `form_probe_form`·`form_probe_pov`(검사한 값 또는 `알 수 없음`), `form_probe_model_id`, `form_probe_latency_ms`, `form_probe_raw`(모델 답 그대로, 64 KB 초과면 blob), `form_probe_text_sha256`(분류한 글의 해시), 실패면 `form_probe_error_code`, 고른 모델이면 `form_probe_temperature_sent`·`form_probe_max_tokens_sent`.

### 5.8 `buttons.yaml` 로딩과 세션 고정

- 원본: 로컬은 `$BUTTONS_LOCAL_DIR/<variant>/buttons.yaml`(기본 `editor/variants/<variant>/buttons.yaml`), 배포 단계에서는 `s3://$CONFIG_BUCKET/config/<variant>/buttons.yaml`. 미리보기 채널(5.2)의 세션은 `config/preview/<variant>/<version>/buttons.yaml`(미리보기 배포가 올림, editor SPEC 8.7).
- **세션 생성 시 파일 내용을 읽어 7.3 스키마로 검증하고, 원문(최대 32 KB)과 `buttons_sha256`(파일 바이트의 sha256)을 세션 META에 복사합니다.** 이후 그 세션의 AI 요청과 `GET /sessions/{sid}/buttons`는 META의 사본만 씁니다. 세션 도중 팀원이 설정을 바꿔도 진행 중인 세션의 프롬프트는 바뀌지 않으며, 별도 캐시를 두지 않습니다.
- 검증 실패, 또는 그 변형 폴더에 `buttons.yaml`이 없음: `422 invalid_buttons_config`(message에 이유). 변형 이름이 형식(7.1)에 맞아도 폴더가 없으면 세션을 만들 수 없습니다.
- `GET /sessions/{sid}/buttons`는 `id`, `label`, `stage`, `input`, `output`만(continue면 `candidates`도, `instruction: true` 버튼이면 `"instruction": true`도, `phase: review` 버튼이면 `"phase": "review"`도) 돌려주고 `prompt`·`temperature`·`max_tokens`는 돌려주지 않습니다.

### 5.9 mock 응답

`BEDROCK_MODEL_ID`가 비어 있을 때(`app/mock_ai.py`). 입력이 같으면 항상 같은 결과. 아래 "입력 텍스트"는 선택 글이 있으면 선택 글, 없으면 `document`입니다.

**`output: replace`** (`mock_suggestion`)

| 조건 | 결과 |
|---|---|
| `stage: revision` | 입력 텍스트의 첫 어절 앞에 `[수정]`을 붙인 결과 |
| `stage: sentence` | 입력 텍스트 + `" (mock 문장)"` |
| `stage: structure` | 여러 문단이면 문단 순서를, 한 문단이면 문장 순서를 뒤집은 결과(문장 1개면 그대로) |
| `stage: idea` | `"[mock] 개요\n1. <topic> 소개\n2. 경험\n3. 정리"` |

**`output: panel`** (`mock_panel`, 모든 단계)

| 조건 | 결과 |
|---|---|
| `stage: idea` | `"[mock] 개요\n1. <topic> 소개\n2. 경험\n3. 정리"` |
| `stage: revision` | replace의 revision과 같음(`[수정]` 붙이기) |
| `stage: structure` | `"요약하면, <입력 텍스트의 첫 문장>"`(입력이 비면 주제) |
| `stage: sentence` | 고정 문장 목록(8개)에서 고른 두 문장. 시작 위치는 입력 텍스트 길이 % 8 |

**`instruction: true` 버튼** (계약 2.15.0): panel은 `mock_instruction_panel`(고정 문장 목록(8개)에서 고른 세 문장, 시작 위치는 공백을 지운 요청 길이 % 8), replace는 `mock_instruction_rewrite`(선택 글의 첫 어절 앞에 `[다듬음]`). 요청 내용은 따르지 않고, 관련 없는 요청의 거절 문장도 흉내 내지 않습니다.

**`phase: review` 버튼** (계약 2.15.0, `mock_review_panel`): `"[mock] <주제>에 대한 짧은 이야기. "` 뒤에 고정 문장 목록(8개)의 세 문장. 시작 위치는 주제 길이 % 8. SDK mock도 같은 글을 줍니다. 답은 `{{text_chars}}`·`{{instructions}}`·`{{form}}`과 관계없이 같고, `{{form}}`의 분류 호출(5.7.3) mock은 항상 `{"form": "이야기", "pov": "1인칭"}`(값 `이야기, 1인칭`, `form_probe_model_id` `"mock"`)입니다.

**`output: continue`** (`mock_continuations`): 고정 문장 목록(8개)에서 `candidates`개의 답을 만들고, 답마다 두 문장을 넣습니다(서버의 "첫 문장만" 단계가 실제 모델과 같은 방식으로 동작하게). 시작 위치는 커서 앞 글 길이 % 8.

### 5.10 제출

요청: `POST /sessions/{sid}/submit {"client_id", "final_seq", "doc", "doc_sha256", "text"}`

1. 해시 재계산·확인(다르면 `400 invalid_request`), `text` UTF-8 8 KB 이하(넘으면 `400 invalid_request`). 세션이 `writing`이면 이어서: Chapter 프로토콜(`keyword-chapter-v1`·`-v2`) 세션은 문서가 문단과 텍스트 노드로만 되어 있는지(줄바꿈·인라인 노드가 있으면 `400 invalid_request`, 고치지 않음), `doc`의 글자 수가 세션 범위(7.1, 저장된 `submit_min_chars`·`submit_max_chars`, 없으면 120–200자) 안인지(밖이면 `400 invalid_request` + `details: {chars, min, max}`), 초안 확정이 필요한 세션(`baseline-v1`: `review_enabled`이고 키워드 시드가 없는 세션. 사람 초안을 먼저 확정(`POST /sessions/{sid}/baseline`)한 뒤에 AI 요청과 제출을 받음)이면 확정했는지(아니면 `409 baseline_required`) 확인합니다.
2. 최종 스냅샷 blob 저장(5.6과 같은 키 규칙).
3. 활성 제안이 있으면 그 REQ를 읽습니다.
4. `TransactWriteItems`: META 갱신(조건 `status = writing` AND `last_seq = :final_seq` AND lease 일치; 설정 `status = submitted`, `final_seq`, `final_doc_s3_key`, `final_doc_sha256`, `final_text`, `submitted_at`, `replay_status = unverified`) + SNAP 항목 Put(조건 `attribute_not_exists(SK) OR doc_sha256 = :h` — 같은 seq에 주기 스냅샷이 이미 있어도 내용이 같으면 통과. 다르면 `409 seq_conflict` + 플래그) + (활성 제안이 `pending`이면) REQ `pending → abandoned`(조건 `status = pending`) + AIACTIVE Delete.
5. `last_seq ≠ final_seq`면 `409 unsynced_events` + `{"last_seq"}`. SDK는 남은 이벤트를 보내고 다시 제출합니다.
6. 이미 `submitted`(또는 그 뒤 상태)이고 `final_doc_sha256`이 같으면 `200`(재시도), 다르면 `409 conflict`. 트랜잭션이 META·제안 상태 변화로 실패하면 한 번 더 판단하고, 그래도 안 되면 `503 retry_later`.
7. 활성 제안이 `processing`인 상태로 제출되면, 그 요청이 나중에 끝날 때 5.7 7단계의 META `ConditionCheck`가 실패해 `abandoned`로 확정됩니다. 그 전에 프로세스가 죽으면 `reconcile.py`의 만료 정리가 `abandoned`로 확정합니다.

### 5.11 재현 검증 (replay)과 검증 상태

**상태 구분**

| 대상 | 상태 | 의미 |
|---|---|---|
| 스냅샷 | 저장됨(별도 필드 없음) | 서버가 받은 `doc`의 해시를 다시 계산해 `doc_sha256`과 같을 때만 저장. **해시가 맞다는 것은 전송 중 손상이 없다는 뜻일 뿐, 이벤트로 재현된다는 뜻이 아닙니다** |
| 세션 | `replay_status = unverified` | 제출됨, 재현 검증 전(기본값) |
| 세션 | `replay_status = verified` | 초기 문서에서 이벤트를 재생한 결과가 모든 스냅샷·최종 문서 해시와 일치 |
| 세션 | `replay_status = failed` | 재생 실패 또는 해시 불일치. `integrity_flags`에 `replay_failed` 추가 |

- 팀장이 `uv run python -m scripts.export --out <폴더>`(`server/backend/`에서)로 내보냅니다. `--out`은 새 폴더이거나 비어 있어야 합니다(아니면 거절, 종료 코드 2. `--session`도 같음). 옆의 임시 폴더에 다 쓴 뒤 옮기므로 한 폴더에 두 export가 섞이거나 반쯤 쓴 export가 남지 않습니다. 형식: `<폴더>/<member_id>/<session_id>/` 아래 `meta.json`, `events.jsonl`(seq 순, 분리 저장한 payload를 풀어서), `snapshots/<seq>.json`, `ai.jsonl`(REQ·RES. `instruction: true` 버튼의 REQ에는 `instruction`·`instruction_sha256`·`instruction_guard`와 보낸 글이 있으면 `request_document`, review 버튼의 REQ에는 `phase`와 5.7.3의 감사 기록(`instruction_guard`·`instructions_*`·`form_probe_*`). 64 KB를 넘어 blob에 둔 글은 풀어서), `surveys.json`(5.13의 선택 항목은 보낸 것만), `metrics.json`, `event_times.jsonl`(이벤트마다 한 줄 `{"received_at","seq"}`, seq 순. 서버가 이벤트를 받은 시각이고 없으면 `null`. `events.jsonl`은 바이트까지 그대로, 계약 2.27.0), Judge 동의 세션은 `judge_disclosure.json`(RESULT·EXPOSURE, `-judge-ab-v7`은 대기 기록 `WAIT`도), `-judge-ab-v7` 세션은 `judge_worker.json`(`{"job","attempts","calls"}`, `raw_response` 속성은 뺌, 계약 2.28.0). `display.json`(5.16의 화면 표시 기록을 종류별로 `{"<kind>":{"kind","shown_at","results_ui_version","summary","summary_sha256","server_git_sha","build_git_sha","variant_tree_sha256","sdk_tree_sha256","repeat_count","repeats","differs_count","differing_summary_sha256s","differing_summaries","differing_results_ui_versions"}}`, 없으면 `{}`, 계약 2.27.0). 동의·온보딩 기록이 있는 참가자는 세션 폴더 옆에 `<폴더>/<member_id>/participant.json`(5.15, 계약 2.26.0)도 받습니다. `manifest.json`에는 각 파일의 sha256(`files`), 세션마다 이벤트 수(`sessions`: `{"<member>/<sid>": {"event_count"}}`, 그 세션 `events.jsonl`의 줄 수), 언제·어디서 만든 export인지(`exported_at`: 읽기를 시작한 UTC 시각, `env`: 테이블 `cowrite-<env>`면 `<env>` 아니면 테이블 이름, `table`, `git_sha`·`git_dirty`: export를 돌린 저장소 커밋과 `server/backend`의 커밋 안 된 변경 여부, git이 없으면 `null`)를 기록합니다. `files`만 읽는 기존 도구는 그대로 동작합니다. 테이블 전체를 scan합니다. scan은 한 시점이 아니므로(세션의 EV 항목이 META보다 먼저 읽힘) 저장된 이벤트가 정확히 1..`last_seq`가 아닌 세션은 세션 하나를 한 번 더 읽습니다(`_consistent`, 최대 3번). META가 그대로인데 남는 간격은 실제 간격이라 그대로 내보내고(재현 검증이 `failed`로 잡음), 계속 바뀌는 제출 세션은 빼고 `skipped <member>/<sid>`로 보고합니다(`export(out, skipped)`가 목록을 돌려줌. `writing` 세션은 마지막 읽기 그대로).
- ProseMirror step 재생은 같은 스키마를 가진 SDK에서만 정확하므로, 검증 도구는 `editor/`의 `pnpm verify-sessions`(Node)입니다(editor SPEC 5.9).
- 검증 항목: seq 연속성, 각 step 적용 성공, 스냅샷 seq마다 문서 해시 일치, 최종 문서 해시 일치, `ai_accept`마다 적용된 텍스트의 해시 = `applied_sha256`, `x_postprocess`가 없는 수락은 `applied_sha256 = proposed_sha256`. **continue 수락은 `proposed_sha256`(후보 묶음 해시) 대신 고른 후보의 해시(`candidate_sha256`)와 비교합니다.** `replay_status`를 정하는 재현 검증은 이 중 `applied_sha256 = proposed_sha256`(또는 `candidate_sha256`) 주장만 비교하고, 실제로 넣은 글의 해시 = `applied_sha256`과 수락 전후 문서의 AI 표시 글자, REQ/RES 짝, REQ 상태와 해소 이벤트의 일치는 결과 파일의 `ai_audit`(점검 S9, editor SPEC 5.9)이 검사합니다. `ai_audit`이 실패하면 verify-sessions 종료 코드 1이지만 `replay_status`는 바꾸지 않고 서버에 기록하지 않습니다. 결과 파일의 `input_audit`(점검 S11, editor SPEC 5.9)은 초당 15자 이상인 `human_input` 묶음과 테스트 세션(META `is_test`, `study` export의 기본 테스트 계정, `[smoke]` 주제)을 표시만 하고, 종료 코드·`replay_status`를 바꾸지 않으며 서버에 기록하지 않습니다.
- 결과의 출처(`provenance`, verify-sessions 결과 형식 버전 2, editor 5.9): export `manifest.json`의 sha256(앵커), 검증한 `meta.json`의 세션 상태(`status`·`final_seq`·`last_seq`·`final_doc_sha256`), 검증 도구(`tool: "verify-sessions"`·`version: 2`·`sdk_version`·`git_sha`·`git_dirty`(커밋 안 된 editor 변경 여부. 참이면 apply가 경고)). verify-sessions는 검사가 모두 끝나면 종료 코드 0, 재현이나 프로토콜 검사나 AI 기록 검사(`ai_audit`)가 실패하면 1(결과는 모두 씀), 사용법 오류 2(비어 있지 않거나 폴더가 아니거나 export 안에 있는 `--output` 포함), export가 manifest와 다르거나(해시, manifest에 없는 파일·폴더, 세션별 `event_count`와 `events.jsonl` 줄 수 불일치. `sessions`가 없는 옛 manifest는 앞의 둘만 검사하고 경고) 예상 못 한 오류로 멈추면 3(결과가 빠졌을 수 있어 기록하지 않음)입니다.
- 결과 기록: 팀장이 `uv run python -m scripts.reconcile --apply-verification <결과 폴더>`로 합니다(관리자 API는 만들지 않음). **기본은 dry run**(무엇이 바뀔지만 보여 줌)이고 `--yes`일 때만 씁니다. `<결과 폴더>/*.json`의 각 결과 `{session_id, member_id, status: verified|failed, first_mismatch_seq, checked_snapshots, provenance}`를 읽어 META `replay_status`, `replay_checked`(결과 JSON. 예전 모양 그대로라 `protocol_audit`·`ai_audit`·`input_audit`·`provenance`는 뺌), `replay_provenance`(`provenance`의 정렬 JSON 문자열)에 기록하고, `failed`면 `replay_failed` 플래그를 붙입니다.
  - `provenance`가 없거나 형식이 틀린 결과(앵커·해시가 sha256이 아님, seq가 정수가 아님, 검증 도구가 verify-sessions 버전 2가 아님)는 `invalid`로 건너뜁니다. 한 폴더의 결과는 한 export(앵커 하나)에서 나와야 하고, 아니면 아무것도 하지 않고 멈춥니다(종료 코드 2). `--export <export 폴더>`를 주면(`verify_apply`는 항상) 앵커를 그 폴더의 `manifest.json` sha256과도 비교하고, 다르면 같은 방식으로 멈춥니다.
  - 세션이 검증한 상태 그대로(`provenance.session`의 네 필드)이고 `replay_status`가 `unverified`이거나 없을 때만(`--overwrite`면 읽은 값 그대로일 때만), 둘을 한 DynamoDB 조건식으로 묶어 씁니다(조건부 쓰기). 그사이 다시 열리거나 다시 제출되거나 기록된 세션은 `stale`로 건너뛰고 덮어쓰지 않습니다. 이미 다른 `verified`/`failed`가 있으면 `--overwrite` 없이는 건너뛰고(`conflict`), 덮어써도 `replay_failed` 플래그는 남습니다.
  - 종료 코드: `--yes`에서 `stale`·`not_found`·`invalid`가 하나라도 있으면 1, 그 밖은 0(`--overwrite` 없는 `conflict`는 정책이라 0).
  - 한 번에 돌리기: `uv run python -m scripts.verify_apply --env local|pilot|study [--yes] [--overwrite]`가 임시 폴더에 export → `pnpm verify-sessions`(Node 하위 프로세스) → apply(기본 dry run)를 잇고, 끝에(오류·Ctrl+C·SIGTERM·SIGHUP에도) 임시 폴더를 지웁니다. verify-sessions가 0·1 밖으로 끝나거나 결과 수가 제출 세션 수와 다르면 아무것도 쓰지 않습니다. `local`은 빈 `DDB_ENDPOINT_URL`이나 `cowrite-pilot`·`cowrite-study` 테이블을 거절하고, `pilot`·`study`는 데이터 버킷(`--data-bucket` 또는 `DATA_BUCKET`)이 필요합니다. export에서 빠진 세션이 있거나 `--yes`에서 기록하지 못한 결과가 있으면 종료 코드 1입니다.
  - 배포 단계에서는 결과 파일을 데이터 버킷 `verification/<member>/<sid>.json`에도 남깁니다.
- **분석 기본 포함 기준: `replay_status = verified`이고 `integrity_flags`가 비어 있는 세션.** `client_recovery`만 있는 세션은 따로 표시해 포함 여부를 분석 단계에서 정합니다. 나머지는 제외합니다.

### 5.12 지표 계산

- `GET /sessions/{sid}/metrics`: PRE 저장 전이면 `409 conflict`. 첫 조회 때 계산해 `S#<sid>#METRICS`에 저장하고, 상태를 `revealed`로, META `metrics_first_served_at`을 기록합니다. 이후 조회는 저장값을 반환합니다.
- 계산은 7.6의 순수 함수(`app/metrics.py`)로, 입력은 최종 스냅샷, 커밋된 이벤트(글자 수는 payload의 `chars`), 서버 AI 기록(REQ 상태 목록)입니다.
- 응답의 `verification`은 조회 시점의 `replay_status`입니다(저장된 값이 아니라 조회할 때마다 META에서 채움). 결과 공개 시점에는 거의 항상 `unverified`이므로 화면은 "검증 전 잠정 값"으로 표시합니다. 재현 검증이 `failed`가 되어도 이미 보여준 값은 바꾸지 않으며, 분석에서 제외 기준으로만 씁니다.

### 5.13 설문과 시점 기록

- `POST /sessions/{sid}/survey/pre {"self_pct": 0~100 정수, "reason": "1~1000자"}` (상태 `submitted`). 서버가 `pre_submitted_at` 기록.
- PRE·POST 공통 선택 항목(계약 2.15.0, 저작권 등록 루브릭 연구): `registration_guess`(`"full"` 전체 인정 / `"partial"` 일부 인정 / `"none"` 불인정), `ownership`("이 글은 내 글이다" 1~5 정수, 엄격 검사). 다른 값은 `400 invalid_request`. 보낸 항목만 설문 JSON에 저장하므로(보내지 않거나 `null`이면 키 없음) 다른 변형의 저장 내용은 예전과 같습니다.
- POST 전용 선택 항목(계약 2.15.0): `solo_difference`("두 글이 얼마나 다르다고 느끼나요?" 1 거의 같다 – 5 완전히 다르다, 엄격한 정수). 다른 값은 `400 invalid_request`, PRE에 보내면 `400 invalid_request`. 보냈을 때만 저장합니다.
- POST 전용 선택 항목(계약 2.16.0, `rubric-copyright`): `self_quadrant`(참가자가 자기 글에 대해 고른 네 칸 중 하나: `aligned_high` / `over_attribution` / `under_attribution` / `aligned_low`. 소유감 × 안내서 기준 범위의 칸으로, SDK `OwnershipCell`과 같은 문자열). 서버는 칸을 계산하지 않습니다(SDK 재생이 필요). 다른 값이나 PRE에 보내면 `400 invalid_request`. 보냈을 때만 저장합니다.
- PRE·POST 공통 선택 항목(계약 2.21.0, 저작권 변형 `seungwoo-rubric-copyright` 미리보기용으로 만들었고 지금은 `rubric-copyright` 결과 v9(`rubric-copyright-results-v9`)가 씀. 서버는 변형을 보지 않으므로 두 이름의 세션 모두 같은 규칙): `ai_pct`("AI의 기여도는 몇 %라고 생각하나요?", 0–100 정수, 엄격 검사. 기여도와 따로 물으므로 100 − `self_pct`가 아님), `coauthor`("이 글을 발표할 때 AI를 공동 저자로 표기해야 한다" 1–5 정수, 엄격 검사), `reason_tags`(이유 여러 개 선택. 고정 코드 `idea_topic`, `wrote_most`, `selected_arranged`, `edited_ai`, `directed_by_prompts`, `ai_wrote_most`, `other` 중 겹치지 않게 1–7개), `reason_other`(`reason_tags`에 `other`가 있을 때만 필수이고, 없으면 보낼 수 없음. 앞뒤 공백을 지운 뒤 1–200자(코드 포인트)이고 지운 값을 저장). 지우는 공백은 서버 `REASON_OTHER_TRIM`과 SDK `trimReasonOther`의 같은 목록입니다(JS `trim()`과 Python `strip()`이 지우는 글자를 합친 것). 어긋나면 `400 invalid_request`. `reason_tags`가 있으면 `reason`은 빈 문자열이어도 됩니다(PRE도). 보낸 항목만 저장합니다.
- `author_claim`(`"yes"`·`"no"`·`"unsure"`, Chapter v2 `keyword-chapter-v2` 세션만): 그 세션에서는 PRE·POST 모두 필수이고, 빠뜨리거나 다른 세션에 보내면 `400 invalid_request`. POST 저장 때 PRE 값과 다른지 `author_claim_changed_computed`를 함께 저장합니다.
- `POST /sessions/{sid}/survey/post` (상태 `revealed`):

```json
{"changed": true, "new_pct": 55, "reason": "...", "liked": "...", "disliked": "...",
 "results_shown_at": "클라이언트 시각", "post_opened_at": "클라이언트 시각"}
```

  - 문자열 각 최대 1000자(빈 문자열 허용, PRE의 `reason`만 1자 이상. 단 PRE도 `reason_tags`가 있으면 빈 문자열 허용, 계약 2.21.0). `self_pct`·`new_pct`는 정수만(엄격 검사). 서버가 `post_submitted_at` 기록.
  - `results_shown_at`(선택): 결과 화면에서 지표 카드가 처음 그려진 시각. `post_opened_at`(선택): 사용자가 [재평가하기]를 눌러 POST 화면을 처음 연 시각. 두 값은 클라이언트 시계 기준이며 서버 시각과 함께 저장합니다.
  - 서버는 `changed_computed = (new_pct ≠ self_pct)`도 저장합니다. 사용자가 고른 `changed`와 다르면 두 값을 모두 남기고 덮어쓰지 않습니다(Chapter v5·v6 예외는 아래).
  - 선택 항목이 PRE와 POST에 모두 있으면 `registration_guess_changed_computed`·`ownership_changed_computed`(PRE 값과 다른지)도 저장합니다. 계약 2.21.0부터 `ai_pct_changed_computed`·`coauthor_changed_computed`도 같은 규칙입니다(`reason_tags`·`reason_other`는 비교하지 않음). 한쪽에만 있으면 저장하지 않습니다.
- `GET /sessions/{sid}/survey/post`(계약 2.16.0): 저장된 POST 설문 JSON 그대로(서버가 더한 `changed_computed` 등 포함). `post_done`에서만, 그 밖은 `409 conflict`(`details.status`). 읽기만 하고 META를 바꾸지 않습니다. `rubric-copyright` 완료 화면이 새로고침 뒤에도 고른 칸(`self_quadrant`)을 보여 주려고 씁니다.
- `GET /sessions/{sid}/survey/pre`(계약 2.21.0): 저장된 PRE 설문 JSON 그대로. 자기 세션만(5.1), `pre_done`·`revealed`·`post_done`에서만, 그 밖은 `409 conflict`(`details.status`). 읽기만 하고 META를 바꾸거나 결과를 열지 않습니다. 결과 화면에서 PRE 답을 다시 보여 주는 것은 연구 조건 예외라 `editor/scripts/check-rules.mjs`의 `PRE_SHOWN_ON_RESULTS`에 있는 변형(지금은 `rubric-copyright`. 결과 v9부터 이 화면이고, 예전 미리보기 `seungwoo-rubric-copyright`도 같은 화면이었음)만 씁니다(editor 8.1).
- 두 읽기 API 모두 설문 항목이 없으면 `404 not_found`입니다.
- **Chapter v6 독립 PRE·POST(계약 2.24.0, `results_ui_version`이 `junhyun-review-pilot-chapter-v6`·`-judge-ab-v6`인 세션만):** PRE `self_pct`와 POST `new_pct`는 5의 배수, `reason`은 공백만이면 안 됩니다(어긋나면 `400 invalid_request`). POST는 PRE 값을 보여 주지 않고 따로 묻는 독립 평가라 `changed`를 보내지 않으며(보내면 `400 invalid_request`), PRE가 없으면 `409 conflict`. 서버는 불변 PRE와 비교한 `changed_computed`만 저장합니다(`changed` 키 없음). 그 밖 세션의 POST는 예전처럼 `changed`가 필수(빠지면 `400 invalid_request`)이고, 철회한 v5 세션(`-v5`·`-judge-ab-v5`)은 보낸 `changed` 대신 `changed_computed`를 `changed`로 저장합니다. v6의 `GET survey/pre`는 `post_done`에서만 됩니다(그 전 `409 conflict`). 5% 간격과 "첫 방향키가 최솟값"은 v6 화면만 고르는 SDK `PercentField` 선택 옵션이고(editor 5.14), 다른 변형·버전의 기본(1% 간격, 첫 방향키는 안내만)은 그대로입니다.
- **v6 PRE·POST 비교 `GET /sessions/{sid}/survey/comparison`(계약 2.24.0):** v6 비교는 이 경로로만 제공합니다. 두 설문을 저장한 뒤(`post_done`, 그 전 `409 conflict`) 자기 세션만(5.1, 남의 세션은 `404 not_found`), v6가 아닌 세션은 `404 not_found`. PRE의 `self_pct`·`author_claim`·`reason`, POST의 `new_pct`·`author_claim`·`reason`·`changed_computed`, `difference_pp`(`new_pct − self_pct`)를 돌려주고 읽기만 합니다. 화면이 비교를 그린 뒤 `POST /sessions/{sid}/survey/comparison-view`로 META `survey_comparison_first_viewed_at`을 처음 한 번만 기록합니다(`if_not_exists`, 재시도는 처음 값 `first_viewed_at`을 돌려줌, export `meta.json`에 나감). 같은 조건을 다시 검사하므로 비교를 볼 수 없는 세션에는 기록하지 않습니다.

**기록하는 시점 (최소 집합)**

| 시점 | 기록 위치 | 기록 주체 |
|---|---|---|
| PRE 제출 | META `pre_submitted_at` | 서버 |
| 지표 첫 제공 | META `metrics_first_served_at` | 서버 |
| 지표 화면 표시 | POST 본문 `results_shown_at` | 클라이언트 |
| POST 화면 진입 | POST 본문 `post_opened_at` | 클라이언트 |
| POST 제출 | META `post_submitted_at` | 서버 |
| PRE·POST 비교 첫 표시(Chapter v6) | META `survey_comparison_first_viewed_at` | 서버(화면이 그린 뒤 요청) |
| 결과 화면 첫 표시(계약 2.27.0) | `S#<sid>#DISPLAY#results_shown`의 `shown_at`(보여 준 값 `summary`와 함께, 5.16) | 서버(화면이 그린 뒤 요청) |
| POST 화면 첫 진입(계약 2.27.0) | `S#<sid>#DISPLAY#post_opened`의 `shown_at` | 서버(화면이 그린 뒤 요청) |
| PRE·POST 비교 첫 표시(계약 2.27.0, Chapter v6) | `S#<sid>#DISPLAY#comparison_shown`의 `shown_at`(위 META 값은 그대로 함께 기록) | 서버(화면이 그린 뒤 요청) |

클라이언트 `results_shown_at`·`post_opened_at`은 탭마다 따로 기록되고(새 탭·다시 연 탭은 새 시각) POST와 함께만 오므로, POST 없이 멈춘 세션에는 없습니다. 이 두 값은 호환을 위해 예전처럼 받고 저장합니다.

- **노출 기준 시각(계약 2.27.0):** 서버 기록 `results_shown.shown_at`이 있으면 그 값, 없으면 META `metrics_first_served_at`입니다. 결과 화면을 본 시간은 서버 시각끼리(`post_opened.shown_at − 노출 기준`) 계산하고, 서버 기록이 없는 예전 세션만 `post_opened_at − results_shown_at`(같은 탭의 클라이언트 값)을 씁니다. 화면을 실제로 읽었는지는 알 수 없습니다.
- **`exposure_uncertain`:** 클라이언트 `results_shown_at`이 노출 기준 시각과 60초 넘게 다른 세션(다시 연 탭, 시계 오차)과, 서버 기록 `results_shown.shown_at`이 `metrics_first_served_at`보다 60초 넘게 늦은 세션(처음 서버에 닿은 기록이 나중 방문일 수 있음: 값이 다 그려지기 전에 떠남, 요청 실패, 이 변경 전에 결과를 연 세션)은 분석 표에 `exposure_uncertain`으로 표시합니다. 노출 시간은 계산하되 해석에 주의하고, 노출 시각의 하한은 `metrics_first_served_at`(실제 표시보다 늦을 수 없음)입니다.
- **시간 분석의 기준(계약 2.27.0):** 세션 사이 비교와 서버 기록(AI 요청·응답, 상태 전이)과의 비교는 서버 시각(이벤트는 export `event_times.jsonl`의 `received_at`)으로 합니다. 이벤트의 클라이언트 `ts`는 한 세션 안의 간격에만 씁니다(기기 시계가 몇 분씩 다를 수 있음).

**분석 규칙**

- 비교 값: PRE `self_pct`, POST `new_pct`, 변화량 `new_pct − self_pct`, PRE와 텍스트 출처 비율의 차이 `self_pct − human_pct`.
- POST가 없는 세션: PRE와 지표의 비교에는 포함하고, 변화량 분석에서는 제외합니다. 분석 표에 `post_missing`으로 표시합니다.
- `results_shown_at`이 없거나 `post_opened_at`보다 늦은 세션: 변화량 분석에 포함하되 "노출 시점 불명"으로 표시합니다(서버 기록 `results_shown`이 있으면 노출 기준은 그 값, 위).

**Chapter Judge 공개 (계약 2.22.0, Chapter v6는 2.24.0, `junhyun-review` Chapter v2, `app/judge_disclosure.py`)**

기계 평가를 보여 준 집단(B)과 보여 주지 않은 집단(A)의 자기평가 변화를 비교하는 파일럿 조건입니다. 동의한 세션만 해당하며, 동의하지 않은 세션의 Chapter·POST 흐름은 Judge API에 의존하지 않습니다.

- **기계 평가:** 확정된 글뭉치마다 두 모델(Nova `global.amazon.nova-2-lite-v1:0`, DeepSeek `deepseek.v3.2`) × 두 번 = 네 칸의 독립 호출입니다. 호출은 서버 API가 아니라 연구자 PC의 오프라인 실행기(SDK `tools/chapter-judge-runner.ts`, 승인된 지시문 `JUDGE_PROMPT_V1.md`의 해시 고정, 기본 mock)가 하고, 유료 호출은 `scripts.judge_converse`와 명시적 승인 설정이 있을 때만 됩니다. 결과는 `scripts.publish_judge <파일> <SHA-256>`으로 세션에 게시합니다(`S#<sid>#JUDGE#RESULT`). 게시는 로컬·파일럿·본 연구(`study`, 계약 2.25.0)이고 `JUDGE_DISCLOSURE_ENABLED`일 때만 되고(본 연구에서 게시기를 돌릴 때도 서버와 같은 설정, 즉 `BEDROCK_MODEL_ID`가 필요), manifest·evidence·최종 문서 해시, 글뭉치 목록, 네 칸(모델·반복), 승인된 모델과 리전, 응답 해시를 확인하며 성공한 칸이 하나도 없으면 거절합니다. 조건부 쓰기라 한 번 게시하면 바꿀 수 없고 같은 해시의 재전송만 통과합니다. 운영 순서는 `editor/packages/editor-sdk/JUDGE_RUNNER.md`. 승인된 지시문은 방법마다 한 쌍(지시문·루브릭 해시, `publish_judge.approved_pair`, 계약 2.30.0)입니다: `judge-v1-2x2`는 `JUDGE_PROMPT_V1.md`에서 잘라 낸 지시문(원본 `4d506128…`, system `6580e43f…`, 버전 `chapter-judge-prompt-v1`)이고 지금까지와 같습니다(`approved_hashes`). `judge-b6-pnoexample-2x2`는 `server/backend/judge_worker/bottom_up/handoff/prompts/P-noexample.system.txt` 파일 전체가 system(`f07f7bdc…`, 버전 `chapter-judge-prompt-p-noexample-v1`)입니다. 루브릭 해시는 둘 다 `1bda0dd2…`. V1 projection에는 `method`가 없고(바이트·`projection_sha256` 그대로), B6 projection만 `method`를 적으며 게시기는 JOB의 방법과 같은지 봅니다. 연구자 PC의 수동 실행기 `tools/chapter-judge-runner.ts`는 V1 전용입니다.
- **자동 실행의 방법(계약 2.30.0, #106 팀원 결정 11/29):** v7 자동 실행 JOB은 동결 때 `JUDGE_METHOD`로 정한 `method`를 갖고(6.1), 워커는 JOB마다 그 방법으로 부릅니다. 두 방법 모두 같은 두 모델 × 반복 2, 같은 설정(maxTokens 2048, 호출 시간 한도 60초, 재시도·추가 라운드)입니다. 방법이 다른 결과는 합쳐 분석하지 않습니다(리포트·대시보드는 방법과 record 버전을 엄격히 보고 섞지 않음).
  - `judge-v1-2x2`: 지금까지와 같습니다. V1 지시문과 V1 Packet을 보내고, 응답의 코드 펜스를 벗기지 않습니다. CALL·record·게시 바이트도 그대로라 V1 기록으로 이어 받기가 바이트까지 같습니다.
  - `judge-b6-pnoexample-2x2`: P-noexample 지시문과 B6 wire를 보냅니다. B6 wire는 V1 Packet과 export에서 팀원이 동결한 Python(`judge_worker/bottom_up/handoff/`, 수정 없이 vendoring)이 만들고(lease마다 어댑터 `build`: B0를 만들고 B6로 줄인 뒤 그 무결성을 확인), 영수증(별칭 → V1 근거 ID)은 메모리에만 둡니다. 모델 입력은 이 wire 바이트 그대로이고, 예약은 실제 wire + system 길이에서 나옵니다.
  - B6 응답 판정: 어댑터 `validate`가 팀원 검증기 `phase1_validation.dual()`을 그대로 부릅니다. `RAW_STRICT`(원문 그대로)와 `SINGLE_FENCE_NORMALIZED`(바깥 코드 펜스 하나만 벗김)를 모두 기록하고, 판정은 `SINGLE_FENCE_NORMALIZED.strict_valid`입니다(원문 해시, 정규화 여부, 검증기 버전 `chapter-judge-validator-b6-fence1-v1`도 남김). 통과한 응답의 근거 ID(E/A/D 별칭)는 봉인 전에 V1 `EV:` ID로 되돌리고 V1 검증을 다시 통과해야 하며, 그 뒤 V1 Packet으로 봉인합니다. 그래서 게시·리포트는 V1 의미 그대로입니다. 매핑이 맞지 않으면 그 시도는 `failed`(`mapping_invariant`, 재시도 없음).
  - B6 CallRecord는 `judge-call-record-v2`입니다: `method`, `packet_format: "B6"`, `wire_schema: "chapter-bottom-up-optimization-v1"`, `wire_sha256`·`wire_bytes`·`b0_sha256`, vendoring 해시, 응답 원문 해시·바이트·text block 수, 검증기 버전, `normalization`, 두 모드의 코드·판정(`dual_modes`), `verdict_mode: "SINGLE_FENCE_NORMALIZED"`. V1 record는 키 집합이 그대로입니다(`record_version` 없음).
  - 워커 셸의 관문(B6): invoke의 system 해시가 JOB 방법의 지시문과 같아야 하고(아니면 `prompt_mismatch`), unit마다 wire 해시 하나를 고정합니다(lease의 CALL과 새 CALL 시작에서. 이어 받기에서 다시 만든 wire가 다르면 `wire_drift`). 예약은 floor12(((system + wire의 UTF-8 바이트 + 256) × 입력 단가 + max_tokens × 출력 단가) / 1e6) 이상이어야 합니다(`reserve_usd` 위반). B6 record의 `method`·`wire_sha256`이 JOB·CALL과 다르면 `record_mismatch`.
  - 잡을 때 허용 목록: 워커는 `SUPPORTED_METHODS` 밖 방법의 JOB을 잡지 않고(lease 없음) 프로세스마다 JOB 하나당 한 번 `unknown_method`를 로그로 남깁니다. 그 JOB은 deadline에 닫힙니다. 결정적 진단 코드에 `b0_build`(B0를 만들 수 없음, 예: 알 수 없는 AI 기록), `b6_integrity`(B6 무결성 실패), `wire_drift`, `unknown_method`가 더해졌고, Runner가 이 코드로 끝나면 바로 `job_failed`입니다. 어댑터는 실패 때 코드만 내고 참가자 글을 내보내지 않습니다. `b0_build`·`b6_integrity`는 어댑터가 스스로 `{"error": 코드}` 줄을 출력했을 때만입니다. 어댑터 자식이 시간 한도(Runner `ADAPTER_TIMEOUT_MS`: build 60초, validate 15초. 워커 이미지 0.5 vCPU에서 real-size R5 build 10.1초)에 걸리면 `adapter_timeout`, 그 밖에 그 줄 없이 끝나면(신호·OOM, 출력 없는 0 아닌 종료, spawn 오류) `adapter_unavailable`이고, 둘 다 결정적이 아니라 runner_crash 경로(lease를 풀고 다시 잡음, 연속 두 번째면 `job_failed`)를 탑니다.
  - 유료 응답 뒤의 validate 실패: 응답을 받은 뒤 validate 자식이 실패하면(시간 초과·죽음·없는 인터프리터·어댑터의 `b6_integrity`) Runner는 예외로 끝내지 않고 그 시도를 `failed`로 기록합니다(`error` `{type: "b6_validate_error", message: <위 코드>, retryable: false}`, 응답의 사용량·비용, `dual_modes`는 두 모드 모두 `empty_mode`(`not_checked`), `normalization.applied: false`). 그래서 그 CALL은 비용이 알려진 채 끝나고(`unknown_billing` 아님) 다른 슬롯은 그대로 게시됩니다. 추가 라운드 규칙은 다른 `failed`와 같습니다. Python이 파싱 한도 안에서 읽지 못하는 응답(깊은 중첩의 `RecursionError`, `MemoryError`)은 어댑터 실패가 아니라 무효 응답입니다: `dual()`의 invalid_utf8 결과와 같은 모양으로 `json: "fail"`, issues `invalid_json`·`reply_parse_limit`, 판정 false(`invalid_response`). vendoring한 파일은 고치지 않고 어댑터가 감쌉니다.
  - 배포 순서: B6를 켜기 전에 이 Runner가 든 워커 이미지를 먼저 올리고 `python -m judge_worker --check` 출력의 `methods`에 `judge-b6-pnoexample-2x2`와 `b6_vendor`가 있는지 확인한 뒤 API를 `JUDGE_METHOD=judge-b6-pnoexample-2x2`(`render_taskdef --judge-method`)로 배포합니다. 이전 워커는 B6 JOB을 잡지만 Runner가 `job_binding`(결정적)으로 멈춰 그 JOB을 호출 없이 `job_failed`로 닫습니다. 되돌릴 때는 거꾸로 API를 V1(`--judge-method`를 뺌)이나 `--judge-enqueue-enabled false`로 먼저 되돌리고, 큐·처리 중인 B6 JOB이 게시·닫힘에 이른 뒤(`judge_control --show`의 `method`) 워커 이미지를 되돌립니다.
  - 로컬 리허설: 워커의 `JUDGE_FAKE_ANSWER`(기본 `plain`, `fenced`면 mock 답을 ```` ```json ```` 펜스 하나로 감쌈; fake transport·로컬만, 그 밖에는 시작 거절)로 `SINGLE_FENCE_NORMALIZED` 경로를 돌려 봅니다.
- **동의(세션 생성):** `judge_disclosure_consent: true`(엄격한 불리언)는 `results_ui_version`이 Judge UI 버전(`junhyun-review-replay-judge-ordinal-v2`, 계약 2.24.0부터 `junhyun-review-pilot-chapter-judge-ab-v6`도)인 것과 짝이어야 하고(한쪽만 있으면 `400 invalid_request`, `details.rule: judge_consent`), `junhyun-review` + `keyword-chapter-v2` + 서버 `JUDGE_DISCLOSURE_ENABLED`(기본 false)일 때만 받습니다(아니면 `judge_disabled`). 채널: ordinal-v2는 로컬 또는 파일럿 미리보기만. v6는 로컬, 파일럿 미리보기, `JUDGE_STANDARD_PILOT_ENABLED`(기본 false)도 켜진 파일럿 일반 /v, 그리고 본 연구(`study`, 계약 2.25.0. `JUDGE_DISCLOSURE_ENABLED`만 보고 `JUDGE_STANDARD_PILOT_ENABLED`는 보지 않음). 본 연구는 ordinal-v2를 받지 않습니다. 본 연구의 배정 범위는 `chapter-judge-disclosure-ab-v4#study#main`이라 파일럿 군과 섞이지 않습니다. 일반 파일럿 /v의 공개는 기본으로 꺼져 있고, 켜려면 팀장의 별도 연구 결정이 필요합니다(미리보기 정책은 그대로). `GET /sessions/judge-consent`의 `enabled`가 이 v6 판단을 돌려주고, 변형은 `NEXT_PUBLIC_JUDGE_DISCLOSURE=1`로 빌드했고 `enabled`가 true일 때만 동의 체크박스를 보입니다.
- **배정:** 동의자는 참가자·범위(공개 버전·환경·채널)마다 한 번 A/B로 무작위 배정됩니다(`JUDGE-ASSIGNMENT#<범위>`, 조건부 쓰기, 다시 뽑지 않음). META에 `judge_disclosure_version`(`chapter-judge-disclosure-v3`), `judge_disclosure_scope`, `judge_consent_at`, `judge_assigned_at`, `judge_arm`을 남깁니다. v6의 공개 버전은 `chapter-judge-disclosure-ab-v4`로, 철회한 v5 A/B와 같은 배정 키라 환경·채널별 기존 군이 유지됩니다. 분석은 같은 배정 범위 안에서도 v6를 따로 측정 코호트로 셉니다(SDK `src/judge-results.ts`의 `judgeMeasurementScope`, 패키지 index에서 내보내지 않는 tools 전용 함수, 첫 등록·완료쌍·최초 배정과 실제 점수 노출을 따로 집계). 철회한 `-judge-b-v4` 세션은 `chapter-judge-disclosure-b-only-v1`(늘 B)입니다.
- **결과 `GET /sessions/{sid}/judge-results`:** 동의하지 않은 세션은 `{"arm": null}`. 결과 공개(`revealed`·`post_done`) 전이면 `409 review_required`. A는 `status: "facts_only"`(점수·상태·원문을 받지 않음). B는 게시된 결과가 없으면 `unavailable`, 있으면 `available`(`presentation: "ordinal-v2"`, v6와 철회한 v5 A/B는 `"bar-dots-v1"`, 글뭉치마다 네 칸의 `status`와 `ratings`만. 모델 이름과 근거 원문은 없고, 칸 순서가 Nova 1·2, DeepSeek 1·2로 고정이라 위치로 모델 계열은 짐작할 수 있음). 로컬이 아니면 실제 모델(`mode: "bedrock"`) 결과만 보여 줍니다(mock 게시는 로컬 전용, `is_demo`). A·B 응답에는 `display_sha256`(보여 준 내용과 지표·manifest·evidence·UI 버전·글뭉치 평가의 해시)이 붙습니다. 게시된 결과가 고정된 증거와 맞지 않으면 `409 judge_result_invalid`.
- **영수증 `POST /sessions/{sid}/judge-exposure {"display_sha256", "status"}`:** 처음 보여 준 화면을 남깁니다(`S#<sid>#JUDGE#EXPOSURE`, `revealed`에서만, 조건부 쓰기). 같은 값의 재전송은 처음 `confirmed_at`을 돌려주고, 다른 화면이면 `409 judge_result_invalid`. `unavailable`을 본 영수증은 나중에 결과가 게시돼도 그대로입니다. 동의 세션의 POST(`survey/post`)는 이 영수증이 없으면 `409 judge_exposure_required`.
- **분석:** export는 Judge 세션마다 `judge_disclosure.json`(게시 기록 RESULT와 영수증 EXPOSURE. 배정은 `meta.json`의 `judge_*`)을 냅니다. 동의자는 평가 도구가 달라 비동의자와 섞어 분석하지 않고, A/B 비교는 SDK `tools/judge-study-analysis.ts`로 만듭니다. RQ2는 사람 평가의 `rubric_version`이 세션 루브릭(META 저장값, 없으면 예전 세션은 `chapter-contribution-v1`)과 같고 Judge 결과의 `rubric_version`이 `chapter-contribution-v1`인 글뭉치만 씁니다. 사람 평가가 다르거나 세션 루브릭을 정할 수 없으면(v6인데 META 값이 없음) `human_rubric_mismatch`, Judge 결과가 v1이 아니면 `judge_rubric_mismatch`로 뺍니다. inverse-v2 세션도 Judge 결과는 v1 기준이라 RQ2에 들어갑니다(RQ1의 최초 배정·영수증·완료쌍은 그대로).

### 5.14 공유용 연구 대시보드 스냅샷 `GET /research/dashboard` (계약 2.23.0)

팀원이 파일럿 사이트에서 연구 대시보드를 보게 하는 읽기 전용 API입니다(파일럿은 2026-12-05에 운영을 마쳐 지금은 쓰는 곳이 없음). export와 검증은 계속 팀장 PC에서 하고 원자료는 팀장 PC를 떠나지 않습니다. 팀장이 거기서 만든 **집계 전용 스냅샷** 파일 하나만 데이터 버킷에 올리고, 서버는 그 파일을 그대로 돌려줍니다(내용을 만들거나 고치지 않음).

- **인증과 허용 목록:** 다른 API와 같은 Bearer 토큰으로 `member_id`를 정합니다(5.1, 실패는 `401 unauthorized`). 그 `member_id`가 설정 `RESEARCH_VIEWERS`(JSON 목록, 4.7)에 있을 때만 허용하고, 없으면 `403 research_forbidden`입니다. 기본값이 `[]`라 값을 넣기 전에는 아무도 볼 수 없습니다(`lead`도 목록에 넣어야 봄). 허용 검사를 저장소를 읽기 전에 하므로, 허용되지 않은 계정은 스냅샷이 있는지도 알 수 없습니다. 목록의 항목은 앞뒤 공백이 없는 비어 있지 않은 문자열이어야 하고(`app/research_viewers.py`), 아니면 서버가 시작하지 않습니다.
- **읽는 곳:** blob 저장소(6.2)의 키 `research/dashboard/snapshot.json` 하나입니다. `DATA_BUCKET`이 있으면 S3, 없으면 `DATA_LOCAL_DIR` 아래 같은 키(기본 `server/.local-blobs/research/dashboard/snapshot.json`)입니다.

| 경우 | 응답 |
|---|---|
| 스냅샷이 있음 | `200`, `Content-Type: application/json`, `Cache-Control: no-store`, 본문은 저장된 바이트 그대로 |
| 객체가 없음(S3 `NoSuchKey`·404, 그리고 `AccessDenied`) | `404 not_found` |
| 그 밖의 저장소 오류 | `503 retry_later` |
| 객체가 8 MiB(8,388,608바이트)보다 큼 | `503 retry_later`. 본문을 읽지 않고 로그에 크기를 남김 |

- **본문은 바이트 그대로:** 파싱하거나 다시 직렬화하지 않습니다. 팀장이 올린 파일과 응답 본문의 SHA-256이 같습니다.
- **`AccessDenied`도 404인 이유:** 태스크 역할에 `s3:ListBucket`이 없어서(4.6) 없는 키를 읽으면 S3가 404 대신 `AccessDenied`를 줍니다. 그래서 둘 다 "아직 스냅샷이 없음"으로 봅니다.
- **쓰지 않음:** 이 경로는 DynamoDB에도 blob 저장소에도 쓰지 않습니다. 태스크 역할도 `research/*`에는 읽기 권한만 있습니다(4.6). 스냅샷을 바꾸는 길은 팀장이 자기 자격 증명으로 다시 올리는 것뿐입니다.
- **스냅샷 내용(`research-dashboard-share-v1`):** 저장소 루트 `research-dashboard/`가 만들고, 서버는 내용을 검사하지 않습니다. `{schema, tier: "aggregate", built_at, git_sha, export_anchor(export manifest SHA-256), synthetic, default_stratum, strata: [{id, label}], reports: {<stratum id>: <집계 보고서>}, labels}`. 집계 단계(`aggregate`)라 세션별 행, 세션·참가자 목록, 세션 상세, 설문 이유 원문, 가명·`member_id`·`session_id`는 들어가지 않고, 집계 수치·검증 상태·연구 범위와 설계 공백 목록만 남습니다.
- **화면:** 정적 페이지 틀(`research-dashboard/public`)을 사이트 버킷 `dash/`에 올립니다(틀만, 데이터 없음. 4.3). 페이지는 같은 사이트의 `/api/v1/research/dashboard`를 `localStorage`의 `cowrite:token`으로 부르고, 코호트(stratum)와 영역만 바꿔 볼 수 있습니다.
- **알려진 위험:** 변형과 같은 origin이라 한 변형의 스크립트가 허용된 계정의 토큰으로 이 API를 부를 수 있습니다(editor SPEC 5.11). 그래서 스냅샷에는 집계만 담고, 허용 목록은 기본이 비어 있습니다.
- **배포:** 파일럿의 허용 목록은 GitHub 저장소 변수 `PILOT_RESEARCH_VIEWERS`(JSON 목록, 예: `["member2","member4"]`. 없거나 비면 `[]`)이고, 팀장의 로컬 서버 배포가 `scripts/render_taskdef.py --research-viewers`로 태스크 환경 변수 `RESEARCH_VIEWERS`에 넣습니다(형식이 틀리면 배포가 새 태스크를 띄우기 전에 멈춤). 값만 바꿨을 때는 로컬 서버 배포를 다시 돌려 같은 이미지로 다시 배포합니다(3.2). 롤백은 그 리비전에 들어 있던 목록을 그대로 씁니다. 스냅샷을 만들고 올리는 명령은 `research-dashboard/README.md`에 있습니다.

### 5.15 참가자 동의·온보딩 (계약 2.26.0)

본 연구 참가자가 공통 진입(토큰 로그인) 뒤 동의하고 글쓰기 방식을 고르는 흐름의 서버 기록입니다(`app/routes/participant.py`). 화면은 `editor/apps/onboarding/`(`/onboarding/`)입니다(참가자에게는 study 루트 주소만 알리고, 루트가 `/onboarding/`으로 넘김. 고른 에디터는 `/v/continue/`·`/v/chat/`, 루트 `AGENTS.md` 7.7). 세션과 무관한 참가자 단위 기록이고, 자기 기록만 읽고 씁니다(5.1).

- **흐름:** 토큰 로그인 → 동의(서버에 저장) → 글쓰기 방식 선택(`rubric-copyright` = 대화형, `junhyun-review` = 이어쓰기형. 보이는 순서는 클라이언트가 50:50으로 섞음) → 튜토리얼 → 에디터. 국외 처리 동의는 따로 받지 않습니다(정식 IRB 연구가 아님). 동의문은 AI 처리(글쓰기 중 AI 요청, 제출한 글의 글 형식 분류·AI 단독 초안, 기계평가에 동의한 경우의 평가)가 AWS의 국외 클라우드에서 이뤄지고 기록은 서울 리전에 저장된다고 개괄적으로만 알립니다. 특정 국가·리전은 적지 않습니다(기계평가의 Nova 2 Lite는 `global.` 프로필이라 처리 리전이 정해지지 않음)(6.4).
- **동의하지 않음:** 들어오지 않는 것뿐입니다. 서버에 보내지도 기록하지도 않고 토큰도 그대로 둡니다. `agreed: false`는 `400 invalid_request`입니다. 표시 순서와 고른 방식은 동의 뒤에 생기므로 기록합니다.
- **`PUT /participant/consent`** `{"consent_version","consent_text_sha256","agreed":true}`:
  - `consent_version`은 다른 버전 ID와 같은 형식(소문자·숫자를 하이픈으로 이은 1–64자), `consent_text_sha256`은 보여 준 동의문의 SHA-256(소문자 hex 64자), `agreed`는 엄격한 불리언 `true`만. 어긋나면 `400 invalid_request`.
  - 참가자·버전마다 기록 하나(`CONSENT#<consent_version>`, 6.1)에 서버 시각 `agreed_at`을 남기고 `{"consent_version","consent_text_sha256","agreed_at"}`를 돌려줍니다.
  - 같은 버전·같은 해시를 다시 보내면(재시도) 저장된 기록 그대로 `200`(처음 `agreed_at` 유지). 같은 버전에 다른 해시는 `409 conflict`(`details.consent_version`)이고 저장된 기록은 그대로입니다.
  - **승인된 동의문(본 연구):** 동의문 원문은 저장소의 파일 하나 `contract/consent/<consent_version>.txt`(UTF-8)이고, 승인된 버전과 그 파일 바이트 그대로의 SHA-256을 서버 `APPROVED_CONSENTS`(`app/consent_version.py`)와 SDK `APPROVED_CONSENTS`(`src/consent.ts`)에 같은 값으로 둡니다. 첫 줄이 "초안 — 승인 전 문구"인 파일(자리표시)은 표에 넣지 않으므로 본 연구는 그 버전의 동의를 저장하지도 `REQUIRED_CONSENT_VERSION`으로 받지도 않습니다. 승인된 문구를 파일에 넣는 커밋에서 그 해시를 두 표에 함께 넣습니다(`tests/test_consent_texts.py`와 SDK `test/consent.test.ts`가 파일과 표를 비교해, 자리표시 파일이 표에 있거나 승인 문구 파일이 표에 없거나 해시가 다르면 실패. `contract/cases.json`은 실제 해시를 쓰지 않고 `$approved_consent_sha256`을 씀). 파일은 BOM 없는 UTF-8에 LF 줄바꿈이고(`.gitattributes`가 LF로 고정, 두 테스트가 확인) 해시는 그 바이트 그대로입니다. **승인된 파일은 본 연구 기록이 생길 수 있게 된 뒤에는 고치지 않습니다.** 버전마다 처음 동의가 남으므로(`409 conflict`) 앞 글에 동의한 참가자는 새 해시로 다시 동의할 수 없고 세션 게이트(`consent_text_mismatch`)에서 막혀, 팀장이 철회 도구(`scripts.withdraw_member`)로 기록을 지우기 전에는 빠져나갈 길이 없습니다. 문구를 바꿀 때는 새 버전 ID의 새 파일(`study-consent-v2.txt`)을 만들고 `REQUIRED_CONSENT_VERSION`을 그 버전으로 바꿉니다(참가자는 새 버전에 동의하고 방식을 다시 고름). 화면은 그 파일의 글을 그대로 보여 주고 `sha256Text(글)`을 보냅니다. `APP_ENV=study`에서는 표에 없는 버전이면 `400 invalid_request`(`details.rule: consent_not_approved`), 그 버전의 승인된 해시와 다르면 `400 invalid_request`(`details.rule: consent_text_mismatch`)이고 아무것도 저장하지 않습니다(둘 다 `details.consent_version`). 이 검사는 요청 형식 검사 다음, 저장된 기록과의 비교(`409 conflict`) 전입니다. `study`가 아니면(로컬·파일럿·테스트) 형식만 맞으면 어느 버전·해시든 받습니다. 지금 승인된 버전은 `study-consent-v1`(SHA-256 `2ca94345…cfa047b`)입니다. mock은 이 표를 검사하지 않습니다.
- **`PUT /participant/onboarding`** `{"consent_version","display_order","chosen_variant","shown_at"(선택),"chosen_at"(선택)}`:
  - `display_order`는 보여 준 순서로 `rubric-copyright`·`junhyun-review`를 한 번씩, `chosen_variant`는 그중 하나, `shown_at`·`chosen_at`은 클라이언트 시각으로 초와 시간대가 있는 ISO 8601 형식만(예: `2026-11-25T01:00:05.123Z`, JS `toISOString()`의 형식, 64자 이하. 빈 문자열이나 그 밖의 글은 받지 않아 참가자 단위 기록에 자유 글이 들어가지 않음. 그대로 저장하고 비교하지 않음). 어느 환경에서나 두 방식은 이 둘로 정해져 있습니다. 어긋나면 `400 invalid_request`.
  - 본 연구(`study`)에서는 두 변형이 모두 `STUDY_VARIANTS`에 있어야 합니다(없으면 `display_order` 순서로 처음 빠진 변형을 `details.variant`에 담아 `403 variant_not_allowed`).
  - 그 `consent_version`의 동의 기록이 없으면 `409 consent_required`(`details.consent_version`).
  - 동의 버전마다 처음 쓴 것이 남습니다(`ONBOARDING#<consent_version>`, 서버 시각 `received_at`). 같은 버전에 같은 `display_order`·`chosen_variant`를 다시 보내면 저장된 기록 그대로 `200`(클라이언트 시각이 달라도 처음 값), 다르면 `409 conflict`(`details.display_order`·`details.chosen_variant`에 저장된 값). 분석은 버전마다 처음 고른 방식을 씁니다.
  - 동의문 버전이 바뀌어 새 버전에 다시 동의하면 그 버전의 방식을 새로 고릅니다(새 기록, 앞 버전 기록은 그대로). 세션 META에는 그 세션을 시작할 때의 동의 버전(아래)과 같은 버전의 선택만 복사되므로, 어느 선택 아래에서 쓴 세션인지는 세션마다 남습니다.
  - 응답은 `{"consent_version","display_order","chosen_variant","shown_at","chosen_at","received_at"}`(보내지 않은 시각은 `null`).
  - 검사 순서: 요청 형식(400) → 본 연구 변형 목록(403) → 동의 기록(`409 consent_required`) → 처음 기록과 비교(200 또는 `409 conflict`).
- **`GET /participant/consent`**(쿼리 `consent_version` 선택): `{"consent": 동의 기록|null, "onboarding": 온보딩 기록|null}`. `consent_version`을 주면 그 버전의 동의와 온보딩(동의하지 않은 버전이면 둘 다 `null`, 형식이 틀리면 `400 invalid_request`), 없으면 가장 최근에 동의한 버전과 그 버전의 온보딩입니다. 클라이언트는 자기가 보여 줄 동의문의 버전을 넣어 부릅니다(SDK `api.getParticipantConsent(consentVersion)`. 서버가 요구하는 버전이 바뀌었을 때 다시 동의받을 수 있게).
- **세션 생성과의 연결(`POST /sessions`, 5.6):**
  - 모든 환경: 동의 기록이 있으면 새 세션 META에 `consent_version`·`consent_agreed_at`을, 그 버전의 온보딩 기록이 있으면 `onboarding_chosen_variant`·`onboarding_display_order`도 복사합니다(분석 연결용, export `meta.json`에 나감). 어느 동의인지는 아래 강제 버전이 있고 그 기록이 있으면 그 버전, 아니면 가장 최근 동의입니다. 기록이 없으면 아무것도 더하지 않습니다(예전 세션과 같음).
  - 본 연구 강제: `APP_ENV=study`이고 `REQUIRED_CONSENT_VERSION`(4.7, 기본 `""` = 강제 안 함, 값은 `APPROVED_CONSENTS`에 있어야 함)이 비어 있지 않으면, 테스트 계정이 아닌 참가자의 `POST /sessions`는 아래를 이 순서로 확인합니다.
    1. 그 버전의 동의 기록이 있음. 없으면 `403 consent_required`(`details.rule: consent_missing`).
    2. 기록의 해시가 그 버전의 승인된 해시와 같음. 다르면(승인된 파일을 고친 경우 등. 위 규칙을 지키면 생기지 않음) `403 consent_required`(`details.rule: consent_text_mismatch`).
    3. 그 버전의 온보딩 기록이 있음. 없으면 `403 consent_required`(`details.rule: onboarding_missing`). 동의와 방식 선택은 한 흐름이라 화면은 `consent_required`를 받으면 규칙과 무관하게 온보딩(동의 → 방식 선택)으로 돌려보냅니다. 1–3 모두 `details.consent_version`이 있습니다.
    4. 그 참가자에게 `post_done`이 아닌 세션이 없음(계약 2.31.0, 팀장 결정 2026-11-30). 있으면 `409 session_in_progress`(`details.session_id`·`details.variant`·`details.status`: 가장 최근에 만든 그런 세션). 참가자는 두 방식(`STUDY_VARIANTS`) 중 어느 것이든, 여러 편을 쓸 수 있지만 한 편을 사후 평가까지 마친 뒤에 다음 글을 시작합니다. 강제를 켜기 전에 만든 세션도 셉니다. 온보딩 기록은 처음 고른 방식으로 남고(분석의 "첫 선택"), 각 세션의 실제 방식은 META `variant`입니다. 계약 2.26.0–2.30.0은 고른 방식과 다른 변형을 `403 variant_not_allowed`(`details.rule: onboarding_variant_mismatch`)로 막았습니다.
    - 검사 순서는 요청 형식(400) → `STUDY_VARIANTS`(`403 variant_not_allowed`, `details.rule` 없음) → 위 1–4 → 나머지 생성 규칙. 통과하면 META에 그 버전의 동의와 온보딩이 복사됩니다. 본 연구 값은 `study-consent-v4`(11/30부터: v1에서 기계평가 공개 문구를 빼고 사후 기계평가 한 문장을 더한 v3에, 한 편의 시간과 같은 코드로 더 쓸 수 있다는 문장을 더한 것)이고, 팀장이 study 배포 때 `render_taskdef --required-consent-version`으로 넣습니다(온보딩 화면을 먼저 올린 뒤 새 리비전). `study`가 아니면 읽지 않으므로 로컬·파일럿에서는 고른 방식과 다른 변형의 세션도 만들어집니다(선택은 META에 복사만).
    - 강제는 세션을 만들 때만 봅니다. 값을 켜기 전에 만든 세션(또는 켜기 전에 고른 방식과 다른 변형으로 만든 세션)은 그대로 이벤트를 받고 제출할 수 있고, 세션 META에 강제 여부를 따로 남기지 않습니다. 분석은 강제를 켠 리비전의 배포 시각과 META `created_at`으로 강제 전 세션을 나눕니다.
    - 값을 켠 동안 `STUDY_VARIANTS`에서 변형을 빼면 그 변형으로 쓰던 참가자의 다음 세션은 다른 방식으로만 시작합니다(진행 중인 세션은 그대로 이어 씀).
  - 본 연구 테스트 계정: `STUDY_TEST_MEMBERS`(4.7, 기본 `lead`·`member1`–`member4`)에 있는 계정은 위 1–4를 건너뜁니다(`STUDY_VARIANTS`는 그대로 적용). 동의·온보딩 기록이 있으면 위와 같이 META에 복사합니다. `study`에서 이 계정이 만든 모든 세션의 META에는 `is_test: true`(Boolean)가 붙어 export `meta.json`에 나갑니다. 세션을 지우거나 숨기지 않고 표시만 합니다: 코더 시트 `copyright-sessions.csv`는 행을 그대로 두고 열 `is_test`(`true`/`false`)에 표시하므로 분석에서 `true` 행을 걸러 내고, 연구 대시보드는 `테스트 계정` 비교 코호트로 따로 두고 기본으로 고르지 않습니다. `study`가 아니면 META를 바꾸지 않습니다(파일럿 기록은 그대로). `is_test`는 이 변경(2.26.0) 뒤에 만든 세션에만 붙으므로, 그 전에 테스트 계정이 본 연구에서 만든 세션은 참가자 코호트에 섞입니다. 분석은 `member_id`(`lead`·`member*`)로도 거르거나, 팀장이 그 세션 META에 `is_test`를 한 번 채웁니다. 참가자 ID(`user<숫자>`)는 이 목록에 넣을 수 없습니다(서버가 시작하지 않고 `render_taskdef`도 거절).
- **export(5.11):** 동의·온보딩 기록이 있는 참가자마다 `<폴더>/<member_id>/participant.json` `{"member_id","consent":[동의 기록, agreed_at 순],"onboarding":[온보딩 기록]}`을 쓰고 `manifest.json`에 넣습니다. 세션 폴더의 파일은 그대로이고, 세션 폴더만 읽는 `pnpm verify-sessions`와 연구 대시보드(`meta.json`이 있는 `<member>/<sid>/`만 봄)는 이 파일을 건너뜁니다.
- **철회:** 동의 철회(기록·세션 삭제)는 팀장이 `scripts.withdraw_member`로 합니다(6.4).
- **mock:** SDK mock(`src/mock.ts`)은 같은 규칙과 오류 코드를 메모리로 따릅니다(동의·온보딩 모두 버전별 기록, 검사 순서, 본 연구 변형 목록 검사는 `mockRequest`의 `environment`·`studyVariants` 인자로). mock에는 `REQUIRED_CONSENT_VERSION`·`STUDY_TEST_MEMBERS` 설정이 없고 승인된 동의문 표도 검사하지 않아, 본 연구의 승인 동의문 검사, `POST /sessions`의 동의·온보딩·진행 중 세션 강제와 테스트 계정 예외는 서버에만 있습니다(`contract/cases.json`의 서버 전용 줄). 고른 방식과 다른 변형의 세션이 만들어지는 것은 mock도 같습니다.

### 5.16 코드 버전과 서버가 기록하는 화면 표시 (계약 2.27.0)

세션마다 어떤 서버·화면 코드가 쓰였는지, 참가자가 결과 화면에서 실제로 무엇을 언제 봤는지를 서버 시각으로 남깁니다. 기존 필드(META의 시각, POST 본문의 `results_shown_at`·`post_opened_at`, `survey_comparison_first_viewed_at`)는 그대로 두고 옆에 더합니다.

- **서버 코드 버전 `server_git_sha`:** 설정 `GIT_SHA`(배포 때 `render_taskdef --git-sha`가 넣는 커밋, 4.7)를 세션 META(만들 때), AI 요청 REQ(만들 때), METRICS(처음 계산할 때)에 문자열로 저장합니다. GIT_SHA가 없는 로컬(기본 `local`)은 `""`입니다. `backend_version`(고정 `0.2.0`)은 예전처럼 함께 남습니다. METRICS의 값은 항목에만 있고 export `metrics.json`(지표 JSON 그대로)과 `GET /metrics` 응답에는 넣지 않습니다. 이 변경 전 기록에는 키가 없습니다.
- **클라이언트 빌드 정보:** `POST /sessions`는 선택 필드 `build_git_sha`(빌드한 커밋, 소문자 hex 40자)와 `variant_tree_sha256`(변형 폴더의 추적 파일 해시, 소문자 hex 64자. `editor/scripts/sdk-hash.mjs`와 같은 방식)를 받아 META `client_build_git_sha`·`variant_tree_sha256`에 저장합니다. 형식이 틀리면 `400 invalid_request`. 보내지 않으면(예전 클라이언트, 개발 서버, `next build`를 직접 돌린 빌드) 키가 없습니다. 값은 변형의 `build` 스크립트가 빌드 때 `NEXT_PUBLIC_BUILD_GIT_SHA`·`NEXT_PUBLIC_VARIANT_TREE_SHA256`으로 넣습니다(editor 쪽).
- **화면 표시 `POST /sessions/{sid}/display`:** 본문 `{"kind","results_ui_version","summary"(선택),"summary_sha256"(선택),"build_git_sha"(선택),"variant_tree_sha256"(선택),"sdk_tree_sha256"(선택)}`.
  - `kind`: `results_shown`(결과 화면이 값을 처음 그림), `post_opened`(POST 자기평가 화면을 처음 엶), `comparison_shown`(Chapter v6 PRE·POST 비교를 처음 그림). `results_ui_version`은 화면의 버전(5.6의 버전 형식, 64자 이하, 필수)으로 그대로 저장합니다. 지금 변형은 세션에 저장된 값을 보내므로 보통 META와 같습니다. 화면을 그린 코드는 `build_git_sha`(커밋, 소문자 hex 40자)·`variant_tree_sha256`(소문자 hex 64자)·`sdk_tree_sha256`(1–100자)로 남습니다(형식은 `POST /sessions`와 같고, 틀리면 `400 invalid_request`). 배포 뒤 다시 연 화면은 세션을 만든 빌드(META `client_build_git_sha`)와 다를 수 있습니다. 개발 서버·`next build`로 만든 화면은 빌드 필드 없이(SDK 해시는 `"dev"`) 보냅니다.
  - `summary`(`results_shown`만): 화면이 실제로 보여 준 값(숫자·코드·버전 id, 글 내용과 프롬프트는 넣지 않음)을 담은 JSON 객체. 정규 JSON(RFC 8785, 7.1) UTF-8 8 KB(8192바이트) 이하. 서버가 그 바이트의 sha256을 `summary_sha256`으로 저장합니다. 클라이언트가 `summary_sha256`을 보내면 같아야 합니다.
  - 검사 순서: 본문 형식(`400 invalid_request` + `details.errors`) → 요약 규칙(`400 invalid_request` + `details.rule`: 다른 `kind`의 요약 `summary_not_allowed`, 정규 JSON으로 만들 수 없음(2^53을 넘는 정수 등) `summary_not_canonical`, 8 KB 초과 `summary_too_large`(`max_bytes`·`bytes`), 해시 불일치 `summary_sha256_mismatch`(서버 값 `summary_sha256`), 요약 없이 해시만 `summary_sha256_without_summary`) → 세션(남의 세션·없는 세션 `404 not_found`, 채널 `409 channel_mismatch`) → 상태(`results_shown`·`post_opened`는 `revealed`·`post_done`, `comparison_shown`은 `post_done`. 그 밖 `409 conflict` + `details.status`·`details.kind`).
  - 저장: `S#<sid>#DISPLAY#<kind>`(6.1)에 조건부 쓰기, 종류마다 처음 기록 유지. 처음 기록에는 서버의 `server_git_sha`와 보낸 빌드 필드도 저장합니다. 응답 `{"kind","shown_at"(서버 시각),"results_ui_version","summary"|null,"summary_sha256"|null,"repeat","differs"}`(빌드 필드는 응답에 넣지 않고 export에만). 다시 보내면(다른 탭, 새로고침, 다음 날 다시 엶, 다시 불러오기 뒤 바뀐 값) 처음 기록과 처음 `shown_at`을 `repeat: true`로 돌려주고 덮어쓰지 않습니다. 요약 해시나 `results_ui_version`이 처음과 다르면 `differs: true`입니다(빌드만 다르면 `false`). 재요청은 항목에 더하기만 합니다: `repeat_count`, 재요청마다 `{"at"(서버 시각),"results_ui_version","differs","summary_sha256"(있으면),빌드 필드(보냈으면)}`를 `repeats` 목록에 붙임(처음 50개, 그 뒤는 횟수만), 다르면 `differs_count`, 다른 요약의 해시 `differing_summary_sha256s`(전부), 그 가운데 처음 3개는 내용도 `differing_summaries`(`{"at","summary_sha256","summary"}`, 해시는 내용의 정규 JSON에서 다시 계산 가능), 다른 `results_ui_version` 목록 `differing_results_ui_versions`. 처음 기록의 필드는 바꾸지 않습니다.
  - META·설문·지표는 바꾸지 않고 결과를 열지도 않습니다. 클라이언트 시각은 받지 않습니다.
- **변형:** 결과·POST 화면을 가진 변형은 화면이 값을 처음 그린 뒤 SDK `recordDisplay`(또는 `useRecordDisplay`)를 부릅니다. SDK는 같은 요약을 한 페이지에서 한 번만 보내고, 보여 준 값이 바뀌면(다시 불러오기 뒤 등) 새 요약을 다시 보내며(서버는 처음 기록을 두고 옆에 남김), 버전 읽기와 POST를 네트워크 오류·5xx에서 1·3·10초 뒤 다시 시도하고, 그래도 실패하면 화면이 열려 있는 동안 30초 뒤 다시 보냅니다(최대 3번). 요청마다 빌드 필드를 보냅니다. 실패해도 화면은 멈추지 않고, 분석은 노출 기준을 `metrics_first_served_at`으로 대신합니다(5.13). POST 본문의 `results_shown_at`·`post_opened_at`은 예전처럼 보냅니다.
- **설문의 `instrument_version`:** 보내지 않습니다. 설문 문항은 변형과 결과 화면 버전에 따라 정해지므로 `results_ui_version` + `sdk_tree_sha256` + `variant_tree_sha256`(과 `client_build_git_sha`)으로 식별합니다.
- **export(5.11):** 세션마다 `display.json`(종류별 기록, 재요청 기록 포함, 없으면 `{}`)과 `event_times.jsonl`(이벤트 seq별 서버 수신 시각 `received_at`)을 쓰고 `manifest.json`에 넣습니다. `events.jsonl`을 포함한 기존 파일은 바이트까지 그대로입니다(`tests/test_export.py`).
- **mock:** SDK mock은 같은 검사 순서와 상태·오류 코드를 따릅니다(`contract/cases.json`의 `display-*`·`create-*client-build*`·`create-variant-tree*` 줄, 시나리오 `revealed_displayed`). 계정을 다루지 않으므로 남의 세션 `404`는 서버 전용 줄입니다.

## 6. 데이터 모델

### 6.1 DynamoDB

환경마다 단일 테이블(배포 `cowrite-pilot`·`cowrite-study`, 로컬 `cowrite-local`), `PK`·`SK`(String), GSI 없음, TTL 속성 `expires_at`(로컬 `create_table`은 TTL을 켜지 않음). 시각은 모두 UTC ISO 문자열(밀리초, `Z`, 고정 폭이라 문자열 비교 = 시각 비교).

| PK | SK | 주요 속성 |
|---|---|---|
| `M#<member_id>` | `S#<sid>#META` | `variant`, `topic`, `status`, `last_seq`, `lease_client`, `lease_until`, `buttons_yaml`, `buttons_sha256`, `sdk_version`, `sdk_tree_sha256`, `schema_version`, `contract_version`, `backend_version`, `final_seq`, `final_doc_s3_key`, `final_doc_sha256`, `final_text`, `replay_status`, `replay_checked`(재현 검증 결과 JSON, `protocol_audit`·`ai_audit`·`input_audit`·`provenance` 제외), `replay_provenance`(결과의 `provenance` 정렬 JSON 문자열, 5.11), `integrity_flags`(String Set), `channel`(5.2, 없으면 `main`), `created_at`, `submitted_at`, `pre_submitted_at`, `metrics_first_served_at`, `post_submitted_at`, `reopen_count`, `reopens`(목록: `{at, final_seq, final_doc_sha256, via}`, 5.3). 보냈을 때만: 연구 버전·과제 문구, `review_enabled`, `keyword_seed`(JSON 문자열), `submit_min_chars`·`submit_max_chars`(5.6). Chapter v2: `experiment_id`, `study_role`, `role_assignment_id`, `role_assignment_policy_version`, `role_guidance*`, `role_prompt*`, `pilot_button_prompts`(5.6). Judge 동의: `judge_disclosure_version`, `judge_disclosure_scope`, `judge_consent_at`, `judge_assigned_at`, `judge_arm`(5.13). 참가자 동의가 있을 때(계약 2.26.0): `consent_version`, `consent_agreed_at`, 온보딩이 있으면 `onboarding_chosen_variant`, `onboarding_display_order`(목록, 5.15). 본 연구 테스트 계정(`STUDY_TEST_MEMBERS`)의 세션: `is_test`(Boolean `true`, 5.15. 다른 세션에는 없음). 계약 2.27.0부터 `server_git_sha`(로컬은 `""`), 보냈을 때만 `client_build_git_sha`·`variant_tree_sha256`(5.16) |
| `M#<member_id>` | `S#<sid>#EV#<seq 8자리>` | `seq`, `type`, `content_sha256`, `event`(이벤트 전체의 정렬 JSON 문자열. 숫자가 Decimal로 바뀌지 않고 그대로 돌아오게), `received_at`. payload가 64 KB 초과면 `event`에서 payload를 빼고 `payload_s3_key`·`payload_sha256` |
| `M#<member_id>` | `S#<sid>#SNAP#<seq 8자리>` | `seq`, `s3_key`, `doc_sha256`, `size`(seq 0은 `sdk_version`도) |
| `M#<member_id>` | `S#<sid>#AI#<suggestion_id>#REQ` | `status`(7.7), `attempt`, `started_at`, `processing_until`, `completed_at`, `resolved_seq`, `resolved_at`(제출로 `abandoned`), `error_code`, `client_gave_up`, `proposed_sha256`, `response`(응답 JSON), 요청 내용(5.7 5단계: `button_id`, `stage`, `output`, `base_seq`, `selection`, `selection_sha256`, `rendered_prompt`, `topic`, `model_id`, `backend_version`, `server_git_sha`(계약 2.27.0, 5.16), `buttons_sha256`, `client_id`, `candidates`, `instruction`·`instruction_sha256`·`instruction_guard`·`request_document`), review 버튼의 요청이면 `phase`와 5.7.3의 감사 기록(`instructions_*`·`form_probe_*`) |
| `M#<member_id>` | `S#<sid>#AI#<suggestion_id>#RES#<attempt>` | `raw`(응답 원문) 또는 `raw_s3_key`·`raw_sha256`, `model_id`, `latency_ms`, `created_at` (시도마다 따로). 토큰 수·오류 기록은 Bedrock 호출과 함께(배포 단계) |
| `M#<member_id>` | `S#<sid>#AIACTIVE` | `suggestion_id`(세션의 진행 중 제안 1개) |
| `M#<member_id>` | `S#<sid>#SURVEY#PRE` / `#POST` | `survey`(본문 JSON, POST는 `changed_computed` 포함), `created_at`, PRE는 `self_pct`도 |
| `M#<member_id>` | `S#<sid>#METRICS` | `metrics`(7.6 결과 JSON), `created_at`, `server_git_sha`(계약 2.27.0, 5.16) |
| `M#<member_id>` | `S#<sid>#DISPLAY#<kind>` | 서버가 기록한 화면 표시(5.16, 계약 2.27.0. `kind`: `results_shown`·`post_opened`·`comparison_shown`): `kind`, `shown_at`(서버 시각), `results_ui_version`, `results_shown`만 선택 `summary`(정규 JSON 문자열)·`summary_sha256`, `server_git_sha`, 보냈으면 `build_git_sha`·`variant_tree_sha256`·`sdk_tree_sha256`. 종류마다 처음 기록 유지. 재요청이 더하는 `repeat_count`, `repeats`(List of Map, 처음 50개), `differs_count`, `differing_summary_sha256s`·`differing_results_ui_versions`(String Set), `differing_summaries`(List of Map `{at, summary_sha256, summary}`, 처음 3개) |
| `M#<member_id>` | `CHAPTER-ASSIGNMENT#<실험 ID>#<채널>` | Chapter v2 역할 배정(`study_role`, `role_assignment_id`, `role_assignment_policy_version`). 참가자당 한 번(5.6) |
| `CHAPTER-BLOCK#<실험 ID>#<채널>` | `CURSOR` | 역할 블록 위치(`position`, 이번 블록의 `roles`) |
| `M#<member_id>` | `CONSENT#<consent_version>` | 참가자 동의(5.15): `consent_version`, `consent_text_sha256`, `agreed_at`(서버 시각). 참가자·버전마다 하나, 처음 기록 유지. 본 연구에서는 승인된 해시(`APPROVED_CONSENTS`)로만 저장됨 |
| `M#<member_id>` | `ONBOARDING#<consent_version>` | 글쓰기 방식 선택(5.15): `consent_version`, `display_order`(목록), `chosen_variant`, `shown_at`·`chosen_at`(클라이언트 시각, 보냈을 때만), `received_at`(서버 시각). 처음 기록 유지 |
| `M#<member_id>` | `JUDGE-ASSIGNMENT#<범위>` | Judge 공개 배정 `arm`(A/B), `at`(5.13) |
| `M#<member_id>` | `S#<sid>#JUDGE#WAIT` | `-judge-ab-v7`의 대기 기록(계약 2.28.0): `wait_started_at`·`first_status`(`waiting`/`done`)·`deadline_at`(처음 값 유지), `wait_ended_at`·`end_status`(`ready`/`closed`)·`close_reason`(처음 한 번만). prep이 쓰고, prep으로 시작한 대기는 `GET /metrics` 관문 통과 때 끝도 씀 |
| `JW#<member_id>#<sid>` | `JOB` / `ATTEMPT#<4자리 n>` / `CALL#<unit_id>#<model>#<rep>#<try>` | Judge 자동 실행 JOB(계약 2.28.0, `app/judge_job.py`): `state`(`queued`·`running`·`published`·`closed`), `deadline_at`, `worker_expected`, `attempts`·`handoffs`·`lease_*`, `run_id`·`job_key`, 끝나면 `ended_at`·`end_reason`, `method`(`judge-v1-2x2`·`judge-b6-pnoexample-2x2`, 계약 2.30.0, 동결 때 `JUDGE_METHOD`. `job_key`·`run_id`의 일부이고 V1의 값은 바이트까지 그대로, 5.13). `validated_units`(SS): `succeeded` CALL이 있는 unit, 진행률 C. 동결 트랜잭션에서 v7 동의 세션마다 하나. ATTEMPT·CALL은 워커용(빌더는 `app/judge_job.py`, 쓰는 쪽은 워커 셸 `judge_worker/`. 배포는 study 워커 서비스, server/infra/README.md "Judge 워커"). `JW#` 쓰기는 fencing 트랜잭션, `attribute_exists` 조건 Update, fencing과 같은 트랜잭션의 `attribute_not_exists` Put 셋 중 하나뿐이라 탈퇴로 지운 파티션을 되살리지 않음(계약 2.29.0). 워커가 닫는 JOB: 게시(`published`, `complete`/`partial`, `result_sha256` = 저장한 projection 바이트의 SHA-256)나 무료 닫기(`close_job_items`: `no_success`·`job_failed`, lease 필요), 팀장 취소(`scripts.judge_cancel`: 열린 JOB을 `cancelled`로, lease 무관). ATTEMPT(계약 2.29.0, `attempt_start_items`·`attempt_end_request`): `epoch`, `lease_owner`, `claim_kind`(`first`/`released`/`expired`), `started_at`, `worker_git_sha`, 끝나면 `outcome`(`published`·`no_success`·`job_failed`·`deadline`·`cancelled`·`lost_lease`·`released`·`runner_crash`)·`ended_at`(한 번만, 없는 항목은 만들지 않음). CALL: `unit_id`·`model_key`·`repeat_index`·`try`(1–2, 최초 포함)·`round`(`initial`/`extra`, 유효 평가 0건 글뭉치의 추가 라운드는 try 2의 `extra`)·`status`(`started` → `succeeded`·`failed`·`timeout`·`invalid_response`·`unknown_billing`, lease 잃은 뒤(JOB은 열려 있음)면 `late_after_lease_loss`, 끝난 CALL은 다시 바뀌지 않음). B6 JOB의 CALL만 `wire_sha256`(보낸 B6 wire의 SHA-256, CALL 시작 때 고정, 계약 2.30.0. V1 CALL에는 없음). `succeeded`만 검증된 평가로 `progress_percent`에 셈. 이전 epoch에 `started`로 남은 CALL은 버려진 시도로 추가 라운드 판정에서 끝난 것으로 봄. 새 lease는 그런 CALL을 fencing 아래 `unknown_billing` + `abandoned_by_epoch`로 끝냄(`call_unknown_billing_items`, 계약 2.29.0). lease를 가진 채 stop 뒤에 온 응답은 원본을 보관하고 `unknown_billing` + `after_stop: true` + 사용량으로 끝냄. 그 슬롯은 모델을 다시 부르지 않음: 같은 lease와 다음 lease 모두 그 슬롯의 invoke를 CALL 전에 `budget`으로 거절하고(다음 lease는 CALL의 `after_stop`으로 앎) 게시에는 `missing`으로 나감(받은 응답을 V1 검증·봉인해 다시 쓰는 회수 경로는 Runner ipc-v1에 아직 없음, #99 검토). JOB이 마감·게시로 닫힌 뒤 끝난 호출은 비용 전용 대사(`call_cost_reconcile_items`, #83 팀장 결정 11/27): `started`·`unknown_billing` CALL에 사용량(`usage`·`input_tokens`·`output_tokens`·`bedrock_request_id`)과 원본 응답 키(`raw_response_s3_key`·`raw_response_sha256`), `cost_reconciled_at`만 한 번 씀. 상태·`validated_units`·RESULT·EXPOSURE는 바꾸지 않고, JOB이 `published`이거나 취소가 아닌 사유로 `closed`이고 CALL이 있을 때만 씀. 취소·탈퇴된 JOB에는 취소를 본 뒤 아무것도 쓰지 않음(원본 응답 blob 포함, CALL은 `started`로 남음. 취소 직후 탈퇴와 겹치지 않게 하려는 것. 취소를 처음 알아챈 끝 쓰기 하나만 그 직전에 원본을 남길 수 있고 키는 로그에 남김). lease 상실을 먼저 본 뒤 취소된 경우도 같음: 늦은 원본 응답을 저장하기 전에 JOB을 다시 읽고(없거나 `cancelled`면 쓰지 않음), `late_after_lease_loss`는 JOB이 아직 열려 있다는 조건과 같은 트랜잭션(`call_late_items`)으로만 씀(#99 검토). CALL의 blob 참조는 `*_s3_key` 이름이고 그 세션의 `blobs/judge/<member>/<sid>/`(`call_blob_prefix`) 아래여야 함(아니면 CALL 끝 쓰기가 `ValueError`로 거절, 6.2). 탈퇴 도구(`scripts.withdraw_member`, 6.4)가 세션과 함께 지움(CALL·ATTEMPT 먼저, JOB 마지막) |
| `JUDGEQ#study` | `<deadline_at>#<sid>` | 워커 큐 포인터. `JUDGE_ENQUEUE_ENABLED`일 때만(본 연구에서 `JUDGE_ENQUEUE_TEST_ONLY`이면 META `is_test` 세션만) JOB과 함께 쓰고 JOB이 끝나는 트랜잭션에서 지움. 워커는 deadline이 85초(`CLAIM_MARGIN_SEC`) 넘게 남은 것만 잡으려 하고(`queue_candidates`, deadline 순), deadline이 지난 것은 `settle_job`으로 닫음(`queue_stale`, 계약 2.29.0). export·reconcile·사용량 보고는 건너뜀. 탈퇴 도구(6.4)가 `member`가 그 참가자인 포인터를 함께 지움(파티션 하나를 Query, META 다음·blob보다 먼저. `JUDGECTL#study` CONTROL 항목은 PK가 달라 건드리지 않음) |
| `JUDGECTL#study` | `CONTROL` | Judge 워커의 스위치와 일 예산(계약 2.29.0, `scripts.judge_control`): `paused`(BOOL), `daily_cap_usd`(N, 워커는 자기 상한과 둘 중 작은 값을 씀. 워커 상한은 기본 30달러, 태스크 정의 `JUDGE_DAILY_CAP_USD`로 0–100달러. 세션 예산은 기본 1달러, `JUDGE_SESSION_BUDGET_USD`로 최대 10달러이고, 모델별 동시 호출은 기본 2개, `JUDGE_PER_MODEL_CONCURRENCY`로 1–8개, #114), `reserved_usd_<UTC yyyymmdd>`(N, 유료 호출 시작 트랜잭션의 `control_reserve_item`이 `ADD`. `paused`가 아니고 그날 합 ≤ 상한 − 이번 예약일 때만, 환불 없음. 예약은 두 방법 모두 실제 요청 본문(system + Packet 또는 B6 wire)에서 나오고, B6는 워커가 그 하한도 확인함(5.13, 계약 2.30.0)), `updated_at`. 처음 예약이나 스크립트가 만듦. 탈퇴 도구는 지우지 않음(탈퇴자 몫도 그날 합에 남음) |
| `M#<member_id>` | `S#<sid>#JUDGE#RESULT` / `#EXPOSURE` | 게시된 Judge 결과(`projection`, `projection_sha256`, `run_id`, `published_at`, `source_sha256`) / 처음 본 화면의 영수증(`display_sha256`, `status`, `arm`, `confirmed_at`) |
| `RATE#<member_id>` | `MIN#<yyyyMMddHHmm>` / `DAY#<yyyyMMdd>` | `count`, `expires_at` |
| `WITHDRAWAL#<member_id>` | `RUN#<시각>` | 참가자 탈퇴 기록(`scripts.withdraw_member`, 6.4): `member_id`, `scope`(`member`/`sessions`), `session_ids`, `judge_session_ids`(`JW#` 파티션을 Query한 세션: `M#`에서 찾은 것과 `--session`으로 지정한 것, 회원 전체면 이전 탈퇴 기록의 `session_ids`·`judge_session_ids`와 이 참가자의 큐 포인터가 가리키는 것까지. 다시 실행할 때 META나 포인터가 먼저 지워진 세션도 찾음), `status`(`started` → `complete`/`incomplete`), `started_at`·`finished_at`, `tool_version`(`withdraw-member-v3`), `table`, `blob_store`, `planned`·`deleted`·`remaining`(개수 JSON. Judge는 `planned.judge`의 `jobs`·`attempts`·`calls`·`queue_pointers`·`blob_versions`, `deleted`의 `judge_items`·`judge_queue_pointers`·`judge_blob_objects`). 글·주제·프롬프트 없음. `M#` 밖이라 export·reconcile·사용량 보고에 섞이지 않음 |

`integrity_flags` 값:

| 값 | 붙는 때 |
|---|---|
| `seq_conflict` | 같은 seq에 다른 이벤트·스냅샷이 들어옴(5.5, 5.6, 5.10) |
| `ai_conflict` | 해소 이벤트가 제안 상태 규칙에 맞지 않음(5.7 해소 표) |
| `label_conflict` | `label_mark` 이벤트가 이 세션에 없는 AI 요청을 연결함(5.7 해소 표) |
| `client_recovery` | `client_recovery` 이벤트를 받음(7.2) |
| `replay_failed` | 재현 검증 실패(5.11) |
| `incomplete` | 24시간 넘게 `writing`인 세션(5.3). (아직 없음) |
| `sdk_unlisted` | 세션 생성 시 보고한 `sdk_tree_sha256`이 `config/_sdk/allowlist.json`(팀장 역할만 쓸 수 있음, variants `main` CI가 갱신)에 없음. 클라이언트가 보고하는 값이므로 **실수로 다른 SDK를 쓴 경우를 찾는 장치**이며 조작은 막지 못합니다. (배포 단계) |

**조회 패턴**

| 용도 | 방법 |
|---|---|
| 세션 상태 | `GetItem(S#sid#META)` + `GetItem(S#sid#AIACTIVE)` |
| 세션 이벤트(순서대로) | `Query PK, SK begins_with S#sid#EV#` (SK 정렬 = seq 순서) |
| 해소 대상 제안 | 제안마다 `GetItem(S#sid#AI#<id>#REQ)` |
| 세션의 AI 요청 기록·지표용 상태 | `Query PK, SK begins_with S#sid#AI#` 후 `#REQ`로 끝나는 항목만 |
| 세션 전체 데이터 | `Query PK, SK begins_with S#sid#` |
| 참가자의 동의·온보딩 | `GetItem(CONSENT#<버전>)`·`GetItem(ONBOARDING#<버전>)`, 최근 동의는 `Query PK, SK begins_with CONSENT#` |
| 팀원의 세션 목록 | 제공하지 않음(분석은 export) |

DynamoDB 항목 하나의 최대 크기는 400 KB입니다. 가장 큰 항목은 META(`buttons_yaml` 최대 32 KB + `final_text` 최대 8 KB)이며, 64 KB를 넘는 이벤트·AI 원문은 blob으로 보내므로 한도에 닿지 않습니다.

### 6.2 blob 저장소

로컬은 `DATA_LOCAL_DIR`(기본 `server/.local-blobs/`, git 제외) 아래 파일(정규화 JSON), 배포 단계에서는 S3 데이터 버킷(versioning, SSE-S3, 퍼블릭 차단)입니다. 키는 같습니다. DynamoDB의 모든 참조(`s3_key`, `*_s3_key`)에는 `sha256`을 함께 저장합니다.

| 키 | 내용 |
|---|---|
| `snapshots/<member>/<sid>/<seq>-<sha12>.json` | 문서 스냅샷(주기·최종) |
| `blobs/events/<member>/<sid>/<seq>-<sha12>.json` | 64 KB 초과 이벤트 payload(예전 로컬 기록의 `events/...` 키는 저장된 키 그대로 읽음) |
| `blobs/ai/<member>/<sid>/<suggestion_id>-req.json` / `-res-<attempt>.json` / `-form-probe.json` | 64 KB 초과 AI 원문. 내용은 `{"rendered_prompt": ...}`, `{"raw": ...}` 또는 `{"form_probe_raw": ...}`(5.7.3) |
| `blobs/judge/<member>/<sid>/...` | Judge 워커가 CALL 원본 응답을 blob으로 둘 때(CALL `*_s3_key`, `app/judge_job.py` `CALL_BLOB_ROOT`·`call_blob_prefix`. 워커는 `blobs.put_json_new`로 한 번만 씀: S3는 `IfNoneMatch='*'`, 로컬은 배타 생성. 이미 있으면 덮어쓰지 않고 False, 계약 2.29.0. 키는 `blobs/judge/<member>/<sid>/raw/<attempt_id>.json`(`:`는 `-`로), 워커 셸 `judge_worker/calls.py` `raw_key`). 탈퇴 도구(6.4)가 지움 |
| `verification/<member>/<sid>.json` | 재현 검증 결과 (배포 단계) |
| `research/dashboard/snapshot.json` | 공유용 연구 대시보드 집계 스냅샷(`research-dashboard-share-v1`, 5.14). 팀장이 자기 자격 증명으로 올리고 서버는 읽기만 함 |

이벤트 payload도 `blobs/` 아래에 두어 태스크 역할의 `blobs/*` 권한(4.6) 하나로 씁니다.

참가자 동의·온보딩 기록(5.15)은 DynamoDB에만 있고 blob을 쓰지 않습니다. 동의문 원문은 저장하지 않고 해시(`consent_text_sha256`)만 남깁니다.

`research/` 아래는 서버가 쓰지 않습니다. 태스크 역할에는 `research/*` 읽기 권한만 있고(4.6), DynamoDB에 참조가 없으며, `reconcile`의 blob 보고도 이 접두사를 보지 않습니다. 정규화 JSON이 아니어도 되고, 서버는 파일을 바이트 그대로 돌려줍니다(5.14).

### 6.3 저장 실패와 복구

- 순서는 항상 **blob 먼저, DynamoDB 나중**입니다. DynamoDB에 참조가 있으면 blob이 반드시 있습니다.
- blob 키는 내용·seq로 정해지므로 재시도가 안전합니다.
- `reconcile.py`(팀장 수동 실행, `uv run python -m scripts.reconcile`, 기본은 보고만):
  1. 만료된 `processing` AI 요청 보고(`--apply`면 5.7 만료 정리로 확정)
  2. 24시간 넘은 `writing` 세션 보고
  3. 어떤 항목도 참조하지 않는 blob 파일과, 참조는 있는데 저장소에 없는 blob 보고. 참조로 보는 속성: `s3_key`와 `_s3_key`로 끝나는 모든 속성(스냅샷, 이벤트 payload, 최종 문서, 큰 AI 원문). `DATA_BUCKET`이 있으면 그 버킷을 나열합니다(`s3:ListBucket`). 키 목록과, 접두사 밖 참조의 존재 확인만 하고(내용은 읽지 않음) `verification/`은 보지 않으며, 찾은 것이 있어도 종료 코드는 0
  4. `--apply-verification <폴더>`: 재현 검증 결과 기록(5.11, 기본 dry run, `--yes`일 때만 씀)
- (아직 없음) blob 해시 비교("참조는 있는데 해시가 다름") 검사, `--apply`로 `incomplete` 플래그 붙이기.

### 6.4 보존과 개인정보

- 파일럿 환경의 데이터는 팀원 4명의 시험 글쓰기 기록입니다. 이름·연락처 같은 개인 식별 정보를 받는 필드는 없습니다. 팀원에게 글에 개인 정보를 쓰지 않도록 안내합니다.
- 본 연구 환경의 데이터는 참여자 기록입니다. 정식 IRB 연구가 아닌 비공식 연구로 진행합니다(팀장 결정).
  - **참가자 코드:** 참가자 ID는 `userN`이고 본 연구 참가자는 `user11`부터입니다. `user1`–`user10`은 팀 리허설·테스트용 참가자 코드입니다. `STUDY_TEST_MEMBERS`에 `userN`을 넣을 수 없으므로 참가자와 같은 동의·온보딩 흐름을 타고 세션도 `is_test` 없이 저장됩니다. 그래서 분석·export·대시보드에서는 `user1`–`user10`을 항상 뺍니다(팀장 결정 2026-11-30, #131). 팀장이 참가자마다 토큰을 발급합니다(`scripts.issue_tokens`, 토큰 해시만 SSM). 코드와 실제 사람의 대응표는 팀장이 저장소 밖에 둡니다. 이름·연락처 같은 개인 식별 정보를 받는 필드는 없고, 동의문과 안내로 글·AI 요청에 개인 정보를 쓰지 않도록 알립니다.
  - **동의:** 참가자·동의 버전마다 서버에 기록합니다(5.15. 동의문 해시와 서버 시각, 동의하지 않으면 기록 없음). 국외 처리 동의는 따로 받지 않고 동의문에서 아래 AI 처리 위치를 알립니다.
  - **AI 처리 위치:** 본 연구의 글쓰기 AI 요청과 제출한 글의 글 형식 분류·AI 단독 초안은 AWS Bedrock `us-east-1`(미국 동부)의 DeepSeek V3.2(`deepseek.v3.2`, 온디맨드, 4.8)가, 기계평가에 동의한 세션의 평가는 DeepSeek V3.2와 Nova 2 Lite(`global.` 프로필, 처리 리전이 정해지지 않음)가 처리합니다. 기록(DynamoDB·S3)은 서울 리전(`ap-northeast-2`)에 저장합니다. 동의문에는 이를 "AWS의 국외 클라우드"로 개괄적으로만 적습니다. 처리 범위(무엇을 국외로 보내는지)가 바뀌면 동의문을 새 버전으로 고치고 `REQUIRED_CONSENT_VERSION`을 바꿉니다.
  - **철회:** 동의서대로 참가자가 참여 코드를 알려 주면 팀장이 `uv run python -m scripts.withdraw_member --member <userN>`(`server/backend/`에서)으로 지웁니다. 기본은 보고만(종류별 개수, blob 키·버전·삭제 마커 수와 크기)이고 `--apply`일 때 지웁니다(`--yes`가 없으면 참가자 ID를 입력해 확인, `--session <sid>`이면 그 세션만이고 참가자 단위 항목은 남김). `lead`·`memberN`은 `--allow-team` 없이는 거절합니다.
    - 대상(키로 찾음, 스캔 없음): `M#<member>` 아래 전부(세션 항목, `CHAPTER-ASSIGNMENT#`·`JUDGE-ASSIGNMENT#`, `CONSENT#`·`ONBOARDING#`, 모르는 종류도 지우고 보고)와 `RATE#<member>`, Judge 자동 실행 항목 `JW#<member>#<sid>` 전부(JOB·ATTEMPT·CALL. CALL에는 모델 원문이 들어갈 수 있음, 6.1. 세션마다 Query: `M#`에서 찾은 세션과 `--session`으로 지정한 세션(`M#` 항목이 없어도), `--session`이 없으면 이전 탈퇴 기록의 `session_ids`·`judge_session_ids`와 이 참가자의 큐 포인터가 가리키는 세션까지)와 큐 포인터 `JUDGEQ#study`의 `<deadline_at>#<sid>`(그 파티션 하나를 Query해 `member`가 이 참가자인 것. `JUDGECTL#study` CONTROL 항목은 지우지 않음), blob은 `snapshots/`·`blobs/events/`·`blobs/ai/`·`events/`(예전 로컬 키)·`blobs/judge/`(Judge 원본 응답)·`verification/`의 `<member>/` 아래와 항목이 참조하는 키(`s3_key`, `*_s3_key`, `*_doc_key`. `JW#` 항목의 참조는 그 세션의 `blobs/judge/<member>/<sid>/` 아래만 지우고, 밖이면 멈춤)를 **모든 버전·삭제 마커까지**(버킷이 버전 관리라 현재 객체만 지우면 남음). 공유 배정 커서 `CHAPTER-BLOCK#...`과 집계 스냅샷 `research/`는 건드리지 않습니다.
    - 순서: 탈퇴 기록(`WITHDRAWAL#<member>`, 6.1, `started`) → 접두사 밖 참조 blob(`--delete-outside-refs`일 때만) → 세션 META(중간에 멈춰도 export·usage_report·reconcile이 반쯤 지운 세션을 세션으로 보지 않음) → Judge 큐 포인터(워커가 JOB을 다시 잡지 않게) → 접두사 아래 blob(Judge 원본 응답 포함) → `JW#` 항목(CALL·ATTEMPT 먼저, 세션마다 JOB 마지막) → 나머지 항목(세션 항목, 참가자 단위 항목, 한도 카운터) → 탈퇴 기록 마감(`complete`/`incomplete` + Judge 개수를 포함한 남은 개수). 실패하면 같은 명령을 다시 실행하면 남은 것을 키로 찾아 이어 지웁니다(META나 포인터가 먼저 지워진 세션의 `JW#`는 탈퇴 기록의 `session_ids`·`judge_session_ids`로 찾음).
    - `--apply`가 아무것도 지우지 않고 멈추는 경우(종료 코드 2): 쓰는 중인 세션이 있음(SSM 토큰 맵에서 해시를 빼고 서버 캐시 5분 뒤 `--token-revoked`), 워커가 잡고 있거나 잡을 수 있는 Judge JOB이 있음(lease가 남은 `running`은 deadline이 지났어도, 또는 `worker_expected`이고 deadline 전인 열린 JOB(`queued`·`running`이고 lease 만료). 워커를 멈추거나 `JUDGECTL#study` CONTROL로 일시 정지한 뒤 `--judge-stopped`. 보고만 할 때도 주의를 보여 줌), 참조 blob이 접두사 밖(`--delete-outside-refs`), 다른 참가자·다른 세션의 접두사이거나 `..` 같은 키, `JW#` 항목의 참조가 그 세션의 `blobs/judge/<member>/<sid>/` 밖(항상 멈춤), 참조 blob을 저장소에서 찾지 못함(`DATA_BUCKET` 확인, 맞으면 `--allow-missing-blobs`. 이 참가자의 이전 실행이 끝나지 않았으면(`incomplete`·`started` 탈퇴 기록) blob이 이미 지워졌을 수 있어 멈추지 않음). 실제 테이블인데 `DATA_BUCKET`이 없으면 `--apply`와 상관없이 보고 전에 종료 코드 2로 멈춥니다. `--scan-check`는 테이블 키 전체를 스캔해 다른 곳에 남은 항목을 찾습니다(예상 비용·`--max-cost`는 usage_report와 같고 넘으면 `--accept-cost`). 키로 찾지 못한 `JW#<member>#<sid>`(그 세션을 `M#`·탈퇴 기록·큐 포인터 어디에서도 가리키지 않음)는 sid와 함께 "`--session <sid>`로 다시 실행하면 지웁니다"라고 알립니다.
    - Judge 자동 실행 세션의 운영 절차(계약 2.29.0): `uv run python -m scripts.judge_cancel --member <userN> --session <sid> --apply`(열린 JOB을 `closed`(`cancelled`)로 닫고 큐 포인터를 지움. 워커의 다음 fencing 쓰기가 실패해 멈춤) → `uv run python -m scripts.judge_control --show --member <userN> --session <sid>`에서 "탈퇴 준비 됨"(JOB 닫힘, lease 만료, 최근 80초 안에 시작한 호출 없음) 확인 → `withdraw_member --judge-stopped`. 세션이 여럿이거나 급하면 `judge_control --pause`로 워커 전체를 멈춤. 워커가 converse를 받은 뒤 S3에 원본을 쓰는 사이에 탈퇴가 끼면 고아 blob이 남을 수 있어(워커 역할에 삭제 권한 없음) 이 순서를 지킴.
    - PITR 백업, 팀장 PC의 export, 오프라인 Judge 실행기 파일은 도구가 지우지 못해 실행 끝에 안내합니다.
- AI(Bedrock DeepSeek V3.2, us-east-1. 처음 파일럿은 Nova 2 Lite `global` 추론 프로필)는 처리 리전이 서울이 아닙니다. 모델 공급자 쪽 데이터 사용 정책은 모델을 바꿀 때 팀장이 확인합니다.
- 보존: 파일럿 단계가 끝나면(최종 에디터 확정 후) 팀 합의로 export 보관 여부를 정하고, 파일럿 환경(`infra/envs/pilot`)은 삭제합니다. 테이블에 삭제 보호가 켜져 있으므로 `envs/pilot`에서 `table_deletion_protection = false`로 먼저 apply한 뒤 destroy합니다. 버킷과 ECR 저장소는 비어 있지 않으면 지워지지 않으므로, export 보관을 확인한 뒤 비웁니다(순서는 `infra/README.md` "파일럿 환경 지우기"). 접근은 팀장만 합니다(예외는 아래 한 가지).
- **접근의 예외 한 가지:** 공유용 집계 스냅샷(`research/dashboard/snapshot.json`, 5.14)은 `RESEARCH_VIEWERS`에 넣은 계정이 API로 읽을 수 있습니다. 집계 수치와 검증 상태만 담고 세션별 행·글·설문 이유 원문·가명·`member_id`·`session_id`는 담지 않으며, 기본은 아무도 볼 수 없습니다. 테이블, 데이터 버킷의 다른 객체, export 폴더에 접근하는 것은 그대로 팀장뿐입니다.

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

## 8. 로컬 개발

실제로 확인한 명령은 `server/AGENTS.md`에 있습니다. 기본값이 로컬용이라 환경 변수 없이 실행됩니다.

```bash
# server/ 에서
docker compose up -d                                  # DynamoDB Local :8001 (데이터는 server/.dynamodb-data/)
# server/backend/ 에서
uv sync
uv run python -m scripts.create_table                 # 테이블 생성 (이미 있으면 그대로)
uv run uvicorn app.main:app --port 8010               # API: http://localhost:8010/api/v1
curl -H "Authorization: Bearer dev-member1" localhost:8010/api/v1/me   # → {"member_id":"member1"}
uv run python -m scripts.show_session [<sid>] [--steps] [--member member1]   # 저장된 기록 확인
uv run python -m scripts.export --out <폴더>          # 내보내기 (5.11)
uv run python -m scripts.reconcile [--apply | --apply-verification <폴더> [--yes] [--overwrite]]   # 6.3 (검증 결과 반영은 기본 dry run, 5.11)
uv run python -m scripts.verify_apply --env local [--yes]   # export → verify-sessions → 반영을 한 번에 (5.11)
uv run python -m scripts.withdraw_member --member <userN> [--apply]   # 참가자 탈퇴·기록 삭제, 기본은 보고만 (6.4)
uv run python -m scripts.judge_control --show [--member <id> --session <sid>]   # Judge 워커 CONTROL·큐·JOB 요약 (6.1). --pause / --resume / --daily-cap <USD>
uv run python -m scripts.judge_cancel --member <id> --session <sid> [--apply]    # Judge JOB 취소, 기본은 보고만 (6.4)
uv run python -m judge_worker --once                  # Judge 워커 셸 한 주기(로컬은 FakeTransport + Node mock 모드, 번들이 필요. 5.13)
```

- 에디터와 함께 한 번에 켜기: `cd editor && pnpm dev:all <변형>`.
- 로컬은 S3 대신 `DATA_LOCAL_DIR`(기본 `server/.local-blobs/`)에 같은 키 구조로 씁니다(6.2). 테스트도 moto 없이 이 폴더를 씁니다.
- **로컬과 배포 환경의 차이:** 로컬은 비밀 헤더 검사 없음, SSM 대신 개발 토큰·환경 변수 토큰, S3 대신 로컬 폴더, Bedrock 대신 mock. 이 네 가지는 배포 환경 smoke test(9장)에서만 실제로 확인됩니다.

## 9. 테스트

**있는 테스트:** `cd server/backend && uv run pytest`(DynamoDB Local 필요, 테스트용 테이블을 따로 만들고 지움. 개수는 루트 AGENTS.md). 저장소 루트 `.github/workflows/check.yml`이 `server/`를 바꾼 PR과 `main` push(바뀐 곳만, editor SPEC 9장)에서 `ruff`와 `pytest`를 실행합니다. 아래 표는 주요 파일입니다.

| 파일 | 다루는 것 |
|---|---|
| `test_sessions.py` | health·인증·계약 버전·1 MB·세션·주제·변형 이름·buttons.yaml·다른 팀원 404·lease·스냅샷 해시·제출(120–200자, 미전송 이벤트, `pending` 제안 정리)·상태 순서 |
| `test_events.py` | 순서·재전송(lease 연장 포함)·일부 저장·간격·충돌·91개 거절·해시·float·분할·큰 payload·lease 없는 탭·`from_start`·`client_recovery` |
| `test_resolution.py` | 해소 검증(수락·거절·stale, 두 번 수락, 사이의 `human_input`, 해시 불일치, `ai_error`) |
| `test_ai.py` | mock·멱등·입력 검증·활성 제안·lease·한도·만료 인계·`attempt` 2 실패·늦은 첫 시도·제출 후 `abandoned`·큰 원문 blob |
| `test_flow.py` | 지표 순수 함수, 제출 → PRE → metrics → POST → export → `--apply-verification` |
| `test_continue.py` | continue 규칙·후보·닫기/다시 열기/수락(한 배치 포함)·잘못된 해소·빈 결과 |
| `test_hallmark.py` | 모든 단계 panel·카드 `original`·`GET /ai`와 비공개·`label_mark`/`label_conflict`·`outline_copy` 검사·`self_label` |
| `test_reconcile.py` | 기본은 보고만·`--apply`·큰 AI 원문은 고아가 아님·접두사별 고아 blob과 참조는 있는데 없는 blob(`verification/` 제외, `DATA_BUCKET`이면 버킷)·`--apply-verification`(기본 dry run, `provenance` 없음·약함·두 export 거절, export 뒤 바뀐 세션과 읽은 뒤 바뀐 세션은 stale, `--overwrite` 없이는 다른 상태를 두고, `--export` 앵커 비교, 없는 세션, `protocol_audit`·`ai_audit`·`input_audit`·`provenance`는 `replay_checked` 밖, `--yes` 종료 코드) |
| `test_verify_apply.py` | `scripts.verify_apply`(5.11): dry run → `--yes`, 임시 폴더 삭제(멈춰도), 배포 환경의 버킷 요구, `local`의 배포 테이블·빈 엔드포인트 거절, 결과가 모자라거나 manifest가 다르면 쓰지 않음, 기록 못 한 결과의 종료 코드 1, `ai_audit` 실패는 요약에 세고 재현 상태는 그대로 기록, `input_audit` 표시(빠른 입력·테스트 세션)는 요약에 세기만 하고 기록하지 않음, 실제 verify-sessions가 export manifest를 받아들임. export 다시 읽기(scan이 놓친 이벤트, 실제 간격은 그대로, 계속 바뀌는 세션은 빼기) |
| `test_export.py` | export(5.11): 큰 AI 원문 복원, blob이 다르거나 없으면 멈추고 `--out`에 아무것도 남기지 않음, 프로토콜별 파일(옛 export와 바이트 비교), 세션 하나 export, manifest의 `exported_at`·`env`·`table`·`git_sha`와 세션별 `event_count`, 비어 있지 않은 `--out` 거절 |
| `test_withdraw_member.py` | `scripts.withdraw_member`(6.4): 보고만, 전부 삭제와 탈퇴 기록, `--session` 범위, Judge `JW#` 항목·`JUDGEQ#study` 포인터·`blobs/judge/` 원본 응답(다른 참가자 것과 `JUDGECTL#study` CONTROL은 남김, 탈퇴 기록의 Judge 개수), 워커가 잡을 수 있는 JOB과 `--judge-stopped`(lease 남은 running, deadline 전 풀린 JOB, 워커 없이 닫힌 JOB은 필요 없음), 세션 접두사 밖 Judge 참조, 이전 탈퇴 기록·포인터로만 찾는 세션의 재실행, `--scan-check`의 키로 못 찾은 `JW#` 안내, 팀 계정·이상한 ID 거절, 입력 확인, 중단 뒤 재실행, 접두사 밖·다른 참가자 참조, 키 형식, 없는 참조 blob, `DATA_BUCKET` 없는 실제 테이블, 쓰는 중 세션과 `--token-revoked`, `--scan-check` 비용, 버전 관리 버킷의 모든 버전·삭제 마커 |
| `test_judge_job.py` | Judge 자동 실행(5.13, 계약 2.28.0): v7 생성 규칙(본 연구는 `JUDGE_ENQUEUE_ENABLED` 필요, `JUDGE_ENQUEUE_TEST_ONLY`(기본)이면 테스트 계정만·동결 때도 `is_test` 세션만 큐, 파일럿 거절), 동결 때 JOB 하나·큐 포인터, `judge-preparation` 대기·done·`GET /metrics` 관문, A/B 같은 바이트, 마감·게시 경합, 워커 lease·인계, 진행률 식, CALL 기록(blob 참조는 세션 접두사 아래 `*_s3_key`만), export `judge_worker.json`(원문 제외). 계약 2.30.0: V1 `job_key`·`run_id` 바이트 불변과 B6는 다른 JOB, `JUDGE_METHOD` 밖 값 거절, B6 동결의 `method`, B6 CALL 시작만 `wire_sha256` |
| `test_judge_shell.py` | Judge 워커 셸의 서버 쪽(계약 2.29.0): `list_calls` 페이지, 큐 후보·마감 지난 포인터의 경계, ATTEMPT 시작이 fencing 실패 때 만들지 않음·끝이 없는 항목을 만들지 않음, CONTROL 예약 경계(상한 − r과 같으면 통과, 0.000001 넘으면 거절)·`paused`·낮춘 `daily_cap_usd`, 예약과 CALL 시작의 원자성, 워커 닫기·팀장 취소, 이전 epoch CALL만 `unknown_billing`, 닫힌·게시된 JOB의 비용 전용 대사(취소된 JOB은 거절, 상태·`validated_units`·RESULT 불변, 탈퇴 뒤 재생성 없음), `put_json_new`(로컬, S3 Stubber), `publish_judge` 분리(CLI 출력·항목 바이트 그대로, 350,000바이트, worker-managed 거절), `judge_control`·`judge_cancel` |
| `test_judge_worker_shell.py` | Judge 워커 셸(`judge_worker/`, 계약 2.29.0, 셸 설계 초안 9절 3–5): FakeClock + stub Runner + FakeTransport로 DynamoDB Local에서 상태 기계(게시 한 번·실제 export 정리, 0건 성공 `no_success`, D−82 보류, D−22 stop, D−17 kill, D−15 게시 시작 마감, D−5 게시 재시도 마감, 글뭉치 단위 추가 라운드 고정과 집합 밖 `budget`, 72초 응답 한도, stop 뒤 응답 hook(`unknown_billing` + `after_stop`, 진행률 C 불변), 세션 상한·일 상한·중간 `paused`, Conflict·불명확 결과 주입, `classify_loss` 갈래와 취소(더 쓰지 않음, CALL은 `started` 유지)·lease 상실(`late_after_lease_loss`)·탈퇴(더 쓰지 않음)·lease 상실 뒤 취소(취소 뒤 원본·CALL 쓰기 0, `call_late_items`의 JOB 조건), 게시 projection과 영속 CALL 대조(빈 import·성공 누락·없는 성공·`attempt_id`·봉인 판정이 다르면 `job_failed`), 요금표 검사(`check_prices`가 Node `validatePriceCards`와 같은 것을 거절: 음수·잘못된 날짜·적용일 누락), 끝나 가는 lease의 시작 중 호출을 CALL로 판정해 게시 전에 `unknown_billing`, 시작 예외 → CALL 정리 후 해제, ATTEMPT 시작·이전 epoch CALL 정리 실패 → 해제, 주 스레드 `JW#` 쓰기의 lock, SIGTERM 뒤 버린 호출을 SIGKILL 전까지만 기다림, ATTEMPT 끝 실패에도 작업 폴더 삭제, Node crash → epoch+1 → 두 번째 `job_failed`, 결정적 진단 코드, 형식·모델 위반 → `job_failed`, SIGTERM, 긴 세션 중에도 `worker_heartbeat`가 60초 + tick 간격 안에 이어짐), converse 예외 매핑(botocore Stubber), DynamoDB 결과 분류(Stubber), FakeTransport·설정의 로컬 한정과 과금 관문, Runner 파이프 검사(크기·UTF-8·op·stderr 4 KiB), 큐 주기, 모델 규칙(허용 목록 밖 modelId 거절, 패키지에 다른 회사 모델 문자열 없음), 실제 Node 번들 mock 모드 한 세션 게시. 계약 2.30.0(B6): unit마다 wire 고정·v2 record 게시, V1 record·CALL 불변, 허용 목록 밖 방법은 잡지 않음(`unknown_method`), 다른 방법의 system은 `prompt_mismatch`, wire 하한 밑 예약 거절, lease 사이 `wire_drift`, record 불일치 `record_mismatch`, B6 진단 코드는 바로 `job_failed`, Runner 자식 환경의 어댑터·Python |
| `test_judge_worker_integration.py` | Judge 워커 셸과 실제 Node 번들(계약 2.29.0, 셸 설계 초안 9절 6–8, mock 모드 + FakeTransport, AWS 없음): `contract/judge-worker/scenarios.jsonl`의 각 경우를 `Session`으로 돌려 #95 하니스와 같은 invoke·추가 라운드·성공 수(예산 경우는 CALL 0개), `stop`(stop 뒤 응답 4개는 `unknown_billing`), Runner crash 뒤 `run_lease`의 `claim('released')`에서 `CALL.call_record`로 이어 받기(18번 더 호출, try 2는 4개, 성공한 호출은 다시 부르지 않음), stop 뒤 받은 응답(`after_stop`)의 슬롯을 다음 lease가 try 2로 다시 부르지 않음(Runner가 요청해도 CALL 전에 거절). 워커 프로세스(`tests/judge_worker_proc.py`: `judge_worker.__main__.main()`에 lease 20초 등 테스트 전용 값): 동시 claim은 한쪽만, kill -9 뒤 lease 만료를 기다려 `expired`로 넘겨받아도 모델 호출 중복 0, SIGTERM → stop → 부분 게시 → 종료 0, 호출이 나가 있는 동안 `judge_cancel` → 늦은 응답은 쓰지 않음(사용량·원본 blob 없음, 상태 `started` 유지), `judge_cancel` 뒤 호출이 나가 있는 동안 `withdraw_member --judge-stopped` → 늦은 응답이 와도 `JW#`·blob·큐 포인터·`M#` 잔여 0. 모든 테스트 끝에 불변식 검사기(`tests/judge_worker_invariants.py`: (슬롯, try)당 CALL 1개, converse = CALL(다중집합), 끝난 JOB에 `started` 0개(비용 전용 대사·취소된 JOB·crash 경로 예외), `validated_units` = 성공 글뭉치, RESULT는 게시일 때만(`build_result_item` 해시), CONTROL 예약 합 = CALL 예약 합, 탈퇴 뒤 잔여 0). 계약 2.30.0(B6, 실제 어댑터): 시나리오가 V1 `EV:` ID로 게시, v2 CALL record로 이어 받기, 다시 만든 wire가 다르면 호출 전에 `job_failed` |
| `test_review_phase.py` | review 버튼·`{{text_chars}}`·`{{instructions}}`·인용 빼기(`quote-strip-v1`)·POST `solo_difference`·연구 버전 |
| `test_research.py` | 공유용 연구 대시보드 스냅샷(5.14): 허용 목록(기본은 아무도 없음, 저장소를 읽기 전에 거절)·바이트 그대로·없음 404(`AccessDenied` 포함)·8 MiB 상한(읽지 않음)·저장소 오류 503·쓰지 않음·`RESEARCH_VIEWERS` 형식과 배포 렌더 |
| `test_form_probe.py` | `{{form}}` 분류(`form-probe-v1`) |
| `test_survey_reasons.py` | 2.21.0 설문 항목·`GET /sessions/{sid}/survey/pre`(변형 이름과 무관: `rubric-copyright` 결과 v9·v8, `seungwoo-rubric-copyright`) |
| `test_judge_disclosure.py` | Judge 공개 동의·배정·결과·영수증, Chapter v6 생성 규칙·루브릭·독립 PRE·POST·비교, 철회한 버전의 과거 세션 (5.6, 5.13, 계약 2.24.0). 계약 2.30.0: 방법별 승인 쌍(`approved_pair`, 바뀐 P-noexample 거절), projection `method`와 JOB 방법 대조(V1 projection은 `method` 없음) |
| `test_judge_b6_vendor.py` | vendoring한 팀원 handoff(`judge_worker/bottom_up/handoff`, 계약 2.30.0, 네트워크·AWS 없음): Python 3.14 이상, `vendor_check`가 `package-files.json`·candidate-manifest·P-noexample 해시와 맞음, 변조·목록 밖 파일 거절(`__pycache__`는 무시), phase1 golden 6개(b0·receipt·B6)가 두 hash seed에서 바이트까지 같음, 팀원 스위트(test_bottom_up 10, test_optimization 8, test_phase1 9. 없는 비공개 archive가 필요한 4개만 뺌)·smoke·phase1 preflight 통과, 스위트 뒤에도 vendoring 파일 불변 |
| `test_judge_b6_adapter.py` | B6 어댑터(`judge_worker/bottom_up/adapter.py`, 계약 2.30.0): 합성 v7 세션(타이핑·AI 요청) export → V1 Packet → `build`가 vendoring한 CLI `bottom_up.py generate`와 B0·근거 ID 대응이 같고 wire가 `handoff_cli.generate`와 같음, phase1 경우의 `validate` 결과(`dual`)가 직접 부른 `dual()`과 같고 통과한 판정은 V1 `EV:` ID로 매핑, 변조된 이벤트 해시·모르는 AI 기록은 `{"error":"b0_build"}`(종료 3), 영수증 불일치는 `b6_integrity`, `selftest`(phase1 1번 B6 `36fc87dd…`) |
| `test_judge_worker_deploy.py` | Judge 워커 배포 파일(셸 설계 초안 8절, M4–M5, AWS·Docker 없음): Dockerfile target(api·worker)·Node digest 고정·루트 `.dockerignore`가 COPY 경로를 모두 들임, `render_taskdef --service judge-worker`(study만, 512/1024, stopTimeout 120, init 프로세스, 포트·시크릿 없음, 기본 paused, 과금 설정 셋이 다 있어야 렌더, 렌더 결과를 `judge_worker.config.load`가 받아들임, 검증 요금표가 없거나 검증되지 않으면 `--check`가 종료 2, API 인자 거절), API의 `--judge-enqueue-enabled`·`--judge-enqueue-test-only`·`--judge-deadline-sec`(study만, 빼면 `fixtures/taskdef-study.json`과 바이트까지 같음), `judge_worker.tf`의 Bedrock 권한이 Judge 두 모델 ARN뿐(`s3:DeleteObject` 없음), 배포 파일·워커 패키지에 다른 회사 모델 문자열 없음. 계약 2.30.0: study API의 `--judge-method`(두 값, 그 밖 거절), `--check`가 두 방법과 B6 selftest를 보이고 selftest 실패면 거절 |
| `test_judge_worker_container.py` | (선택, `JW_CONTAINER_IMAGE`가 있을 때만) 워커 이미지: non-root·Node 24·번들·승인된 지시문, study에서 과금 설정 없이·fake로는 시작 거절(종료 2), 이미지 안 검증 요금표 없이는 `--check` 거절·있으면 통과, DynamoDB Local의 동결 세션을 컨테이너 안 `python -m judge_worker --once`(fake, mock)가 게시하고 불변식 통과. 계약 2.30.0: 이미지 Python 3.14 이상·PyYAML, P-noexample 지시문, 이미지 안 `adapter.py selftest`, `--check`의 두 방법과 system 해시 |
| `test_m6_tools.py` | M6 유료 실측 도구(`scripts/m6/`, AWS·네트워크 없음): `m6_stats.py --check-queue`가 `is_test`가 아닌 세션의 큐 포인터를 거절(로컬 리허설 `--local`은 이번 실행 세션만), `judge-m6-run.sh --dry-run`이 큐 관문·원복 안내를 출력하고 아무것도 쓰지 않음 |
| `test_study.py` | 본 연구(계약 2.25.0): `STUDY_VARIANTS` 허용 목록(기본 `[]`, 요청 형식 검사 다음 다른 생성 규칙보다 먼저, 다른 환경은 무시)·모델 가드(카탈로그 모델 없이는 시작 안 함)·모델 리전·Chapter v6와 Judge A/B(게시 포함)·`render_taskdef --env study`·파일럿 렌더가 바이트까지 같은지(`fixtures/taskdef-pilot.json`) |
| `test_participant.py` | 참가자 동의·온보딩(5.15, 계약 2.26.0): 버전당 한 기록·재시도·다른 해시 409·거절은 기록 없음, 온보딩의 동의 확인·동의 버전마다 처음 선택 유지·클라이언트 시각 형식(ISO 8601만)·본 연구 변형 목록, `GET`의 버전 지정, 세션 META 연결, 본 연구의 승인된 동의문만 저장(`consent_not_approved`·`consent_text_mismatch`), 본 연구 `REQUIRED_CONSENT_VERSION` 강제(동의·승인 해시·온보딩·고른 방식 일치, 순서·다른 환경은 무시·시작 시 형식과 승인 검사), `STUDY_TEST_MEMBERS` 예외와 `is_test`(본 연구만), export `participant.json`, `render_taskdef --required-consent-version`·`--study-test-members` |
| `test_display.py` | 화면 표시와 코드 버전(5.16, 계약 2.27.0): 서버 시각·요약 저장과 META 불변, 클라이언트 해시 일치, 종류마다 처음 기록 유지와 다른 재요청의 횟수·해시, 종류별 허용 상태(`409 conflict` + `details.status`), 요약 규칙(8 KB 경계, 다른 종류, 정규 JSON 불가), 남의 세션 `404`, META `server_git_sha`·`client_build_git_sha`·`variant_tree_sha256`과 형식 검사, AI REQ·METRICS의 `server_git_sha`, export `event_times.jsonl`·`display.json` |
| `test_consent_texts.py` | 승인된 동의문 표 `APPROVED_CONSENTS`가 승인 문구 파일 `contract/consent/<버전>.txt`마다 그 바이트의 SHA-256과 같고, 자리표시 파일("초안 — 승인 전 문구")과 파일 밖의 버전은 없음. 파일은 BOM 없는 UTF-8·LF(5.15) |
| `test_spec_sync.py` | 계약 버전이 코드·문서에서 같은지, 두 SPEC 7장이 같은지 |

기본 제출 길이 120–200자(저장된 범위가 없는 세션)는 `real_submit_length` 표시가 붙은 테스트만 실제 범위로 검사하고, 나머지 테스트는 짧은 문서를 제출하도록 이 기본값만 넓힙니다(`conftest.py`). 세션에 저장된 범위는 그대로 검사합니다.

아래는 검사해야 할 항목 전체입니다. 위 테스트가 다루지 않는 항목은 `(아직 없음)` 또는 `(배포 단계)`로 표시합니다.

**계약 정적 검증 (배포 단계, `contract/`를 만든 뒤)**

- `contract/schemas/*.json`이 JSON Schema로 유효하고, `contract/fixtures/` 전부가 해당 스키마를 통과
- 이 문서 7장의 이벤트 타입·에러 코드·상태 목록이 스키마의 enum과 같은지(`export_contract.py --check-spec docs/SPEC.md`)
- 두 SPEC의 7장이 글자 단위로 같은지(`spec-sync-check.yml`)
- pydantic 모델이 `contract/schemas/`와 일치, `openapi.json`이 최신(`export_contract.py --check`)

**단위**

- 인증: 정상·잘못된 토큰. 토큰 맵 캐시 만료 후 갱신(배포 단계, SSM)
- 미들웨어: 계약 major 불일치 400, 1 MB 초과 413. `local`이 아닌 환경에서 비밀 헤더가 없거나 다르면 403, health 예외
- `buttons.yaml` 검증: 허용되지 않은 변수, 잘못된 stage, `replace` + 비 selection, `continue` + 비 document, `candidates` 범위 밖·정수 아님·continue가 아닌 버튼에 사용, 버튼 11개, 32 KB 초과 → 422. `panel`은 모든 stage에서 통과
- mock 응답: 5.9 표의 조건별
- 지표: 빈 문서, 전부 사람, 전부 AI, 동점, edited 포함, after_ai 포함, undo 포함, 내부 붙여넣기 포함, 7.5 표 사례 전부(사례별 fixture는 배포 단계 `contract/fixtures/metrics/`)
- 해시: 키 순서가 달라도 같은 해시, 한글·이모지 포함 문서의 해시가 서버와 SDK에서 같음(SDK `sdk.test.ts`가 서버 Python으로 계산한 기대값과 비교). 서버 쪽 기대값 테스트는 (아직 없음)
- 트랜잭션 분할: 작업 수 100 초과, 항목 크기 합 3.5 MB 초과 → 분할
- 상태 기계: 7.7의 허용되지 않은 전이(예: `rejected → accepted`)가 모두 거절됨

**통합 (DynamoDB Local)**

- 이벤트: 정상 연속 배치 / 같은 배치 재전송(응답 유실) → 200 / 같은 seq 다른 내용 → 409 `seq_conflict` + 플래그 / 중간 누락 → 409 `seq_gap` + `expected_base_seq` / 겹치는 배치 → 남은 부분만 저장 / 91개 배치 → 400 / 동시에 같은 배치 2개 → 200 + (200 또는 503 `retry_later`), 플래그 없음(아직 없음)
- 큰 이벤트: 100 KB payload 이벤트 → blob 저장 + 참조. blob 저장 후 트랜잭션 실패 주입 → 재시도 시 같은 키, 최종 실패 시 `reconcile.py`가 고아 blob 보고(아직 없음)
- lease: 두 `client_id`가 번갈아 획득 시도 → 뒤의 것 409, 만료 후 획득 가능, 옛 탭 배치 거절
- 종료 후: submit 이후 이벤트·AI·스냅샷 → 409 `session_closed`
- 제출: `final_seq`에 같은 내용의 주기 스냅샷이 이미 있어도 성공 / 미전송 이벤트가 있을 때 409 `unsynced_events`, 같은 내용 재제출 200, 다른 내용 409, `pending` 제안이 있으면 `abandoned`로 바뀌고 AIACTIVE 삭제
- AI 멱등·복구:
  - 첫 요청 처리 중 같은 `request_id` → 409 `ai_in_progress`, 완료 후 → 저장된 응답, mock 호출 1회
  - REQ를 `processing`으로 남긴 채 프로세스 종료를 흉내(`processing_until` 과거로 설정) → 재요청이 `attempt = 2`로 넘겨받아 성공, mock 호출 총 2회
  - `attempt = 2`도 만료 → `failed`(`abandoned_processing`), 502
  - 늦게 끝난 첫 시도가 결과를 쓰려 함 → 조건 실패로 버려짐
  - 진행 중 제안이 있는데 다른 `request_id` → 409 `ai_busy`, 진행 중 제안이 만료된 `processing`이면 `failed`로 정리 후 새 요청 진행
  - 입력 검증 실패(버튼 없음, 해시 불일치) → REQ·AIACTIVE가 만들어지지 않음
  - 대기 중 `blur`가 커밋돼 `last_seq`가 올라도 같은 `request_id` 재시도는 400이 아님, 재시도는 한도 카운터를 올리지 않음
  - 5단계 트랜잭션 실패 주입 → REQ와 AIACTIVE가 둘 다 없음(아직 없음)
  - 처리 중 제출 → 결과 확정 시 `abandoned` + AIACTIVE 삭제 / 제출 후 프로세스 중단 흉내 → `reconcile.py`가 `abandoned`
  - `processing` 중 `ai_error` → 결과가 오면 `client_error`, AIACTIVE 삭제(아직 없음)
  - 인계된 시도와 첫 시도가 모두 끝남 → `RES#1`·`RES#2` 모두 남고 REQ 결과는 하나(아직 없음)
  - 한도 초과 → 429 `rate_limited`, REQ 없음
- AI 해소: 정상 수락 → 이벤트·REQ `accepted`·AIACTIVE 삭제가 한 트랜잭션 / 두 번 수락 / 거절 후 수락 / 다른 세션 `suggestion_id` / 같은 배치에 같은 제안 해소 2개 / `base_seq` 불일치 / 사이에 `human_input` → 모두 이벤트 저장 + `ai_conflict` / 사이에 `blur`만 있으면 정상 / 정상 수락 재전송 → REQ 재갱신 없음
- 설정 고정: 세션 생성 후 `buttons.yaml`을 바꿔도 그 세션 AI 요청은 옛 프롬프트 사용(아직 없음)
- 상태 순서: submit 전 PRE / PRE 전 metrics / revealed 전 POST → 409. 첫 metrics 조회에 `metrics_first_served_at` 기록, POST에 시점 필드 저장
- 다른 팀원 세션 접근 → 404
- `client_recovery` 이벤트 → `client_recovery` 플래그
- `sdk_tree_sha256`이 allowlist에 없으면 `sdk_unlisted` 플래그(배포 단계)
- S3·SSM 경로를 moto로 검사(배포 단계)

**배포 환경 smoke (배포 단계, `scripts/smoke.py`)**

- CloudFront `/api/v1/health` 200, 응답에 `git_sha`, 캐시되지 않음
- ALB DNS가 사설 IP로만 해석되고 인터넷에서 연결되지 않음
- 테스트 토큰으로 세션 생성 → 이벤트 → AI(mock 또는 실제) → 제출 → PRE → metrics → POST 전 과정
- `Authorization` 헤더가 FastAPI에 도착(401이 아닌 200)
- CORS preflight(`OPTIONS`, Origin `http://localhost:3000`) 200
- ECS 태스크를 강제로 중지한 뒤 서비스가 새 태스크로 회복하고, 중지 직전 `processing`이던 AI 요청이 재요청으로 복구됨
- 일부러 깨진 이미지를 배포하면 회로 차단기가 이전 리비전으로 롤백

**인프라 (배포 단계, `infra-ci.yml`)**

- `terraform fmt -check`, `terraform validate`, PR에서 `terraform plan`(`infra-plan` 역할)
- `infra/modules/cowrite-env/tests/rewrite-index.test.mjs`: `/v/x/` → `/v/x/index.html`, `/v/x/a/` → `/v/x/a/index.html`, `/v/x/a` → 301 `/v/x/a/`, 쿼리 보존, `/v/x/_next/static/a.js` 그대로
- 백엔드 배포 후 `terraform plan`에 ECS 서비스·태스크 정의 차이가 없는지
- OIDC 권한 오용: 팀원 A 계정으로 B의 prefix에 쓰기, 팀원 역할로 CloudFront 무효화, `workflow_dispatch`로 배포 역할 획득 시도 → 모두 AWS에서 거부

## 10. 앞으로 할 일 (마일스톤)

큰 흐름은 `docs/ROADMAP.md`에 있습니다. 서버 쪽 남은 단계는 로드맵 2단계(AWS에 올리기)에 해당합니다. 각 단계의 완료 기준은 모두 실제 실행으로 확인합니다.

| # | 범위 | 완료 기준 | 의존 |
|---|---|---|---|
| **I0** 인프라 (팀장) | 4장 인프라 구축. 선행 조건: OIDC `sub` 실제 형식 확인(4.6) | `.terraform.lock.hcl` 커밋, `terraform validate`·`apply` 성공, `rewrite-index` 테스트 통과, CloudFront `/api/v1/health`(부트스트랩 이미지) 200, ALB 사설 IP 확인, 보안 그룹 할당량 확인, Budgets 알림 수신 테스트 | 없음 |
| **C** 계약 폴더 | `contract/`(7장을 스키마 + fixture로 옮김), `export_contract.py`, `spec-sync-check.yml` | 9장 계약 정적 검증 통과, `openapi.json` 생성·커밋 | 없음 |
| **P2** AWS 연동 | SSM 토큰, S3 저장, Bedrock Converse 호출과 오류 처리, 비밀 헤더 미들웨어(배포 환경), 동시 호출 세마포어, `Dockerfile`, `taskdef.template.json`, `smoke.py` | 컨테이너 로컬 실행 health 200. I0 위에 수동 1회 배포 후 `smoke.py` 전 항목 통과(`BEDROCK_MODEL_ID` 설정 시 실제 응답 1회 포함) | I0 |
| **P3** 배포 자동화 (`backend-deploy.yml` 있음, `infra-ci.yml`은 README 결정 1 뒤로. 2026-11-27부터 Actions를 쓰지 않고 팀장 로컬 스크립트가 같은 단계로 배포, 3.2) | `backend-deploy.yml`(SHA 태그·새 리비전·안정화 대기·롤백 dispatch·concurrency, `paths: server/backend/**, server/contract/**`), `infra-ci.yml`(`paths: server/infra/**`) | main push → 새 리비전 배포 → `smoke.py` 통과, health `git_sha` = 커밋 SHA. 롤백 dispatch로 이전 리비전 복귀. 회로 차단기 롤백 확인. 배포 후 `terraform plan` 차이 없음. 팀원 계정으로 `main`에 push해도 `deploy-backend` 역할 획득이 거부됨 | P2 |

로컬 범위에서 남은 것: `incomplete` 플래그(5.3), reconcile의 blob 해시 비교("참조는 있는데 해시가 다름") 검사(6.3), 9장에 `(아직 없음)`으로 표시한 테스트.

## 11. TODO (팀장이 채울 값)

- [ ] GitHub 저장소에 팀원 협업자 추가, `main` 브랜치 보호(검사 통과·코드 소유자 리뷰) 켜기
- [ ] **(I0 전)** OIDC sub 커스터마이징(`repo`, `context`, `event_name`, `actor`) 적용 후 실제 `sub`를 출력해 4.6 신뢰 정책의 불변 ID 자리 확정
- [ ] 변형 이름 `<만든 사람>-<아이디어>`에 맞춰 팀원별 배포 역할·prefix 정하기(4.6)
- [ ] Bedrock 모델 선택 후 `BEDROCK_MODEL_ID` 설정, 모델 데이터 사용 정책 확인(6.4)
- [ ] I0 인프라 구축, Terraform·provider 버전 고정(4.9), 4.7 값 등록
- [x] Budgets 월 예산 금액 결정: 계정 전체 월 100달러(값은 `infra/account/budget.tf`). 두 환경을 함께 켜면 기본 비용만 약 80달러라 다시 볼 것
- [ ] AI 요청 한도 값 확정(기본: 팀원당 분당 10, 하루 200)
- [ ] SSM 파라미터에 팀원 토큰 해시 등록
- [ ] 공유용 연구 대시보드(5.14): 인프라 apply(태스크 역할 `research/*` 읽기), 스냅샷과 화면 틀 올리기, GitHub 저장소 변수 `PILOT_RESEARCH_VIEWERS`에 볼 계정 넣기(기본은 아무도 없음)
- [x] 이벤트 payload 키를 `blobs/events/...`로 통일(6.2)
- [ ] 파일럿 단계 종료 후 데이터 보존·삭제 결정(6.4)
- [ ] 본 연구 환경에 참여자를 받기 전: 온보딩 화면(5.15)을 올리고 `REQUIRED_CONSENT_VERSION` 설정, 참가자 토큰 발급(`user11`부터. `user1`–`user10`은 리허설용)(대응표는 저장소 밖), 보존 기간(6.4. 동의 철회 도구는 `scripts.withdraw_member`로 있음), CSP 토큰 유출 대응(`infra/README.md` 결정 5), 본 연구 환경 배포 방식(결정 7)
