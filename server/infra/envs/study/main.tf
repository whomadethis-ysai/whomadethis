# Study: participants use the final editor. Changed only on purpose, not by variant tests.
#   cd server/infra/envs/study && terraform init -backend-config=../../backend.hcl && terraform plan
# Values are committed on purpose (no secrets): CI plan needs them and changes go through PR review.
# Empty strings are not decided yet; fill them in before the first apply (server/infra/README.md).
terraform {
  required_version = ">= 1.10.0, < 2.0.0"

  required_providers {
    aws = {
      source = "hashicorp/aws"
      # aws_cloudfront_vpc_origin needs 5.82 or later. Minor pinned (server SPEC 4.9).
      version = "~> 6.72.0"
    }
    random = {
      source  = "hashicorp/random"
      version = "~> 3.9.1"
    }
  }

  # Each environment has its own state file in the shared state bucket (backend.hcl).
  backend "s3" {
    key          = "cowrite/study.tfstate"
    region       = "ap-northeast-2"
    encrypt      = true
    use_lockfile = true
  }
}

provider "aws" {
  region = "ap-northeast-2"

  default_tags {
    tags = {
      Project   = "cowrite"
      Env       = "study"
      ManagedBy = "terraform"
    }
  }
}

# CloudFront certificates (ACM) must be in us-east-1.
provider "aws" {
  alias  = "us_east_1"
  region = "us-east-1"

  default_tags {
    tags = {
      Project   = "cowrite"
      Env       = "study"
      ManagedBy = "terraform"
    }
  }
}

# Made once in server/infra/account (apply that first).
data "aws_iam_openid_connect_provider" "github" {
  url = "https://token.actions.githubusercontent.com"
}

module "env" {
  source = "../../modules/cowrite-env"
  providers = {
    aws           = aws
    aws.us_east_1 = aws.us_east_1
  }

  env      = "study"
  vpc_cidr = "10.41.0.0/16"

  github_oidc_provider_arn = data.aws_iam_openid_connect_provider.github.arn
  github_owner             = "whomadethis-ysai"
  github_repo              = "whomadethis"
  # From the OIDC sub checked on 2026-11-15 (SPEC 4.6, I0 prerequisite).
  github_owner_id  = "353806518"
  github_repo_id   = "1449580439"
  lead_github_user = "leo-im"

  # Same bucket as server/infra/backend.hcl (made by hand once).
  state_bucket_name = "cowrite-ysai-tfstate"

  # Site address (domain.tf), e.g. study.whomadethis.dev. Empty = *.cloudfront.net only.
  site_domain   = "study.whomadethis.dev"
  dns_zone_name = "whomadethis.dev"

  # First task definition only; after that the lead's local deploy script deploys new images.
  # Tag in this environment's ECR repository (the module adds the URL, so no account ID here).
  # Push the image with this tag before the full apply (README, "처음 만들기").
  bootstrap_image_tag = "bootstrap"

  # No preview builds in study: the deploy-preview role would let anyone with write access put
  # unreviewed pages on the participants' origin (editor SPEC 8.5, README decision 5).
  enable_preview_deploy = false

  # Study deploys come from release tags (GitHub Actions deploy-study.yml; the lead's local
  # deploy-study.sh is the fallback): the lead's tag push, or Run workflow on main for a rollback.
  release_tag_pattern = "study-v*"

  # Mail the lead on API 5xx, no healthy API task, and AI request failures (README "서버 경보").
  # Uses the Seoul SNS topic from account/alerts.tf: apply account first.
  enable_service_alarms = true
  # Participants may sit in one lab behind one public IP. A v7 writer sends up to ~320 /api requests
  # per 5 minutes (1 s judge-preparation polling while waiting), so 2000 covers only 4-5 people.
  # 10000 covers about 25 (team decision 2026-11-26). The rule stays in count mode: a WAF block
  # would stop the editor without automatic recovery.
  waf_api_rate_limit = 10000

  # Bedrock model the API may call. Study uses one model only (lead decision 2026-11-25):
  # DeepSeek V3.2, the model tested in the pilot editors, called on-demand in us-east-1 (it is
  # not offered in Seoul through bedrock-runtime). Participants' AI requests are processed in the
  # US; this is stated in the consent form. BEDROCK_MODEL_ID must be the same ID (deepseek.v3.2).
  bedrock_model_arns = ["arn:aws:bedrock:us-east-1::foundation-model/deepseek.v3.2"]

  # Judge worker (modules/cowrite-env/judge_worker.tf, shell design draft 8). Its own task role
  # may call only the two Judge models (Nova 2 Lite global profile, DeepSeek V3.2); the API's
  # bedrock_model_arns above stay as they are. The service starts at desired_count 0.
  enable_judge_worker = true

  # The token map keeps every account (the lead adds participants without replacing earlier
  # tokens), so it may outgrow Standard's 4 KB (about 54 accounts). Advanced: 8 KB, USD 0.05/month.
  member_tokens_tier = "Advanced"
}

# Separate so it is readable right after the ECR-only first step (README).
output "ecr_repository_url" {
  value = module.env.ecr_repository_url
}

output "env" {
  description = "Values for GitHub Actions variables and checks after apply (see the module outputs)."
  value       = module.env
}
