# server/infra (Terraform, 팀장 관리)

AWS 샌드박스 인프라입니다. 설계는 `server/docs/SPEC.md` 3.2(배포 방식)와 4장(인프라 계약)이고, 이 폴더는 그 설계를 그대로 옮긴 코드입니다. 에이전트는 요청이 없으면 고치지 않습니다.

**상태:** 코드만 있고 아직 AWS에 만든 적이 없습니다(`plan`·`apply` 전). `terraform validate`와 함수 테스트만 확인했습니다.

## 파일

| 파일 | 내용 (SPEC) |
|---|---|
| `versions.tf` | Terraform·provider 버전, S3 backend, 기본 태그 (4.9) |
| `variables.tf` | 아직 정하지 않은 값 (11장) |
| `network.tf` | VPC, 서브넷(퍼블릭 2, 프라이빗 2), 인터넷 게이트웨이, 보안 그룹. NAT 없음 (4.2, 4.5) |
| `storage.tf` | 사이트·설정·데이터 버킷, DynamoDB `cowrite-sandbox` (4.2) |
| `secrets.tf` | 비밀 헤더(`X-Origin-Verify`), 팀원 토큰 SSM 파라미터 (4.2, 4.5) |
| `alb.tf` | 내부 ALB, 비밀 헤더가 맞을 때만 전달하고 나머지는 403 (4.5) |
| `ecs.tf` | ECR, 로그, ECS 클러스터·서비스, 처음 태스크 정의 (3.2, 4.10) |
| `edge.tf` | CloudFront, `rewrite-index` 함수, 응답 헤더(CSP), VPC origin, 사이트 버킷 정책 (4.3, 4.4) |
| `iam.tf` | ECS 역할 2개, GitHub OIDC, 팀장 역할 3개(`deploy-backend`, `infra-plan`, `deploy-variant-lead`) (4.6) |
| `budget.tf` | 월 예산 알림 50·80·100% (4.10) |
| `outputs.tf` | GitHub Actions 변수로 등록할 값 |
| `functions/rewrite-index.js`, `tests/` | CloudFront 함수와 단위 테스트 (4.4) |

팀원별 배포 역할(`deploy-variant-<팀원>`)은 아직 없습니다. 변형 이름과 팀원 prefix를 맞추는 방법을 먼저 정해야 합니다(4.6 "재설계 필요").

## 팀장 결정이 필요한 것 (SPEC과 다르게 해야 할 수 있는 부분)

SPEC대로 두고 코드는 바꾸지 않았습니다. 정하면 SPEC과 코드를 함께 고칩니다.

1. **`infra-plan` 역할로는 지금 plan이 끝나지 않습니다.** SPEC 4.6은 "ReadOnly + state 버킷 읽기"인데, `use_lockfile = true`라 plan이 잠금 파일(`cowrite/sandbox.tfstate.tflock`)을 쓰고 지워야 하고, 비밀 헤더 값을 새로 읽느라 `secretsmanager:GetSecretValue`도 필요합니다(관리형 ReadOnly에 없음). 방법: (가) 이 두 권한만 좁게 더하기, (나) `infra-ci.yml`에서 `plan -lock=false -refresh=false`로 돌리기(정확도는 낮아짐). 이 역할은 `infra-ci.yml`(10장 P3)이 생길 때 쓰입니다.
2. **`sdk-allowlist.yml`에 읽기 권한이 없습니다.** SPEC 4.6의 `deploy-variant-lead`는 Put/Delete뿐인데, allowlist에 해시를 "추가"하려면 `config/_sdk/allowlist.json`을 먼저 읽어야 합니다. 방법: (가) `config/_sdk/*` 읽기만 더하기, (나) 해시마다 파일 하나(`config/_sdk/allowlist/<hash>`)로 저장 방식을 바꾸기.
3. **(정함) 처음 태스크 정의에 쓸 이미지:** 서버 `Dockerfile`(`server/backend/Dockerfile`)을 P2보다 먼저 만들어 씁니다. ECR만 먼저 apply → 이미지 push → 전체 apply 순서입니다(아래 "처음 만들기" 4번). 서비스는 정상 기동을 기다리므로(`wait_for_steady_state`) health에 응답하지 않는 이미지면 첫 apply가 실패합니다.
4. **provider 버전 고정 표기:** SPEC 4.9는 "마이너로 고정(예: `~> 6.71`)"인데 `~> 6.71`은 6.x 전체를 허용합니다. 코드는 마이너 고정 뜻대로 `~> 6.72.0`을 썼습니다. SPEC 예시만 고치면 됩니다.
5. **CSP가 막는 범위가 SPEC 4.3의 설명보다 좁습니다.** CSP(`connect-src`, `img-src`, `form-action`)는 fetch·이미지·폼 전송은 막지만 **페이지 이동**은 막지 못합니다. 변형 코드가 `location.href = "https://외부/?t=" + 토큰`처럼 이동하면 브라우저에 저장된 토큰이 외부로 나갈 수 있습니다. 변형은 PR 리뷰 없이 `variant/…` push로 바로 배포되므로(editor SPEC 8.6) 리뷰로도 걸러지지 않습니다. 코드는 SPEC의 CSP 문자열 그대로이고, 브라우저 설정만으로는 이동을 막을 방법이 없습니다. 방법: (가) 샌드박스 단계에서는 "팀원끼리 쓰는 환경이라 감수"로 SPEC 4.3 설명을 고치기, (나) 토큰을 변형 코드가 읽지 못하는 곳에 두는 구조로 바꾸기(예: 별도 origin의 인증 페이지 + 변형은 sandbox iframe). (나)는 SDK 구조가 바뀌는 큰 일입니다.

## 처음 만들기 (I0, 팀장 PC)

1. **(apply 전)** GitHub 저장소의 OIDC `sub` 형식을 바꾸고(`include_claim_keys = ["repo", "context", "event_name", "actor"]`), 임시 워크플로로 실제 `sub`를 확인합니다(4.6). 확인한 불변 ID를 `github_owner_id`·`github_repo_id`에 넣습니다.
2. state 버킷을 손으로 만듭니다(서울 리전, 버전 관리·암호화 켜고 공개 차단). 비밀 헤더 값이 state에 남으므로 접근을 팀장만으로 제한합니다.
3. `backend.hcl.example` → `backend.hcl`, `terraform.tfvars.example` → `terraform.tfvars`로 복사해 채웁니다(둘 다 git에 올라가지 않음).
4. 실행: ECR 저장소만 먼저 만들고, 서버 이미지를 올린 뒤 전체를 만듭니다. `terraform.tfvars`의 `bootstrap_image`는 처음에 아무 값이나 두고, 이미지를 올린 뒤 그 주소로 바꿉니다.

```bash
cd server/infra
terraform init -backend-config=backend.hcl
terraform apply -target=aws_ecr_repository.api        # ECR만

# server/backend 에서: 이미지 빌드·push (태그는 바꿀 수 없으니 한 번만 쓰는 이름으로)
REPO=$(terraform -chdir=../infra output -raw ecr_repository_url)
aws ecr get-login-password --region ap-northeast-2 | docker login --username AWS --password-stdin "${REPO%%/*}"
docker build --platform linux/amd64 -t "$REPO:bootstrap" .
docker push "$REPO:bootstrap"

# server/infra 에서: bootstrap_image = "<REPO>:bootstrap" 으로 바꾼 뒤 전체
terraform plan -out=sandbox.tfplan
terraform apply sandbox.tfplan
```

5. SSM `/cowrite/sandbox/member-tokens`에 팀원 토큰 해시 JSON을 직접 넣습니다(Terraform은 이 값을 덮어쓰지 않음).
6. `terraform output`의 값을 GitHub Actions 변수로 등록합니다.
7. 확인(10장 I0): CloudFront `/api/v1/health` 200, ALB 주소가 사설 IP로만 풀리는지, 보안 그룹 규칙 할당량, 예산 알림 메일 수신, `aws cloudfront test-function`으로 `rewrite-index` 확인, 첫 배포 후 `terraform plan`에 차이가 없는지.

## 검사 (AWS 없이)

```bash
cd server/infra
terraform init -backend=false
terraform fmt -check -recursive
terraform validate
node --test tests/rewrite-index.test.mjs
```

provider lock 파일은 두 플랫폼으로 만듭니다: `terraform providers lock -platform=linux_amd64 -platform=darwin_arm64`.
