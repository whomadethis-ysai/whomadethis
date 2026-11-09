# Values not fixed in server SPEC are variables. Copy terraform.tfvars.example to terraform.tfvars.

variable "region" {
  description = "AWS region (server SPEC 3.1)."
  type        = string
  default     = "ap-northeast-2"
}

variable "availability_zones" {
  description = "Two AZs: one public and one private subnet in each (server SPEC 4.2)."
  type        = list(string)
  default     = ["ap-northeast-2a", "ap-northeast-2c"]

  validation {
    condition     = length(var.availability_zones) == 2
    error_message = "Give exactly two availability zones."
  }
}

variable "vpc_cidr" {
  description = "VPC address range. Subnets are /24 blocks inside it."
  type        = string
  default     = "10.40.0.0/16"
}

# --- GitHub OIDC (server SPEC 4.6) ---

variable "github_owner" {
  description = "GitHub organization or user that owns the repository."
  type        = string
  default     = "whomadethis-ysai"
}

variable "github_repo" {
  description = "Repository name."
  type        = string
  default     = "whomadethis"
}

variable "github_owner_id" {
  description = "Immutable owner ID inside the OIDC sub (repo:<owner>@<id>/...). Keep \"*\" until the real sub is checked (SPEC 4.6, I0 prerequisite)."
  type        = string
  default     = "*"
}

variable "github_repo_id" {
  description = "Immutable repository ID inside the OIDC sub. Keep \"*\" until the real sub is checked."
  type        = string
  default     = "*"
}

variable "lead_github_user" {
  description = "Team lead's GitHub user name. Only runs started by this account can take the lead roles."
  type        = string

  validation {
    condition     = can(regex("^[A-Za-z0-9-]+$", var.lead_github_user))
    error_message = "Use the plain GitHub user name (letters, digits, hyphens)."
  }
}

variable "state_bucket_name" {
  description = "Terraform state bucket (made by hand, same as backend.hcl). The infra-plan role may read it."
  type        = string
}

# --- Backend container ---

variable "bootstrap_image" {
  description = "Image for the first task definition only (server SPEC 3.2). After that GitHub Actions registers new revisions and Terraform ignores them."
  type        = string
}

variable "bedrock_model_arns" {
  description = "Bedrock model and inference profile ARNs the task may call (server SPEC 4.6, 4.8). Empty = no Bedrock permission yet."
  type        = list(string)
  default     = []
}

# --- Cost alerts (server SPEC 4.10) ---

variable "budget_limit_usd" {
  description = "Monthly budget in USD. Alerts at 50%, 80%, 100% of actual cost."
  type        = number

  validation {
    condition     = var.budget_limit_usd > 0
    error_message = "The budget must be more than 0."
  }
}

variable "budget_alert_emails" {
  description = "Email addresses that get the budget alerts."
  type        = list(string)

  validation {
    condition     = length(var.budget_alert_emails) > 0
    error_message = "Give at least one email address."
  }
}
