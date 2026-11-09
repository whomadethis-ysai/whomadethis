# Monthly cost budget for the whole account (both environments), alerts at 50%, 80%, 100% of
# actual cost (server SPEC 4.10). Committed values: no secrets here.
locals {
  budget_limit_usd    = 100
  budget_alert_emails = ["dlatmdals99@gmail.com"]
}

resource "aws_budgets_budget" "monthly" {
  name         = "cowrite-monthly"
  budget_type  = "COST"
  limit_amount = tostring(local.budget_limit_usd)
  limit_unit   = "USD"
  time_unit    = "MONTHLY"

  dynamic "notification" {
    for_each = [50, 80, 100]
    content {
      comparison_operator        = "GREATER_THAN"
      threshold                  = notification.value
      threshold_type             = "PERCENTAGE"
      notification_type          = "ACTUAL"
      subscriber_email_addresses = local.budget_alert_emails
    }
  }
}
