# Provider versions are pinned in each root (envs/<env>/, account/).
terraform {
  required_providers {
    aws = {
      source = "hashicorp/aws"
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
