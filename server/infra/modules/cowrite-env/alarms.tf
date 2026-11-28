# WAF alarms → SNS topic "cowrite-alerts" (made in account/alerts.tf) → email. Within SNS's
# 1,000 free emails a month. CloudWatch bills a metric math alarm per metric it reads (10 alarm
# metrics free per account, then $0.10 each a month): these three read 2 + 8 + 1 = 11 per
# environment (a reading of the pricing page, not yet checked in Cost Explorer). An alarm mails when its state changes (and again when it recovers), not for
# every request.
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

# --- Service alarms (enable_service_alarms; on in envs/study only) ---
# Alarm actions must use an SNS topic in the alarm's own region, so these use the topic of the
# same name in this environment's region (made in account/alerts.tf; apply account first).
# Cost: a metric math alarm is billed per metric it reads, so these are 4 alarm metrics
# ($0.10 each a month) plus 1 custom metric from the log filter ($0.30 a month, free while the
# account has under 10 custom metrics). See README "서버 경보".

data "aws_sns_topic" "service_alerts" {
  count = var.enable_service_alarms && var.alarm_topic_name != "" ? 1 : 0
  name  = var.alarm_topic_name
}

locals {
  service_alarm_actions = length(data.aws_sns_topic.service_alerts) == 0 ? [] : [data.aws_sns_topic.service_alerts[0].arn]
  # Custom metric of the AI failure filter, one per environment.
  llm_failure_metric = {
    namespace = "CoWrite/${var.env}"
    name      = "AiRequestFailed"
  }
}

# 5xx from the server (Target) and from the ALB itself (502/503/504 when no task answers).
# An AI failure is also a 502 from the server, so a Bedrock outage mails this and llm-failed.
resource "aws_cloudwatch_metric_alarm" "api_5xx" {
  count = var.enable_service_alarms ? 1 : 0

  alarm_name          = "${local.name}-api-5xx"
  alarm_description   = "API 5xx responses (server + ALB) in 5 minutes. AI failures (502) count here too; check ${local.name}-llm-failed and the log group ${aws_cloudwatch_log_group.api.name}."
  comparison_operator = "GreaterThanOrEqualToThreshold"
  evaluation_periods  = 1
  threshold           = 3
  treat_missing_data  = "notBreaching"
  alarm_actions       = local.service_alarm_actions
  ok_actions          = local.service_alarm_actions

  metric_query {
    id          = "total"
    expression  = "FILL(target, 0) + FILL(elb, 0)"
    label       = "5xx responses"
    return_data = true
  }

  dynamic "metric_query" {
    for_each = {
      target = "HTTPCode_Target_5XX_Count"
      elb    = "HTTPCode_ELB_5XX_Count"
    }
    content {
      id = metric_query.key
      metric {
        namespace   = "AWS/ApplicationELB"
        metric_name = metric_query.value
        period      = 300
        stat        = "Sum"
        dimensions = {
          LoadBalancer = aws_lb.api.arn_suffix
        }
      }
    }
  }
}

# The alarm fires when no API task is healthy (HealthyHostCount < 1). The count is 1 except while
# the lead has scaled the study up for a session (#104); a scaled-up service that loses some but
# not all tasks does not alarm here (the scaling script waits for services-stable instead).
# ECS RunningTaskCount needs Container Insights (paid), so the ALB metric is used instead.
# Missing data is notBreaching: the ALB may report only while requests flow, so a quiet night
# must not alarm. A task that runs but fails /api/v1/health still reports 0 and alarms; with no
# traffic and no data, nobody is affected, and under traffic api-5xx (ELB 503) catches it too.
# Switch to "breaching" only after the dashboard's "ALB 정상 대상 (최소)" shows no gaps at night.
# 2 of 3 minutes rides out a rolling deploy (the new task is healthy before the old one stops),
# but a single crash usually alarms too: the replacement task takes about 1.5-2.5 minutes
# (placement, image pull, start, 2 x 15 s health checks) to turn healthy.
resource "aws_cloudwatch_metric_alarm" "api_unhealthy" {
  count = var.enable_service_alarms ? 1 : 0

  alarm_name          = "${local.name}-api-unhealthy"
  alarm_description   = "No healthy API task behind the ALB (desired 1). Check ECS service ${aws_ecs_service.api.name} events and the log group ${aws_cloudwatch_log_group.api.name}."
  namespace           = "AWS/ApplicationELB"
  metric_name         = "HealthyHostCount"
  statistic           = "Minimum"
  period              = 60
  evaluation_periods  = 3
  datapoints_to_alarm = 2
  comparison_operator = "LessThanThreshold"
  threshold           = 1
  treat_missing_data  = "notBreaching"
  alarm_actions       = local.service_alarm_actions
  ok_actions          = local.service_alarm_actions

  dimensions = {
    TargetGroup  = aws_lb_target_group.api.arn_suffix
    LoadBalancer = aws_lb.api.arn_suffix
  }
}

# AI request failures. The server writes no log line of its own for them, but uvicorn's access
# log (stdout -> this log group) has one line per request, e.g.
#   INFO:     10.41.1.5:4321 - "POST /api/v1/sessions/<sid>/ai HTTP/1.1" 502 Bad Gateway
# POST /sessions/{sid}/ai answers 502 only as llm_error (timeout, throttled, model_error, or a
# retry of a request that already failed; routes/ai.py), so the three terms below match exactly
# those. Rarely one failure counts twice: a retry with the same request_id (network error, or
# the user resending) gets the stored 502 again. The error_code is not in the line (README "서버 경보" has the one-line server change).
resource "aws_cloudwatch_log_metric_filter" "llm_failed" {
  count = var.enable_service_alarms ? 1 : 0

  name           = "${local.name}-llm-failed"
  log_group_name = aws_cloudwatch_log_group.api.name
  pattern        = "\"POST /api/v1/sessions/\" \"/ai HTTP/\" \"502 Bad Gateway\""

  metric_transformation {
    namespace = local.llm_failure_metric.namespace
    name      = local.llm_failure_metric.name
    value     = "1"
    unit      = "Count"
  }
}

resource "aws_cloudwatch_metric_alarm" "llm_failed" {
  count = var.enable_service_alarms ? 1 : 0

  alarm_name          = "${local.name}-llm-failed"
  alarm_description   = "AI requests answered 502 llm_error in 5 minutes (Bedrock timeout, throttling or model error). Find the error_code in DynamoDB (REQ status failed) or Bedrock metrics in the model's region."
  namespace           = local.llm_failure_metric.namespace
  metric_name         = local.llm_failure_metric.name
  statistic           = "Sum"
  period              = 300
  evaluation_periods  = 1
  comparison_operator = "GreaterThanOrEqualToThreshold"
  threshold           = 2
  treat_missing_data  = "notBreaching"
  alarm_actions       = local.service_alarm_actions
  ok_actions          = local.service_alarm_actions

  depends_on = [aws_cloudwatch_log_metric_filter.llm_failed]
}
