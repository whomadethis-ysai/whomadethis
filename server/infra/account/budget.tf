# Monthly cost budget for the whole account (both environments): alerts at 50%, 80%, 100% of
# actual cost and at 100% of forecasted cost (server SPEC 4.10).
# Every budget here counts cost BEFORE credits (include_credit = false): the account runs on
# credits, and a budget that nets them out sees only what credits do not cover (a domain renewal,
# tax), so it never warns while the credits are being spent (#113).
locals {
  budget_limit_usd = 100
}

# Where cost alerts go. Not committed: set it in account/terraform.tfvars (git-ignored), e.g.
#   budget_alert_emails = ["you@example.com"]
variable "budget_alert_emails" {
  description = "Email addresses for budget and cost anomaly alerts (account/terraform.tfvars, not committed)."
  type        = list(string)

  validation {
    condition     = length(var.budget_alert_emails) > 0
    error_message = "Set budget_alert_emails in account/terraform.tfvars."
  }
}

resource "aws_budgets_budget" "monthly" {
  name         = "cowrite-monthly"
  budget_type  = "COST"
  limit_amount = tostring(local.budget_limit_usd)
  limit_unit   = "USD"
  time_unit    = "MONTHLY"

  cost_types {
    include_credit = false
  }

  dynamic "notification" {
    for_each = [50, 80, 100]
    content {
      comparison_operator        = "GREATER_THAN"
      threshold                  = notification.value
      threshold_type             = "PERCENTAGE"
      notification_type          = "ACTUAL"
      subscriber_email_addresses = var.budget_alert_emails
    }
  }

  # Warns before the month ends over budget, while there is still time to act.
  notification {
    comparison_operator        = "GREATER_THAN"
    threshold                  = 100
    threshold_type             = "PERCENTAGE"
    notification_type          = "FORECASTED"
    subscriber_email_addresses = var.budget_alert_emails
  }
}

# Bedrock only (both environments, every model): the Judge worker's paid calls and the API's AI
# requests (shell design draft 8). Alerts at 80 % and 100 % of actual cost. Check in Cost Explorer
# after the first paid run that DeepSeek V3.2 is billed under the service name "Amazon Bedrock"
# (decision 18); if it is not, this budget does not see it.
resource "aws_budgets_budget" "bedrock" {
  name         = "cowrite-bedrock-monthly"
  budget_type  = "COST"
  limit_amount = "50"
  limit_unit   = "USD"
  time_unit    = "MONTHLY"

  cost_types {
    include_credit = false
  }

  cost_filter {
    name = "Service"
    # Cost Explorer shows Bedrock charges under both names (11/2026: "Amazon Bedrock Service" too).
    values = ["Amazon Bedrock", "Amazon Bedrock Service"]
  }

  dynamic "notification" {
    for_each = [80, 100]
    content {
      comparison_operator        = "GREATER_THAN"
      threshold                  = notification.value
      threshold_type             = "PERCENTAGE"
      notification_type          = "ACTUAL"
      subscriber_email_addresses = var.budget_alert_emails
    }
  }
}

# One day's cost before credits (UTC day, actual only: AWS does not forecast daily budgets).
# Infrastructure alone is about $3 a day; this catches a paid test or a Judge run that spends much
# more than planned within a day instead of at the month's 50 % mark (#113).
resource "aws_budgets_budget" "daily" {
  name         = "cowrite-daily"
  budget_type  = "COST"
  limit_amount = "10"
  limit_unit   = "USD"
  time_unit    = "DAILY"

  cost_types {
    include_credit = false
  }

  notification {
    comparison_operator        = "GREATER_THAN"
    threshold                  = 100
    threshold_type             = "PERCENTAGE"
    notification_type          = "ACTUAL"
    subscriber_email_addresses = var.budget_alert_emails
  }
}
