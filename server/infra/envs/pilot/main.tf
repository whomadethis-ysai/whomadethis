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

  # Bedrock model / inference profile ARNs the API may call. Empty = no Bedrock permission yet.
  # Amazon Nova 2 Lite through the global cross-region inference profile (the only way to call
  # it from Seoul; requests may run in any commercial region). A global profile needs the
  # regional profile, the model in each region, and the region-less global model ARN.
  # Account "*" keeps the account ID out of the repo; a profile ARN is always the caller's own.
  bedrock_model_arns = [
    "arn:aws:bedrock:ap-northeast-2:*:inference-profile/global.amazon.nova-2-lite-v1:0",
    "arn:aws:bedrock:*::foundation-model/amazon.nova-2-lite-v1:0",
    "arn:aws:bedrock:::foundation-model/amazon.nova-2-lite-v1:0",
  ]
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
