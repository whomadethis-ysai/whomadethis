# Versions (server SPEC 4.9). The exact Terraform version is in .terraform-version.
terraform {
  required_version = ">= 1.10.0, < 2.0.0"

  required_providers {
    aws = {
      source = "hashicorp/aws"
      # aws_cloudfront_vpc_origin needs 5.82 or later. Minor pinned (SPEC 4.9).
      version = "~> 6.72.0"
    }
    random = {
      source  = "hashicorp/random"
      version = "~> 3.9.1"
    }
  }

  # The state bucket is created by hand once (server SPEC 4). Its name goes in backend.hcl:
  #   terraform init -backend-config=backend.hcl   (copy backend.hcl.example)
  backend "s3" {
    key          = "cowrite/sandbox.tfstate"
    region       = "ap-northeast-2"
    encrypt      = true
    use_lockfile = true
  }
}

provider "aws" {
  region = var.region

  default_tags {
    tags = {
      Project   = "cowrite"
      Env       = "sandbox"
      ManagedBy = "terraform"
    }
  }
}
