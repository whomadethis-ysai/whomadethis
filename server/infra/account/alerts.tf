# One SNS topic for operational alerts (WAF alarms of every environment), in us-east-1 where
# CloudFront's WAF metrics live. Email goes to budget_alert_emails (account/terraform.tfvars);
# each address gets a "Subscription Confirmation" mail that must be clicked once.
resource "aws_sns_topic" "alerts" {
  provider = aws.us_east_1
  name     = "cowrite-alerts"
}

resource "aws_sns_topic_subscription" "alerts_email" {
  for_each  = toset(var.budget_alert_emails)
  provider  = aws.us_east_1
  topic_arn = aws_sns_topic.alerts.arn
  protocol  = "email"
  endpoint  = each.value
}
