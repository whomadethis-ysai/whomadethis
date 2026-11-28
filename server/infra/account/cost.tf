# Cost Anomaly Detection (free). AWS makes "Default-Services-Monitor" (and a subscription that
# alerts only at $100 and 40% impact) for new accounts, and allows one SERVICE monitor per
# account, so the monitor is imported, not created (README, "비용 감시"):
#   terraform import aws_ce_anomaly_monitor.services <monitor ARN from `aws ce get-anomaly-monitors`>
# Our subscription mails budget_alert_emails daily when an anomaly's impact is $5 or more.
# Cost Explorer lives in us-east-1.
provider "aws" {
  alias  = "us_east_1"
  region = "us-east-1"

  default_tags {
    tags = {
      Project   = "cowrite"
      Env       = "account"
      ManagedBy = "terraform"
    }
  }
}

resource "aws_ce_anomaly_monitor" "services" {
  provider          = aws.us_east_1
  name              = "Default-Services-Monitor"
  monitor_type      = "DIMENSIONAL"
  monitor_dimension = "SERVICE"
}

resource "aws_ce_anomaly_subscription" "daily" {
  provider         = aws.us_east_1
  name             = "cowrite-daily"
  frequency        = "DAILY"
  monitor_arn_list = [aws_ce_anomaly_monitor.services.arn]

  dynamic "subscriber" {
    for_each = var.budget_alert_emails
    content {
      type    = "EMAIL"
      address = subscriber.value
    }
  }

  threshold_expression {
    dimension {
      key           = "ANOMALY_TOTAL_IMPACT_ABSOLUTE"
      match_options = ["GREATER_THAN_OR_EQUAL"]
      values        = ["5"]
    }
  }
}

# Cost allocation tags: the providers' default_tags put Project and Env (pilot, study, account) on
# every resource, but Cost Explorer groups by a tag only once it is activated. Activation counts
# from then on (earlier days stay untagged) (#113).
resource "aws_ce_cost_allocation_tag" "tags" {
  provider = aws.us_east_1
  for_each = toset(["Project", "Env"])
  tag_key  = each.value
  status   = "Active"
}
