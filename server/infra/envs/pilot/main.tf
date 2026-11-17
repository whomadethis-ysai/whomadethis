# Pilot: the team compares editor variants. Deleted after the final editor is chosen (SPEC 6.4).
#   cd server/infra/envs/pilot && terraform init -backend-config=../../backend.hcl && terraform plan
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
    key          = "cowrite/pilot.tfstate"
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
      Env       = "pilot"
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
      Env       = "pilot"
      ManagedBy = "terraform"
    }
  }
}

# Models the pilot-only model picker may call: the same IDs as the server catalog
# (server/backend/app/model_catalog.py, BEDROCK_MODEL_CHOICES). Keep the two lists equal.
# A model not listed here fails with AccessDenied (llm_error) when a teammate picks it.
locals {
  # Global cross-region inference profiles called from Seoul (requests may run in any
  # commercial region). A global profile needs the regional profile, the model in each
  # region, and the region-less global model ARN.
  bedrock_global_profiles = [
    "global.amazon.nova-2-lite-v1:0", # default (BEDROCK_MODEL_ID)
    "global.moonshotai.kimi-k3.1",
    "global.moonshotai.kimi-k3",
  ]
  # APAC cross-region inference profiles called from Seoul: the regional profile and the
  # model in each region the profile routes to.
  bedrock_apac_profiles = [
    "apac.amazon.nova-pro-v1:0",
    "apac.amazon.nova-lite-v1:0",
    "apac.amazon.nova-micro-v1:0",
  ]
  # On-demand models called directly in us-east-1 (no inference profile).
  bedrock_us_east_1_models = [
    "moonshotai.kimi-k2.5",
    "deepseek.v3.2",
    "openai.gpt-oss-120b-1:0",
    "openai.gpt-oss-20b-1:0",
    "qwen.qwen3-vl-235b-a22b",
    "qwen.qwen3-next-80b-a3b",
    "qwen.qwen3-32b-v1:0",
    "zai.glm-5",
    "zai.glm-4.7",
    "zai.glm-4.7-flash",
    "mistral.mistral-large-3-675b-instruct",
    "mistral.mistral-large-2402-v1:0",
    "mistral.magistral-small-2509",
    "mistral.ministral-3-14b-instruct",
    "mistral.ministral-3-8b-instruct",
    "mistral.ministral-3-3b-instruct",
    "minimax.minimax-m2.5",
    "minimax.minimax-m2.1",
    "minimax.minimax-m2",
    "nvidia.nemotron-super-3-120b",
    "nvidia.nemotron-nano-3-30b",
    "nvidia.nemotron-nano-12b-v2",
    "google.gemma-3-27b-it",
    "google.gemma-3-12b-it",
    "google.gemma-3-4b-it",
  ]

  # Account "*" keeps the account ID out of the repo; a profile ARN is always the caller's own.
  bedrock_model_arns = concat(
    flatten([for p in local.bedrock_global_profiles : [
      "arn:aws:bedrock:ap-northeast-2:*:inference-profile/${p}",
      "arn:aws:bedrock:*::foundation-model/${trimprefix(p, "global.")}",
      "arn:aws:bedrock:::foundation-model/${trimprefix(p, "global.")}",
    ]]),
    flatten([for p in local.bedrock_apac_profiles : [
      "arn:aws:bedrock:ap-northeast-2:*:inference-profile/${p}",
      "arn:aws:bedrock:*::foundation-model/${trimprefix(p, "apac.")}",
    ]]),
    [for m in local.bedrock_us_east_1_models : "arn:aws:bedrock:us-east-1::foundation-model/${m}"],
  )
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

  env      = "pilot"
  vpc_cidr = "10.40.0.0/16"

  github_oidc_provider_arn = data.aws_iam_openid_connect_provider.github.arn
  github_owner             = "whomadethis-ysai"
  github_repo              = "whomadethis"
  # From the OIDC sub checked on 2026-11-15 (SPEC 4.6, I0 prerequisite).
  github_owner_id  = "353806518"
  github_repo_id   = "1449580439"
  lead_github_user = "leo-im"

  # Same bucket as server/infra/backend.hcl (made by hand once).
  state_bucket_name = "cowrite-ysai-tfstate"

  # Site address (domain.tf). The domain was bought in the Route 53 console (2026-11-15).
  site_domain   = "pilot.whomadethis.dev"
  dns_zone_name = "whomadethis.dev"

  # First task definition only; after that GitHub Actions deploys new images (SPEC 3.2).
  # Tag in this environment's ECR repository (the module adds the URL, so no account ID here).
  # Push the image with this tag before the full apply (README, "처음 만들기").
  bootstrap_image_tag = "bootstrap"

  # Bedrock model / inference profile ARNs the API may call: every model in the pilot-only
  # model picker (locals above). Empty = no Bedrock permission yet.
  bedrock_model_arns = local.bedrock_model_arns
  # Dashboard AI section only (Bedrock metrics use this ID). Keep equal to BEDROCK_MODEL_ID.
  bedrock_model_id = "global.amazon.nova-2-lite-v1:0"

  # Pilot is deleted after the final editor is chosen and may be made again (SPEC 6.4).
  secret_recovery_window_days = 0
}

# Separate so it is readable right after the ECR-only first step (README).
output "ecr_repository_url" {
  value = module.env.ecr_repository_url
}

output "env" {
  description = "Values for GitHub Actions variables and checks after apply (see the module outputs)."
  value       = module.env
}
