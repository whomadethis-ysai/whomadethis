# whomadethis server SPEC (v2.3)

> 이 문서는 `server/`(공용 백엔드)를 Claude Code나 Codex로 구현하기 위한 스펙입니다.
> 프론트 `editor/`의 스펙은 `editor/docs/SPEC.md`입니다. **7장 공통 계약은 두 문서에 같은 글로 들어 있습니다.** 기계가 읽는 원본으로 `server/contract/` 폴더를 둘 계획이지만 **아직 만들지 않았습니다**(9장). 그 전까지는 이 문서 7장과 코드(`server/backend/app/`)가 원본이며, 둘이 다르면 코드를 기준으로 이 문서를 고칩니다.
> **팀원(변형 작업)은 이 문서를 읽지 않아도 됩니다.** 사람용 소개는 루트 `README.md`, 팀원 안내는 `editor/variants/AGENTS.md`입니다.
> **참고 문서입니다.** 작업 규칙과 확정된 결정은 저장소 루트 `AGENTS.md`가 우선합니다.

> **v2.3 (2026-11-09):** 지금 코드에 맞게 고쳤습니다. 로컬 범위(DynamoDB Local, 로컬 파일 blob, mock AI)는 구현되어 있고, AWS 관련 부분(S3·SSM·Bedrock·CloudFront·비밀 헤더·배포)은 **아직 없음(배포 단계)**으로 표시했습니다. 2.2 이후 추가된 것: `output: continue`(CoAuthor 이어쓰기 후보), 모든 단계의 `output: panel`, `GET /sessions/{sid}/ai`, `ai_reopen`·`label_mark` 이벤트, `influence` mark, 지표 `self_label`, 변형 이름 `<만든 사람>-<아이디어>`.

> **모노레포(v2.2):** 이 문서는 모노레포 `whomadethis`의 `server/` 폴더를 기준으로 씁니다. 문서 안의 경로는 `server/` 기준이며(예: `backend/app/main.py` → `server/backend/app/main.py`), **`.github/workflows/`만 예외로 저장소 루트**에 둡니다(GitHub는 루트의 `.github`만 읽음). 프론트 SPEC은 `editor/docs/SPEC.md`입니다.

## 0. 작업 규칙 (에이전트용)

- 진행 방식(계획 한 번 승인 → 요청 범위를 끝까지 구현, 정해지지 않은 것은 기본값으로 정하고 "결정 기록"에 남김)은 루트 `AGENTS.md` 1장을 따릅니다. 완료 기준은 테스트로 확인합니다.
- `infra/`(Terraform)는 팀장이 관리합니다. 요청이 없으면 수정하지 않습니다. 4장은 인프라가 지켜야 할 계약이며, 코드는 4장의 값만 환경 변수로 받습니다.
- 사용자 ID에 실제 사람 이름을 쓰지 않습니다. 팀원은 `member1`~`member4`, 팀장은 `lead`. 예외: 변형 이름은 `<만든 사람>-<아이디어>`(예: `seung-wmt`)로 만든 사람이 정한 이름을 쓸 수 있고, 세션 기록(`variant`)에 남습니다(루트 `AGENTS.md` 2장).
- 비밀 값(토큰, 헤더 값 등)을 코드나 저장소에 넣지 않습니다.
- **연구 데이터 원칙:** 기록이 의심스러우면 조용히 정상 처리하지 않습니다. 거절하거나, 저장하되 세션에 무결성 표시(`integrity_flags`)를 남깁니다.
- 테스트를 실행하지 않았거나 실패한 항목을 "완료"로 보고하지 않습니다.

## 1. 목적과 범위

인간-AI 공동 글쓰기에서 작성·수정 이력과 사용자의 자기 기여도 평가를 비교하는 연구용 에디터의 **1단계(샌드박스)** 백엔드입니다. 팀원들이 각자 만든 에디터 변형(variant)을 서로 써보는 단계이며, 모든 변형이 이 백엔드 하나를 공유합니다.

이 백엔드가 하는 일:

1. 팀원 토큰 인증과 세션별 권한 확인
2. 편집 이벤트 저장: 순서 검증, 중복 방지, 단일 작성자(탭) 보장
3. 문서 스냅샷 저장(S3, 지금은 로컬 파일)과 해시 기록
4. AI 버튼 요청 처리: 세션 시작 시 고정한 `buttons.yaml`로 프롬프트를 만들고 Bedrock을 호출하며(지금은 mock), 요청·응답을 서버가 직접 기록. 바꾸기(replace), 카드(panel), 이어쓰기 후보(continue) 세 방식
5. 제출된 글의 **임시 텍스트 출처 기반 지표** 계산(검증된 기여도 측정이 아님)
6. 자기평가 설문(PRE/POST) 저장

**범위 밖(2단계):** IRB 동의서, 정식 설문, 보상 배분, 관리자 페이지, 참가자 코드, 실험 조건 배정, ECS Gateway.

## 2. 저장소 구조

**지금 있는 것:**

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
    │   ├── blobs.py             # S3 대신 로컬 파일(DATA_LOCAL_DIR)
    │   ├── buttons.py           # buttons.yaml 로딩·검증·공개 필드
    │   ├── mock_ai.py           # mock 응답 (5.9)
    │   ├── continuation.py      # continue 후보 정리 (5.7.1)
    │   ├── metrics.py           # 7.6 순수 함수
    │   └── routes/              # sessions(me·세션·doc·buttons·lease·snapshots·submit), events, ai, surveys(PRE·metrics·POST)
    ├── scripts/                 # create_table, show_session, export, reconcile (`uv run python -m scripts.<이름>`)
    └── tests/                   # pytest (DynamoDB Local 사용, 테스트용 테이블을 만들고 지움), fixtures/buttons.yaml
```

**계획했지만 아직 없는 것(배포 단계):** 아래 원래 설계 중 `contract/`, `middleware.py`(비밀 헤더), `services/` 분리(`ratelimit`·`llm` 등은 지금 `routes/ai.py` 안에 있음), `schemas.py`, `Dockerfile`, `taskdef.template.json`, `scripts/export_contract.py`·`smoke.py`, `.github/workflows/*`, `infra/`.

```text
server/
├── CLAUDE.md                    # 한 줄: @AGENTS.md
├── AGENTS.md                    # 에이전트 규칙(0장 요약 + 실행 명령)
├── docs/
│   └── SPEC.md                  # 이 문서
├── contract/                    # 공통 계약의 기계 판독 원본 (7장)
│   ├── CONTRACT_VERSION         # 예: 2.0.1
│   ├── openapi.json             # FastAPI에서 생성, 커밋함
│   ├── schemas/
│   │   ├── event.schema.json
│   │   ├── buttons.schema.json
│   │   ├── prov-mark.schema.json
│   │   └── metrics.schema.json
│   └── fixtures/
│       ├── events/              # 정상·중복·간격·충돌 배치 예시
│       ├── prov/                # 7.5 사례별 ProseMirror JSON
│       ├── metrics/             # 7.6 입력 문서 → 기대 결과 (SDK 테스트도 이 폴더를 직접 읽음)
│       └── hash/                # 7.1 정규화·해시 기대값
├── backend/
│   ├── pyproject.toml           # uv
│   ├── taskdef.template.json    # ECS 태스크 정의 원본 (CI 소유, 3.2)
│   ├── Dockerfile
│   ├── app/
│   │   ├── main.py              # 앱 생성, 라우터·미들웨어 등록
│   │   ├── config.py            # pydantic-settings
│   │   ├── auth.py              # 토큰 → member_id
│   │   ├── middleware.py        # 비밀 헤더, CORS, 계약 버전 헤더
│   │   ├── routes/              # health, me, sessions, lease, events, snapshots, ai, submit, survey, metrics
│   │   ├── services/
│   │   │   ├── ratelimit.py     # AI 요청 한도 (4.10)
│   │   │   ├── sessions.py      # 상태 전이, lease
│   │   │   ├── events.py        # 순서 검증·트랜잭션 저장
│   │   │   ├── blobs.py         # S3 저장, sha256, 크기 기준
│   │   │   ├── buttons.py       # buttons.yaml 로딩·검증·세션 고정
│   │   │   ├── prompt.py
│   │   │   ├── llm.py           # Bedrock Converse / mock (클라이언트 주입)
│   │   │   └── metrics.py       # 7.6 순수 함수
│   │   ├── store.py             # DynamoDB 접근
│   │   └── schemas.py           # pydantic 모델 (contract와 일치 테스트)
│   ├── scripts/
│   │   ├── create_local_table.py
│   │   ├── export_contract.py   # openapi.json 생성 + 스키마 검사
│   │   ├── reconcile.py         # S3·DynamoDB 불일치 보고
│   │   ├── export.py            # 분석·재현 검증용 export (5.11)
│   │   └── smoke.py             # 배포 환경 smoke test
│   └── tests/
│       ├── unit/
│       ├── integration/         # DynamoDB Local + moto(S3, SSM)
│       └── fixtures/variants/_template/buttons.yaml
├── docker-compose.yml           # DynamoDB Local (포트 8001)
├── .github/workflows/           # (실제 위치: 저장소 루트 .github/workflows/, paths 필터 server/**)
│   ├── backend-ci.yml           # PR·push: ruff, pytest, contract 최신 여부
│   ├── backend-deploy.yml       # main push: 이미지(SHA 태그) → 새 태스크 정의 → ECS 배포
│   ├── spec-sync-check.yml      # 모든 push·PR: 두 SPEC의 7장 동일 여부, contract 버전 확인
│   └── infra-ci.yml             # infra/ 변경 시: terraform fmt -check, validate, plan
└── infra/                       # Terraform, 팀장 관리 (에이전트 수정 금지)
```

## 3. 기술 스택과 배포 방식

### 3.1 버전

| 항목 | 버전/도구 | 비고 |
|---|---|---|
| Python | 3.14 | 로컬에서 3.14로 동작 확인 |
| 패키지 관리 | uv (lock 고정) | |
| 웹 | FastAPI + uvicorn | 로컬 포트 8010(8000은 이 컴퓨터의 다른 프로젝트가 사용) |
| 설정 | pydantic-settings | |
| AWS SDK | boto3 | 지금은 DynamoDB만 사용 |
| YAML | PyYAML | buttons.yaml |
| 해시 | rfc8785 | 7.1 |
| 테스트 | pytest, httpx(FastAPI TestClient), DynamoDB Local(docker) | moto(S3·SSM)는 아직 쓰지 않음(로컬은 S3 대신 파일, SSM 대신 환경 변수) |
| Lint | ruff | |
| 컨테이너 | `python:3.14-slim`, 포트 8000, non-root | 아직 없음(배포 단계) |
| 리전 | `ap-northeast-2` | |

### 3.2 ECS 배포 방식과 Terraform 책임 경계

> **아직 없음(배포 단계).** 3.2와 4장은 배포 때 쓸 설계입니다. 지금 저장소에는 Dockerfile, 태스크 정의, 워크플로, `infra/`가 없습니다.

**선택: Git commit SHA 이미지 태그 + 배포마다 새 태스크 정의 리비전 등록.**

| 방식 | 재현성 | 롤백 | 판단 |
|---|---|---|---|
| 같은 태그(`latest`) + force new deployment | 낮음(태그가 가리키는 이미지가 바뀜) | 어려움 | 쓰지 않음 |
| SHA 태그 | 높음 | 이전 SHA로 재배포 | 채택 |
| 이미지 digest | 가장 높음 | 가능 | 태스크 정의에는 SHA 태그를 쓰고, digest는 배포 기록에 남김 |
| 새 태스크 정의 리비전 | 리비전별로 설정까지 고정 | 이전 리비전 지정 | 채택 |

- ECR 저장소는 **태그 변경 불가(immutable)**.
- `backend-deploy.yml`: OIDC 로그인 → 이미지 빌드·push(`:<git_sha>`) → `taskdef.template.json`에 이미지·환경값 채움(`aws-actions/amazon-ecs-render-task-definition`) → 새 리비전 등록·서비스 갱신·안정화 대기(`aws-actions/amazon-ecs-deploy-task-definition`, `wait-for-service-stability: true`) → Job Summary에 SHA, digest, 리비전 번호 출력.
- 컨테이너 환경 변수 `GIT_SHA`로 커밋을 주입하고, `/api/v1/health`와 모든 세션 META·AI 기록에 `backend_version`으로 남깁니다.
- **롤백:** 이전 태스크 정의 리비전으로 `update-service`하는 수동 워크플로(`workflow_dispatch`, 입력: 리비전 번호)를 같은 파일에 둡니다.

| 대상 | 소유 |
|---|---|
| ECS 클러스터, 서비스(이름·네트워크·desired count·ALB 연결), IAM 역할, 로그 그룹, ECR 저장소 | Terraform |
| 태스크 정의 리비전(이미지, 환경 변수, 시크릿 참조, CPU/메모리) | GitHub Actions (`taskdef.template.json`) |
| 최초 부트스트랩 태스크 정의 1개 | Terraform이 만들고, 서비스에 `lifecycle { ignore_changes = [task_definition] }` 설정 |

Terraform은 첫 생성 이후 태스크 정의를 바꾸지 않습니다. CPU/메모리 변경도 `taskdef.template.json`에서 합니다.

**변경 예시: 무엇을 바꿀 때 어떤 파일을 고치나**

| 바꾸려는 것 | 고칠 파일 | 반영 |
|---|---|---|
| 컨테이너 CPU·메모리 | `backend/taskdef.template.json` | main push → 새 리비전 |
| 일반 환경 변수(예: `LLM_TIMEOUT_SEC`) | `backend/taskdef.template.json` | main push → 새 리비전 |
| `BEDROCK_MODEL_ID` | GitHub Actions 변수(템플릿이 참조) | 재배포(`workflow_dispatch`) |
| 새 시크릿 | ① `infra/`에 Secrets Manager 리소스와 실행 역할 권한 → `terraform apply` ② `taskdef.template.json`의 `secrets`에 ARN 추가 | ①을 먼저, ②는 그다음 배포 |
| desired count, 서브넷, 보안 그룹, ALB 연결 | `infra/` (`aws_ecs_service`) | `terraform apply` |
| 배포 회로 차단기 | `infra/` (`deployment_circuit_breaker`) | `terraform apply` |
| 롤백 | Actions 롤백 dispatch(이전 리비전 번호) | Terraform은 `task_definition`을 무시하므로 충돌 없음 |

- `ignore_changes = [task_definition]`은 `aws_ecs_service`의 `task_definition` 속성 하나에만 적용합니다. 서비스의 나머지 속성(desired count, 네트워크, 로드밸런서, 회로 차단기)은 계속 Terraform이 관리합니다.
- 부트스트랩 태스크 정의는 Terraform의 `aws_ecs_task_definition`(family `cowrite-api`)으로 만들고, Actions도 같은 family에 새 리비전을 등록합니다. 태스크 정의 리비전은 등록 후 바뀌지 않으므로 Terraform이 관리하는 첫 리비전은 그대로 남고, 서비스는 `task_definition`을 무시하므로 plan에 차이가 나오지 않을 것으로 예상합니다. **[I0에서 배포 후 `terraform plan`으로 확인]**
- Actions가 쓰는 실행 역할·태스크 역할 ARN, 로그 그룹 이름은 Terraform output을 GitHub Actions 변수로 등록합니다.
- 오토스케일링을 쓰지 않으므로 desired count를 두고 Terraform과 다른 주체가 충돌하지 않습니다.
- 배포 워크플로는 `concurrency: { group: backend-deploy, cancel-in-progress: false }`로 동시에 두 개가 돌지 않게 합니다.

## 4. 인프라 계약 (팀장이 Terraform으로 구축)

모든 리소스는 `hashicorp/aws` provider로 만듭니다(provider 최소 버전은 `aws_cloudfront_vpc_origin` 지원 버전 이상, `infra/`에서 고정). 수동 작업은 **Terraform state 버킷 최초 생성**과 **SSM 토큰 값 입력(데이터)** 두 가지뿐입니다.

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
| CloudFront 배포 | `aws_cloudfront_distribution` | 기본 도메인, `default_root_object` 없음 |
| S3 OAC | `aws_cloudfront_origin_access_control` | 서명 always, sigv4 |
| URI 재작성 함수 | `aws_cloudfront_function` (`cloudfront-js-2.0`) | 4.4 |
| 응답 헤더(CSP 등) | `aws_cloudfront_response_headers_policy` | `/v/*`에 연결, 4.3 |
| VPC origin | `aws_cloudfront_vpc_origin` | 내부 ALB 연결(provider 5.82 이상) |
| 캐시·오리진 요청 정책 | `data "aws_cloudfront_cache_policy"`, `data "aws_cloudfront_origin_request_policy"` | Managed 정책 참조 |
| 사이트 버킷 | `aws_s3_bucket` + public access block + 버킷 정책(OAC) + versioning | `s3:GetObject`, `s3:ListBucket`(없는 경로를 404로) |
| 설정 버킷 | `aws_s3_bucket` + versioning | `config/<variant>/buttons.yaml` |
| 데이터 버킷 | `aws_s3_bucket` + versioning + SSE-S3 + public access block | 스냅샷·대용량 원문 |
| S3 수명 주기 | `aws_s3_bucket_lifecycle_configuration` | 사이트 버킷 이전 버전 7일, 데이터 버킷 이전 버전 30일 후 삭제(현재 버전은 삭제하지 않음) |
| DynamoDB | `aws_dynamodb_table` | `cowrite-sandbox`, PAY_PER_REQUEST, `PK`/`SK`, `point_in_time_recovery { enabled = true }`, `ttl { attribute_name = "expires_at", enabled = true }`(요청 한도 카운터용) |
| VPC | `aws_vpc`, 서브넷(퍼블릭 2, 프라이빗 2), `aws_internet_gateway`, 라우트 | NAT 없음. VPC origin은 IGW가 있는 VPC를 요구 |
| ALB | `aws_lb`(`internal = true`, 프라이빗 서브넷), `aws_lb_listener`(HTTP 80), `aws_lb_listener_rule`, `aws_lb_target_group`(target_type `ip`) | 4.5 |
| 보안 그룹 | `aws_security_group` ×2 + `aws_vpc_security_group_ingress_rule` | 4.5 |
| ECS | `aws_ecs_cluster`, `aws_ecs_service`, 부트스트랩 `aws_ecs_task_definition` | 태스크는 퍼블릭 서브넷 + public IP(아웃바운드용), 인바운드는 ALB SG만. `deployment_circuit_breaker { enable = true, rollback = true }` |
| ECR | `aws_ecr_repository` + `aws_ecr_lifecycle_policy` | immutable tags, 최근 30개 유지 |
| SSM 토큰 | `aws_ssm_parameter` (SecureString) | `lifecycle { ignore_changes = [value] }`, 값은 팀장이 입력 |
| 비밀 헤더 | `aws_secretsmanager_secret` + `aws_secretsmanager_secret_version` + `random_password` | CloudFront origin custom header와 ALB 규칙에 같은 값 |
| GitHub OIDC | `aws_iam_openid_connect_provider`, `aws_iam_role`, `aws_iam_role_policy` | 4.6 |
| 로그 | `aws_cloudwatch_log_group` | 보존 30일 |
| 비용 알림 | `aws_budgets_budget` | 월 예산, 50%·80%·100% 이메일 알림(4.10) |

`random_password`는 `hashicorp/random` provider입니다. 비밀 값은 state에 남으므로 state 버킷은 암호화·접근 제한합니다.

### 4.3 CloudFront 동작

| 경로 | 오리진 | 캐시 정책 | 오리진 요청 정책 | 응답 헤더 정책 | 메서드 | 함수 |
|---|---|---|---|---|---|---|
| `/api/*` | VPC origin(ALB) | Managed-CachingDisabled | Managed-AllViewerExceptHostHeader | 없음 | GET, HEAD, OPTIONS, PUT, POST, PATCH, DELETE | 없음 |
| `/v/*` | S3(OAC) | Managed-CachingOptimized | 없음 | `cowrite-variant-headers` | GET, HEAD | `rewrite-index` |
| 기본(`*`) | S3(OAC) | Managed-CachingOptimized | 없음 | `cowrite-variant-headers` | GET, HEAD | 없음 (루트는 쓰지 않음) |

- `/api/*`에서 `Authorization`이 전달되는 근거: 캐싱을 끈 경우 AllViewer·AllViewerExceptHostHeader 오리진 요청 정책으로 Authorization 헤더를 전달할 수 있습니다(AWS re:Post 지식 센터).
- `/api/*` 오리진에 custom header `X-Origin-Verify: <secret>`.
- viewer protocol: `redirect-to-https`.
- **배포 전역 custom error response는 쓰지 않습니다.** 배포 전체에 적용되어 `/api` 오류 응답까지 바뀔 수 있기 때문입니다. 없는 정적 경로는 S3의 404 응답을 그대로 돌려줍니다.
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
- 함수 코드는 `infra/`에 두고, 같은 로직의 단위 테스트를 `infra/tests/rewrite-index.test.mjs`(Node 내장 test runner)로 둡니다. 배포 후 `aws cloudfront test-function`으로 한 번 더 확인합니다.

**캐시 무효화를 쓰지 않는 이유:** HTML은 `no-cache`라 CloudFront가 길게 캐시하지 않고(Managed-CachingOptimized의 최소 TTL만큼만), `_next/static/*` 파일은 이름에 내용 해시가 들어가 새 배포가 기존 파일을 덮어쓰지 않습니다. 따라서 변형 배포에 무효화가 필요 없고, 팀원 배포 역할에서 `cloudfront:CreateInvalidation` 권한을 뺍니다(4.6). 긴급할 때는 팀장 역할로만 무효화합니다. **[V3에서 배포 직후 새 HTML이 보이는 데 걸리는 시간 확인]**

### 4.5 ALB와 우회 차단 (다층 방어)

1. **내부 ALB + VPC origin:** ALB는 `internal = true`로 프라이빗 서브넷에 두며 공인 IP가 없습니다. CloudFront는 VPC origin이 만드는 서비스 관리 ENI로 프라이빗 연결을 합니다. 커스텀 도메인이 없어 ALB용 인증서를 만들 수 없으므로 CloudFront→ALB는 HTTP(80)이며, 이 구간은 AWS 네트워크 안을 지납니다.
2. **ALB 보안 그룹(확정):** 인바운드 TCP 80, 소스는 **CloudFront 관리형 prefix list `com.amazonaws.global.cloudfront.origin-facing`**. AWS 문서의 Option 1이며 VPC origin을 만들기 전에도 설정할 수 있어 Terraform 생성 순서 문제가 없습니다.
   - Terraform: `data "aws_ec2_managed_prefix_list" "cloudfront" { name = "com.amazonaws.global.cloudfront.origin-facing" }` → `aws_vpc_security_group_ingress_rule { prefix_list_id = data.aws_ec2_managed_prefix_list.cloudfront.id, from_port = 80, to_port = 80, ip_protocol = "tcp" }`.
   - Option 2(CloudFront가 만드는 `CloudFront-VPCOrigins-Service-SG`만 허용)는 더 좁지만, 이 보안 그룹은 VPC origin 생성 후에야 생기고 AWS가 관리하므로 Terraform에서 생성 순서에 의존하게 됩니다. 1단계는 Option 1을 쓰고 2단계에서 전환을 검토합니다. 이 이름으로 시작하는 보안 그룹을 직접 만들지 않습니다.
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

**확인된 사실**

- AWS IAM 신뢰 정책에서 GitHub OIDC 토큰에 대해 조건으로 쓰는 키는 `token.actions.githubusercontent.com:aud`와 `token.actions.githubusercontent.com:sub`입니다. GitHub 문서는 AWS에서 OIDC 사용자 정의 클레임을 조건으로 쓸 수 없다고 밝힙니다. 따라서 `actor`·`event_name` 같은 값은 **`sub` 문자열 안에 넣어야만** AWS에서 강제할 수 있습니다.
- GitHub는 저장소 단위로 `sub`에 들어갈 클레임을 바꿀 수 있습니다(REST API `PUT /repos/{owner}/{repo}/actions/oidc/customization/sub`, `include_claim_keys`). 토큰에는 `actor`(워크플로 실행을 시작한 계정), `event_name`(실행을 일으킨 이벤트) 클레임이 있습니다.
- 2026-07-15 이후 만든 저장소는 기본 `sub`에 소유자·저장소의 불변 ID가 들어갑니다(예: `repo:octo-org@123456/octo-repo@456789:...`). 이 프로젝트의 저장소는 새로 만들므로 이 형식을 따릅니다.

**OIDC sub 설정 (모노레포 `whomadethis` 하나에 적용)**

- `include_claim_keys = ["repo", "context", "event_name", "actor"]` (`context`는 `ref:refs/heads/<브랜치>` 또는 `pull_request` 부분). 저장소 단위 설정이므로 백엔드·프론트 워크플로 모두 이 형식을 씁니다.
- 예상 형식: `repo:<owner>@<id>/whomadethis@<id>:ref:refs/heads/variant/member1-outline:event_name:push:actor:<github-user>`
- `event_name`을 넣는 이유: `workflow_run`·`schedule` 같은 다른 이벤트로 다른 사람의 `actor`가 담긴 토큰을 얻는 경로를 막기 위해서입니다.
- **모노레포라 팀원도 `main`에 push할 수 있으므로**(GitHub Free 비공개 저장소는 브랜치 보호 불가), 백엔드·인프라 역할도 반드시 `actor = 팀장`을 요구합니다.
- **I0 선행 조건:** 저장소를 만들고 sub 커스터마이징을 적용한 뒤, 임시 워크플로에서 OIDC 토큰의 `sub`를 출력해(토큰 자체는 출력하지 않고 디코딩한 `sub`만) 실제 형식을 확인합니다. 이 형식으로 아래 신뢰 조건을 확정한 다음 I0에서 IAM 역할을 만듭니다.

| 역할 | 신뢰 조건(`sub`, StringLike) | 권한 |
|---|---|---|
| ECS 태스크 역할 | ecs-tasks | `bedrock:InvokeModel`(선택한 모델·추론 프로필 ARN만), DynamoDB(테이블 ARN만: Get/BatchGet/Put/Update/Delete/Query/TransactWrite/ConditionCheck), 데이터 버킷 Get/Put(`snapshots/*`, `blobs/*`, `verification/*`), 설정 버킷 Get(`config/*`), `ssm:GetParameter`(토큰 파라미터만) |
| ECS 실행 역할 | ecs-tasks | ECR pull, 로그 쓰기, 비밀 헤더 secret 읽기 |
| `deploy-backend` | `repo:<owner>@*/whomadethis@*:ref:refs/heads/main:event_name:push:actor:<팀장>` 또는 `...:ref:refs/heads/main:event_name:workflow_dispatch:actor:<팀장>`(롤백) | ECR push(저장소 하나), `ecs:RegisterTaskDefinition`, `ecs:UpdateService`/`DescribeServices`(서비스 하나), `ecs:DescribeTaskDefinition`, `iam:PassRole`(위 두 역할만) |
| `infra-plan` | `repo:<owner>@*/whomadethis@*:pull_request:event_name:pull_request:actor:<팀장>` | ReadOnly + state 버킷 읽기. 단 **데이터 버킷 객체 읽기와 DynamoDB 항목 읽기(`GetItem`·`Query`·`Scan`·`BatchGetItem`)는 명시적 Deny**(관리형 ReadOnly 정책은 연구 데이터도 읽을 수 있으므로) |
| `deploy-variant-<member_id>` | `repo:<owner>@*/whomadethis@*:ref:refs/heads/variant/<member_id>-*:event_name:push:actor:<그 팀원 GitHub 사용자명>` | 사이트 버킷 `v/<member_id>-*`, 설정 버킷 `config/<member_id>-*`에 Put/Delete, 같은 prefix에 대한 ListBucket(`s3:prefix` 조건). **CloudFront 권한 없음**. **[재설계 필요]** 변형 이름이 `<만든 사람>-<아이디어>`로 바뀌어(7.1) 이름 앞부분이 더 이상 `member_id`가 아님. 팀원별 prefix(만든 사람 이름 ↔ GitHub 사용자 대응)는 배포 단계에서 다시 정함 |
| `deploy-variant-lead` | `repo:<owner>@*/whomadethis@*:ref:refs/heads/*:event_name:push:actor:<팀장 GitHub 사용자명>` | 모든 변형 prefix + `v/_template/*`, `config/_template/*`, `config/_sdk/*` + `cloudfront:CreateInvalidation`(배포 하나) |

- 모든 역할은 `aud = sts.amazonaws.com`을 StringEquals로 함께 요구합니다.
- 위 패턴의 `@*`는 불변 ID 자리입니다. V3에서 실제 ID를 확인하면 와일드카드를 실제 값으로 바꿉니다.
- `cloudfront:CreateInvalidation`은 배포(distribution) 단위까지만 리소스를 지정할 수 있고 경로로 제한할 수 없습니다. 그래서 팀원 역할에는 주지 않습니다(4.4).
- 팀원 역할에는 백엔드·DynamoDB·데이터 버킷 권한이 전혀 없습니다. 워크플로를 고쳐도 연구 데이터 저장소에는 접근할 수 없습니다.

### 4.7 백엔드 환경 변수

"코드" 열: ✅ 지금 `config.py`가 읽음, — 아직 없음(배포 단계).

| 변수 | 예시 | 코드 | 설명 |
|---|---|---|---|
| `APP_ENV` | `local` / `sandbox` | ✅ | 기본 `local`. `local`이면 비밀 헤더 검사 생략, `TOKENS_LOCAL_JSON`이 없으면 로컬 개발 토큰 사용(5.1) |
| `AWS_REGION` | `ap-northeast-2` | ✅ | |
| `DDB_TABLE` | `cowrite-sandbox` | ✅ | 로컬 기본 `cowrite-local` |
| `DDB_ENDPOINT_URL` | `http://localhost:8001` | ✅ | 로컬만(기본값이 이 값) |
| `DATA_LOCAL_DIR` | `server/.local-blobs` | ✅ | 로컬에서 데이터 버킷 대신 쓰는 폴더(기본값, git 제외) |
| `DATA_BUCKET` | `cowrite-data-xxxx` | — | 스냅샷·대용량 원문 |
| `CONFIG_BUCKET` | `cowrite-config-xxxx` | — | |
| `BUTTONS_LOCAL_DIR` | `editor/variants` | ✅ | 로컬에서 S3 대신. 기본은 저장소의 `editor/variants`(테스트는 `tests/fixtures`의 파일을 씀) |
| `TOKENS_PARAM_NAME` | `/cowrite/sandbox/member-tokens` | — | |
| `TOKENS_LOCAL_JSON` | `{"<sha256>":"member1"}` | ✅ | 로컬에서 SSM 대신 |
| `ORIGIN_VERIFY_HEADER` | (Secrets Manager → 태스크 정의 `secrets`) | — | |
| `CORS_ALLOW_ORIGINS` | `["http://localhost:3000"]` | ✅ | JSON 목록. 기본 `http://localhost:3000`만. local·sandbox 모두 적용 |
| `BEDROCK_MODEL_ID` | (비어 있음) | ✅ | 비어 있으면 mock. 로컬에서 값이 있으면 `502 llm_error`(Bedrock 경로가 아직 없음) |
| `LLM_TIMEOUT_SEC` | `25` | ✅ | CloudFront 오리진 응답 제한(기본 30초)보다 짧게. 지금은 `processing_until` 계산에만 씀 |
| `AI_RATE_PER_MIN` / `AI_RATE_PER_DAY` | `10` / `200` | ✅ | 팀원당 AI 요청 한도(4.10) |
| `BEDROCK_MAX_CONCURRENCY` | `4` | — | 태스크당 동시 Bedrock 호출 |
| `SDK_ALLOWLIST_KEY` | `config/_sdk/allowlist.json` | — | 설정 버킷 안 경로(6.1) |
| `GIT_SHA` | 배포 시 주입 | ✅ | 기본 `local`. `/health`에 나옴. META·AI 기록의 `backend_version`은 지금 코드 상수 `BACKEND_VERSION`(0.2.0) |

GitHub Actions 변수: `AWS_DEPLOY_ROLE_ARN`, `ECR_REPOSITORY`, `ECS_CLUSTER`, `ECS_SERVICE`, `TASK_EXEC_ROLE_ARN`, `TASK_ROLE_ARN`. 저장소 간 PR이 없으므로 PAT 시크릿은 쓰지 않습니다.

### 4.8 Bedrock

- 서울 리전에서 Claude 모델을 리전 내 추론(in-region inference)으로 Converse API로 호출할 수 있습니다(2026-09 AWS 발표). 모델 ID는 팀장이 콘솔에서 확인해 `BEDROCK_MODEL_ID`에 넣습니다.
- 모델 ID가 바뀌면 이후 세션부터 적용되며, 모든 AI 기록에 `model_id`가 남습니다.

### 4.9 Terraform 버전 고정

- `required_version`: 최소 1.10(S3 backend의 `use_lockfile` 도입 버전) 이상. 정확한 버전은 I0 시점의 최신 1.x 패치로 정하고 `infra/.terraform-version`에 적습니다. `use_lockfile`은 1.10에서 실험 기능으로 도입됐으므로, 고정한 버전에서의 상태를 I0에서 확인합니다.
- `required_providers`: `hashicorp/aws`는 `aws_cloudfront_vpc_origin`을 지원하는 5.82 이상이 필요하며, I0 시점 최신 메이저의 마이너로 고정합니다(예: `~> 6.71`). `hashicorp/random`도 마이너로 고정합니다.
- `infra/.terraform.lock.hcl`을 Git에 커밋합니다. 생성: `terraform providers lock -platform=linux_amd64 -platform=darwin_arm64`.
- backend:

```hcl
terraform {
  backend "s3" {
    bucket       = "<state 버킷>"
    key          = "cowrite/sandbox.tfstate"
    region       = "ap-northeast-2"
    encrypt      = true
    use_lockfile = true
  }
}
```

- 이 SPEC 작성 시점에는 Terraform 코드가 없으며, `validate`·`plan` 성공을 주장하지 않습니다. 성공 여부는 I0에서 확인합니다.

### 4.10 운영·비용 보호

| 항목 | 설정 |
|---|---|
| ECS 배포 실패 | `deployment_circuit_breaker { enable = true, rollback = true }` + Actions `wait-for-service-stability` |
| 헬스체크 | 대상 그룹 `/api/v1/health`, 간격 15초, healthy 2회, unhealthy 3회. 서비스 `health_check_grace_period_seconds = 30` |
| 로그 | CloudWatch Logs 30일 보존. 요청 본문·토큰·글 내용은 로그에 남기지 않음(메타데이터만) |
| Bedrock 타임아웃 | `LLM_TIMEOUT_SEC = 25` |
| Bedrock 호출량 | 팀원당 분당 10회, 하루 200회(`AI_RATE_PER_MIN`, `AI_RATE_PER_DAY`). 초과 시 `429 rate_limited` |
| Bedrock 동시 실행 | 세션당 활성 제안 1개(5.7). 태스크당 동시 Bedrock 호출 4개(앱 내 세마포어). 태스크 1개 고정 |
| 출력 길이 | `max_tokens` 최대 2000(7.3) |
| 컴퓨팅 상한 | ECS desired count 1, 오토스케일링 없음 |
| 중복 배포 | 워크플로마다 `concurrency` 그룹(백엔드: `backend-deploy`, 변형: `deploy-<variant>`) |
| 비용 알림 | `aws_budgets_budget` 월 예산(금액은 팀장이 결정), 실제 비용 50·80·100% 알림 |
| 데이터 보호 | DynamoDB PITR, S3 versioning + 수명 주기(4.2) |

요청 한도 카운터: `PK = RATE#<member_id>`, `SK = MIN#<yyyyMMddHHmm>` 또는 `DAY#<yyyyMMdd>`, `UpdateItem`의 `ADD count :1`로 올리되 조건은 `attribute_not_exists(count) OR count < :limit`(첫 요청에는 항목이 없으므로 `count < :limit`만 쓰면 항상 실패함)로 하고 `expires_at`(TTL)을 2일 뒤로 둡니다. **이 카운터는 로컬에서도 구현되어 있습니다**(`routes/ai.py`). 단, 로컬 `create_table`은 TTL을 켜지 않으므로 로컬 카운터 항목은 지워지지 않습니다. 429의 `details.retry_after_sec`는 다음 분(또는 다음 날 UTC 0시)까지 남은 초입니다.

## 5. 백엔드 기능 상세

### 5.0 API 목록 (v1)

모든 요청·응답은 JSON, 필드는 `snake_case`, 에러는 7.4 형식. 모든 경로의 접두사는 `/api/v1`.

| 메서드 | 경로 | 요청 | 성공 응답 | 허용 상태 |
|---|---|---|---|---|
| GET | `/health` | - | `{"status":"ok","git_sha","contract_version"}` | 인증·비밀 헤더 없음 |
| GET | `/me` | - | `{"member_id"}` | |
| POST | `/sessions` | `{"variant"(7.1),"topic"(앞뒤 공백 제거 후 1~100자),"sdk_version","sdk_tree_sha256","schema_version"}` | `{"session_id","status":"writing","last_seq":0,"buttons_sha256"}` | |
| GET | `/sessions/{sid}` | - | `{"session_id","variant","topic","status","last_seq","lease_client","lease_until","buttons_sha256","active_suggestion":{"suggestion_id","status","button_id","base_seq","proposed_sha256"}\|null,"replay_status","integrity_flags","pre_submitted_at","metrics_first_served_at","post_submitted_at"}` | 모든 상태 (새로고침 복구용) |
| GET | `/sessions/{sid}/doc` | 쿼리 `from_start`(선택, 기본 false) | `{"snapshot_seq","doc","doc_sha256","events":[커밋된 Event, seq > snapshot_seq]}`. 기본은 가장 최근 스냅샷부터, `?from_start=true`면 초기 문서(seq 0)와 모든 이벤트 | 모든 상태 (새로고침 복구용, `from_start`는 제출 후 변형 자체 지표 계산용) |
| GET | `/sessions/{sid}/buttons` | - | `{"buttons":[{"id","label","stage","input","output","candidates"(continue만)}]}` | 모든 상태 (프롬프트 본문 제외) |
| GET | `/sessions/{sid}/ai` | - | 5.7.2 (`{"requests":[...]}`) | 모든 상태 (세션 주인만, 프롬프트 원문 제외) |
| POST | `/sessions/{sid}/lease` | `{"client_id"}` | `{"lease_until"}` | writing |
| POST | `/sessions/{sid}/events` | 5.5 | `{"last_seq"}` | writing |
| POST | `/sessions/{sid}/snapshots` | 5.6 | `{"ok":true}` | writing |
| POST | `/sessions/{sid}/ai` | 5.7 | 5.7 | writing (같은 `request_id` 재요청은 상태와 무관하게 저장된 결과) |
| POST | `/sessions/{sid}/submit` | 5.10 | `{"status":"submitted"}` | writing |
| POST | `/sessions/{sid}/survey/pre` | 5.13 | `{"status":"pre_done"}` | submitted |
| GET | `/sessions/{sid}/metrics` | - | 7.6 (`verification` 포함) | pre_done, revealed, post_done |
| POST | `/sessions/{sid}/survey/post` | 5.13 | `{"status":"post_done"}` | revealed |

- 요청 본문 모델은 모르는 필드를 받지 않습니다(`extra = forbid`). 형식 오류(pydantic 검증 실패)는 모두 `400 invalid_request` + `details.errors[{loc, msg}]`.

### 5.1 인증과 권한

- `/api/v1/health` 외 모든 요청은 `Authorization: Bearer <token>`.
- 토큰 SHA-256 해시로 토큰 맵 `{"<sha256 hex>": "<member_id>"}`을 조회합니다. 맵은 SSM(SecureString, JSON)에서 읽고 5분 캐시. **지금 구현(로컬):** SSM은 아직 없음. `TOKENS_LOCAL_JSON`이 있으면 그 맵, 없고 `APP_ENV=local`이면 로컬 개발 토큰 `dev-member1`~`dev-member4`, `dev-lead` → `member1`~`member4`, `lead`. 맵은 프로세스가 살아 있는 동안 캐시(5분 만료 없음).
- 세션 데이터는 PK가 `M#<member_id>`이므로, 다른 팀원의 세션은 조회 자체가 안 되어 `404 not_found`.
- 실패: `401 unauthorized`.

### 5.2 미들웨어

- **비밀 헤더:** `APP_ENV=sandbox`에서 `X-Origin-Verify`가 다르면 `403 forbidden`(health 제외). 팀원 로컬 프론트도 CloudFront 주소를 호출하므로 정상 요청에는 항상 헤더가 붙습니다. **아직 없음(배포 단계).**
- **CORS:** `APP_ENV`와 무관하게 `CORS_ALLOW_ORIGINS`만 허용, 허용 메서드 `GET`, `POST`, `OPTIONS`, 허용 헤더 `Authorization`, `Content-Type`, `X-Contract-Version`, 노출 헤더 `X-Contract-Version`. preflight(`OPTIONS`)도 CloudFront를 거쳐 옵니다.
- **계약 버전:** 요청 헤더 `X-Contract-Version`의 major가 서버 `CONTRACT_VERSION`의 major와 다르면 `400 contract_mismatch`(`details.server`, `details.client`). 헤더가 없으면 허용합니다. 모든 응답(오류 포함)에 `X-Contract-Version` 헤더로 서버 버전을 넣습니다.
- **요청 크기:** 본문 1 MB 초과 시 `413 payload_too_large`.

### 5.3 세션 상태와 전이

```text
writing ──submit──> submitted ──PRE──> pre_done ──GET metrics──> revealed ──POST──> post_done
```

- 상태를 어기는 요청은 `409 conflict`(code는 7.4).
- `writing`이 아닌 세션에는 이벤트·lease·AI·스냅샷 요청을 받지 않습니다(`409 session_closed`). 늦게 도착한 이벤트도 거절되며, SDK는 제출 전에 큐를 모두 비웁니다(editor SPEC 5.7).
- `writing` 상태로 24시간이 지난 세션은 `reconcile.py`가 `incomplete`로 표시합니다(상태는 그대로, `integrity_flags`에 추가). **지금 구현:** 보고만 하고 `incomplete` 플래그는 아직 붙이지 않습니다(6.3).

### 5.4 Lease (단일 작성자)

여러 탭이 같은 세션을 동시에 편집하면 순서가 섞이므로, 세션당 작성자(탭)를 하나로 제한합니다.

- `POST /sessions/{sid}/lease {"client_id"}`: lease가 없거나, 만료됐거나, 같은 `client_id`면 획득(만료 60초). 아니면 `409 lease_held` + `details.lease_until`. `writing`이 아니면 `409 session_closed`.
- lease가 필요한 요청: 이벤트, 스냅샷, 새 AI 요청, 제출. lease가 다르거나 만료됐으면 `409 lease_held`.
- 이벤트 배치 저장이 성공할 때마다 lease를 연장합니다.
- lease를 다른 탭이 가져간 뒤 옛 탭이 보낸 배치는 `409 lease_held`로 거절됩니다. SDK는 편집을 막고 "다른 탭에서 편집 중"을 표시합니다.
- `client_id`는 탭마다 새로 만드는 UUID입니다(`sessionStorage`).

### 5.5 이벤트 저장 (순서·무결성)

**권위 있는 데이터:** 서버가 커밋한 이벤트 열(`seq` 1..`last_seq`)과 S3 스냅샷이 원본입니다. 클라이언트 상태는 서버가 확인(ack)하기 전까지 임시입니다.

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
| 항목 하나 400 KB | 정규화 JSON 64 KB 초과 이벤트는 payload를 S3로 보내고 항목에는 참조만 둠. META의 `buttons_yaml` ≤ 32 KB, `final_text` ≤ 8 KB |
| 한 트랜잭션에서 같은 항목에 작업 1개 | META는 갱신 1회(플래그 추가도 같은 UpdateExpression 안에서). 같은 `suggestion_id`를 해소하는 이벤트가 한 배치에 두 개면 첫 번째만 상태 갱신, 두 번째는 상태 갱신 없이 저장 + `ai_conflict` 플래그. **예외 `output: continue`:** 한 배치 안에서 닫기 → 다시 열기 → 수락처럼 여러 번 바뀔 수 있으므로, REQ Update를 하나만 두고 그 목표 상태(`:new`)와 `resolved_seq`만 마지막 것으로 옮깁니다(조건은 저장된 상태). 분할 시 이벤트 하나와 그 이벤트가 만든 작업은 같은 트랜잭션에 둡니다 |

**처리 순서**

1. **이미 저장됐는지 먼저 판단:** META를 읽어 `last_seq`와 비교합니다(아래 표의 1·2행). 이미 저장된 부분은 해시만 비교하고 다시 쓰지 않습니다.
2. **큰 payload를 S3에 먼저 저장:** 64 KB 초과 이벤트의 payload를 `blobs/events/<member>/<sid>/<seq>-<sha12>.json`에 PUT합니다. 키가 seq와 내용 해시로 정해지므로 재시도해도 같은 키·같은 내용입니다. **지금 구현(로컬):** `DATA_LOCAL_DIR/events/<member>/<sid>/<seq>-<sha12>.json`(앞에 `blobs/`가 없음, 6.2). 이벤트 항목에는 payload를 뺀 이벤트 JSON + `payload_s3_key`·`payload_sha256`.
3. **제안 해소 이벤트 사전 검증:** 배치 안에 `ai_accept`·`ai_reject`·`ai_stale`·`ai_error`·`ai_reopen`·`label_mark`가 있으면 해당 `AI#<id>#REQ`들과 `S#<sid>#AIACTIVE`를 `BatchGetItem`으로 읽습니다(지금 구현은 항목마다 `GetItem`). "`base_seq`와 해소 이벤트 사이에 문서 변경 이벤트가 없음" 판정을 위해, 이미 커밋된 구간(`base_seq+1`~`last_seq`)은 `Query SK BETWEEN EV#<base_seq+1> AND EV#<last_seq>`로 읽고 배치 안의 앞선 이벤트와 합쳐 봅니다. 그 뒤 5.7의 해소 규칙으로 판정합니다.
4. **트랜잭션 (`TransactWriteItems`):**
   - META `Update`: 조건 `status = writing` AND `last_seq = :base_seq` AND `lease_client = :client_id` AND `lease_until > :now`. 설정 `last_seq = :new_last`, lease 연장, 3에서 위반이 있으면 `ADD integrity_flags :flags`.
   - 이벤트 `Put` ×n: 조건 `attribute_not_exists(SK)`.
   - 3에서 정상으로 판정된 해소마다 REQ `Update` ×r: 조건 `status = pending`, 설정 새 상태·`resolved_seq`.
   - 해소된 제안이 3단계에서 읽은 활성 제안과 같으면 `AIACTIVE` `Delete` ×a: 조건 `suggestion_id = :id`.
   - `ai_error`로 `processing` 제안에 표시만 하는 경우: REQ Update(조건 `status = processing`, 설정 `client_gave_up = true`).
5. 성공 → `200 {"last_seq": new_last}`.
6. 실패(`TransactionCanceledException`) → `CancellationReasons`로 원인을 구분합니다.

- **lease를 먼저 확인합니다**(구현 2026-11-09). lease가 없는 탭의 배치는 겹치는 seq를 비교하기 전에 `409 lease_held`(플래그 없음)로 거절합니다. 오래 오프라인이었다가 돌아온 탭이, 그사이 다른 탭이 쓴 seq와 겹치는 이벤트를 보내도 세션에 `seq_conflict`가 남지 않고, 그 탭은 읽기 전용 → lease를 다시 얻으면 새로고침해 서버 문서로 시작합니다(editor SPEC 5.5). 아래 표의 해시 비교는 lease를 가진 탭에만 적용됩니다. 이미 저장된 배치의 재전송(200)도 쓰기와 똑같이 lease를 60초 연장합니다. SDK는 저장 성공 응답을 lease 연장으로 세므로(editor SPEC 5.5) 두 경우가 같아야 합니다.

| 상황 | 판단 근거 | 응답 |
|---|---|---|
| `last_seq ≥` 배치의 마지막 seq | 1단계에서 판단. 응답 유실 후 재전송 | 저장된 각 이벤트의 `content_sha256`이 모두 같으면 `200 {"last_seq"}`. 하나라도 다르면 `409 seq_conflict` + `seq_conflict` 플래그 |
| `base_seq < last_seq <` 배치의 마지막 seq | 1단계에서 판단. 앞부분만 이미 저장됨 | 겹친 부분 해시 비교 → 같으면 남은 부분만 2~4단계 실행, 다르면 `409 seq_conflict` + 플래그 |
| `last_seq < base_seq` | 1단계에서 판단. 중간 누락 | `409 seq_gap` + `details.expected_base_seq` |
| META 조건 실패이고 lease 불일치·만료 | 재조회한 META | `409 lease_held` + `details.lease_until` |
| META 조건 실패이고 `status ≠ writing` | 재조회한 META | `409 session_closed` |
| META 조건 실패이고 `last_seq`가 그사이 바뀜 | 재조회한 META | 1단계부터 다시 판단(최대 1회) |
| 이벤트 Put 조건 실패 | 같은 seq 항목이 이미 있음 | 1단계부터 다시 판단(위 1·2행으로 귀결) |
| REQ 조건 실패 | 그사이 다른 요청이 해소하거나 상태가 바뀜 | 3단계부터 다시(해당 해소는 위반으로 처리, 최대 1회) |
| AIACTIVE 조건 실패 | 그사이 활성 제안이 바뀜(만료 정리 등) | 3단계부터 다시(최대 1회). 해소 자체는 유효하면 그대로 반영 |
| `TransactionConflict`·스로틀 | 동시 쓰기·일시 장애 | `503 retry_later`. 데이터 무결성 오류가 아님 |

- 지금 구현은 META를 다시 읽고 1단계부터 판단하는 것을 최대 3회 반복하고, 그래도 안 되면 `503 retry_later`입니다(트랜잭션 취소 원인을 행마다 따로 나누지 않음). 나눠 커밋하다 뒤쪽 트랜잭션이 실패하면 앞쪽은 커밋된 채로 남고, 다시 판단할 때 1·2행으로 처리됩니다.
- 무결성 오류(`seq_conflict`, `ai_conflict`, `label_conflict`)와 일시 오류(`retry_later`)는 응답 코드와 플래그로 구분합니다. 일시 오류는 플래그를 남기지 않습니다. `ai_conflict`·`label_conflict`·`client_recovery`는 이벤트를 저장하면서(200) 플래그만 남깁니다.
- 2단계에서 S3에 저장했는데 4단계가 최종 실패하면 S3 객체만 남습니다. 재시도가 성공하면 같은 키를 다시 쓰므로 문제없고, 끝내 실패하면 `reconcile.py`가 "참조 없는 이벤트 blob"으로 보고합니다.
- 이벤트 SK는 `S#<sid>#EV#<seq 8자리>`입니다. 같은 `seq` 자리에 다른 이벤트가 들어올 수 없습니다.

### 5.6 스냅샷

- `POST /sessions/{sid}/snapshots {"client_id", "seq", "doc", "doc_sha256"}`: 조건 `seq ≤ last_seq`(넘으면 `400 invalid_request`), `status = writing`, lease 일치. 같은 seq에 다른 내용의 스냅샷이 이미 있으면 `409 seq_conflict` + `seq_conflict` 플래그. 지금 구현(로컬)은 S3 대신 `DATA_LOCAL_DIR` 아래 같은 키에 씁니다. `doc`은 정확히 `seq`까지의 이벤트를 적용한 문서여야 합니다(SDK는 미확인 이벤트가 없을 때만 보냄). SDK는 커밋된 이벤트 50개마다 보냅니다. 최종 스냅샷은 제출(5.10)이 저장합니다.
- 저장 순서: ① S3 `snapshots/<member>/<sid>/<seq>-<sha256 앞 12자리>.json`(키가 내용에 따라 정해지므로 재시도해도 같은 키) → ② DynamoDB `S#<sid>#SNAP#<seq 8자리>` 항목(`s3_key`, `doc_sha256`, `size`, `sdk_version`), 조건 `attribute_not_exists(SK) OR doc_sha256 = :h`. 서버는 저장 전에 `doc_sha256`을 다시 계산해 확인합니다.
- ①은 성공하고 ②가 실패하면 S3 객체만 남습니다. 연구 데이터는 DynamoDB 참조를 기준으로 하므로 정합성은 깨지지 않으며, `reconcile.py`가 고아 객체를 보고합니다.
- 세션 생성 시 초기 문서(7.1)의 해시를 `seq = 0` 스냅샷으로 기록합니다.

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

- `selection`(`text` 1~2000자, `to > from`): `input: selection` 버튼에서 필수, 그 밖에는 무시. `selection_sha256`: 지금 구현은 **보냈을 때만** 검사합니다(아래 3단계).
- `document`(최대 8000자): `input: document` 버튼에서 필수. **`output: continue`에서는 커서 앞까지의 글**이며 빈 문자열도 됩니다(글 첫머리에서 Tab).

**보장 수준 (정확히 구분)**

| 항목 | 보장 |
|---|---|
| 요청 멱등성 | `request_id`가 같으면 같은 제안(`suggestion_id = request_id`)으로 취급. 결과가 저장된 뒤의 재요청은 **저장된 응답을 그대로** 돌려줌 |
| Bedrock 호출 횟수 | **정확히 한 번을 보장하지 않습니다.** DynamoDB 기록과 Bedrock 호출을 하나의 원자적 작업으로 묶을 수 없기 때문입니다. `request_id`당 최대 2회(첫 시도 + 만료 후 1회 재시도)로 제한합니다 |
| 중복 실행이 생기는 경우 | ① Bedrock 응답 후 저장 전에 태스크가 종료됨 ② 첫 시도가 `processing_until`을 넘겨 계속 실행되는 동안 재시도가 처리를 넘겨받음 |
| 중복 과금 | 위 두 경우 Bedrock 요금이 두 번 나갈 수 있습니다. `attempt`가 2인 기록으로 사후 확인할 수 있습니다 |
| 결과 일관성 | 결과는 한 번만 확정됩니다. 늦게 끝난 쪽은 `attempt` 조건 때문에 결과를 덮어쓰지 못합니다 |

**처리 순서**

1. **인증·세션 확인:** 토큰과 세션 소유자 확인(5.1).
2. **기존 요청 확인(맨 먼저):** `AI#<request_id>#REQ`를 읽습니다. 있으면 **입력 검증·요청 한도를 다시 하지 않습니다**(같은 요청의 재시도이므로). 이때 요청 본문에서 `request_id`·`client_id` 외 필드는 무시합니다.
   - `status`가 `pending`·`panel`·종료 상태면 저장된 응답(또는 저장된 오류)을 그대로 반환. Bedrock을 부르지 않습니다. 저장된 응답은 REQ의 `response`(9단계 응답 JSON)입니다. 응답이 없는 `abandoned`는 `409 session_closed`, `failed` 등은 `502 llm_error`.
   - `processing`이고 `processing_until > now`면 `409 ai_in_progress`(SDK는 3초 뒤 재시도).
   - `processing`이고 만료됐으며 세션이 `writing`이 아니면 `abandoned`로 확정(아래 8단계의 "제출된 세션" 경로)하고 저장된 상태 반환.
   - `processing`이고 만료됐으며 `attempt = 1`이고 세션이 `writing`이면 조건부 Update(`status = processing AND attempt = 1 AND processing_until = :seen_until AND processing_until ≤ :now`)로 `attempt = 2`, 새 `started_at`·`processing_until`을 잡고 6단계로(재시도 인계).
   - `processing`이고 만료됐으며 `attempt = 2`면 조건부 Update로 `status = failed`, `error_code = "abandoned_processing"`, AIACTIVE 삭제(한 트랜잭션) 후 `502 llm_error`.
3. **새 요청의 입력 검증(기록 전):** 세션 `status = writing`, lease(`client_id`) 일치, 세션 META에 고정된 `buttons.yaml`(5.8)에 `button_id`가 있음, `input: selection`이면 `selection`이 있고 `selection_sha256`이 `selection.text`의 문자열 해시와 같음(지금 구현은 `selection_sha256`을 보냈을 때만 비교), `input: document`이면 `document`가 비어 있지 않음(`output: continue`는 예외), `last_seq ≤ base_seq ≤ last_seq + 90`. 하나라도 실패하면 아무것도 기록하지 않고 `400 invalid_request`(또는 `409 session_closed`·`409 lease_held`). 로컬에서 `BEDROCK_MODEL_ID`가 설정돼 있으면 여기서 `502 llm_error`(Bedrock 경로가 아직 없음).
4. **요청 한도(새 요청만):** 4.10 카운터를 올립니다. 초과면 `429 rate_limited`(기록 없음).
5. **처리 표시 + 활성 제안 확보(한 트랜잭션):** `TransactWriteItems`로 ① `S#<sid>#AIACTIVE` Put(조건 `attribute_not_exists(SK)`, 값 `suggestion_id = request_id`) ② REQ Put(조건 `attribute_not_exists(SK)`; 필드 `status = processing`, `attempt = 1`, `started_at`, `processing_until = started_at + LLM_TIMEOUT_SEC + 10초`, `button_id`, `stage`, `output`, `base_seq`, `selection`(JSON 문자열, 없으면 `null`), `selection_sha256`(보냈을 때), `rendered_prompt`(64 KB 초과면 blob 참조 `rendered_prompt_s3_key`·`rendered_prompt_sha256`), `topic`, `model_id`(mock이면 `"mock"`), `backend_version`, `buttons_sha256`, `client_id`, continue면 `candidates`). 두 항목이 함께 생기거나 둘 다 생기지 않으므로 "REQ 없는 AIACTIVE"는 생기지 않습니다. 실패 시 `CancellationReasons`로 구분합니다.
   - REQ 조건 실패: 같은 `request_id`의 동시 요청 → 2단계로(최대 1회).
   - AIACTIVE 조건 실패: 다른 제안이 활성 → 그 REQ를 읽어 판단합니다.
     - 종료 상태면 AIACTIVE를 지우고(조건 `suggestion_id = :그 id`) 5단계 재시도.
     - `processing`이고 만료됐으면 `failed`(`abandoned_processing`)로 확정하고 AIACTIVE를 지운 뒤(한 트랜잭션) 5단계 재시도(클라이언트가 재시도를 포기한 경우의 복구).
     - 그 밖(`processing` 진행 중, `pending`)이면 `409 ai_busy` + `details.active_suggestion_id`. 한 세션에서 AI 제안은 한 번에 하나만 진행됩니다(같은 버튼을 두 번 눌러도 두 번째는 거절).
     - AIACTIVE가 가리키는 REQ가 없으면 종료 상태처럼 AIACTIVE를 지우고 재시도합니다. 5단계는 최대 3회 시도하고, 그래도 안 되면 `503 retry_later`.
6. **Bedrock 호출:** Converse(`temperature`, `max_tokens`는 버튼 설정, 기본 0.2 / 600, 타임아웃 `LLM_TIMEOUT_SEC`). `BEDROCK_MODEL_ID`가 비면 mock(5.9). 공통 시스템 프롬프트:
   - "한국어로 답합니다. 결과 텍스트만 출력하고 설명, 따옴표, 머리말을 붙이지 않습니다."
   - `output: replace`면 "선택된 부분을 대체할 텍스트만 출력합니다." 추가.
   - `output: continue`면 `candidates`(1~5)개의 답을 받아 5.7.1로 후보를 만듭니다.
   - **지금 구현:** mock만 있습니다. Bedrock 호출·시스템 프롬프트·`temperature`·`max_tokens` 적용은 아직 없음(배포 단계). `latency_ms`는 0으로 기록.
7. **결과 확정:** 64 KB 초과 원문은 S3 `blobs/ai/<member>/<sid>/<id>-res-<attempt>.json`에 먼저 저장합니다(로컬은 `DATA_LOCAL_DIR` 아래 같은 키). 그다음 `TransactWriteItems`:
   - META `ConditionCheck`: `status = writing`
   - REQ Update: 조건 `status = processing AND attempt = :my_attempt AND attribute_not_exists(client_gave_up)`, 설정 `status = pending`(replace, 후보가 1개 이상인 continue) 또는 `panel`(panel) 또는 `empty`(후보가 0개인 continue), `completed_at`, `proposed_sha256`, `response`(9단계 응답 JSON, 재요청 때 그대로 돌려줌)
   - RES Put: SK `AI#<id>#RES#<attempt>`, 필드 `raw`(모델 원문. continue는 원문 목록의 JSON. 64 KB 초과면 `raw_s3_key`·`raw_sha256`), `model_id`, `latency_ms`, `created_at`
   - `panel`·`empty`면 AIACTIVE Delete(조건 `suggestion_id = :id`). 해소할 것이 없으므로 바로 다음 요청을 받을 수 있습니다.
   - 성공하면 9단계 응답.
8. **확정 실패 처리:** `CancellationReasons`로 구분합니다.
   - META 조건 실패(세션이 이미 제출됨): 두 번째 트랜잭션으로 REQ `processing → abandoned`(조건 `attempt = :my_attempt`), RES Put, AIACTIVE Delete → `409 session_closed`.
   - REQ 조건 실패이고 `client_gave_up`이 있음: REQ `processing → client_error`, RES Put, AIACTIVE Delete → 응답은 저장된 상태 반환(SDK는 이미 포기함).
   - REQ 조건 실패이고 `attempt`가 다름: 다른 시도가 처리를 넘겨받았다는 뜻 → 이 결과의 RES만 `RES#<my_attempt>`로 남기고(분석용) 2단계로.
9. **응답:** `{"suggestion_id","button_id","stage","output","original","proposed","proposed_sha256","base_seq"}`.
   - `original`: 보낸 `selection.text`. `replace`에서는 바꿀 글, `panel`에서는 카드에 함께 보여 줄 맥락(선택한 글). `input`이 `topic`·`document`이면 빈 문자열.
   - `output: continue`면 `"candidates": [{"text","sha256"}, ...]`(0~`candidates`개)가 더 붙고, `original`은 `""`, `proposed`는 첫 후보(없으면 `""`), `proposed_sha256`은 **후보 묶음 전체의 해시**(후보 텍스트를 `\n`으로 이은 문자열의 해시)입니다. 수락 이벤트는 고른 후보를 `candidate_index`·`candidate_sha256`으로 밝힙니다(7.2).
10. **Bedrock 오류:** 타임아웃·일시 오류(스로틀·5xx)는 서버에서 재시도하지 않습니다. 조건부 Update(`attempt = :my_attempt`)로 `status = failed`, `error_code`(`timeout`·`throttled`·`model_error`), RES Put(`RES#<attempt>`, 오류 기록), AIACTIVE Delete를 한 트랜잭션으로 하고 `502 llm_error`. 사용자는 버튼을 다시 눌러 새 `request_id`로 요청합니다. **아직 없음(Bedrock 경로와 함께 배포 단계).**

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
| `ai_error`(클라이언트가 응답을 못 받음) | REQ가 `pending`이면 `client_error` + AIACTIVE Delete. `processing`이면 REQ에 `client_gave_up = true`만 표시(8단계에서 결과가 오면 `client_error`로 확정). `failed`·없음이면 상태 변경 없이 저장(정상) |
| 새로고침 후 남은 `pending` | SDK가 `ai_stale(reason: "resumed")`를 보내 정리(필요한 값은 `GET /sessions/{sid}`의 `active_suggestion`에 있음) |
| 해소 이벤트가 아직 전송 전인데 새 AI 요청 | SDK가 AI 요청 전에 큐를 비우므로 정상 흐름에서는 없음. 생기면 `ai_busy` → SDK가 큐를 비운 뒤 재시도 |
| `ai_reopen`이 continue가 아닌 제안을 가리킴 | 저장 + `ai_conflict` |
| `outline_copy`(패널 카드 → 본문) | 서버는 제안 상태를 바꾸지 않음(REQ는 `panel` 그대로). `suggestion_id`가 이 세션의 `panel` 상태 REQ가 아니면 `ai_conflict` 플래그. 넣은 글자는 `prov` mark로 남고 재현 검증이 확인 |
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

- 이 세션의 모든 REQ를 `started_at` 순서로. 세션 상태와 무관하게 조회할 수 있습니다.
- 세션 주인만 볼 수 있습니다(다른 팀원은 `404 not_found`, 5.1).
- 프롬프트 원문(`rendered_prompt`)과 RES 원문은 돌려주지 않습니다. 에디터는 프롬프트를 보지 않습니다.

### 5.8 `buttons.yaml` 로딩과 세션 고정

- 원본: `s3://$CONFIG_BUCKET/config/<variant>/buttons.yaml`(로컬은 `$BUTTONS_LOCAL_DIR/<variant>/buttons.yaml`, 기본 `editor/variants/<variant>/buttons.yaml`). 지금은 로컬 경로만 구현되어 있습니다.
- **세션 생성 시 파일 내용을 읽어 7.3 스키마로 검증하고, 원문(최대 32 KB)과 `buttons_sha256`(파일 바이트의 sha256)을 세션 META에 복사합니다.** 이후 그 세션의 AI 요청과 `GET /sessions/{sid}/buttons`는 META의 사본만 씁니다. 세션 도중 팀원이 설정을 바꿔도 진행 중인 세션의 프롬프트는 바뀌지 않으며, 별도 캐시를 두지 않습니다.
- 검증 실패, 또는 그 변형 폴더에 `buttons.yaml`이 없음: `422 invalid_buttons_config`(message에 이유). 변형 이름이 형식(7.1)에 맞아도 폴더가 없으면 세션을 만들 수 없습니다.
- `GET /sessions/{sid}/buttons`는 `id`, `label`, `stage`, `input`, `output`만(continue면 `candidates`도) 돌려주고 `prompt`·`temperature`·`max_tokens`는 돌려주지 않습니다.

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

**`output: continue`** (`mock_continuations`): 고정 문장 목록(8개)에서 `candidates`개의 답을 만들고, 답마다 두 문장을 넣습니다(서버의 "첫 문장만" 단계가 실제 모델과 같은 방식으로 동작하게). 시작 위치는 커서 앞 글 길이 % 8.

### 5.10 제출

요청: `POST /sessions/{sid}/submit {"client_id", "final_seq", "doc", "doc_sha256", "text"}`

1. 해시 재계산·확인(다르면 `400 invalid_request`), `text` UTF-8 8 KB 이하(넘으면 `400 invalid_request`), `doc`의 글자 수 120~200자(7.1, 밖이면 `400 invalid_request` + `details: {chars, min, max}`).
2. S3 최종 스냅샷 저장(5.6과 같은 키 규칙, 로컬은 `DATA_LOCAL_DIR`).
3. 활성 제안이 있으면 그 REQ를 읽습니다.
4. `TransactWriteItems`: META 갱신(조건 `status = writing` AND `last_seq = :final_seq` AND lease 일치; 설정 `status = submitted`, `final_seq`, `final_doc_s3_key`, `final_doc_sha256`, `final_text`, `submitted_at`, `replay_status = unverified`) + SNAP 항목 Put(조건 `attribute_not_exists(SK) OR doc_sha256 = :h` — 같은 seq에 주기 스냅샷이 이미 있어도 내용이 같으면 통과. 다르면 `409 seq_conflict` + 플래그) + (활성 제안이 `pending`이면) REQ `pending → abandoned`(조건 `status = pending`) + AIACTIVE Delete.
5. `last_seq ≠ final_seq`면 `409 unsynced_events` + `{"last_seq"}`. SDK는 남은 이벤트를 보내고 다시 제출합니다.
6. 이미 `submitted`(또는 그 뒤 상태)이고 `final_doc_sha256`이 같으면 `200`(재시도), 다르면 `409 conflict`. 트랜잭션이 META·제안 상태 변화로 실패하면 한 번 더 판단하고, 그래도 안 되면 `503 retry_later`.
7. 활성 제안이 `processing`인 상태로 제출되면, 그 요청이 나중에 끝날 때 5.7 7단계의 META `ConditionCheck`가 실패해 `abandoned`로 확정됩니다. 그 전에 태스크가 죽으면 `reconcile.py`의 만료 정리가 `abandoned`로 확정합니다.

### 5.11 재현 검증 (replay)과 검증 상태

**상태 구분**

| 대상 | 상태 | 의미 |
|---|---|---|
| 스냅샷 | 저장됨(별도 필드 없음) | 서버가 받은 `doc`의 해시를 다시 계산해 `doc_sha256`과 같을 때만 저장. **해시가 맞다는 것은 전송 중 손상이 없다는 뜻일 뿐, 이벤트로 재현된다는 뜻이 아닙니다** |
| 세션 | `replay_status = unverified` | 제출됨, 재현 검증 전(기본값) |
| 세션 | `replay_status = verified` | 초기 문서에서 이벤트를 재생한 결과가 모든 스냅샷·최종 문서 해시와 일치 |
| 세션 | `replay_status = failed` | 재생 실패 또는 해시 불일치. `integrity_flags`에 `replay_failed` 추가 |

- 팀장이 `uv run python -m scripts.export --out <폴더>`(`server/backend/`에서)로 내보냅니다. 형식: `<폴더>/<member_id>/<session_id>/` 아래 `meta.json`, `events.jsonl`(seq 순, 분리 저장한 payload를 풀어서), `snapshots/<seq>.json`, `ai.jsonl`(REQ·RES), `surveys.json`, `metrics.json`. 각 파일의 sha256을 `manifest.json`에 기록합니다. 테이블 전체를 scan합니다.
- ProseMirror step 재생은 같은 스키마를 가진 SDK에서만 정확하므로, 검증 도구는 `editor/`의 `pnpm verify-sessions`(Node)로 둡니다(그 SPEC 5.9).
- 검증 항목: seq 연속성, 각 step 적용 성공, 스냅샷 seq마다 문서 해시 일치, 최종 문서 해시 일치, `ai_accept`마다 적용된 텍스트의 해시 = `applied_sha256`, `x_postprocess`가 없는 수락은 `applied_sha256 = proposed_sha256`. **continue 수락은 `proposed_sha256`(후보 묶음 해시) 대신 고른 후보의 해시(`candidate_sha256`)와 비교합니다.**
- 결과는 `verification/<member>/<sid>.json`(데이터 버킷)과 META `replay_status`로 기록합니다. 기록은 팀장이 `uv run python -m scripts.reconcile --apply-verification <결과 폴더>`로 합니다(관리자 API는 만들지 않음). **지금 구현:** `<결과 폴더>/*.json`의 각 결과 `{session_id, member_id, status: verified|failed, first_mismatch_seq, checked_snapshots}`를 읽어 META `replay_status`와 `replay_checked`(결과 JSON)에 기록하고, `failed`면 `replay_failed` 플래그를 붙입니다. 데이터 버킷의 `verification/` 파일은 아직 쓰지 않습니다.
- **분석 기본 포함 기준: `replay_status = verified`이고 `integrity_flags`가 비어 있는 세션.** `client_recovery`만 있는 세션은 따로 표시해 포함 여부를 분석 단계에서 정합니다. 나머지는 제외합니다.

### 5.12 지표 계산

- `GET /sessions/{sid}/metrics`: PRE 저장 전이면 `409 conflict`. 첫 조회 때 계산해 `S#<sid>#METRICS`에 저장하고, 상태를 `revealed`로, META `metrics_first_served_at`을 기록합니다. 이후 조회는 저장값을 반환합니다.
- 계산은 7.6의 순수 함수(`app/metrics.py`)로, 입력은 최종 스냅샷, 커밋된 이벤트(글자 수는 payload의 `chars`), 서버 AI 기록(REQ 상태 목록)입니다.
- 응답의 `verification`은 조회 시점의 `replay_status`입니다(저장된 값이 아니라 조회할 때마다 META에서 채움). 결과 공개 시점에는 거의 항상 `unverified`이므로 화면은 "검증 전 잠정 값"으로 표시합니다. 재현 검증이 `failed`가 되어도 이미 보여준 값은 바꾸지 않으며, 분석에서 제외 기준으로만 씁니다.

### 5.13 설문과 시점 기록

- `POST /sessions/{sid}/survey/pre {"self_pct": 0~100 정수, "reason": "1~1000자"}` (상태 `submitted`). 서버가 `pre_submitted_at` 기록.
- `POST /sessions/{sid}/survey/post` (상태 `revealed`):

```json
{"changed": true, "new_pct": 55, "reason": "...", "liked": "...", "disliked": "...",
 "results_shown_at": "클라이언트 시각", "post_opened_at": "클라이언트 시각"}
```

  - 문자열 각 최대 1000자(빈 문자열 허용, PRE의 `reason`만 1자 이상). `self_pct`·`new_pct`는 정수만(엄격 검사). 서버가 `post_submitted_at` 기록.
  - `results_shown_at`(선택): 결과 화면에서 지표 카드가 처음 그려진 시각. `post_opened_at`(선택): 사용자가 [재평가하기]를 눌러 POST 화면을 처음 연 시각. 두 값은 클라이언트 시계 기준이며 서버 시각과 함께 저장합니다.
  - 서버는 `changed_computed = (new_pct ≠ self_pct)`도 저장합니다. 사용자가 고른 `changed`와 다르면 두 값을 모두 남기고 덮어쓰지 않습니다.

**기록하는 시점 (최소 집합)**

| 시점 | 기록 위치 | 기록 주체 |
|---|---|---|
| PRE 제출 | META `pre_submitted_at` | 서버 |
| 지표 첫 제공 | META `metrics_first_served_at` | 서버 |
| 지표 화면 표시 | POST 본문 `results_shown_at` | 클라이언트 |
| POST 화면 진입 | POST 본문 `post_opened_at` | 클라이언트 |
| POST 제출 | META `post_submitted_at` | 서버 |

결과 화면을 본 시간은 `post_opened_at − results_shown_at`으로 계산합니다. 화면을 실제로 읽었는지는 알 수 없습니다.

**분석 규칙**

- 비교 값: PRE `self_pct`, POST `new_pct`, 변화량 `new_pct − self_pct`, PRE와 텍스트 출처 비율의 차이 `self_pct − human_pct`.
- POST가 없는 세션: PRE와 지표의 비교에는 포함하고, 변화량 분석에서는 제외합니다. 분석 표에 `post_missing`으로 표시합니다.
- `results_shown_at`이 없거나 `post_opened_at`보다 늦은 세션: 변화량 분석에 포함하되 "노출 시점 불명"으로 표시합니다.

## 6. 데이터 모델

### 6.1 DynamoDB `cowrite-sandbox`

단일 테이블, `PK`·`SK`(String), GSI 없음, TTL 속성 `expires_at`. 로컬 테이블 이름은 `cowrite-local`이고 `create_table`은 TTL을 켜지 않습니다. 시각은 모두 UTC ISO 문자열(밀리초, `Z`, 고정 폭이라 문자열 비교 = 시각 비교).

| PK | SK | 주요 속성 |
|---|---|---|
| `M#<member_id>` | `S#<sid>#META` | `variant`, `topic`, `status`, `last_seq`, `lease_client`, `lease_until`, `buttons_yaml`, `buttons_sha256`, `sdk_version`, `sdk_tree_sha256`, `schema_version`, `contract_version`, `backend_version`, `final_seq`, `final_doc_s3_key`, `final_doc_sha256`, `final_text`, `replay_status`, `replay_checked`(재현 검증 결과 JSON), `integrity_flags`(String Set), `created_at`, `submitted_at`, `pre_submitted_at`, `metrics_first_served_at`, `post_submitted_at` |
| `M#<member_id>` | `S#<sid>#EV#<seq 8자리>` | `seq`, `type`, `content_sha256`, `event`(이벤트 전체의 정렬 JSON 문자열. 숫자가 Decimal로 바뀌지 않고 그대로 돌아오게), `received_at`. payload가 64 KB 초과면 `event`에서 payload를 빼고 `payload_s3_key`·`payload_sha256` |
| `M#<member_id>` | `S#<sid>#SNAP#<seq 8자리>` | `seq`, `s3_key`, `doc_sha256`, `size`(seq 0은 `sdk_version`도) |
| `M#<member_id>` | `S#<sid>#AI#<suggestion_id>#REQ` | `status`(7.7), `attempt`, `started_at`, `processing_until`, `completed_at`, `resolved_seq`, `resolved_at`(제출로 `abandoned`), `error_code`, `client_gave_up`, `proposed_sha256`, `response`(응답 JSON), 요청 내용(5.7 5단계: `button_id`, `stage`, `output`, `base_seq`, `selection`, `selection_sha256`, `rendered_prompt`, `topic`, `model_id`, `backend_version`, `buttons_sha256`, `client_id`, `candidates`) |
| `M#<member_id>` | `S#<sid>#AI#<suggestion_id>#RES#<attempt>` | `raw`(응답 원문) 또는 `raw_s3_key`·`raw_sha256`, `model_id`, `latency_ms`, `created_at` (시도마다 따로). 토큰 수·오류 기록은 Bedrock 경로와 함께(배포 단계) |
| `M#<member_id>` | `S#<sid>#AIACTIVE` | `suggestion_id`(세션의 진행 중 제안 1개) |
| `M#<member_id>` | `S#<sid>#SURVEY#PRE` / `#POST` | `survey`(본문 JSON, POST는 `changed_computed` 포함), `created_at`, PRE는 `self_pct`도 |
| `M#<member_id>` | `S#<sid>#METRICS` | `metrics`(7.6 결과 JSON), `created_at` |
| `RATE#<member_id>` | `MIN#<yyyyMMddHHmm>` / `DAY#<yyyyMMdd>` | `count`, `expires_at` |

`integrity_flags` 값: `seq_conflict`, `ai_conflict`, `label_conflict`, `incomplete`, `replay_failed`, `client_recovery`, `sdk_unlisted`.

- `label_conflict`: `label_mark` 이벤트가 이 세션에 없는 AI 요청을 연결함(5.7 해소 표).
- `incomplete`: 아직 붙이지 않음(5.3, 6.3). `sdk_unlisted`: 아직 없음(allowlist와 함께 배포 단계).
- `sdk_unlisted`: 세션 생성 시 보고한 `sdk_tree_sha256`이 `config/_sdk/allowlist.json`(팀장 역할만 쓸 수 있음, variants `main` CI가 갱신)에 없을 때. 클라이언트가 보고하는 값이므로 **실수로 다른 SDK를 쓴 경우를 찾는 장치**이며 조작은 막지 못합니다.

**조회 패턴**

| 용도 | 방법 |
|---|---|
| 세션 상태 | `GetItem(S#sid#META)` + `GetItem(S#sid#AIACTIVE)` |
| 세션 이벤트(순서대로) | `Query PK, SK begins_with S#sid#EV#` (SK 정렬 = seq 순서) |
| 해소 대상 제안 | `BatchGetItem(S#sid#AI#<id>#REQ, ...)` (지금은 `GetItem`을 여러 번) |
| 세션의 AI 요청 기록·지표용 상태 | `Query PK, SK begins_with S#sid#AI#` 후 `#REQ`로 끝나는 항목만 |
| 세션 전체 데이터 | `Query PK, SK begins_with S#sid#` |
| 팀원의 세션 목록 | 이 단계에서는 제공하지 않음(분석은 export) |

DynamoDB 항목 하나의 최대 크기는 400 KB입니다. 가장 큰 항목은 META(`buttons_yaml` 최대 32 KB + `final_text` 최대 8 KB)이며, 64 KB를 넘는 이벤트·AI 원문은 S3로 보내므로 한도에 닿지 않습니다.

### 6.2 S3 데이터 버킷

| 키 | 내용 |
|---|---|
| `snapshots/<member>/<sid>/<seq>-<sha12>.json` | 문서 스냅샷 |
| `blobs/events/<member>/<sid>/<seq>-<sha12>.json` | 64 KB 초과 이벤트 payload |
| `blobs/ai/<member>/<sid>/<suggestion_id>-req.json` / `-res-<attempt>.json` | 64 KB 초과 AI 원문 |
| `verification/<member>/<sid>.json` | 재현 검증 결과 |

버전 관리, SSE-S3, 퍼블릭 차단. 모든 참조에는 `sha256`을 함께 저장합니다.

**지금 구현(로컬):** S3 대신 `DATA_LOCAL_DIR`(기본 `server/.local-blobs/`) 아래 파일(정규화 JSON). 키는 위와 같되 이벤트 payload만 `events/<member>/<sid>/<seq>-<sha12>.json`(`blobs/` 없음)입니다. AI 원문 파일 내용은 `{"rendered_prompt": ...}` 또는 `{"raw": ...}`. `verification/`은 쓰지 않습니다. S3로 옮길 때 이벤트 키를 위 표에 맞출지 정합니다.

### 6.3 저장 실패와 복구

- 순서는 항상 **S3 먼저, DynamoDB 나중**입니다. DynamoDB에 참조가 있으면 S3 객체가 반드시 있습니다.
- S3 키는 내용·seq로 정해지므로 재시도가 안전합니다.
- `reconcile.py`(팀장 수동 실행): 참조 없는 S3 객체(이벤트 blob·AI 원문·스냅샷), 참조는 있는데 객체가 없거나 해시가 다른 경우, 24시간 넘은 `writing` 세션을 보고하고 `--apply`로 `integrity_flags`를 갱신합니다.
- **지금 구현(`uv run python -m scripts.reconcile`):** ① 만료된 `processing` AI 요청 보고(`--apply`면 5.7 만료 정리로 확정) ② 24시간 넘은 `writing` 세션 보고 ③ 어떤 항목도 참조하지 않는 로컬 blob 파일 보고(참조로 보는 속성: `s3_key`와 `_s3_key`로 끝나는 모든 속성 — 스냅샷, 이벤트 payload, 최종 문서, 큰 AI 원문). "참조는 있는데 파일이 없거나 해시가 다름" 검사와 `incomplete` 플래그는 아직 없습니다. `--apply-verification <폴더>`는 5.11.

### 6.4 보존과 개인정보

- 데이터는 팀원 4명의 샌드박스 글쓰기 기록입니다. 이름·연락처 같은 개인 식별 정보를 받는 필드는 없습니다. 팀원에게 글에 개인 정보를 쓰지 않도록 안내합니다(variants README).
- Bedrock은 서울 리전 내 추론을 쓰면 입력과 출력이 서울 리전 안에서 처리됩니다(2026-09 AWS 발표). 모델 공급자 쪽 데이터 사용 정책은 모델 선택 시 팀장이 확인합니다. **[확인 필요]**
- 보존: 1단계가 끝나면(최종 에디터 확정 후) 팀 합의로 export 보관 여부를 정하고, 샌드박스 테이블·버킷은 삭제합니다. 접근은 팀장만 합니다.

## 7. 공통 계약 (두 저장소 SPEC에 동일)

> 기계 판독 원본: 모노레포의 `server/contract/` 하나뿐입니다. 프론트(SDK)는 복사본 없이 이 폴더를 직접 읽습니다. 계약 버전: **2.1.0**(서버 `app/config.py`, SDK `src/api.ts`의 `CONTRACT_VERSION`).
> 바꿀 때: **한 PR에서** `server/contract/`, `server/docs/SPEC.md` 7장, `editor/docs/SPEC.md` 7장을 함께 고치고 `CONTRACT_VERSION`을 올립니다. `spec-sync-check.yml`이 두 7장이 글자 단위로 같은지 검사합니다. 호환이 깨지는 변경은 major를 올립니다.
> `contract/` 파일은 P0에서 이 장을 그대로 옮겨 만듭니다. 그 전까지는 이 장이 유일한 원본입니다. **지금 `contract/`와 `spec-sync-check.yml`은 아직 없습니다.** 두 SPEC의 7장은 사람이 함께 맞춥니다.

### 7.0 변경점

**2.1.0 (2.0.1 대비, 2026-11-09):** 기존 필드를 바꾸지 않는 추가만이라 minor를 올림(서버·SDK `CONTRACT_VERSION` = `2.1.0`, 2.x 클라이언트와 호환).

- `buttons.yaml`: `output: continue`(+ `candidates` 1~5) 추가, `output: panel`을 모든 `stage`에서 허용(7.3)
- AI 응답: continue의 `candidates`, panel의 `original`에 선택 글(맥락)(server 5.7)
- API: `GET /sessions/{sid}/ai`(server 5.7.2), `GET /sessions/{sid}/doc?from_start=true`
- 이벤트: `ai_reopen`, `label_mark`(문서를 바꾸는 이벤트) 추가. `ai_accept`에 `candidate_index`·`candidate_sha256`(continue), `ai_reject`에 선택 `reason`(7.2)
- 제안 상태: `dismissed`, `empty` 추가(7.7)
- mark: `influence` 추가(7.5.1)
- 지표: `self_label.ai_influenced_chars`, `ai_suggestions.dismissed`·`empty`, `accept_rate` 분모에 `dismissed` 추가. `formula_version`은 `temp-2` 그대로(`human_pct` 식은 같음)(7.6)
- 무결성 플래그 `label_conflict` 추가. `outline_copy`가 이 세션의 panel 답이 아닌 요청을 가리키면 `ai_conflict`
- 제출: 글자 수 120~200자를 서버도 검사(`400 invalid_request`, `details: {chars, min, max}`)(7.1)
- `variant` 이름 규칙: `<member_id>-` 접두사 대신 `<만든 사람>-<아이디어>`(7.1)

**2.0.1 (2.0.0 대비, 스키마 변경 없음):** 모노레포 전환으로 원본 위치와 변경 절차만 바뀜.

**2.0.0 (1.0.0 대비)**

- 이벤트: `ai_accept`에 `applied_sha256` 추가, `ai_stale.reason`에 `resumed` 추가, `client_recovery` 타입 추가
- 배치 상한 99개 → 90개 + 본문 900 KB(SDK 기준)
- 에러 코드 `ai_busy`, `rate_limited` 추가
- AI 제안 상태 기계 확정(7.7): `error` → `failed`로 이름 변경, `abandoned` 추가
- 지표 구조 변경(7.6), `formula_version` `temp-1` → `temp-2`(`human_pct` 계산식 자체는 같음)
- 세션 시점 필드와 POST 설문 필드 추가(7.8)

### 7.1 식별자와 공통 규칙

- `member_id`: `member1`~`member4`, `lead`
- `variant`: `_template`, 또는 `<만든 사람>-<아이디어>` 형식 `^[a-z][a-z0-9]*(-[a-z0-9]+)+$`(소문자로 시작, 소문자·숫자, 하이픈 1개 이상. 예: `seung-wmt`, `seung-coauthor`). 서버는 형식만 검사하고, `editor/variants/<variant>/buttons.yaml`이 있어야 세션을 만들 수 있습니다(server 5.8). 변형 이름은 에디터 폴더 이름에서 정해지고 세션 기록에 남습니다. 사용자 ID(`member_id`)와는 따로입니다(루트 `AGENTS.md` 2장 예외)
- `topic`: 앞뒤 공백을 뺀 1~100자(세션 생성 시 필수)
- `session_id`, `event_id`, `request_id`(= `suggestion_id`), `client_id`: UUID v4
- 해시: SHA-256 소문자 hex.
  - JSON(문서, 이벤트): **RFC 8785(JCS, JSON Canonicalization Scheme)**로 정규화한 UTF-8 바이트를 해시. Python은 `rfc8785` 패키지, JS는 `canonicalize` 패키지. 이벤트·문서에는 실수(float)를 넣지 않습니다(정수·문자열·불리언만).
  - 문자열(`selection_sha256`, `proposed_sha256`, `applied_sha256`): 문자열의 UTF-8 바이트를 그대로 해시. 유니코드 정규화(NFC 등)를 하지 않습니다.
  - 두 저장소 테스트는 `contract/fixtures/hash/`의 같은 기대 해시를 씁니다.
- 초기 문서: `{"type":"doc","content":[{"type":"paragraph"}]}`. 모든 세션은 이 문서에서 시작하며, 재현 검증도 여기서 시작합니다.
- 본문 길이: 에디터는 2000자(공백 포함 코드 포인트)를 넘는 입력을 받지 않습니다(이벤트와 스냅샷 크기 상한을 지키기 위함). 제출 가능 범위는 120~200자입니다. 글자 수 = 텍스트 노드의 코드 포인트 수(공백 포함, 문단 구분 제외, SDK `charCount`와 같음). 변형 화면, SDK `submit()`(`SUBMIT_MIN_CHARS`·`SUBMIT_MAX_CHARS`), 서버 제출(`400 invalid_request` + `details: {chars, min, max}`)이 모두 검사합니다.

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
| `paste_internal` | `{"steps": [...]}` | 에디터 안에서 복사한 내용 |
| `paste_blocked` | `{"length": n}` | 외부 붙여넣기 차단 |
| `drop_blocked` | `{}` | 드래그 앤 드롭 차단 |
| `blur` / `focus` | `{}` | |
| `ai_accept` | `{"suggestion_id", "base_seq", "proposed_sha256", "applied_sha256", "steps": [...]}`. continue는 `"candidate_index"`(0부터), `"candidate_sha256"`(고른 후보의 해시)도 | `applied_sha256`: 실제로 문서에 넣은 텍스트의 해시(후처리 훅이 없으면 `proposed_sha256`과 같고, continue는 `candidate_sha256`과 같음). continue 후보는 커서 위치에 들어감 |
| `ai_reject` | `{"suggestion_id", "base_seq", "proposed_sha256", "reason"(선택)}` | continue에서는 후보를 "닫기"(→ `dismissed`). `reason`: `esc` \| `typed` \| `cursor_moved` \| `click_outside` \| `new_request` \| `typed_while_waiting`(기다리는 동안 타이핑해 취소) |
| `ai_reopen` | `{"suggestion_id", "base_seq", "proposed_sha256"}` | 닫았던 continue 후보를 다시 열기(Shift+Tab). 상태는 바꾸지 않음 |
| `ai_stale` | `{"suggestion_id", "base_seq", "proposed_sha256", "reason": "doc_changed" \| "selection_changed" \| "resumed"}` | 적용 불가로 자동 폐기. `resumed`: 새로고침 후 남은 제안 정리 |
| `ai_error` | `{"request_id", "http_status", "code"}` | 응답을 받지 못함. 네트워크 오류는 `http_status: 0`, `code: "network"`, 타임아웃은 `code: "timeout"` |
| `outline_copy` | `{"suggestion_id", "text", "steps": [...]}` | 패널 카드(`output: panel`, 모든 단계) → 본문. 커서 위치에, 선택한 글이 있으면 그 자리에 넣음. `suggestion_id`가 이 세션의 panel 답이 아니면 서버가 `ai_conflict` 플래그 |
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
```

- `version: 1` 필수. 버튼 1~10개, 파일 32 KB 이하. `prompt`는 비어 있으면 안 됨.
- 프롬프트 변수는 `{{selection}}`, `{{topic}}`, `{{document}}`만 허용.
- `output: panel`은 모든 `stage`에서 허용(답은 카드로 쌓이고, "커서 위치에 넣기"로 AI 글이 됨 → `outline_copy`, 단계는 그 버튼의 단계).
- `output: replace`는 `input: selection`에서만 허용(바꿀 범위가 선택 범위로 정해짐).
- `output: continue`는 `input: document`에서만 허용. Tab으로 요청하고, 후보 1~`candidates`개 중 하나를 골라 커서 위치에 넣음(server 5.7.1). `candidates`를 다른 `output`에 쓰면 오류.
- 검사 위치: 서버는 세션 생성 시(`422 invalid_buttons_config`), 에디터는 `pnpm check`.
- 변형 화면에 공개되는 필드는 `id`, `label`, `stage`, `input`, `output`(+`candidates`)뿐이고 프롬프트는 서버만 읽습니다.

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
| 400 | `invalid_request` | 형식·해시·seq 연속성·`base_seq` 범위 오류, 제출 글자 수 범위 밖. 요청 형식 검증 실패는 `details.errors` |
| 400 | `contract_mismatch` | 계약 major 버전 불일치 |
| 401 | `unauthorized` | |
| 403 | `forbidden` | 비밀 헤더 불일치(배포 단계, 지금은 쓰지 않음) |
| 404 | `not_found` | |
| 409 | `conflict` | 상태 전이 위반 |
| 409 | `session_closed` | `writing`이 아닌 세션에 편집·AI 요청 |
| 409 | `lease_held` | 다른 탭이 작성 중, `details.lease_until` |
| 409 | `seq_gap` | `details.expected_base_seq` |
| 409 | `seq_conflict` | 같은 seq에 다른 내용 |
| 409 | `unsynced_events` | 제출 시 `final_seq ≠ last_seq`, `details.last_seq` |
| 409 | `ai_in_progress` | 같은 `request_id` 처리 중 |
| 409 | `ai_busy` | 이 세션에 진행 중인 다른 제안이 있음, `details.active_suggestion_id` |
| 413 | `payload_too_large` | |
| 422 | `invalid_buttons_config` | buttons.yaml 검증 실패 또는 변형 폴더에 파일 없음 |
| 429 | `rate_limited` | AI 요청 한도 초과, `details.retry_after_sec` |
| 502 | `llm_error` | AI 요청 실패(저장된 `failed` 결과 재요청 포함). 로컬에서 `BEDROCK_MODEL_ID`가 설정된 경우도 |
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
- `edited`(AI 글자만): 수락 이후 같은 AI 구간 안에서 사람이 글자를 넣거나 지운 적이 있으면 `true`.
- `after_ai`(사람 글자만): AI 구간 안이나 경계에 붙여 사람이 입력한 글자면 `true`(AI 글을 사람이 고친 흔적).
- "AI 구간"은 같은 `suggestion_id`를 가진 연속한 글자들입니다.
- `prov`는 `inclusive: true`입니다. 사람 글 뒤에 이어 친 글자는 표시를 물려받아 추가 step이 없고, AI 글 옆에 친 글자는 SDK 플러그인이 `human` + `after_ai: true`로 고칩니다.
- HTML로는 `<span data-prov data-origin="human|ai" data-suggestion-id data-stage data-edited data-after-ai>`로 그려집니다. 쓰는 화면에서 `[data-origin]`에 스타일을 주지 않습니다(예외 변형만, editor 8.1).
- 원래 누가 썼는지와 그 뒤 누가 고쳤는지는 mark와 이벤트 열로 함께 판단합니다. mark는 최종본의 상태, 이벤트 열은 과정입니다.

| # | 상황 | 최종 mark |
|---|---|---|
| 1 | 사람이 입력 | `human` |
| 2 | 사람 글을 AI가 바꾸고 수락 | 바뀐 글자만 `ai`(+`suggestion_id`, `stage`). 바뀌지 않은 앞뒤 글자는 `human` 유지 |
| 3 | AI 글 중간에 사람이 입력 | 새 글자 `human` + `after_ai: true`, 같은 AI 구간의 나머지 글자 `edited: true` |
| 4 | AI 글 일부를 사람이 삭제 | 남은 AI 글자 `edited: true` |
| 5 | AI 글을 다시 AI가 바꾸고 수락 | 바뀐 글자는 새 `suggestion_id`·`stage`의 `ai`, `edited: false` |
| 6 | 패널 카드(개요 포함)에서 본문으로 넣기(`outline_copy`) | `ai`, `stage`는 그 버튼의 단계(개요는 `idea`), 해당 `suggestion_id` |
| 7 | AI 수락 후 undo | 수락 전 mark로 되돌아감(ProseMirror history) |
| 8 | 거절·stale | mark 변화 없음 |
| 9 | 에디터 안에서 AI 글을 복사해 붙여넣기 | 붙여넣은 글자도 원래 mark 유지(`ai`, 같은 `suggestion_id`) |
| 10 | 사람이 AI 글을 고친 뒤 undo | 고치기 전 상태로 되돌아가며 `edited`·`after_ai`도 함께 복원 |
| 11 | AI 구간 바로 앞이나 뒤 경계에 사람이 입력 | 새 글자 `human` + `after_ai: true`, 인접 AI 구간 `edited: true` |
| 12 | 사람 글과 AI 글에 걸쳐 선택한 뒤 AI가 바꾸고 수락 | 바뀐 글자는 새 제안의 `ai`. 남은 옛 AI 글자는 원래 `suggestion_id` 유지, `edited`는 바꾸지 않음 |
| 13 | continue 후보를 골라 넣기 | 커서 위치에 넣은 글자 전부 `ai`(+그 제안의 `suggestion_id`, 버튼의 `stage`). 기존 글자는 그대로 |
| 14 | 사람 글에 "AI 영향" 표시(`label_mark`) | `prov`는 그대로 `human`. `influence` mark만 추가(아래) |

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

**`text_source.human_pct` 식 (temp-1과 같음)**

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
- 서버 AI 기록이 필요한 값(`ai_suggestions`, `by_stage.panel_responses`)은 공식적으로 서버만 계산합니다. SDK `computeMetrics(doc, events, reqStatuses?, verification?)`는 같은 모양 전체를 돌려주지만 이 두 값은 넘겨받은 제안 상태 목록(`reqStatuses`, mock 모드가 넘김)으로만 셉니다. SDK 테스트는 서버 `metrics.py`가 만든 기대값 fixture(`test/fixtures/metrics-*.json`, 제안 상태 목록 포함)와 결과 전체를 비교합니다.
- 쓰는 동안 출처를 보여 주는 변형용으로 SDK `provenanceCounts(doc)`가 같은 규칙(공백 제외)으로 `{human, ai, influenced, total}`을 셉니다(`influenced`는 AI 영향으로 표시한 사람 글자, `human`에서 뺌).
- `/metrics` 결과는 첫 조회 때 계산해 저장하므로, 이 키들이 추가되기 전에 계산된 세션의 저장값에는 `self_label`·`dismissed`·`empty`가 없습니다.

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
```

| 필드 | 기록 시점 |
|---|---|
| `submitted_at` | 제출 성공 |
| `pre_submitted_at` | PRE 저장 |
| `metrics_first_served_at` | 지표 첫 조회(→ `revealed`) |
| `results_shown_at`(클라이언트, 선택) | 지표 카드가 **처음** 화면에 그려진 시각, POST 본문으로 전달 |
| `post_opened_at`(클라이언트, 선택) | POST 화면을 **처음** 연 시각, POST 본문으로 전달 |
| `post_submitted_at` | POST 저장 |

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
```

- 에디터와 함께 한 번에 켜기: `cd editor && pnpm dev:all <변형>`.
- 로컬 S3 대신 `DATA_LOCAL_DIR`(기본 `server/.local-blobs/`)에 같은 키 구조로 씁니다(6.2). 테스트도 moto 없이 이 폴더를 씁니다.
- **로컬과 AWS의 차이(알고 있어야 할 것):** 로컬은 비밀 헤더 검사 없음, SSM 대신 개발 토큰·환경 변수 토큰, S3 대신 로컬 폴더, Bedrock 대신 mock. 이 네 가지는 P2 smoke test에서만 실제로 확인됩니다.

## 9. 테스트

테스트는 실행 시점이 다릅니다.

**지금 상태 (2026-11-09):** `cd server/backend && uv run pytest` → **82개 통과**(DynamoDB Local 필요, 테스트용 테이블을 따로 만들고 지움). 파일: `test_sessions.py`(health·인증·계약 버전·1 MB·세션·주제·변형 이름·buttons.yaml·다른 팀원 404·lease·스냅샷 해시·제출·상태 순서), `test_events.py`(순서·재전송·간격·충돌·분할·큰 payload·`from_start`·`client_recovery`), `test_resolution.py`(해소 검증), `test_ai.py`(mock·멱등·복구·활성 제안·한도·큰 원문 blob), `test_flow.py`(지표 순수 함수, 제출 → PRE → metrics → POST → export → `--apply-verification`), `test_continue.py`(continue 규칙·후보·닫기/다시 열기/수락·빈 결과), `test_hallmark.py`(모든 단계 panel·카드 `original`·`GET /ai`와 비공개·`label_mark`/`label_conflict`·`outline_copy` 검사·`self_label`), `test_reconcile.py`(기본은 보고만·`--apply`·큰 AI 원문은 고아가 아님). 제출 길이 120~200자는 `test_sessions.py`의 `real_submit_length` 테스트만 실제 범위로 검사하고, 나머지 테스트는 짧은 문서를 제출하도록 범위를 넓힘(`conftest.py`). 아래 설계 중 정적 검증(`contract/`), moto, 계약 일치 검사, 배포 환경 smoke, 인프라 테스트는 **아직 없음**.

| 구분 | 실행 시점 | 주체 |
|---|---|---|
| 문서·스키마 정적 검증 | P0 (`contract/`를 만든 뒤) | CI |
| 단위 테스트 | P0~P1 구현 후 | CI |
| 통합 테스트(DynamoDB Local + moto) | P1 구현 후 | CI |
| 배포 환경 smoke | P2·P3 (I0 이후) | 팀장 수동 + CI |
| Terraform validate / plan | I0 (`infra/` 코드 작성 후) | `infra-ci.yml` |

**정적 검증 (P0)**

- `contract/schemas/*.json`이 JSON Schema로 유효하고, `contract/fixtures/` 전부가 해당 스키마를 통과
- 이 문서 7장의 이벤트 타입·에러 코드·상태 목록이 스키마의 enum과 같은지(`export_contract.py --check-spec docs/SPEC.md`)
- 두 SPEC의 7장이 글자 단위로 같은지(루트 `scripts/check-spec-sync.py`, `spec-sync-check.yml`)

**단위 (pytest)**

- 인증: 정상·잘못된 토큰, 토큰 맵 캐시 만료 후 갱신
- 미들웨어: sandbox에서 헤더 없으면 403(health 예외), 계약 major 불일치 400, 1 MB 초과 413
- `buttons.yaml` 검증: 허용되지 않은 변수, 잘못된 stage, `replace` + 비 selection, `continue` + 비 document, `candidates` 범위 밖·정수 아님·continue가 아닌 버튼에 사용, 버튼 11개, 32 KB 초과 → 422. `panel`은 모든 stage에서 통과
- mock 응답: 5.9 표의 조건별
- 지표: `contract/fixtures/metrics/`의 사례 전부(최소: 빈 문서, 전부 사람, 전부 AI, 동점, edited 포함, after_ai 포함, undo 포함, 내부 붙여넣기 포함, 7.5 표 12가지)
- 해시: 키 순서가 달라도 같은 해시, 한글·이모지 포함 문서가 `contract/fixtures/hash/` 기대값과 일치
- 트랜잭션 분할: 이벤트 90개 + 해소 15개 → 작업 수가 100을 넘어 두 트랜잭션으로 나뉨, 항목 크기 합 3.5 MB 초과 입력 → 분할
- 상태 기계: 7.7의 허용되지 않은 전이(예: `rejected → accepted`)가 모두 거절됨

**통합 (DynamoDB Local + moto)**

- 이벤트: 정상 연속 배치 / 같은 배치 재전송(응답 유실) → 200 / 같은 seq 다른 내용 → 409 `seq_conflict` + 플래그 / 중간 누락 → 409 `seq_gap` + `expected_base_seq` / 겹치는 배치 → 남은 부분만 저장 / 91개 배치 → 400 / 동시에 같은 배치 2개 → 200 + (200 또는 503 `retry_later`), 플래그 없음
- 큰 이벤트: 100 KB payload 이벤트 → S3 저장 + 참조, S3 성공 후 트랜잭션 실패 주입 → 재시도 시 같은 키, 최종 실패 시 `reconcile.py`가 고아 blob 보고
- lease: 두 `client_id`가 번갈아 획득 시도 → 뒤의 것 409, 만료 후 획득 가능, 옛 탭 배치 거절
- 종료 후: submit 이후 이벤트·AI·스냅샷 → 409 `session_closed`
- 제출: `final_seq`에 같은 내용의 주기 스냅샷이 이미 있어도 성공 / 미전송 이벤트가 있을 때 409 `unsynced_events`, 같은 내용 재제출 200, 다른 내용 409, `pending` 제안이 있으면 `abandoned`로 바뀌고 AIACTIVE 삭제
- AI 멱등·복구:
  - 첫 요청 처리 중 같은 `request_id` → 409 `ai_in_progress`, 완료 후 → 저장된 응답, mock Bedrock 호출 1회
  - REQ를 `processing`으로 남긴 채 프로세스 종료를 흉내(`processing_until` 과거로 설정) → 재요청이 `attempt = 2`로 넘겨받아 성공, mock 호출 총 2회
  - `attempt = 2`도 만료 → `failed`(`abandoned_processing`), 502
  - 늦게 끝난 첫 시도가 결과를 쓰려 함 → 조건 실패로 버려짐
  - 진행 중 제안이 있는데 다른 `request_id` → 409 `ai_busy`, 진행 중 제안이 만료된 `processing`이면 `failed`로 정리 후 새 요청 진행
  - 입력 검증 실패(버튼 없음, 해시 불일치) → REQ·AIACTIVE가 만들어지지 않음
  - 대기 중 `blur`가 커밋돼 `last_seq`가 올라도 같은 `request_id` 재시도는 400이 아님, 재시도는 한도 카운터를 올리지 않음
  - 5단계 트랜잭션 실패 주입 → REQ와 AIACTIVE가 둘 다 없음
  - 처리 중 제출 → 결과 확정 시 `abandoned` + AIACTIVE 삭제 / 제출 후 태스크 중단 흉내 → `reconcile.py`가 `abandoned`
  - `processing` 중 `ai_error` → 결과가 오면 `client_error`, AIACTIVE 삭제
  - 인계된 시도와 첫 시도가 모두 끝남 → `RES#1`·`RES#2` 모두 남고 REQ 결과는 하나
  - 한도 초과 → 429 `rate_limited`, REQ 없음
- AI 해소: 정상 수락 → 이벤트·REQ `accepted`·AIACTIVE 삭제가 한 트랜잭션 / 두 번 수락 / 거절 후 수락 / 다른 세션 `suggestion_id` / 같은 배치에 같은 제안 해소 2개 / `base_seq` 불일치 / 사이에 `human_input` → 모두 이벤트 저장 + `ai_conflict` / 사이에 `blur`만 있으면 정상 / 정상 수락 재전송 → REQ 재갱신 없음
- 설정 고정: 세션 생성 후 `buttons.yaml`을 바꿔도 그 세션 AI 요청은 옛 프롬프트 사용
- 상태 순서: submit 전 PRE / PRE 전 metrics / revealed 전 POST → 409. 첫 metrics 조회에 `metrics_first_served_at` 기록, POST에 시점 필드 저장
- 다른 팀원 세션 접근 → 404
- `client_recovery` 이벤트 → `client_recovery` 플래그
- `sdk_tree_sha256`이 allowlist에 없으면 `sdk_unlisted` 플래그
- 계약: pydantic 모델이 `contract/schemas/`와 일치, `openapi.json`이 최신(`export_contract.py --check`)

**배포 환경 (`scripts/smoke.py`, P2·P3)**

- CloudFront `/api/v1/health` 200, 응답에 `git_sha`, 캐시되지 않음
- ALB DNS가 사설 IP로만 해석되고 인터넷에서 연결되지 않음
- 테스트 토큰으로 세션 생성 → 이벤트 → AI(mock 또는 실제) → 제출 → PRE → metrics → POST 전 과정
- `Authorization` 헤더가 FastAPI에 도착(401이 아닌 200)
- CORS preflight(`OPTIONS`, Origin `http://localhost:3000`) 200
- ECS 태스크를 강제로 중지한 뒤 서비스가 새 태스크로 회복하고, 중지 직전 `processing`이던 AI 요청이 재요청으로 복구됨
- 일부러 깨진 이미지를 배포하면 회로 차단기가 이전 리비전으로 롤백

**인프라 (`infra-ci.yml`, I0)**

- `terraform fmt -check`, `terraform validate`, PR에서 `terraform plan`(`infra-plan` 역할)
- `infra/tests/rewrite-index.test.mjs`: `/v/x/` → `/v/x/index.html`, `/v/x/a/` → `/v/x/a/index.html`, `/v/x/a` → 301 `/v/x/a/`, 쿼리 보존, `/v/x/_next/static/a.js` 그대로
- 백엔드 배포 후 `terraform plan`에 ECS 서비스·태스크 정의 차이가 없는지
- OIDC 권한 오용(V3와 함께): 팀원 A 계정으로 B의 prefix에 쓰기, 팀원 역할로 CloudFront 무효화, `workflow_dispatch`로 배포 역할 획득 시도 → 모두 AWS에서 거부

## 10. 마일스톤

| # | 범위 | 완료 기준(모두 실제 실행으로 확인) | 의존 |
|---|---|---|---|
| **P0** 뼈대 | 2장 구조, `pyproject.toml`, ruff, pytest, docker-compose, health, `contract/`(7장을 스키마 + fixture로 옮김, 버전 2.0.1), `backend-ci.yml`, `spec-sync-check.yml` | `uv sync`(Python 3.14) 성공 또는 3.13 전환 기록, 정적 검증 통과, `uv run pytest` 통과, `/api/v1/health` 200, CI 녹색 | 없음 |
| **P1** 로컬 백엔드 | 5장 전부(로컬 대체 사용): 인증, 미들웨어, 세션·상태·시점, lease, 이벤트 무결성·트랜잭션 분할, 스냅샷, AI(mock)·멱등·복구·활성 제안·한도, 해소 검증, 설정 고정, 제출, 지표, 설문, 에러 형식, 크기 기준, `reconcile.py`, `export.py` | 9장 단위·통합 테스트 전부 통과(DynamoDB Local + moto), `openapi.json` 생성·커밋 | P0 |
| **P2** AWS 연동 | SSM 토큰, S3 실제 저장, Bedrock Converse 경로, 비밀 헤더 미들웨어(sandbox), 동시 호출 세마포어, `Dockerfile`, `taskdef.template.json`, `smoke.py` | 컨테이너 로컬 실행 health 200. I0 위에 수동 1회 배포 후 `smoke.py` 전 항목 통과(`BEDROCK_MODEL_ID` 설정 시 실제 응답 1회 포함) | P1, I0 |
| **P3** 배포 | `backend-deploy.yml`(SHA 태그·새 리비전·안정화 대기·롤백 dispatch·concurrency, `paths: server/backend/**, server/contract/**`), `infra-ci.yml`(`paths: server/infra/**`) | main push → 새 리비전 배포 → `smoke.py` 통과, health `git_sha` = 커밋 SHA. 롤백 dispatch로 이전 리비전 복귀. 회로 차단기 롤백 확인. 배포 후 `terraform plan` 차이 없음. 팀원 계정으로 `main`에 push해도 `deploy-backend` 역할 획득이 거부됨 | P2 |

**진행 상황 (2026-11-09):** P1(로컬 백엔드)은 DynamoDB Local + 로컬 파일 blob + mock AI로 구현되어 pytest 82개가 통과합니다. P1 범위 중 아직 없는 것: `contract/`·`openapi.json`(P0), moto, `incomplete` 플래그, `sdk_unlisted`. P1 이후 추가: continue·모든 단계 panel·`GET /ai`·`label_mark`·`self_label`(7.0). P0의 CI(`backend-ci.yml`, `spec-sync-check.yml`), P2, P3, I0는 시작하지 않았습니다.

**I0 (팀장):** 4장 인프라 구축. 선행 조건: GitHub 저장소 생성과 OIDC `sub` 실제 형식 확인(4.6). 완료 기준: `.terraform.lock.hcl` 커밋, `terraform validate`·`apply` 성공, `rewrite-index` 테스트 통과, CloudFront `/api/v1/health`(부트스트랩 이미지) 200, ALB 사설 IP 확인, 보안 그룹 할당량 확인, Budgets 알림 수신 테스트.

## 11. TODO (팀장이 채울 값)

- [ ] GitHub 모노레포 `whomadethis` 생성, 팀원 협업자 추가
- [ ] **(I0 전)** OIDC sub 커스터마이징(`repo`, `context`, `event_name`, `actor`) 적용 후 실제 `sub`를 출력해 4.6 신뢰 정책의 불변 ID 자리 확정
- [ ] Bedrock 모델 선택 후 `BEDROCK_MODEL_ID` 설정, 모델 데이터 사용 정책 확인
- [ ] I0 인프라 구축, Terraform·provider 버전 고정(4.9), 4.7 값 등록
- [ ] Budgets 월 예산 금액 결정
- [ ] AI 요청 한도 값 확정(기본: 팀원당 분당 10, 하루 200)
- [ ] SSM 파라미터에 팀원 토큰 해시 등록
- [ ] 1단계 종료 후 데이터 보존·삭제 결정(6.4)
- [ ] 변형 이름 `<만든 사람>-<아이디어>`에 맞춰 팀원별 배포 역할·prefix 재설계(4.6)
- [x] `CONTRACT_VERSION`을 2.1.0으로 올림(7.0)
- [ ] S3로 옮길 때 이벤트 payload 키(`events/...` vs `blobs/events/...`) 통일(6.2)
