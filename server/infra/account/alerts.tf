# SNS topic for operational alerts (WAF alarms of every environment), in us-east-1 where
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

# Same name in Seoul for the environments' service alarms (enable_service_alarms): an alarm can
# only notify a topic in its own region. Its email subscription needs its own confirmation click.
resource "aws_sns_topic" "alerts_seoul" {
  name = "cowrite-alerts"
}

resource "aws_sns_topic_subscription" "alerts_seoul_email" {
  for_each  = toset(var.budget_alert_emails)
  topic_arn = aws_sns_topic.alerts_seoul.arn
  protocol  = "email"
  endpoint  = each.value
}

# The default topic policy (account owner) plus EventBridge, so the study's Judge worker rule
# (modules/cowrite-env/judge_worker.tf, "task stopped unhealthy or crashed") can publish here.
data "aws_caller_identity" "current" {}

data "aws_iam_policy_document" "alerts_seoul" {
  statement {
    sid = "__default_statement_ID"
    principals {
      type        = "AWS"
      identifiers = ["*"]
    }
    actions = [
      "SNS:GetTopicAttributes",
      "SNS:SetTopicAttributes",
      "SNS:AddPermission",
      "SNS:RemovePermission",
      "SNS:DeleteTopic",
      "SNS:Subscribe",
      "SNS:ListSubscriptionsByTopic",
      "SNS:Publish",
    ]
    resources = [aws_sns_topic.alerts_seoul.arn]
    condition {
      test     = "StringEquals"
      variable = "AWS:SourceOwner"
      values   = [data.aws_caller_identity.current.account_id]
    }
  }
  statement {
    sid = "EventBridgeRules"
    principals {
      type        = "Service"
      identifiers = ["events.amazonaws.com"]
    }
    actions   = ["SNS:Publish"]
    resources = [aws_sns_topic.alerts_seoul.arn]
    condition {
      test     = "StringEquals"
      variable = "aws:SourceAccount"
      values   = [data.aws_caller_identity.current.account_id]
    }
  }
}

resource "aws_sns_topic_policy" "alerts_seoul" {
  arn    = aws_sns_topic.alerts_seoul.arn
  policy = data.aws_iam_policy_document.alerts_seoul.json
}
