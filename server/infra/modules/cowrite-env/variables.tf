# One environment (pilot or study). Values are set in envs/<env>/main.tf.

variable "env" {
  description = "Environment: pilot (team compares variants) or study (participants use the final editor)."
  type        = string

  validation {
    condition     = contains(["pilot", "study"], var.env)
    error_message = "env must be pilot or study."
  }
}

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
  description = "VPC address range (different per environment). Subnets are /24 blocks inside it."
  type        = string
}

# --- GitHub OIDC (server SPEC 4.6) ---

variable "github_oidc_provider_arn" {
  description = "The account's GitHub OIDC provider (made once in account/)."
  type        = string
}

variable "github_owner" {
  description = "GitHub organization or user that owns the repository."
  type        = string
}

variable "github_repo" {
  description = "Repository name."
  type        = string
}

variable "github_owner_id" {
  description = "Immutable owner ID inside the OIDC sub (repo:<owner>@<id>/...). \"*\" until the real sub is checked (SPEC 4.6, I0 prerequisite)."
  type        = string
}

variable "github_repo_id" {
  description = "Immutable repository ID inside the OIDC sub. \"*\" until the real sub is checked."
  type        = string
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
  description = "Terraform state bucket (made by hand, same as backend.hcl). The infra-plan role may read it. Empty until decided; plan stops while it is empty (iam.tf)."
  type        = string

  validation {
    condition     = var.state_bucket_name == "" || can(regex("^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$", var.state_bucket_name))
    error_message = "Not a valid S3 bucket name."
  }
}

# --- Backend container ---

variable "bootstrap_image_tag" {
  description = "Tag in this environment's ECR repository for the first task definition only (server SPEC 3.2). The module adds the repository URL, so the account ID is not committed. Push the image before the full apply (README). After that GitHub Actions registers new revisions and Terraform ignores them."
  type        = string
  default     = "bootstrap"

  validation {
    condition     = can(regex("^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$", var.bootstrap_image_tag))
    error_message = "bootstrap_image_tag must be a valid image tag."
  }
}

variable "bedrock_model_arns" {
  description = "Bedrock model and inference profile ARNs the task may call (server SPEC 4.6, 4.8). Empty = no Bedrock permission yet."
  type        = list(string)
  default     = []
}

variable "bedrock_model_id" {
  description = "Model or inference profile ID the server calls (same as the BEDROCK_MODEL_ID Actions variable). Only the dashboard's AI section uses it (Bedrock's ModelId metric dimension). Empty = no AI section."
  type        = string
  default     = ""
}

variable "table_deletion_protection" {
  description = "DynamoDB deletion protection. Keep true; set false in envs/pilot only right before deleting the pilot environment."
  type        = bool
  default     = true
}

variable "secret_recovery_window_days" {
  description = "Recovery window of the origin-verify secret. 0 for an environment that is deleted and may be made again (pilot); 30 otherwise."
  type        = number
  default     = 30

  validation {
    condition     = var.secret_recovery_window_days == 0 || (var.secret_recovery_window_days >= 7 && var.secret_recovery_window_days <= 30)
    error_message = "secret_recovery_window_days must be 0 or 7-30."
  }
}

# --- Site domain ---

variable "site_domain" {
  description = "Custom site address, e.g. pilot.whomadethis.dev (domain.tf). Empty = only the default *.cloudfront.net address."
  type        = string
  default     = ""
}

variable "dns_zone_name" {
  description = "Public Route 53 hosted zone that holds site_domain, e.g. whomadethis.dev. The zone is made with the domain registration, outside Terraform."
  type        = string
  default     = ""
}

# --- WAF (waf.tf) ---

variable "member_tokens_tier" {
  description = "SSM tier of /cowrite/<env>/member-tokens. Standard holds 4 KB (about 54 accounts at about 75 bytes each); Advanced holds 8 KB (about 108) for USD 0.05 a month. Advanced cannot go back to Standard."
  type        = string
  default     = "Standard"

  validation {
    condition     = contains(["Standard", "Advanced"], var.member_tokens_tier)
    error_message = "member_tokens_tier must be Standard or Advanced."
  }
}

variable "waf_mode" {
  description = "\"count\" records rule matches without blocking (start here); \"block\" enforces them."
  type        = string
  default     = "count"

  validation {
    condition     = contains(["count", "block"], var.waf_mode)
    error_message = "waf_mode must be count or block."
  }
}

variable "waf_api_rate_limit" {
  description = "Requests to /api/* per IP per 5 minutes before the rate rule matches. One writer sends a few hundred; a shared network (a lab) adds up."
  type        = number
  default     = 2000
}

variable "alarm_topic_name" {
  description = "Name of the SNS topics that receive alarms (account/alerts.tf): the us-east-1 one for WAF alarms, and the one in var.region for service alarms. Empty = alarms without notifications."
  type        = string
  default     = "cowrite-alerts"
}

variable "enable_service_alarms" {
  description = "Service alarms (alarms.tf): API 5xx, no healthy API task, AI request failures (log metric filter). About 0.4-0.7 USD a month. Needs the alarm_topic_name topic in var.region (apply account/ first)."
  type        = bool
  default     = false
}

variable "release_tag_pattern" {
  description = "Release tags whose push (and main's workflow_dispatch, for rollback) may assume deploy-backend and deploy-variant-lead, e.g. study-v* (GitHub Actions deploy-study.yml). The variant role then also writes onboarding/* and the root index.html. Empty = main pushes only, as before (pilot)."
  type        = string
  default     = ""
  validation {
    condition     = can(regex("^([a-z]+-v\\*)?$", var.release_tag_pattern))
    error_message = "release_tag_pattern is empty or like study-v*."
  }
}

variable "enable_preview_deploy" {
  description = "Create the deploy-preview GitHub role (anyone with write access pushes preview/* to p/* and config/preview/*, no review; editor SPEC 8.7). Off for study: only the lead deploys the fixed final editor there (editor SPEC 8.5)."
  type        = bool
  default     = true
}

variable "enable_judge_worker" {
  description = "Judge worker (judge_worker.tf): ECS service (created at desired_count 0), task role (the two Judge models only, no s3:DeleteObject), log group, security group with no ingress, and with enable_service_alarms four log-filter alarms. Study only."
  type        = bool
  default     = false

  validation {
    condition     = !var.enable_judge_worker || var.env == "study"
    error_message = "The Judge worker runs in the study only."
  }
}
