# WAF alarms → SNS topic "cowrite-alerts" (made in account/alerts.tf) → email. Free within
# CloudWatch's 10 standard alarms and SNS's 1,000 emails a month. An alarm mails when its state
# changes (and again when it recovers), not for every request.
# A managed rule group in count mode reports under its inner rule names, so the alarms add up
# the group's and its rules' metrics. aws-common has no alarm: its body-size rule counts the
# editor's normal large event batches all the time.

data "aws_sns_topic" "alerts" {
  count    = var.alarm_topic_name == "" ? 0 : 1
  provider = aws.us_east_1
  name     = var.alarm_topic_name
}

locals {
  alarm_actions = var.alarm_topic_name == "" ? [] : [data.aws_sns_topic.alerts[0].arn]
  waf_alarms = {
    "rate-limit-api" = {
      description = "Requests to /api/* over the per-IP limit (flood or runaway client)."
      rules       = ["${local.name}-rate-limit-api"]
      metrics     = ["CountedRequests", "BlockedRequests"]
      period      = 300
      threshold   = 1
    }
    "ip-reputation" = {
      description = "Many requests from IPs on AWS's bot/scanner reputation lists."
      rules = [
        "${local.name}-ip-reputation",
        "AWSManagedIPReputationList",
        "AWSManagedReconnaissanceList",
        "AWSManagedIPDDoSList",
      ]
      metrics   = ["CountedRequests", "BlockedRequests"]
      period    = 3600
      threshold = 20
    }
    "blocked" = {
      description = "Many blocked requests (an attack, or normal use being blocked: check sampled requests)."
      rules       = ["ALL"]
      metrics     = ["BlockedRequests"]
      period      = 3600
      threshold   = 50
    }
  }
}

resource "aws_cloudwatch_metric_alarm" "waf" {
  for_each = local.waf_alarms
  provider = aws.us_east_1

  alarm_name          = "${local.name}-waf-${each.key}"
  alarm_description   = each.value.description
  comparison_operator = "GreaterThanOrEqualToThreshold"
  evaluation_periods  = 1
  threshold           = each.value.threshold
  treat_missing_data  = "notBreaching"
  alarm_actions       = local.alarm_actions
  ok_actions          = local.alarm_actions

  metric_query {
    id          = "total"
    expression  = join(" + ", [for i, _ in setproduct(each.value.metrics, each.value.rules) : "FILL(m${i}, 0)"])
    label       = "matched requests"
    return_data = true
  }

  dynamic "metric_query" {
    for_each = setproduct(each.value.metrics, each.value.rules)
    content {
      id = "m${metric_query.key}"
      metric {
        namespace   = "AWS/WAFV2"
        metric_name = metric_query.value[0]
        period      = each.value.period
        stat        = "Sum"
        dimensions = {
          WebACL = aws_wafv2_web_acl.site.name
          Rule   = metric_query.value[1]
        }
      }
    }
  }
}
