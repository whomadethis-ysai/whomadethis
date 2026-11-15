# Account-wide resources, made once and shared by both environments (pilot, study):
# the GitHub OIDC provider (one per account) and the monthly cost budget (whole account).
#   cd server/infra/account && terraform init -backend-config=../backend.hcl && terraform apply
terraform {
  required_version = ">= 1.10.0, < 2.0.0"

  required_providers {
    aws = {
      source = "hashicorp/aws"
      # Minor pinned (server SPEC 4.9).
      version = "~> 6.72.0"
    }
  }

  backend "s3" {
    key          = "cowrite/account.tfstate"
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
      Env       = "account"
      ManagedBy = "terraform"
    }
  }
}

resource "aws_iam_openid_connect_provider" "github" {
  url            = "https://token.actions.githubusercontent.com"
  client_id_list = ["sts.amazonaws.com"]
}

output "github_oidc_provider_arn" {
  value = aws_iam_openid_connect_provider.github.arn
}
