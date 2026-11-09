# server/infra (Terraform, 팀장 관리)

AWS 인프라입니다. 설계는 `server/docs/SPEC.md` 3.2(배포 방식)와 4장(인프라 계약)이고, 이 폴더는 그 설계를 그대로 옮긴 코드입니다. 에이전트는 요청이 없으면 고치지 않습니다.

**상태:** 코드만 있고 아직 AWS에 만든 적이 없습니다(`plan`·`apply` 전). `terraform validate`와 함수 테스트만 확인했습니다.

## 구성도

SPEC 4.1의 구성을 이 폴더의 코드 기준으로 그린 것입니다. 코드를 바꾸면 그림도 함께 고칩니다. `pilot`과 `study`는 가운데 "환경 한 벌" 구성을 각각 한 벌씩 가집니다(서울 리전 `ap-northeast-2`, 이름은 `cowrite-<env>-…`).

![CoWrite AWS 구성: CloudFront, 내부 ALB, Fargate와 데이터 저장소, 배포 경로](docs/cowrite-aws-architecture.drawio.svg)

그림 파일 `docs/cowrite-aws-architecture.drawio.svg`는 draw.io로 열어 바로 고칠 수 있습니다(다이어그램 원본이 파일 안에 들어 있음). 고친 뒤에는 `drawio -x -f svg -e -b 10 -o docs/cowrite-aws-architecture.drawio.svg docs/cowrite-aws-architecture.drawio.svg`처럼 같은 이름으로 다시 내보냅니다.

### 요청 흐름

- 서버는 NAT 없이 공인 IP로 AWS 서비스를 호출합니다. 들어오는 요청은 ALB에서 온 8000번만 허용합니다.
- 비밀 헤더 값은 Terraform이 만들어 CloudFront origin 설정과 Secrets Manager에 같은 값으로 넣습니다.
- 사이트 버킷은 공개하지 않고, 이 환경의 CloudFront만 OAC로 읽습니다.

### 환경과 배포 경로

- 인프라를 만들고 바꾸는 것(`apply`)은 팀장 PC에서만 합니다. GitHub Actions는 만들어진 인프라 위에 서버 이미지와 변형 화면을 올리고, plan만 봅니다.
- 정상 배포의 새 태스크 정의는 GitHub Actions가 등록하고, Terraform은 서비스가 어느 태스크 정의를 쓰는지만 무시합니다(`aws_ecs_service.api`의 `ignore_changes = [task_definition]`). 처음 태스크 정의(`aws_ecs_task_definition.bootstrap`) 자체는 계속 Terraform이 관리하므로, `bootstrap_image` 같은 입력을 바꾸면 apply가 새 리비전을 만듭니다. 다만 서비스는 그 리비전으로 바뀌지 않습니다.
- 두 환경은 같은 조건으로 같은 GitHub 이벤트를 받습니다. 어떤 이벤트가 어느 환경에 배포할지는 배포 워크플로를 만들 때 정합니다(아래 결정 7). 팀원별 변형 배포 역할은 아직 없습니다.

## 환경 두 개

같은 코드(`modules/cowrite-env`)로 서로 분리된 환경 두 벌을 만듭니다. 테이블, 버킷, 서버, CloudFront 주소, 비밀 헤더, 역할이 모두 따로입니다. 예외: 각 환경의 `infra-plan` 역할은 관리형 ReadOnly라서 계정 전체 리소스의 설정(두 환경 모두)을 볼 수 있습니다. 연구 데이터(모든 환경의 데이터 버킷 객체와 DynamoDB 항목)와 다른 환경의 SSM 토큰 해시 읽기(경로 단위 조회 `GetParametersByPath` 포함)는 막혀 있고, S3 객체는 자기 환경 state 파일만 읽을 수 있습니다(다른 객체 읽기는 명시적 Deny). 다만 다른 환경의 비밀 헤더 값은 CloudFront·ALB 설정 조회로 여전히 보입니다(아래 결정 8). 두 기간이 겹칠 수 있어서, 파일럿에서 무엇을 바꿔도 본 연구 환경은 바뀌지 않게 하려는 구조입니다.

| 환경 | 폴더 | 쓰는 사람 | 이름 예 |
|---|---|---|---|
| 파일럿 `pilot` | `envs/pilot/` | 팀원: 변형을 서로 써 보고 최종 에디터를 고름. 최종 에디터를 정하면 지움(SPEC 6.4, 아래 "파일럿 환경 지우기") | `cowrite-pilot` 테이블 |
| 본 연구 `study` | `envs/study/` | 참여자: 최종 에디터로 실제 연구 | `cowrite-study` 테이블 |

계정에 하나만 있는 것(GitHub OIDC 공급자, 계정 전체 월 예산)은 `account/`에서 한 번만 만듭니다.

## 파일

| 파일 | 내용 (SPEC) |
|---|---|
| `backend.hcl` | state 버킷 이름(세 곳이 함께 씀). 커밋함 |
| `account/main.tf` | GitHub OIDC 공급자, state `cowrite/account.tfstate` |
| `account/budget.tf` | 계정 전체 월 예산 100달러, 50·80·100% 이메일 알림 (4.10) |
| `envs/<env>/main.tf` | 그 환경의 값(커밋함, 빈 값은 아직 안 정한 것)과 state `cowrite/<env>.tfstate`, provider 버전 고정 (4.9) |
| `modules/cowrite-env/` | 환경 하나의 리소스. 이름은 모두 `cowrite-<env>-…` |
| ├ `network.tf` | VPC(파일럿 10.40/16, 본 연구 10.41/16), 서브넷(퍼블릭 2, 프라이빗 2), 인터넷 게이트웨이, 보안 그룹. NAT 없음 (4.2, 4.5) |
| ├ `storage.tf` | 사이트·설정·데이터 버킷, DynamoDB `cowrite-<env>` (4.2) |
| ├ `secrets.tf` | 비밀 헤더(`X-Origin-Verify`), 토큰 SSM 파라미터 `/cowrite/<env>/member-tokens` (4.2, 4.5) |
| ├ `alb.tf` | 내부 ALB, 비밀 헤더가 맞을 때만 전달하고 나머지는 403 (4.5) |
| ├ `ecs.tf` | ECR, 로그, ECS 클러스터·서비스, 처음 태스크 정의 (3.2, 4.10) |
| ├ `edge.tf` | CloudFront, `rewrite-index` 함수, 응답 헤더(CSP), VPC origin, 사이트 버킷 정책 (4.3, 4.4) |
| ├ `iam.tf` | ECS 역할 2개, 팀장 역할 3개(`deploy-backend`, `infra-plan`, `deploy-variant-lead`) (4.6) |
| ├ `outputs.tf` | GitHub Actions 변수로 등록할 값 |
| └ `functions/rewrite-index.js`, `tests/` | CloudFront 함수와 단위 테스트 (4.4) |

값 파일을 커밋하는 이유: 비밀 값이 없고(비밀 헤더는 Terraform이 만들고, 토큰은 SSM에 손으로 넣음), CI의 plan에도 필요하고, 바꿀 때 PR 리뷰와 이력이 남습니다.

팀원별 배포 역할(`deploy-variant-<팀원>`)은 아직 없습니다. 변형 이름과 팀원 prefix를 맞추는 방법을 먼저 정해야 합니다(4.6 "재설계 필요").

## 팀장 결정이 필요한 것 (SPEC과 다르게 해야 할 수 있는 부분)

SPEC대로 두고 코드는 바꾸지 않았습니다. 정하면 SPEC과 코드를 함께 고칩니다.

1. **`infra-plan` 역할로는 지금 plan이 끝나지 않습니다.** SPEC 4.6은 "ReadOnly + state 버킷 읽기"인데, `use_lockfile = true`라 plan이 잠금 파일(`cowrite/<env>.tfstate.tflock`)을 쓰고 지워야 하고, 비밀 헤더 값을 새로 읽느라 `secretsmanager:GetSecretValue`도 필요합니다(관리형 ReadOnly에 없음). 방법: (가) 이 두 권한만 좁게 더하기, (나) `infra-ci.yml`에서 `plan -lock=false -refresh=false`로 돌리기(정확도는 낮아짐). 이 역할은 `infra-ci.yml`(10장 P3)이 생길 때 쓰입니다.
2. **`sdk-allowlist.yml`에 읽기 권한이 없습니다.** SPEC 4.6의 `deploy-variant-lead`는 Put/Delete뿐인데, allowlist에 해시를 "추가"하려면 `config/_sdk/allowlist.json`을 먼저 읽어야 합니다. 방법: (가) `config/_sdk/*` 읽기만 더하기, (나) 해시마다 파일 하나(`config/_sdk/allowlist/<hash>`)로 저장 방식을 바꾸기.
3. **(정함) 처음 태스크 정의에 쓸 이미지:** 서버 `Dockerfile`(`server/backend/Dockerfile`)을 P2보다 먼저 만들어 씁니다. ECR만 먼저 apply → 이미지 push → 전체 apply 순서입니다(아래 "처음 만들기"). 서비스는 정상 기동을 기다리므로(`wait_for_steady_state`) health에 응답하지 않는 이미지면 첫 apply가 실패합니다.
4. **provider 버전 고정 표기:** SPEC 4.9는 "마이너로 고정(예: `~> 6.71`)"인데 `~> 6.71`은 6.x 전체를 허용합니다. 코드는 마이너 고정 뜻대로 `~> 6.72.0`을 썼습니다. SPEC 예시만 고치면 됩니다.
5. **CSP가 막는 범위가 SPEC 4.3의 설명보다 좁습니다.** CSP(`connect-src`, `img-src`, `form-action`)는 fetch·이미지·폼 전송은 막지만 **페이지 이동**은 막지 못합니다. 변형 코드가 `location.href = "https://외부/?t=" + 토큰`처럼 이동하면 브라우저에 저장된 토큰이 외부로 나갈 수 있습니다. 코드는 SPEC의 CSP 문자열 그대로이고, 브라우저 설정만으로는 이동을 막을 방법이 없습니다. 파일럿은 팀원끼리라 감수할 수도 있지만, **본 연구 환경은 참여자 토큰이 걸려 있어 참여자를 받기 전에 정해야 합니다.** 방법: (가) 본 연구 환경에는 팀장이 리뷰한 최종 에디터만 올리고(변형 push 배포 없음) 위험을 문서로 남기기, (나) 토큰을 변형 코드가 읽지 못하는 구조로 바꾸기(예: 별도 origin의 인증 페이지 + 변형은 sandbox iframe, SDK 구조가 바뀌는 큰 일).
6. **월 예산 100달러는 두 환경을 합친 금액입니다.** 환경 하나가 월 약 40달러라, 둘 다 켜 두면 기본 비용만 약 80달러여서 50%·80% 알림이 매달 울릴 수 있습니다. 금액을 올릴지, 그대로 둘지 정합니다(`account/budget.tf`).
7. **어떤 GitHub 이벤트가 어느 환경에 배포할지:** 지금 두 환경의 팀장 역할은 같은 조건(SPEC 4.6: `main` push 등)입니다. 본 연구 환경은 수동 배포(`workflow_dispatch`)로만 바꾸는 식으로, 배포 워크플로(10장 P3)를 만들 때 정합니다.
8. **`infra-plan` 역할이 다른 환경의 비밀 헤더 값을 볼 수 있습니다.** SPEC 4.6대로 관리형 ReadOnly를 붙였기 때문에, 한 환경의 `infra-plan` 자격 증명으로 다른 환경의 CloudFront 설정(`GetDistributionConfig`, origin 사용자 지정 헤더 값 포함)과 ALB 규칙(`DescribeRules`)을 조회할 수 있습니다. state 파일 경로는 S3 Deny로 막았지만 이 조회 경로는 남습니다. 이 역할은 팀장이 시작한 PR 실행만 받을 수 있고, 비밀 헤더만으로는 사용자 토큰 검사를 넘지 못해서 위험은 작습니다. 방법: (가) 이대로 두기, (나) ReadOnly를 plan에 필요한 조회만 담은 정책으로 바꾸고 다른 배포의 CloudFront 조회를 Deny(ALB `Describe*`는 리소스 단위로 막을 수 없어 완전히 막으려면 계정 분리 필요). 이 역할은 `infra-ci.yml`(10장 P3)이 생길 때 쓰이므로 그때 결정 1과 함께 정합니다.
9. **`rewrite-index` 함수가 301에서 쿼리를 그대로 다시 붙이지 못합니다.** 같은 이름의 값은 하나만 남고(`?tag=a&tag=b` → `?tag=a`, `multiValue`를 쓰지 않음), 값을 다시 인코딩하지 않아 CloudFront가 디코딩한 값을 넘기면 `&`·`=`가 든 값이 깨질 수 있습니다(`?next=%2Fa%26b` → `?next=/a&b`). 코드는 SPEC 4.4 그대로입니다. 지금 변형들은 같은 이름의 쿼리를 쓰지 않습니다. 방법: (가) 그대로 두기, (나) `multiValue`와 `encodeURIComponent`를 쓰도록 SPEC과 함수를 고치고, CloudFront의 실제 값 형태를 `aws cloudfront test-function`으로 확인하기.
10. **`rewrite-index` 함수는 마지막 경로 조각에 점이 있으면 파일로 봅니다.** `/v/x/v1.2`처럼 점이 든 페이지 경로는 301도 `index.html`도 붙지 않아 404가 납니다. SPEC 4.4 그대로이고, 지금 변형들에는 그런 경로가 없습니다. 방법: (가) 페이지 경로에 점을 쓰지 않는 규칙으로 두기(`editor/variants/AGENTS.md`), (나) 알려진 정적 파일 확장자만 파일로 보도록 함수를 고치기.

## 처음 만들기 (I0, 팀장 PC)

1. **(apply 전)** GitHub 저장소의 OIDC `sub` 형식을 바꾸고(`include_claim_keys = ["repo", "context", "event_name", "actor"]`), 임시 워크플로로 실제 `sub`를 확인합니다(4.6). 확인한 불변 ID를 `envs/<env>/main.tf`의 `github_owner_id`·`github_repo_id`에 넣습니다.
2. state 버킷을 손으로 만듭니다(서울 리전, 버전 관리·암호화 켜고 공개 차단). 비밀 헤더 값이 state에 남으므로 접근을 팀장과 각 환경의 `infra-plan` 역할(자기 환경 state만 읽기)로 제한합니다.
3. 버킷 이름을 `backend.hcl`의 `bucket`과 `envs/<env>/main.tf`의 `state_bucket_name`에 넣고 PR로 올립니다. 비어 있으면 plan이 멈춥니다.
4. 계정 공용 리소스(한 번만):

```bash
cd server/infra/account
terraform init -backend-config=../backend.hcl
terraform apply
```

5. 환경마다(먼저 `pilot`, 본 연구가 가까워지면 `study`): ECR 저장소만 먼저 만들고, 서버 이미지를 올린 뒤 전체를 만듭니다.

```bash
cd server/infra/envs/pilot
terraform init -backend-config=../../backend.hcl
terraform apply -target=module.env.aws_ecr_repository.api        # ECR만 (bootstrap_image는 비어 있어도 됨)

# 서버 이미지 빌드·push (태그는 바꿀 수 없으니 한 번만 쓰는 이름으로)
REPO=$(terraform output -raw ecr_repository_url)
aws ecr get-login-password --region ap-northeast-2 | docker login --username AWS --password-stdin "${REPO%%/*}"
docker build --platform linux/amd64 -t "$REPO:bootstrap" ../../../backend
docker push "$REPO:bootstrap"

# main.tf의 bootstrap_image = "<REPO>:bootstrap" 으로 채운 뒤 전체
terraform plan -out=env.tfplan
terraform apply env.tfplan
```

6. SSM `/cowrite/<env>/member-tokens`에 토큰 해시 JSON을 직접 넣습니다(Terraform은 이 값을 덮어쓰지 않음).
7. `terraform output env`의 값을 GitHub Actions 변수로 등록합니다.
8. 확인(10장 I0): CloudFront `/api/v1/health` 200, ALB 주소가 사설 IP로만 풀리는지, 보안 그룹 규칙 할당량, 예산 알림 메일 수신, `aws cloudfront test-function`으로 `rewrite-index` 확인, 첫 배포 후 `terraform plan`에 차이가 없는지.

## 파일럿 환경 지우기 (최종 에디터를 정한 뒤, SPEC 6.4)

기록이 더 들어오지 않게 막은 뒤 마지막 export를 하고 지웁니다.

1. 파일럿으로 배포하는 GitHub Actions 워크플로를 멈추고, 진행 중인 실행이 끝났는지 확인합니다.
2. `envs/pilot/main.tf`의 `module "env"`에 `table_deletion_protection = false`를 넣고 apply해 파일럿 테이블의 삭제 보호만 끕니다(모듈 기본값은 `true`, 본 연구 환경은 그대로). 이 apply는 서비스 태스크 수를 1로 되돌리므로 API를 멈추기 전에 합니다.
3. API를 멈춥니다: `aws ecs update-service --cluster cowrite-pilot --service cowrite-pilot-api --desired-count 0` 후 실행 중인 태스크가 0개가 될 때까지 확인합니다. 이 뒤로는 apply하지 않습니다.
4. 마지막 export를 하고, 데이터 버킷의 현재 객체 전체(`snapshots/`, `blobs/`, `verification/`)도 함께 내려받습니다(`aws s3 sync`). export는 64 KB 넘는 AI 원문·payload를 blob 참조(`*_s3_key`, 해시)로만 남기므로, blob 사본 없이는 원문을 되살릴 수 없습니다. 팀이 보관 여부를 정하고, 보관본에서 참조 blob이 모두 있고 해시가 맞는지 확인한 뒤에 다음 단계로 갑니다.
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
