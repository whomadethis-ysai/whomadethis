# server/infra (Terraform, 팀장 관리)

AWS 인프라입니다. 설계는 `server/docs/SPEC.md` 3.2(배포 방식)와 4장(인프라 계약)이고, 이 폴더는 그 설계를 그대로 옮긴 코드입니다. 에이전트는 요청이 없으면 고치지 않습니다.

**상태(2026-12-19):** 본 연구 환경 `study`는 이 코드로 만들어 본 연구에 썼고 아직 켜져 있습니다(릴리즈 `study-v1.1`). 파일럿 환경 `pilot`은 2026-12-05에 내렸고 코드만 기록으로 남겼습니다. 아래의 파일럿 설명과 "처음 만들기" 절차는 그때의 기록입니다.

## 구성도

SPEC 4.1의 구성을 이 폴더의 코드 기준으로 그린 것입니다(본 연구 릴리즈 `study-v1.1`, 2026-12-01 기준). 코드를 바꾸면 그림도 함께 고칩니다. `pilot`과 `study`는 가운데 "환경 한 벌" 구성을 각각 한 벌씩 가집니다(서울 리전 `ap-northeast-2`, 이름은 `cowrite-<env>-…`).

![CoWrite AWS 구성: CloudFront, 내부 ALB, Fargate와 데이터 저장소, 배포 경로](docs/cowrite-aws-architecture.drawio.svg)

그림 파일 `docs/cowrite-aws-architecture.drawio.svg`는 draw.io로 열어 바로 고칠 수 있습니다(다이어그램 원본이 파일 안에 들어 있음). 고친 뒤에는 `drawio -x -f svg -e -b 10 -o docs/cowrite-aws-architecture.drawio.svg docs/cowrite-aws-architecture.drawio.svg`처럼 같은 이름으로 다시 내보냅니다.

### 요청 흐름

- 서버는 NAT 없이 공인 IP로 AWS 서비스를 호출합니다. 들어오는 요청은 ALB에서 온 8000번만 허용합니다.
- 비밀 헤더 값은 Terraform이 만들어 CloudFront origin 설정과 Secrets Manager에 같은 값으로 넣습니다.
- 사이트 버킷은 공개하지 않고, 이 환경의 CloudFront만 OAC로 읽습니다.

### 환경과 배포 경로

- 인프라를 만들고 바꾸는 것(`apply`)은 팀장 PC에서만 합니다. 파일럿 배포(미리보기 포함)는 팀장 PC의 로컬 배포 스크립트 `deploy-local.sh`(저장소 밖)가 팀장 자격 증명으로 합니다. 본 연구 배포는 2026-12-01부터 릴리즈 태그 `study-v*`로 합니다: GitHub Actions `deploy-study.yml`(태그 push, 되돌리기는 Run workflow)과 팀장 PC의 `deploy-study.sh --local`(Actions 대신)이 같은 저장소 스크립트 `release/deploy-study.sh`를 부릅니다(아래 "본 연구 배포"). GitHub Actions 배포 워크플로(`backend-deploy`·`deploy-variants`·`deploy-preview`·`cleanup-preview`)는 2026-11-27에 팀장이 꺼 두었고(`gh workflow disable`, server SPEC 3.2), 켜져 있는 것은 PR 검사 `check`와 본 연구 배포 `deploy-study`입니다.
- 정상 배포의 새 태스크 정의는 로컬 배포 스크립트가 등록하고, Terraform은 서비스가 어느 태스크 정의를 쓰는지만 무시합니다(`aws_ecs_service.api`의 `ignore_changes = [task_definition]`). 처음 태스크 정의(`aws_ecs_task_definition.bootstrap`) 자체는 계속 Terraform이 관리하므로, `bootstrap_image_tag` 같은 입력을 바꾸면 apply가 새 리비전을 만듭니다. 다만 서비스는 그 리비전으로 바뀌지 않습니다.
- GitHub 이벤트로 배포되는 것은 본 연구뿐입니다: study의 두 배포 역할(`deploy-backend`·`deploy-variant-lead`)은 팀장의 `study-v*` 태그 push와 `main`의 Run workflow를 신뢰하고, `deploy-study.yml`이 그 역할로 배포합니다. 파일럿의 배포 역할은 같은 신뢰 조건으로 남아 있지만 파일럿 배포 워크플로를 꺼 두어 쓰이지 않습니다(아래 결정 7). 팀원별 변형 배포 역할은 아직 없습니다.

## 환경 두 개

같은 코드(`modules/cowrite-env`)로 서로 분리된 환경 두 벌을 만듭니다. 테이블, 버킷, 서버, CloudFront 주소, 비밀 헤더, 역할이 모두 따로입니다. 예외: 각 환경의 `infra-plan` 역할은 관리형 ReadOnly라서 계정 전체 리소스의 설정(두 환경 모두)을 볼 수 있습니다. 연구 데이터(모든 환경의 데이터 버킷 객체와 DynamoDB 항목)와 다른 환경의 SSM 토큰 해시 읽기(경로 단위 조회 `GetParametersByPath` 포함)는 막혀 있고, S3 객체는 자기 환경 state 파일만 읽을 수 있습니다(다른 객체 읽기는 명시적 Deny). 다만 다른 환경의 비밀 헤더 값은 CloudFront·ALB 설정 조회로 여전히 보입니다(아래 결정 8). 두 기간이 겹칠 수 있어서, 파일럿에서 무엇을 바꿔도 본 연구 환경은 바뀌지 않게 하려는 구조입니다.

| 환경 | 폴더 | 쓰는 사람 | 이름 예 |
|---|---|---|---|
| 파일럿 `pilot` (2026-12-05 종료) | `envs/pilot/` | 팀원: 변형을 서로 써 보고 최종 에디터를 고름(SPEC 6.4, 아래 "파일럿 환경 지우기"대로 지움) | `cowrite-pilot` 테이블 |
| 본 연구 `study` | `envs/study/` | 참여자: 최종 에디터로 실제 연구 | `cowrite-study` 테이블 |

계정에 하나만 있는 것(GitHub OIDC 공급자, 계정 전체 월 예산)은 `account/`에서 한 번만 만듭니다.

## 파일

| 파일 | 내용 (SPEC) |
|---|---|
| `backend.hcl` | state 버킷 이름(세 곳이 함께 씀). 커밋함 |
| `account/main.tf` | GitHub OIDC 공급자, state `cowrite/account.tfstate` |
| `account/budget.tf` | 계정 전체 월 예산 100달러, 실제 비용 50·80·100%와 예측 100% 이메일 알림 (4.10). Bedrock만 월 50달러 예산(실제 80·100%, Judge 워커. 서비스 이름 `Amazon Bedrock`·`Amazon Bedrock Service` 둘 다). 하루 10달러 예산(UTC 하루, 실제 100%). 세 예산 모두 **크레딧을 빼기 전** 비용으로 셈(`include_credit = false`: 크레딧으로 운영하므로, 크레딧을 뺀 금액만 보면 크레딧이 줄어드는 동안 알림이 울리지 않음, #113). 받는 주소는 `account/terraform.tfvars`(git 제외)의 `budget_alert_emails` |
| `account/cost.tf` | 비용 이상 감지: AWS가 만든 `Default-Services-Monitor`를 가져와(import) 쓰고, 영향 5달러 이상이면 하루 한 번 메일(`cowrite-daily`) |
| `account/alerts.tf` | 운영 알림 SNS 주제 `cowrite-alerts` 두 개(`us-east-1`: WAF 경보, `ap-northeast-2`: 서버 경보. 경보는 같은 리전의 주제에만 보냄), 둘 다 `budget_alert_emails`로 메일 구독 |
| `account/security.tf` | IAM Access Analyzer(외부 액세스만, 무료) |
| `envs/<env>/main.tf` | 그 환경의 값(커밋함, 빈 값은 아직 안 정한 것)과 state `cowrite/<env>.tfstate`, provider 버전 고정 (4.9). 파일럿의 `locals`는 모델 선택(파일럿 전용)에 쓰는 Bedrock 모델 목록이고 여기서 `bedrock_model_arns`를 만듦. 서버 목록(`server/backend/app/model_catalog.py`)과 같게 유지. 배포 값은 GitHub 저장소 변수 `PILOT_BEDROCK_MODEL_ID`(기본 모델, 비면 mock)와 `PILOT_BEDROCK_MODEL_CHOICES`(`*` 또는 쉼표로 나눈 모델 ID, 비면 모델 선택 끔) |
| `modules/cowrite-env/` | 환경 하나의 리소스. 이름은 모두 `cowrite-<env>-…` |
| ├ `network.tf` | VPC(파일럿 10.40/16, 본 연구 10.41/16), 서브넷(퍼블릭 2, 프라이빗 2), 인터넷 게이트웨이, 보안 그룹. NAT 없음 (4.2, 4.5) |
| ├ `storage.tf` | 사이트·설정·데이터 버킷, DynamoDB `cowrite-<env>` (4.2). 데이터 버킷 prefix는 아래 "데이터 버킷 prefix" |
| ├ `secrets.tf` | 비밀 헤더(`X-Origin-Verify`), 토큰 SSM 파라미터 `/cowrite/<env>/member-tokens` (4.2, 4.5. 계층 `member_tokens_tier`: 기본 Standard 4 KB ≈ 계정 54개, study는 Advanced 8 KB ≈ 108개) |
| ├ `alb.tf` | 내부 ALB, 비밀 헤더가 맞을 때만 전달하고 나머지는 403 (4.5) |
| ├ `ecs.tf` | ECR, 로그, ECS 클러스터·서비스, 처음 태스크 정의 (3.2, 4.10) |
| ├ `judge_worker.tf` | `enable_judge_worker`(study만): Judge 워커 ECS 서비스(desired 0으로 만들어짐), 태스크 역할, 로그 그룹, 인바운드 없는 보안 그룹, 경보 4개(아래 "Judge 워커") |
| ├ `edge.tf` | CloudFront, `rewrite-index` 함수, 응답 헤더(CSP), VPC origin, 사이트 버킷 정책 (4.3, 4.4) |
| ├ `domain.tf` | 사이트 주소(`site_domain`, 예: `pilot.whomadethis.dev`): `us-east-1` ACM 인증서와 DNS 검증, Route 53 별칭 레코드. 비우면 `*.cloudfront.net`만 |
| ├ `waf.tf` | AWS WAF(CloudFront용, `us-east-1`): `/api/*` IP별 요청 한도, IP 평판 목록, Core 규칙. `waf_mode`(`count`/`block`) |
| ├ `alarms.tf` | WAF 경보 3개 → SNS `cowrite-alerts`(us-east-1) → 메일. `enable_service_alarms`(기본 끔, study만 켬)면 서버 경보 3개 + 로그 지표 필터 1개 → 서울 `cowrite-alerts` → 메일(아래 "서버 경보") |
| ├ `dashboard.tf` | 운영 대시보드 `cowrite-<env>`(CloudWatch): 경보 상태, 서버, API, 사이트, WAF, AI(`bedrock_model_id`가 있을 때), 데이터 지표. 비용 0원(무료 3개 안). 보는 법: AWS 콘솔·모바일 앱 CloudWatch > 대시보드 > `cowrite-<env>`. 모델을 바꿀 때는 `bedrock_model_arns`와 함께 `bedrock_model_id`도 바꿈 |
| ├ `iam.tf` | ECS 역할 2개(태스크 역할의 데이터 버킷 권한은 아래 "데이터 버킷 prefix"), 팀장 역할 3개(`deploy-backend`, `infra-plan`, `deploy-variant-lead`) (4.6), 미리보기 역할 `deploy-preview`(누구나 `preview/*` push, `p/*`·`config/preview/*`만, editor SPEC 8.7) |
| ├ `outputs.tf` | 팀장 PC 로컬 파일과 저장소 시크릿(`PILOT_ENV_OUTPUTS` 등, 아래 `STUDY_ENV_OUTPUTS` 설명)으로 둘 값과 대시보드 주소(`dashboard_url`) |
| └ `functions/rewrite-index.js`, `tests/` | CloudFront 함수와 단위 테스트 (4.4) |

값 파일을 커밋하는 이유: 비밀 값이 없고(비밀 헤더는 Terraform이 만들고, 토큰은 SSM에 손으로 넣음), CI의 plan에도 필요하고, 바꿀 때 PR 리뷰와 이력이 남습니다.

팀원별 배포 역할(`deploy-variant-<팀원>`)은 아직 없습니다. 변형 이름과 팀원 prefix를 맞추는 방법을 먼저 정해야 합니다(4.6 "재설계 필요").

## 데이터 버킷 prefix

데이터 버킷(`cowrite-<env>-data-<계정 ID>`)은 공개하지 않고, API(ECS 태스크 역할)는 아래 prefix만 다룹니다. 태스크 역할에는 `s3:ListBucket`이 없어서, 없는 객체를 읽으면 S3가 404가 아니라 `AccessDenied`(403)를 돌려줍니다.

| prefix | 내용 | 태스크 역할 |
|---|---|---|
| `snapshots/*` | 글 스냅샷 | 읽기·쓰기 |
| `blobs/*` | AI 원문(`blobs/ai/`), 큰 이벤트 payload(`blobs/events/`) | 읽기·쓰기 |
| `verification/*` | 재현 검증 결과 | 읽기·쓰기 |
| `research/*` | 공유용 연구 대시보드 집계 스냅샷 `research/dashboard/snapshot.json`. 팀장이 자기 PC에서 자기 자격 증명으로 올리고, `GET /api/v1/research/dashboard`가 그대로 돌려줌 | 읽기만(`s3:GetObject`) |

- `research/*`에는 쓰기 권한을 주지 않습니다. API가 고칠 수 없으므로, 내용은 팀장이 올린 파일 그대로입니다.
- 버킷은 버전 관리가 켜져 있어, 스냅샷을 덮어쓰거나 지워도 이전 버전이 30일 남습니다. 잘못 올린 스냅샷을 바로 없애려면 그 버전까지 지웁니다(`aws s3api delete-object --version-id`).
- 대시보드 화면 파일(껍데기)은 데이터 버킷이 아니라 사이트 버킷의 `dash/`에 올립니다. CloudFront 동작은 따로 없어 기본 동작을 타므로 `rewrite-index`가 붙지 않습니다: 주소는 `/dash/index.html`로 엽니다(`/dash/`는 404). 기본 동작도 캐시하므로 화면 파일을 다시 올린 뒤에는 `/dash/*`를 무효화합니다.

## 팀장 결정이 필요한 것 (SPEC과 다르게 해야 할 수 있는 부분)

SPEC대로 두고 코드는 바꾸지 않았습니다. 정하면 SPEC과 코드를 함께 고칩니다.

1. **`infra-plan` 역할로는 지금 plan이 끝나지 않습니다.** SPEC 4.6은 "ReadOnly + state 버킷 읽기"인데, `use_lockfile = true`라 plan이 잠금 파일(`cowrite/<env>.tfstate.tflock`)을 쓰고 지워야 하고, 비밀 헤더 값을 새로 읽느라 `secretsmanager:GetSecretValue`도 필요합니다(관리형 ReadOnly에 없음). 방법: (가) 이 두 권한만 좁게 더하기, (나) `infra-ci.yml`에서 `plan -lock=false -refresh=false`로 돌리기(정확도는 낮아짐). 이 역할은 `infra-ci.yml`(10장 P3)이 생길 때 쓰입니다.
2. **`sdk-allowlist.yml`에 읽기 권한이 없습니다.** SPEC 4.6의 `deploy-variant-lead`는 Put/Delete뿐인데, allowlist에 해시를 "추가"하려면 `config/_sdk/allowlist.json`을 먼저 읽어야 합니다. 방법: (가) `config/_sdk/*` 읽기만 더하기, (나) 해시마다 파일 하나(`config/_sdk/allowlist/<hash>`)로 저장 방식을 바꾸기.
3. **(정함) 처음 태스크 정의에 쓸 이미지:** 서버 `Dockerfile`(`server/backend/Dockerfile`)을 P2보다 먼저 만들어 씁니다. ECR만 먼저 apply → 이미지 push → 전체 apply 순서입니다(아래 "처음 만들기"). 서비스는 정상 기동을 기다리므로(`wait_for_steady_state`) health에 응답하지 않는 이미지면 첫 apply가 실패합니다.
4. **provider 버전 고정 표기:** SPEC 4.9는 "마이너로 고정(예: `~> 6.71`)"인데 `~> 6.71`은 6.x 전체를 허용합니다. 코드는 마이너 고정 뜻대로 `~> 6.72.0`을 썼습니다. SPEC 예시만 고치면 됩니다.
5. **CSP가 막는 범위가 SPEC 4.3의 설명보다 좁습니다.** CSP(`connect-src`, `img-src`, `form-action`)는 fetch·이미지·폼 전송은 막지만 **페이지 이동**은 막지 못합니다. 변형 코드가 `location.href = "https://외부/?t=" + 토큰`처럼 이동하면 브라우저에 저장된 토큰이 외부로 나갈 수 있습니다. 코드는 SPEC의 CSP 문자열 그대로이고, 브라우저 설정만으로는 이동을 막을 방법이 없습니다. 파일럿은 팀원끼리라 감수할 수도 있지만, **본 연구 환경은 참여자 토큰이 걸려 있어 참여자를 받기 전에 정해야 합니다.** 방법: (가) 본 연구 환경에는 팀장이 리뷰한 최종 에디터만 올리고(변형 push 배포 없음) 위험을 문서로 남기기, (나) 토큰을 변형 코드가 읽지 못하는 구조로 바꾸기(예: 별도 origin의 인증 페이지 + 변형은 sandbox iframe, SDK 구조가 바뀌는 큰 일).
6. **월 예산 100달러는 두 환경을 합친 금액입니다.** 환경 하나가 월 약 40달러라, 둘 다 켜 두면 기본 비용만 약 80달러여서 50%·80% 알림이 매달 울릴 수 있습니다. 금액을 올릴지, 그대로 둘지 정합니다(`account/budget.tf`).
7. **(정함) 어떤 GitHub 이벤트가 어느 환경에 배포할지:** 본 연구는 팀장의 `study-v*` 주석 태그 push(`deploy-study.yml`이 그 태그를 배포)와, `main`에서 팀장이 누른 Run workflow(이전 태그로 되돌리기)뿐입니다(`envs/study`의 `release_tag_pattern = "study-v*"`가 `deploy-backend`·`deploy-variant-lead` 신뢰 조건에 이 두 `sub`를 더하고, `deploy-variant-lead`에 `onboarding/*`·`index.html` 쓰기를 더함). 파일럿 배포 워크플로는 2026-11-27부터 꺼 두었고(server SPEC 3.2) 파일럿은 `deploy-local.sh`로 배포합니다. 그 밖의 팀장 역할 신뢰 조건(SPEC 4.6: `main` push 등)은 코드 그대로입니다.
8. **`infra-plan` 역할이 다른 환경의 비밀 헤더 값을 볼 수 있습니다.** SPEC 4.6대로 관리형 ReadOnly를 붙였기 때문에, 한 환경의 `infra-plan` 자격 증명으로 다른 환경의 CloudFront 설정(`GetDistributionConfig`, origin 사용자 지정 헤더 값 포함)과 ALB 규칙(`DescribeRules`)을 조회할 수 있습니다. state 파일 경로는 S3 Deny로 막았지만 이 조회 경로는 남습니다. 이 역할은 팀장이 시작한 PR 실행만 받을 수 있고, 비밀 헤더만으로는 사용자 토큰 검사를 넘지 못해서 위험은 작습니다. 방법: (가) 이대로 두기, (나) ReadOnly를 plan에 필요한 조회만 담은 정책으로 바꾸고 다른 배포의 CloudFront 조회를 Deny(ALB `Describe*`는 리소스 단위로 막을 수 없어 완전히 막으려면 계정 분리 필요). 이 역할은 `infra-ci.yml`(10장 P3)이 생길 때 쓰이므로 그때 결정 1과 함께 정합니다.
9. **`rewrite-index` 함수가 301에서 쿼리를 그대로 다시 붙이지 못합니다.** 같은 이름의 값은 하나만 남고(`?tag=a&tag=b` → `?tag=a`, `multiValue`를 쓰지 않음), 값을 다시 인코딩하지 않아 CloudFront가 디코딩한 값을 넘기면 `&`·`=`가 든 값이 깨질 수 있습니다(`?next=%2Fa%26b` → `?next=/a&b`). 코드는 SPEC 4.4 그대로입니다. 지금 변형들은 같은 이름의 쿼리를 쓰지 않습니다. 방법: (가) 그대로 두기, (나) `multiValue`와 `encodeURIComponent`를 쓰도록 SPEC과 함수를 고치고, CloudFront의 실제 값 형태를 `aws cloudfront test-function`으로 확인하기.
10. **`rewrite-index` 함수는 마지막 경로 조각에 점이 있으면 파일로 봅니다.** `/v/x/v1.2`처럼 점이 든 페이지 경로는 301도 `index.html`도 붙지 않아 404가 납니다. SPEC 4.4 그대로이고, 지금 변형들에는 그런 경로가 없습니다. 방법: (가) 페이지 경로에 점을 쓰지 않는 규칙으로 두기(`editor/variants/AGENTS.md`), (나) 알려진 정적 파일 확장자만 파일로 보도록 함수를 고치기.

## 처음 만들기 체크리스트 (I0, 팀장 PC)

순서대로 하나씩 체크합니다. 먼저 `account`와 `pilot`만 만들고, `study`는 본 연구가 가까워지면 5단계부터 같은 방법으로 만듭니다. apply한 순간부터 환경 비용(환경 하나 월 약 40달러)이 나갑니다.

### 0. 준비

- [ ] AWS CLI 로그인: IAM Identity Center(SSO) 같은 임시 자격 증명을 씁니다. 장기 Access Key는 쓰지 않습니다(루트 `AGENTS.md` 2장). `aws sts get-caller-identity`로 계정을 확인합니다.
- [ ] 리전과 위치 고정: 이 체크리스트의 터미널에서 먼저 실행합니다. 아래 명령은 모두 `$ROOT` 기준으로 폴더를 옮기므로 어느 위치에서 이어서 실행해도 됩니다.

```bash
export AWS_REGION=ap-northeast-2            # CLI 기본 리전이 달라도 서울에 만들고 쓰게
ROOT=$(git rev-parse --show-toplevel)       # 저장소 루트에서 실행
```
- [ ] 도구: Terraform(`.terraform-version`과 같은 버전), Docker, `gh`(GitHub CLI).

### 1. GitHub OIDC `sub` 확인 (apply 전, SPEC 4.6)

- [ ] 저장소의 OIDC `sub` 형식을 바꿉니다.

```bash
gh api -X PUT repos/whomadethis-ysai/whomadethis/actions/oidc/customization/sub \
  -F use_default=false \
  -f 'include_claim_keys[]=repo' -f 'include_claim_keys[]=context' \
  -f 'include_claim_keys[]=event_name' -f 'include_claim_keys[]=actor'
```

- [ ] 임시 브랜치에 아래 워크플로를 push해 실제 `sub`를 로그로 확인합니다(토큰 자체는 출력하지 않음). 확인 뒤 브랜치를 지웁니다.

```yaml
# .github/workflows/oidc-sub.yml (임시 브랜치에만)
on: push
permissions: { id-token: write }
jobs:
  sub:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/github-script@v7
        with:
          script: |
            const t = await core.getIDToken('sts.amazonaws.com');
            core.info(JSON.parse(Buffer.from(t.split('.')[1], 'base64url')).sub);
```

- [ ] 로그의 `sub`가 `repo:whomadethis-ysai@<owner id>/whomadethis@<repo id>:...` 꼴인지 봅니다. 두 숫자를 `envs/pilot/main.tf`와 `envs/study/main.tf`의 `github_owner_id`·`github_repo_id`에 넣습니다(참고: `gh api repos/whomadethis-ysai/whomadethis -q '.owner.id, .id'`와 같아야 함). 형식이 다르면 apply하지 말고 `iam.tf`의 `github_sub_repo`를 먼저 맞춥니다.

### 2. state 버킷 (한 번만)

- [ ] 서울 리전에 버킷을 만들고, 버전 관리와 공개 차단을 켭니다(암호화는 S3 기본 SSE-S3). 이름은 `cowrite-ysai-tfstate`입니다(2026-11-15 만듦). 저장소에 AWS 계정 ID가 들어가지 않게 이름에 계정 ID를 넣지 않았습니다.

```bash
B=cowrite-ysai-tfstate
aws s3api create-bucket --bucket "$B" --region ap-northeast-2 --create-bucket-configuration LocationConstraint=ap-northeast-2
aws s3api put-bucket-versioning --bucket "$B" --versioning-configuration Status=Enabled
aws s3api put-public-access-block --bucket "$B" --public-access-block-configuration BlockPublicAcls=true,IgnorePublicAcls=true,BlockPublicPolicy=true,RestrictPublicBuckets=true
```

- [ ] 비밀 헤더 값이 state에 남으므로, 이 버킷에 접근할 사람은 팀장뿐인지 확인합니다(각 환경의 `infra-plan` 역할은 자기 환경 state만 읽음).

### 3. 값 채우고 PR에 커밋

- [ ] `backend.hcl`의 `bucket`과 `envs/<env>/main.tf`의 `state_bucket_name`에 2단계 버킷 이름을 넣습니다(비어 있으면 plan이 멈춤).
- [ ] 1단계의 `github_owner_id`·`github_repo_id`와 함께 PR로 올립니다.

### 4. 계정 공용 리소스 (`account`, 한 번만)

```bash
cd "${ROOT:?0단계의 ROOT를 먼저 설정}/server/infra/account"
terraform init -backend-config=../backend.hcl
terraform plan -out=account.tfplan     # OIDC 공급자 1개, 예산 1개만 만드는지 확인
terraform apply account.tfplan
```

- [ ] Budgets 콘솔에서 `cowrite-monthly` 예산의 알림 3개(50·80·100%)에 수신 주소가 들어 있는지 확인합니다. 확인 메일이 오면 인증합니다(인증하지 않은 주소로는 알림이 가지 않음). 메일이 없으면 스팸함을 보고, 콘솔에서 수신자를 지웠다 다시 넣어 재발송합니다.

### 5. 환경 (`pilot`)

- [ ] ECR만 먼저 만들고 서버 이미지를 올립니다(태그는 바꿀 수 없으니 한 번만 쓰는 이름).

```bash
cd "${ROOT:?0단계의 ROOT를 먼저 설정}/server/infra/envs/pilot"
terraform init -backend-config=../../backend.hcl
terraform apply -target=module.env.aws_ecr_repository.api        # ECR만

REPO=$(terraform output -raw ecr_repository_url)
aws ecr get-login-password --region ap-northeast-2 | docker login --username AWS --password-stdin "${REPO%%/*}"
docker build --platform linux/amd64 -f ../../../backend/Dockerfile --target api -t "$REPO:bootstrap" ../../../..
docker push "$REPO:bootstrap"
```

- [ ] 전체를 만듭니다. 이미지 주소는 모듈이 ECR 주소와 `main.tf`의 `bootstrap_image_tag`(`bootstrap`)로 만들므로 따로 채울 값이 없습니다(계정 ID가 든 ECR 주소를 저장소에 넣지 않으려는 것). 이미지를 push하기 전에 전체 apply를 하면 서비스가 기동하지 못해 실패합니다. plan에서 `destroy`나 `replace`가 없는지 봅니다. 서비스가 정상 기동할 때까지 기다리므로 몇 분 걸립니다.

```bash
terraform plan -out=env.tfplan
terraform apply env.tfplan
```

- [ ] 실패하면 오류 메시지와 어느 리소스에서 멈췄는지 기록합니다. 고친 뒤에는 저장된 plan이 낡았으므로 `terraform plan -out=env.tfplan`을 다시 만들어 검토하고 `terraform apply env.tfplan`을 합니다(이미 만들어진 것은 그대로 둠).

### 6. 토큰 넣기 (P2 서버 연동 뒤)

처음 만들 때 쓰는 부트스트랩 이미지는 SSM 토큰을 읽지 않습니다(SPEC 10장 P2). 그래서 이 단계는 실제 서버 이미지를 배포할 때 합니다. 그 전에는 인증이 필요한 API가 모두 401입니다. 지금 배포된 서버는 SSM 토큰을 읽습니다.

- [ ] 팀원 토큰을 만들어 해시만 SSM에 넣습니다. 토큰 원문은 각자에게 따로 전하고 저장소나 채팅 기록에 남기지 않습니다(발급 스크립트는 `docs/ROADMAP.md`의 할 일).

```bash
# 토큰 하나 만들기와 해시 (member1~member4, lead 각각)
T=$(python3 -c 'import secrets; print(secrets.token_urlsafe(32))'); echo "$T"
printf %s "$T" | shasum -a 256 | cut -d' ' -f1
# {"<해시>": "member1", ...} 형태의 JSON을 파일로 만든 뒤
aws ssm put-parameter --region ap-northeast-2 --name /cowrite/pilot/member-tokens --type SecureString --overwrite --value file://tokens.json
aws ssm get-parameter --region ap-northeast-2 --name /cowrite/pilot/member-tokens --query Parameter.Version   # 버전이 올라갔는지 확인한 뒤
rm tokens.json
```

### 7. 확인 (10장 I0)

```bash
cd "${ROOT:?0단계의 ROOT를 먼저 설정}/server/infra/envs/pilot"
SITE=$(terraform output -json env | python3 -c 'import json,sys; print(json.load(sys.stdin)["site_url"])')
curl -s -o /dev/null -w "%{http_code}\n" "$SITE/api/v1/health"   # 200
curl -s -o /dev/null -w "%{http_code}\n" "$SITE/"                 # 404 (버킷 목록이 나오면 안 됨)
curl -s -o /dev/null -w "%{http_code}\n" "$SITE/api/v1/me"       # 401 (부트스트랩 이미지는 토큰 없음, P2 뒤에는 토큰으로 200)
dig +short "$(terraform output -json env | python3 -c 'import json,sys; print(json.load(sys.stdin)["alb_dns_name"])')"   # 사설 IP(10.40.x.x)만
terraform plan -detailed-exitcode    # 0 = 차이 없음
```

- [ ] `aws cloudfront test-function`으로 `rewrite-index` 확인(`/v/x/` → `/v/x/index.html`, `/v/x/a` → 301).
- [ ] 예산 알림 수신 테스트(SPEC 10장 I0, 5단계 뒤라 실제 비용이 생긴 상태): Cost Explorer에서 이번 달 실제 비용이 0.01달러를 넘었는지(크레딧이 있으면 크레딧 차감 전 비용) 먼저 확인합니다. 그다음 콘솔에서 금액 1달러, 실제 비용 1% 알림, 같은 수신 주소로 임시 예산을 만듭니다(크레딧이 있으면 이 임시 예산에서만 크레딧·환급을 빼고 계산). 비용 집계는 하루 몇 번 갱신되므로 메일은 몇 시간 뒤에 올 수 있습니다. 메일이 오면 임시 예산을 지웁니다. 메일이 오기 전에는 I0를 끝내지 않습니다.
- [ ] 보안 그룹 규칙 할당량(ALB 그룹의 CloudFront prefix list가 규칙 여러 개를 차지함)에 걸리지 않았는지 확인합니다.
- [ ] 여기까지 통과하면 PR을 합칩니다. `terraform output -json env`의 값은 팀장 PC의 로컬 파일(`env-outputs/pilot.json`, server SPEC 4.7)에 두고 로컬 배포 스크립트가 읽습니다(워크플로가 읽는 시크릿도 함께 갱신, 아래 `STUDY_ENV_OUTPUTS` 설명).

## 본 연구 배포 (study, 팀장 PC)

본 연구 환경(`envs/study`, 사이트 `study.whomadethis.dev`)은 **릴리즈 태그**로 배포합니다(2026-12-01, 루트 `AGENTS.md` 7.7). 주석 태그 `study-vX.Y[.Z]` 하나가 코드와 본 연구 설정 `release/study.env`를 함께 고정하고, 배포는 언제나 그 태그의 `release/deploy-study.sh`가 합니다(서버: 이미지 → 태스크 정의 → 서비스 → health `git_sha` 확인, 화면: 두 변형·온보딩·옛 주소 넘김·루트 페이지 `release/study-root/index.html`). 태그 커밋은 `main`이나 `release/study-*` 브랜치에 있어야 합니다.

| 하려는 것 | 팀장 PC (`deploy-study.sh`, 저장소 밖) | GitHub에서 직접 |
|---|---|---|
| 지금 상태 | `--plan`: 서버 커밋과 그 태그, 최근 태그, 최근 30분 쓰는 사람 | |
| 새 릴리즈 | `--release study-v1.1 [-m 메모] [--commit <sha>]`: 쓰는 사람 확인 → `origin/main`(또는 `release/study-*`의 커밋)에 주석 태그 → push → Actions 따라가기 | `git tag -a study-v1.1 -m … && git push origin study-v1.1` |
| 되돌리기 | `--rollback study-v1.0 [--server \| --site]`: 쓰는 사람 확인 → Run workflow | Actions → deploy-study → Run workflow(`main`, tag, part) |
| Actions가 안 될 때 | `--local study-v1.0 [--server \| --site]`: 태그 worktree에서 같은 스크립트를 팀장 자격 증명으로 | |
| Judge 워커 | `--worker`(예전처럼 `main`에서, `deploy-study-worker.sh`) | |

- 되돌리기는 이전 태그를 그 태그의 코드·설정·스크립트로 다시 배포하는 것입니다. 서버 이미지는 커밋마다 ECR에 남아 있어 다시 빌드하지 않고(새 태스크 정의 리비전, 몇 분), 화면은 그 태그로 다시 빌드합니다. 계약 major가 다른 태그로는 되돌리지 않습니다(화면이 서버 계약을 확인하고 멈춤). 데이터 형식이 바뀐 릴리즈를 되돌릴 때는 먼저 확인합니다.
- 실험 중 `main`에 합친 다른 변경은 새 태그를 달기 전에는 study에 가지 않습니다. 급한 수정은 지금 태그에서 `release/study-v1` 브랜치를 따고(`git switch -c release/study-v1 study-v1.0`), 수정 PR을 그 브랜치로 합친 뒤 `--release study-v1.0.1 --commit <그 브랜치 커밋>`.
- 태그 push 전에 쓰는 사람이 없는지 봅니다(`--release`·`--rollback`이 보여 주고 묻음). Actions는 DynamoDB를 읽지 않으므로 GitHub에서 직접 태그를 push할 때는 `--plan`으로 먼저 봅니다.
- 이 아래의 태스크 정의 명령과 값은 그 스크립트가 쓰는 것입니다(server SPEC 4.7·4.8·5.6).

- **운영 변형:** `junhyun-review`(Chapter v6)와 `rubric-copyright`(결과 v9) 두 개만. 서버 `STUDY_VARIANTS`에 없는 변형은 세션을 만들 수 없습니다(`403 variant_not_allowed`, 기본 `[]` = 아무도 시작 못 함). 변형 사이트도 이 두 개만 올립니다.
- **모델:** `deepseek.v3.2`(us-east-1 온디맨드) 하나. `APP_ENV=study`는 `BEDROCK_MODEL_ID`가 비었거나 `app/model_catalog.py`에 없으면 서버가 시작하지 않고, 렌더 스크립트도 `--bedrock-model-id` 없이 거절합니다. 모델 선택(`--bedrock-model-choices`)은 파일럿 전용이라 거절됩니다. 서버는 이 모델을 카탈로그 리전(us-east-1)으로 부릅니다.
- **Bedrock 권한:** `envs/study/main.tf`의 `bedrock_model_arns`에 `arn:aws:bedrock:us-east-1::foundation-model/deepseek.v3.2` 하나만 넣고 apply했습니다(2026-11-25, study 처음 만들기). 참가자의 AI 요청은 미국(us-east-1)에서 처리되며 동의서에 적습니다. 미리보기 배포 역할은 study에서 만들지 않습니다(`enable_preview_deploy = false`).
- **운영 대시보드의 AI 위젯:** `modules/cowrite-env/dashboard.tf`의 AWS/Bedrock 위젯(호출·오류 수, 응답 시간, 토큰 수)은 `region = var.region`(ap-northeast-2)을 읽습니다. 본 연구 모델은 us-east-1에서 호출되어 지표도 us-east-1에만 쌓이므로, `bedrock_model_id`를 `deepseek.v3.2`로 맞추기만 하면 AI 위젯이 비어 있고 "AI 호출 없음"으로 잘못 읽힐 수 있습니다. 위젯 리전을 모델의 카탈로그 리전에서 정하는 Terraform 변경(인프라 담당)이 들어가기 전까지는 대시보드의 AI 위젯을 보지 말고, us-east-1 CloudWatch의 AWS/Bedrock 지표(ModelId `deepseek.v3.2`)를 직접 확인합니다.
- **Judge 공개(A/B):** 본 연구는 `JUDGE_DISCLOSURE_ENABLED`만으로 Chapter v6 A/B 동의를 받습니다(파일럿의 `JUDGE_STANDARD_PILOT_ENABLED`는 보지 않음). 변형 빌드도 `NEXT_PUBLIC_JUDGE_DISCLOSURE=1`이어야 체크박스가 보입니다. 결과 게시(`scripts.publish_judge`)를 본 연구 테이블에 돌릴 때는 서버와 같은 `APP_ENV=study`, `JUDGE_DISCLOSURE_ENABLED=true`, `BEDROCK_MODEL_ID=deepseek.v3.2`가 필요합니다(`editor/packages/editor-sdk/JUDGE_RUNNER.md`).
- **참가자와 동의(계약 2.26.0):** 참가자 ID는 `userN`이고 팀장이 PC의 `issue-study-tokens.sh`로 토큰을 발급해 해시 맵만 본 연구 SSM에 넣습니다. `--add <계정…>`은 기존 토큰을 모두 두고 새 계정만 더하고(이미 있는 계정은 거절), `--rotate <계정…>`은 그 계정의 토큰만 바꿉니다. 세션은 토큰이 아니라 계정 ID(`M#<member>`) 아래에 저장되므로 토큰을 더하거나 바꿔도 계정과 세션의 연결은 그대로입니다. 맵 전체를 바꾸는 `--replace-all`은 `REPLACE`를 입력해야 합니다(pilot은 `issue-pilot-tokens.sh`, 같은 사용법). 코드와 실제 사람의 대응표는 저장소 밖에 둡니다. 참가자는 공통 진입에서 동의하고 글쓰기 방식을 고릅니다(서버 `PUT /participant/consent`·`/participant/onboarding`, server SPEC 5.15). `REQUIRED_CONSENT_VERSION`(승인된 동의문 버전만)을 넣으면 그 버전에 동의하고 방식을 고르지 않은 참가자는 세션을 만들 수 없고(`403 consent_required`), 고른 방식과 다른 변형으로도 시작하지 못합니다(`403 variant_not_allowed`). 테스트 계정(`STUDY_TEST_MEMBERS`, 기본 `lead`·`member1`–`member4`)은 예외이고 그 세션에는 `is_test`가 붙습니다. 기본 `""`(강제 안 함)라 온보딩 화면이 나오기 전의 지금 흐름은 그대로이고, 화면을 올릴 때 그 화면의 동의문 버전을 넣어 새 리비전을 만듭니다. 동의 철회(기록 삭제) 도구는 아직 없습니다.
- **`STUDY_ENV_OUTPUTS`:** 파일럿의 `PILOT_ENV_OUTPUTS`와 같은 것으로, `terraform -chdir=server/infra/envs/study output -json env`의 출력입니다. 팀장 PC 스크립트는 로컬 파일(저장소 밖 `env-outputs/study.json`)을 읽고, `deploy-study.yml`은 같은 내용의 저장소 시크릿 `STUDY_ENV_OUTPUTS`를 읽습니다(저장소가 공개라 워크플로 로그에 계정 ID·버킷 이름이 찍히지 않게 함. 저장소 변수는 로그에 그대로 찍혀 2026-12-05에 지움. 파일럿의 `PILOT_ENV_OUTPUTS`도 같음). 값을 바꾸면 둘 다 갱신합니다: `cp "$OUT" <팀장 스크립트 폴더>/env-outputs/study.json`, `jq -c . "$OUT" | gh secret set STUDY_ENV_OUTPUTS`(`$OUT`은 아래 블록에서 `terraform output -json env`를 받은 파일. 시크릿은 한 줄 JSON으로 넣어야 로그 가림이 제대로 됨). 계정 ID가 들어 있어 저장소 파일에는 넣지 않습니다.

태스크 정의 만들기(`server/backend`에서, 이미지를 본 연구 ECR에 `:<git sha>`로 push한 뒤):

```bash
cd "${ROOT:?0단계의 ROOT를 먼저 설정}/server/backend"
OUT="$TMPDIR/study-env.json"
terraform -chdir=../infra/envs/study output -json env > "$OUT"     # = STUDY_ENV_OUTPUTS
REPO=$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["task_settings"]["ecr_repository_url"])' "$OUT")
SHA=$(git rev-parse HEAD)
python3 scripts/render_taskdef.py --env study --outputs "$OUT" \
  --image "$REPO:$SHA" --git-sha "$SHA" \
  --bedrock-model-id deepseek.v3.2 \
  --study-variants '["junhyun-review","rubric-copyright"]' \
  --judge-disclosure-enabled true \
  --required-consent-version '' \
  --study-test-members '["lead","member1","member2","member3","member4"]' \
  --research-viewers '[]' > "$TMPDIR/taskdef-study.json"
aws ecs register-task-definition --region ap-northeast-2 --cli-input-json "file://$TMPDIR/taskdef-study.json"
```

- `--study-variants`·`--judge-disclosure-enabled`·`--required-consent-version`·`--study-test-members`는 study 전용이고, study 태스크 정의에만 `STUDY_VARIANTS`·`JUDGE_DISCLOSURE_ENABLED`·`REQUIRED_CONSENT_VERSION`·`STUDY_TEST_MEMBERS` 환경 변수로 들어갑니다(파일럿에 주면 거절. 파일럿 렌더는 이 기능 전과 바이트까지 같음, `tests/test_study.py`). 빼면 각각 `[]`(아무도 시작 못 함), `false`(Judge 동의 받지 않음), `""`(동의 강제 안 함), `["lead","member1","member2","member3","member4"]`(기본 테스트 계정)입니다. Judge 공개를 끄려면 `--judge-disclosure-enabled false`로 새 리비전을 만듭니다.
- 온보딩 화면을 올릴 때는 `--required-consent-version <동의문 버전>`(예: `study-consent-v1`)으로 새 리비전을 만듭니다. 그 버전은 승인된 동의문이어야 합니다: `contract/consent/<버전>.txt`가 승인된 문구이고 그 해시가 `server/backend/app/consent_version.py`의 `APPROVED_CONSENTS`에 있어야 하며, 없으면 `render_taskdef`가 거절하고 서버도 시작하지 않습니다. 지금 승인된 버전은 `study-consent-v1`(SHA-256 `2ca94345…cfa047b`)입니다. 배포 순서: 서버를 이 값 없이 → 두 변형(온보딩 포함)과 루트 안내 페이지 → 이 값을 넣은 서버 새 리비전. 값을 넣으면 참가자는 그 버전에 동의하고 방식을 고른 뒤 고른 방식의 변형으로만 세션을 만들 수 있습니다(server SPEC 5.15). 강제는 세션을 만들 때만 보므로, 켜기 전에 만든 세션은 그대로 이어서 쓰고 제출할 수 있습니다(분석은 이 리비전의 배포 시각과 META `created_at`으로 나눔).
- 승인된 동의문 파일은 참가자가 동의할 수 있게 된 뒤에는 고치지 않습니다. 버전마다 처음 동의가 남아 앞 글에 동의한 참가자가 막히므로, 문구를 바꿀 때는 새 버전(`study-consent-v2.txt`와 두 표)을 만들고 `--required-consent-version`을 그 버전으로 바꾼 새 리비전을 만듭니다.
- `--required-consent-version`을 켠 동안 `--study-variants`에서 참가자가 이미 고른 방식을 빼지 않습니다. 빼면 그 참가자는 어느 변형으로도 세션을 만들 수 없고 같은 버전에서는 방식을 다시 고를 수 없습니다(바꿔야 하면 새 동의 버전).
- `--study-test-members`의 계정(본 연구 토큰 맵의 `lead`·`member*`)은 동의·온보딩 검사를 건너뛰고 그 세션 META에 `is_test: true`가 붙습니다. 세션은 그대로 남고 표시만 됩니다: 코더 시트 `copyright-sessions.csv`는 `is_test` 열(계약 2.26.0 열. 뒤에 계약 2.27.0 열과 점검 S10의 세션 상태 열이 이어지므로 맨 끝 열이 아님, 열 이름으로 찾음)에 표시하므로 `true` 행을 걸러 내고, 연구 대시보드는 `테스트 계정` 코호트로 따로 두고 기본으로 고르지 않습니다. 이 리비전 전에 테스트 계정이 본 연구에서 만든 세션에는 `is_test`가 없으니 `member_id`로도 거릅니다. 참가자 ID(`user<숫자>`)는 이 목록에 넣으면 `render_taskdef`가 거절하고 서버도 시작하지 않습니다.
- 등록한 뒤 서비스 갱신·안정화 대기·health의 `git_sha`·`contract_version`(2.26.0 이상) 확인은 로컬 배포 스크립트가 합니다(server SPEC 3.2의 서버 배포 순서. 꺼 둔 `backend-deploy.yml`과 같은 단계).

## 계정 설정 파일과 비용 감시

- **환경별 비용:** `Project`·`Env` 태그를 비용 할당 태그로 켰습니다(`account/cost.tf` `aws_ce_cost_allocation_tag`, #113). 켠 날 뒤의 비용만 태그로 나뉘고, Cost Explorer에서 `Env`(pilot·study·account)로 묶어 봅니다. 태그가 없는 비용(Route 53 도메인, 세금, 일부 공용 리소스)은 "태그 없음"으로 남습니다.

- `account/terraform.tfvars`(git 제외, `.gitignore`의 `*.tfvars`)에 `budget_alert_emails = ["<받을 주소>"]`를 둡니다. 없으면 plan이 멈춥니다.
- 비용 이상 감지: 새 계정에는 AWS가 `Default-Services-Monitor`와 기본 구독(영향 100달러 **그리고** 40% 이상일 때만 알림)을 만들어 두고, 서비스 단위 모니터는 계정당 하나만 됩니다. 그래서 모니터는 만들지 않고 처음 한 번 가져옵니다: `terraform import aws_ce_anomaly_monitor.services <ARN>`(`aws ce get-anomaly-monitors --region us-east-1`로 확인, ARN에 계정 ID가 있어 코드의 import 블록에 넣지 않음). 우리 구독 `cowrite-daily`가 5달러 이상이면 알립니다. 기본 구독은 그대로 둡니다.
- IAM Access Analyzer(외부 액세스): GitHub OIDC 역할 4개(`deploy-backend`, `deploy-variant-lead`, `infra-plan`, `deploy-preview`)가 "외부에서 맡을 수 있는 역할"로 나오는 것은 설계대로입니다(신뢰 정책의 `sub` 조건이 실제 경계, 4.6). 새 결과가 생기면 확인합니다.

## 응답 헤더

- 변형(`/v/*`, 기본): CSP, `nosniff`, `Referrer-Policy: same-origin`, HSTS(1년, 하위 도메인 포함, preload 없음).
- API(`/api/*`): `nosniff`, HSTS, `Cache-Control: no-store`(앱이 보낸 값을 덮어씀. API 응답은 캐시하지 않음).

## WAF

환경마다 Web ACL `cowrite-<env>-site` 하나를 CloudFront에 붙입니다(월 약 8달러: Web ACL 5 + 규칙 3 × 1 + 100만 요청당 0.6).

| 규칙 | 하는 일 |
|---|---|
| `rate-limit-api` | `/api/*` 요청이 IP당 5분에 `waf_api_rate_limit`(기본 2000)를 넘으면 걸림. 로그인 전 요청에는 서버 한도가 없어서 둠(폭주·요청 비용). 같은 네트워크(연구실)에서 여럿이 쓰면 합산됨. study는 10000(연구실 한 IP에서 v7 기준 약 25명, 1인 5분 최대 약 320건), pilot은 기본값. count 모드 유지(WAF가 막으면 에디터가 자동 복구 없이 멈춤) |
| `aws-ip-reputation` | AWS 관리 규칙 `AWSManagedRulesAmazonIpReputationList`(알려진 봇·스캐너 IP) |
| `aws-common` | AWS 관리 규칙 `AWSManagedRulesCommonRuleSet`. 그중 `SizeRestrictions_BODY`(본문 8 KB 초과)는 항상 Count: 에디터의 이벤트 배치가 자주 8 KB를 넘음(설치 직후 smoke의 70 KB 배치가 이 규칙에 걸리는 것을 확인) |

- `waf_mode = "count"`(기본)는 걸린 요청을 기록만 합니다. 처음 1주는 count로 두고, 콘솔(WAF → Web ACL → Sampled requests, 지표)에서 정상 사용이 걸리는지 본 뒤 `envs/<env>/main.tf`에 `waf_mode = "block"`을 넣어 apply합니다.
- 국가 제한은 넣지 않았습니다(해외 접속자도 막힘. 2026-11-26까지는 GitHub Actions의 배포 확인도 미국에서 왔음).
- WAF 전체 로그(유료)는 켜지 않았고, 샘플 요청과 CloudWatch 지표만 씁니다.
- **메일 알림**(`alarms.tf`): 상태가 바뀔 때(울림·회복)만 메일이 옵니다. 지표 수식(metric math) 경보는 읽는 지표 수만큼 "경보 지표"로 과금되어(계정 무료 10개, 그 뒤 개당 월 0.1달러) 이 세 개가 환경마다 2 + 8 + 1 = 11개, 파일럿·본 연구 합쳐 22개입니다(무료 10개를 넘는 12개, 월 약 1.2달러. 과금 문서 해석 기준이며 Cost Explorer로 확인 전).

| 경보 | 조건 |
|---|---|
| `cowrite-<env>-waf-rate-limit-api` | `rate-limit-api`에 5분 동안 1건 이상 |
| `cowrite-<env>-waf-ip-reputation` | IP 평판 목록에 1시간 동안 20건 이상 |
| `cowrite-<env>-waf-blocked` | 차단 요청이 1시간 동안 50건 이상(block 모드에서 의미 있음. 정상 사용이 막히는지도 확인) |

  `aws-common`은 경보가 없습니다(본문 크기 규칙이 정상 이벤트 배치를 계속 셈). count 모드의 관리 규칙 그룹은 지표를 그룹 안 규칙 이름(`AWSManagedIPReputationList` 등)으로 남겨서 경보가 그 이름들도 함께 더합니다. 메일 구독은 처음 한 번 "Subscription Confirmation" 메일의 링크를 눌러야 동작합니다.

## Judge 워커 (study, 셸 설계 초안 8절)

`envs/study/main.tf`의 `enable_judge_worker = true`가 `modules/cowrite-env/judge_worker.tf`를 켭니다(모듈 기본 `false`, study 밖에서는 변수 검사로 거절).

- **이미지:** `server/backend/Dockerfile --target worker`를 저장소 루트에서 빌드해 API와 같은 ECR에 `worker-<sha>` 태그로 push합니다(API는 `--target api`, 태그 `<sha>`, 이미지 내용은 예전과 같음). Node 24는 python 베이스와 같은 Debian(trixie) 이미지를 digest로 고정합니다.
- **태스크 정의:** `render_taskdef --env study --service judge-worker`(`server/backend/taskdef.judge-worker.template.json`, 512 CPU / 1024 MB, stopTimeout 120, init 프로세스, 포트 없음). `--judge-authorization-id`, `--billable-transport explicitly-approved`, `--judge-prices-file`(이미지 안의 검증 요금표 경로)이 모두 있어야 렌더되고, 기본은 `JUDGE_WORKER_PAUSED=true`라 CONTROL과 상관없이 잡지 않습니다. 렌더에 쓰는 값은 출력 `judge_worker`(태스크 역할, 로그 그룹)입니다. 검증 요금표는 paused여도 시작 때 읽으므로(없으면 종료 2), 팀장 배포 스크립트는 그 파일(`server/backend/judge_worker/prices.verified.json`, M6 선행 조건)이 커밋에 없으면 `--worker`를 거절하고, 등록 전에 빌드한 이미지에서 렌더한 환경으로 `python -m judge_worker --check`(AWS 호출 없음)를 돌립니다. 선택 값 `--judge-per-model-concurrency`(1–8, 기본 2: 모델별 동시 호출), `--judge-session-budget-usd`(10 이하, 기본 1.00), `--judge-daily-cap-usd`(100 이하, 기본 30. CONTROL `daily_cap_usd`가 더 낮으면 그 값)는 줄 때만 환경 변수로 들어갑니다(빼면 렌더 결과가 바이트까지 그대로). 실험 회차 전에 모델·Packet 크기에 맞춰 정합니다(#110).
- **서비스:** Terraform은 desired 0으로 만들고 그 뒤로는 태스크 정의와 desired 수를 보지 않습니다(`ignore_changes`). 팀장 배포 스크립트가 리비전 등록과 desired 수를 정합니다(지금 값을 유지하고 0이면 1. 실험 회차의 정적 조정은 아래 "실험 회차별 태스크 수"). 배포 때 옛 태스크를 먼저 멈춥니다(최소 0 %, 최대 100 %). 공개 서브넷 + 공인 IP, circuit breaker. 안정되지 않으면 스크립트가 desired 0으로 내립니다(첫 배포의 롤백 대상은 일부러 종료하는 bootstrap 리비전). ECS Exec은 켜지 않았습니다: `judge_control`은 팀장 PC에서 돌립니다.
- **권한:** Bedrock은 Judge 두 모델만(Nova 2 Lite 전역 프로필 ARN 3개 + DeepSeek V3.2 us-east-1 1개, `scripts/judge_converse.py` `MODELS`와 같음. 다른 회사 모델 없음, `tests/test_judge_worker_deploy.py`가 검사). S3는 `snapshots/*`·`blobs/*` 읽기와 `blobs/judge/*` 쓰기만, `s3:DeleteObject` 없음(결정 9). DynamoDB는 API와 같은 항목 단위 권한(Scan 없음)과 시계 확인용 `ListTables`.
- **경보(`enable_service_alarms`):** 로그 지표 필터 4개 → 서울 `cowrite-alerts`. `judge-worker-heartbeat`(5분 동안 `worker_heartbeat` 없음, 지표 없음도 울림: 첫 배포 전 desired 0인 동안에도 울림. heartbeat는 큐 주기와 세션 tick 모두에서 최대 1분에 한 번이라 긴 세션 중에도 이어지고, 세션 안에서 멈추면 끊김), `judge-worker-job_closed`(`deadline`·`job_failed`), `judge-worker-budget_daily`(`budget_refused` daily), `judge-worker-alarm`(`alarm` 이벤트). 경보 지표 4개·사용자 지정 지표 4개가 늘어남.
- **워커별 생존 확인(#104, 워커 여러 개):** heartbeat 경보는 모든 워커의 줄을 합쳐 세므로 하나라도 살아 있으면 울리지 않습니다. 그래서 워커마다 따로 봅니다. 워커가 heartbeat마다 `/tmp/judge-heartbeat`의 시각을 갱신하고(`judge_worker/obs.py` `HEARTBEAT_FILE`), 태스크 정의의 컨테이너 health check(30초마다, 3회 실패, 시작 유예 120초)가 이 파일이 180초 넘게 갱신되지 않으면 그 태스크를 비정상으로 보고 ECS가 그 태스크만 교체합니다. M6(11/28)의 heartbeat 간격은 최대 64초였습니다. EventBridge 규칙 `cowrite-study-judge-worker-stopped`가 워커 태스크가 health check 실패나 컨테이너 종료로 멈추면 서울 `cowrite-alerts`로 메일을 보냅니다(배포·축소로 멈춘 태스크는 이유가 달라 보내지 않음). 주제 정책(`account/alerts.tf`)에 EventBridge 발행 권한이 있습니다.
- **켜는 순서:** (1) 워커를 paused(`JUDGE_WORKER_PAUSED=true`)로 배포해 시작만 확인 → (2) `judge_control --pause`로 CONTROL을 멈춘 뒤 `--worker-paused false` 리비전 배포(CONTROL 항목이 없으면 멈춘 것으로 보지 않으므로 먼저 씀) → (3) API에 `--judge-enqueue-enabled true`, test-only 관문은 켠 채(`--judge-enqueue-test-only`를 빼거나 `true`, 서버 기본 `JUDGE_ENQUEUE_TEST_ONLY=true`) → (4) 합성 세션 유료 실측 M6(별도 승인, `server/backend/scripts/m6/judge-m6-run.sh`가 큐 확인 → resume → 측정 → pause) → (5) 결과 확인 뒤 `judge_control --resume` → API를 `--judge-enqueue-test-only false`로 다시 배포(참가자 v7 열기) → 변형 v7 배포 → v6 철회. 워커보다 enqueue를 먼저 켜지 않고, test-only 관문은 M6가 끝나기 전에 끄지 않습니다.
  - enqueue가 꺼져 있으면 v7 세션이 `400 judge_disabled`라 실측을 할 수 없고, `JUDGE_WORKER_PAUSED=true` 워커는 CONTROL과 상관없이 잡지 않으므로 (2)–(3)이 실측보다 먼저입니다.
  - **test-only 관문(#99 검토):** `JUDGE_ENQUEUE_ENABLED=true`이고 `JUDGE_ENQUEUE_TEST_ONLY=true`인 동안 v7 세션을 만들 수 있는 것은 `STUDY_TEST_MEMBERS` 계정(META `is_test`)뿐이고, 다른 계정은 v7 요청이 `400 judge_disabled`입니다. 동결 때도 `is_test`가 아닌 세션의 JOB은 큐에 넣지 않습니다(`worker_expected=false`, deadline에 `worker_disabled`). 참가자 화면이 아직 v6여도 신규 등록과 큐를 모두 테스트 범위로 묶어 두는 것입니다.
  - M6 스크립트는 resume 전에 두 번(세션을 만들기 전과 resume 바로 전) 큐의 모든 포인터를 보고 `is_test`가 아닌 세션이 하나라도 있으면 묻지 않고 멈춥니다(`m6_stats.py --check-queue`). 만든 세션이 `is_test`가 아니어도 멈춥니다.
  - **Judge 방법(계약 2.30.0, #125):** B6(`judge-b6-pnoexample-2x2`)를 켤 때는 워커 먼저, API 나중입니다. (a) 이 커밋 이후의 워커 이미지를 배포하고 `python -m judge_worker --check` 출력의 `methods`에 `judge-b6-pnoexample-2x2`와 `b6_vendor`가 있는지 확인합니다(팀장 배포 스크립트 `--worker`가 확인하고, 없으면 멈춤). B6 실제 크기 Packet의 최악 예약이 세션당 약 1.11달러라 워커는 `--judge-session-budget-usd 1.50`으로 렌더합니다. (b) 그다음 API를 `--judge-method judge-b6-pnoexample-2x2`로 배포합니다. 방법은 새로 동결하는 JOB에만 적용되고, 이미 만든 V1 JOB은 V1로 끝납니다. 순서를 거꾸로 하면 예전 워커가 B6 JOB을 잡고 호출 없이 `job_binding` → `job_failed`로 닫습니다.
  - **Judge 방법 되돌리기:** 거꾸로 합니다. (a) API를 V1(`--judge-method` 뺌)이나 `--judge-enqueue-enabled false`로 다시 배포합니다. (b) 큐와 처리 중인 B6 JOB이 게시되거나 닫힐 때까지 기다립니다(`judge_control --show`의 `method`, 최대 deadline 300초). (c) 그 뒤에 워커 이미지를 되돌립니다.
  - **실패·중단 시 원복:** 스크립트가 CONTROL을 다시 pause하고(실패하면 한 번 더) `judge_control --show`로 `paused=yes`를 확인한 뒤 `rollback.txt`를 씁니다. 팀장은 CONTROL을 paused로 둔 채 API를 `--judge-enqueue-enabled false`로 다시 배포합니다(`--judge-enqueue-test-only`는 true 그대로). 이미 큐에 있는 합성 세션의 JOB은 deadline에 닫히고, 합성 세션은 `cleanup.txt`로 지웁니다.
- **Emulator 리허설:** `.emulator/run.sh`(팀장 PC 전용)로 apply·destroy를 확인합니다. 실제 AWS plan·apply는 팀장이 합니다.

## 실험 회차별 태스크 수 (study, 정적 조정, #104)

오토스케일링은 쓰지 않습니다. 실험이 정해진 시간에 묶음으로 진행되어, 부하를 보고 몇 분 뒤 늘리는 방식보다 회차 전에 미리 늘려 두는 것이 맞습니다(SPEC 4.10).

- Terraform은 API·워커 서비스의 desired 수를 만들 때만 정하고 무시합니다(`ignore_changes`). 그래서 늘린 상태에서 `terraform apply`를 해도 되돌아가지 않고, 팀장 배포 스크립트도 지금 수를 유지합니다.
- 회차 전: 팀장 PC의 `scale-study.sh up <API 수> <워커 수>`(저장소 밖, 배포 스크립트 옆). 두 서비스가 안정될 때까지 기다리고 정상 대상 수를 확인합니다. 상한은 API 8, 워커 16(Nova 분당 호출 한도).
- 회차 뒤: `scale-study.sh down`(둘 다 1로). 최근 15분 동안 ALB 요청이 있었거나(health check는 세지 않음) Judge 큐 포인터가 남아 있으면 멈춥니다(`--force`로 무시). 워커 수는 CONTROL `paused`와 별개입니다.
- 인자 없이 실행하면 지금 상태(desired·running·정상 대상 수, CONTROL·큐, 최근 요청 수)만 보여 줍니다.
- 인원별 수는 이슈 #104의 식(API ⌈동시 인원 × 62 ÷ 600⌉(약 0.103배), 워커는 제출이 흩어진 정도에 따라 동시 인원 × 0.13–0.35)을 따릅니다. M6 실측값(Judge 호출 시간)이 나오면 다시 계산합니다.

## 서버 경보 (study)

`envs/study/main.tf`의 `enable_service_alarms = true`(모듈 기본 `false`, 파일럿은 끔)가 서버 경보 3개를 만들고, 서울(`ap-northeast-2`)의 SNS `cowrite-alerts`로 메일을 보냅니다. 울릴 때와 회복될 때 한 번씩 옵니다. 운영 대시보드 맨 위 "서버 경보" 위젯에도 나옵니다.

| 경보 | 조건 | 이유 |
|---|---|---|
| `cowrite-study-api-5xx` | ALB `HTTPCode_Target_5XX_Count` + `HTTPCode_ELB_5XX_Count`가 5분 합계 3건 이상 | 참가자가 적어 한 건은 일시 오류일 수 있고, 5분에 3건이면 계속되는 문제. ELB 5xx는 응답하는 태스크가 없을 때(502·503·504). AI 실패(502)도 여기에 들어가서 Bedrock 장애 때는 `llm-failed`와 함께 옴 |
| `cowrite-study-api-unhealthy` | 대상 그룹 `HealthyHostCount` 최솟값 < 1이 최근 3분 중 2분(1분 단위). 지표가 없으면 울리지 않음(`notBreaching`) | 평소 태스크가 1개라 정상 대상이 0이면 서비스가 멈춘 것(회차 중 늘린 동안에는 전부 죽어야 울림. 늘릴 때는 `scale-study.sh`가 정상 대상 수를 확인). 배포는 새 태스크가 정상이 된 뒤 옛 태스크를 내리므로 울리지 않음. 태스크가 한 번만 죽어도 대체 태스크가 정상이 될 때까지(배치·이미지 받기·시작·health 2×15초, 대략 1.5~2.5분) 2분을 넘기면 울림(정상 동작). 재시작 반복·health 실패도 잡음. ALB가 요청이 있을 때만 지표를 보낼 수 있어 지표 없음은 울리지 않게 둠(태스크가 떠 있는데 비정상이면 0이 보고되어 울리고, 요청 중 태스크가 없으면 `api-5xx`의 ELB 503이 잡음). 대시보드 "ALB 정상 대상 (최소)"가 새벽에도 끊기지 않는 것을 확인하면 `breaching`으로 바꿔도 됨. ECS `RunningTaskCount`는 Container Insights(유료)가 있어야 해서 ALB 지표를 씀 |
| `cowrite-study-llm-failed` | 로그 지표 `CoWrite/study` `AiRequestFailed`가 5분 합계 2건 이상 | AI 버튼 실패는 연구 진행에 바로 영향. 한 참가자가 5분에 여러 번 누르지 않으므로 2건이면 우연보다 장애(시간 초과·한도 초과·모델 오류) 쪽. 드물게 실패 1건이 같은 `request_id` 재시도(네트워크 오류, 사용자가 다시 보냄)로 저장된 502를 다시 받아 2건으로 세어져 울릴 수 있음 |

- **AI 실패 지표:** 서버는 `llm_error`를 따로 로그에 남기지 않습니다. 대신 로그 그룹 `/ecs/cowrite-study-api`의 uvicorn 접근 로그(`INFO:     <ip>:<port> - "POST /api/v1/sessions/<sid>/ai HTTP/1.1" 502 Bad Gateway`)를 지표 필터 `"POST /api/v1/sessions/" "/ai HTTP/" "502 Bad Gateway"`로 셉니다. 이 경로의 502는 `llm_error`(시간 초과·한도 초과·모델 오류, 이미 실패한 요청의 재시도)뿐입니다(`app/routes/ai.py`). 로그 줄에는 `error_code`가 없으므로 원인은 DynamoDB의 REQ(`status = failed`, `error_code`)나 us-east-1의 AWS/Bedrock 지표(ModelId `deepseek.v3.2`)에서 봅니다.
- **원인까지 메일에 담으려면(서버 변경, 아직 안 함):** `app/routes/ai.py`의 `_fail` 마지막 `raise` 앞에 `log.warning("llm_error code=%s model=%s latency_ms=%d", code, model_id, latency_ms)` 한 줄(모듈에 `log = logging.getLogger(__name__)`, `research.py`와 같은 방식)을 넣으면 필터를 `"llm_error code="`로 바꾸고 `code`별로 셀 수 있습니다. 글 내용·토큰은 들어가지 않습니다(`server/AGENTS.md`).
- **비용:** 경보 지표 4개(5xx 경보가 지표 2개를 읽음) × 월 0.1달러 = 월 0.4달러(WAF 경보가 이미 무료 10개를 넘음), 로그 필터의 사용자 지정 지표 1개 월 0.3달러(계정 사용자 지정 지표가 10개 미만이면 무료). 합계 월 0.4~0.7달러(과금 문서 해석 기준, Cost Explorer로 확인 전). 필터 자체와 SNS 메일(월 1,000건)은 무료.
- **apply 순서:** `account`를 먼저 apply해 서울 주제를 만들고(받는 주소로 온 "Subscription Confirmation"을 다시 한 번 눌러야 함. us-east-1 주제와 따로임), 그다음 `envs/study`를 apply합니다. 거꾸로 하면 study plan이 주제를 찾지 못해 멈춥니다.

## 사이트 주소 (도메인)

- 도메인 `whomadethis.dev`는 Route 53 콘솔에서 샀습니다(2026-11-15, 자동 갱신). 등록할 때 만들어진 공개 호스팅 영역 `whomadethis.dev`를 Terraform이 읽기만 합니다. 도메인과 호스팅 영역은 Terraform 밖에 둡니다: 등록자 개인정보를 코드·state에 넣지 않고, `destroy`가 도메인을 놓아 버리지 않게 하려는 것입니다.
- 환경마다 `envs/<env>/main.tf`의 `site_domain`(`pilot.whomadethis.dev`, 본 연구는 만들 때 `study.whomadethis.dev`)을 정하면 `domain.tf`가 인증서(CloudFront용이라 `us-east-1`, provider `aws.us_east_1`)·검증 레코드·A/AAAA 별칭을 만들고 CloudFront에 주소를 붙입니다. 기존 `*.cloudfront.net` 주소(output `cloudfront_url`)도 계속 동작합니다.
- 주소를 바꾸면 `terraform output -json env`를 팀장 PC의 `env-outputs/pilot.json`과 시크릿 `PILOT_ENV_OUTPUTS`에 다시 넣습니다(로컬 배포 스크립트의 health·경로 확인이 `site_url`을 씀). 브라우저에 저장된 로그인은 주소별이라 새 주소에서 토큰을 한 번 다시 넣습니다.

## 파일럿 환경 지우기 (최종 에디터를 정한 뒤, SPEC 6.4)

기록이 더 들어오지 않게 막은 뒤 마지막 export를 하고 지웁니다.

1. 파일럿 배포를 멈춥니다: 팀장의 로컬 배포 스크립트(`deploy-local.sh`, 미리보기 `--preview` 포함)로 파일럿에 더 배포하지 않고, 진행 중인 배포가 끝났는지 확인합니다. GitHub Actions 배포 워크플로가 계속 꺼져 있는지도 `gh workflow list --all`로 확인합니다(2026-11-27에 꺼 둠, server SPEC 3.2).
2. `envs/pilot/main.tf`의 `module "env"`에 `table_deletion_protection = false`를 넣고 apply해 파일럿 테이블의 삭제 보호만 끕니다(모듈 기본값은 `true`, 본 연구 환경은 그대로). 이 apply는 서비스 태스크 수를 1로 되돌리므로 API를 멈추기 전에 합니다.
3. API를 멈춥니다: `aws ecs update-service --cluster cowrite-pilot --service cowrite-pilot-api --desired-count 0` 후 실행 중인 태스크가 0개가 될 때까지 확인합니다. 이 뒤로는 apply하지 않습니다.
4. 마지막 export를 하고, 데이터 버킷의 현재 객체 전체(`snapshots/`, `blobs/`, `verification/`, `research/`)도 함께 내려받습니다(`aws s3 sync`). export는 64 KB 넘는 AI 원문·payload를 blob 참조(`*_s3_key`, 해시)로만 남기므로, blob 사본 없이는 원문을 되살릴 수 없습니다. 팀이 보관 여부를 정하고, 보관본에서 참조 blob이 모두 있고 해시가 맞는지 확인한 뒤에 다음 단계로 갑니다.
5. 데이터·사이트·설정 버킷을 버전까지 비웁니다(비어 있지 않으면 지워지지 않음).
6. ECR 저장소(`cowrite-pilot-api`)의 이미지를 모두 지웁니다(`aws ecr batch-delete-image`, 정리 규칙이 없어 이미지가 모두 남아 있음).
7. `cd envs/pilot && terraform destroy`. 비밀 헤더는 복구 기간 0일이라 같은 이름으로 다시 만들 수 있습니다.

## 검사 (AWS 없이)

`server/infra`를 바꾼 PR에서는 CI(`.github/workflows/check.yml`의 `infra` job)가 아래 세 가지를 같은 순서로 돌립니다.

```bash
cd server/infra
terraform fmt -check -recursive
for d in account envs/pilot envs/study; do (cd $d && terraform init -backend=false && terraform validate); done
node --test modules/cowrite-env/tests/rewrite-index.test.mjs
```

provider lock 파일은 세 곳(`account/`, `envs/pilot/`, `envs/study/`)마다 두 플랫폼으로 만듭니다: `terraform providers lock -platform=linux_amd64 -platform=darwin_arm64`.
