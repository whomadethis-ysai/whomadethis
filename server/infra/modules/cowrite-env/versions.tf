# Provider versions are pinned in each root (envs/<env>/, account/).
terraform {
  required_providers {
    aws = {
      source = "hashicorp/aws"
      # CloudFront certificates must live in us-east-1 (domain.tf).
      configuration_aliases = [aws.us_east_1]
    }
    random = {
      source = "hashicorp/random"
    }
  }
}

locals {
  # Prefix for every name in this environment: cowrite-pilot-..., cowrite-study-...
  name = "cowrite-${var.env}"
}
