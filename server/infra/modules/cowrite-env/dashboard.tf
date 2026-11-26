# Operations dashboard "cowrite-<env>" (one per environment). Free: CloudWatch includes
# 3 dashboards of up to 50 metrics each, and this one uses about 30.
# Built for a phone: every widget is full width (24) and stacked in order.
# Only AWS service metrics: no usage numbers, log metric filters or Logs Insights.
# CloudFront and WAF metrics (and the WAF alarms) live in us-east-1, so those widgets set
# their own region; the alarm widget takes full alarm ARNs, which carry their region.

locals {
  dashboard_period = 300
  # Graph times in Korea time (KST, UTC+9); metric widgets default to UTC.
  dashboard_timezone = "+0900"

  alb_dims = ["LoadBalancer", aws_lb.api.arn_suffix]
  tg_dims  = ["TargetGroup", aws_lb_target_group.api.arn_suffix, "LoadBalancer", aws_lb.api.arn_suffix]
  ecs_dims = ["ClusterName", aws_ecs_cluster.main.name, "ServiceName", aws_ecs_service.api.name]
  cf_dims  = ["DistributionId", aws_cloudfront_distribution.main.id, "Region", "Global"]
  waf_dims = ["WebACL", aws_wafv2_web_acl.site.name, "Rule", "ALL"]
  ddb_dims = ["TableName", aws_dynamodb_table.main.name]
  br_dims  = ["ModelId", var.bedrock_model_id]

  service_alarm_arns = concat(
    aws_cloudwatch_metric_alarm.api_5xx[*].arn,
    aws_cloudwatch_metric_alarm.api_unhealthy[*].arn,
    aws_cloudwatch_metric_alarm.llm_failed[*].arn,
  )

  # ThrottledRequests and SystemErrors are reported per Operation (only when non-zero),
  # so a search over the table's operations is summed into one line.
  ddb_search = "SEARCH('{AWS/DynamoDB,Operation,TableName} TableName=\"${aws_dynamodb_table.main.name}\" MetricName=\"%s\"', 'Sum', ${local.dashboard_period})"

  # AI section. ModelId is the ID the server calls (BEDROCK_MODEL_ID), e.g. an inference profile ID.
  dashboard_ai_section = [
    { type = "text", height = 1, properties = { markdown = "## AI (Bedrock)" } },
    {
      type   = "metric"
      height = 6
      properties = {
        title    = "호출·오류 수 (5분 합계)"
        region   = var.region
        view     = "timeSeries"
        stat     = "Sum"
        period   = local.dashboard_period
        timezone = local.dashboard_timezone
        metrics = [
          concat(["AWS/Bedrock", "Invocations"], local.br_dims, [{ label = "호출" }]),
          concat(["AWS/Bedrock", "InvocationClientErrors"], local.br_dims, [{ label = "요청 오류" }]),
          concat(["AWS/Bedrock", "InvocationServerErrors"], local.br_dims, [{ label = "서버 오류" }]),
          concat(["AWS/Bedrock", "InvocationThrottles"], local.br_dims, [{ label = "한도 초과" }]),
        ]
        yAxis = { left = { min = 0 } }
      }
    },
    {
      type   = "metric"
      height = 6
      properties = {
        title    = "응답 시간 (ms)"
        region   = var.region
        view     = "timeSeries"
        period   = local.dashboard_period
        timezone = local.dashboard_timezone
        metrics = [
          concat(["AWS/Bedrock", "InvocationLatency"], local.br_dims, [{ stat = "Average", label = "평균 (ms)" }]),
          concat(["AWS/Bedrock", "InvocationLatency"], local.br_dims, [{ stat = "p95", label = "p95 (ms)" }]),
        ]
        yAxis = { left = { min = 0 } }
      }
    },
    {
      type   = "metric"
      height = 6
      properties = {
        title    = "토큰 수 (5분 합계)"
        region   = var.region
        view     = "timeSeries"
        stat     = "Sum"
        period   = local.dashboard_period
        timezone = local.dashboard_timezone
        metrics = [
          concat(["AWS/Bedrock", "InputTokenCount"], local.br_dims, [{ label = "입력 토큰" }]),
          concat(["AWS/Bedrock", "OutputTokenCount"], local.br_dims, [{ label = "출력 토큰" }]),
        ]
        yAxis = { left = { min = 0 } }
      }
    },
  ]

  dashboard_sections = [
    [
      { type = "text", height = 1, properties = { markdown = "## 상태" } },
      {
        type   = "alarm"
        height = 3
        properties = {
          title  = "WAF 경보 (us-east-1)"
          alarms = [for a in aws_cloudwatch_metric_alarm.waf : a.arn]
          sortBy = "stateUpdatedTimestamp"
        }
      },
      # Service alarms (enable_service_alarms); an empty list adds nothing after flatten.
      [for alarms in [local.service_alarm_arns] : {
        type   = "alarm"
        height = 3
        properties = {
          title  = "서버 경보"
          alarms = alarms
          sortBy = "stateUpdatedTimestamp"
        }
      } if length(alarms) > 0],
      {
        type   = "metric"
        height = 6
        properties = {
          title    = "서버 태스크 수 (정상 = 1)"
          region   = var.region
          view     = "timeSeries"
          period   = local.dashboard_period
          timezone = local.dashboard_timezone
          metrics = [
            concat(["AWS/ApplicationELB", "HealthyHostCount"], local.tg_dims, [{ stat = "Minimum", label = "ALB 정상 대상 (최소)" }]),
            concat(["AWS/ECS", "LiveTaskCount"], local.ecs_dims, [{ stat = "Minimum", label = "실행 중 태스크 (최소)" }]),
          ]
          yAxis = { left = { min = 0 } }
        }
      },
      {
        type   = "metric"
        height = 6
        properties = {
          title    = "서버 CPU·메모리 (%)"
          region   = var.region
          view     = "timeSeries"
          period   = local.dashboard_period
          timezone = local.dashboard_timezone
          metrics = [
            concat(["AWS/ECS", "CPUUtilization"], local.ecs_dims, [{ stat = "Maximum", label = "CPU 최대" }]),
            concat(["AWS/ECS", "MemoryUtilization"], local.ecs_dims, [{ stat = "Maximum", label = "메모리 최대" }]),
          ]
          yAxis = { left = { min = 0, max = 100 } }
        }
      },
    ],
    [
      { type = "text", height = 1, properties = { markdown = "## API (ALB)" } },
      {
        type   = "metric"
        height = 6
        properties = {
          title    = "요청·오류 수 (5분 합계)"
          region   = var.region
          view     = "timeSeries"
          stat     = "Sum"
          period   = local.dashboard_period
          timezone = local.dashboard_timezone
          metrics = [
            concat(["AWS/ApplicationELB", "RequestCount"], local.alb_dims, [{ label = "요청" }]),
            concat(["AWS/ApplicationELB", "HTTPCode_Target_4XX_Count"], local.alb_dims, [{ label = "서버 4xx" }]),
            concat(["AWS/ApplicationELB", "HTTPCode_Target_5XX_Count"], local.alb_dims, [{ label = "서버 5xx" }]),
            concat(["AWS/ApplicationELB", "HTTPCode_ELB_5XX_Count"], local.alb_dims, [{ label = "ALB 5xx" }]),
          ]
          yAxis = { left = { min = 0 } }
        }
      },
      {
        type   = "metric"
        height = 6
        properties = {
          title    = "응답 시간 (초)"
          region   = var.region
          view     = "timeSeries"
          period   = local.dashboard_period
          timezone = local.dashboard_timezone
          metrics = [
            concat(["AWS/ApplicationELB", "TargetResponseTime"], local.alb_dims, [{ stat = "p50", label = "p50 (초)" }]),
            concat(["AWS/ApplicationELB", "TargetResponseTime"], local.alb_dims, [{ stat = "p95", label = "p95 (초)" }]),
          ]
          yAxis = { left = { min = 0 } }
        }
      },
    ],
    [
      { type = "text", height = 1, properties = { markdown = "## 사이트 (CloudFront)" } },
      {
        type   = "metric"
        height = 6
        properties = {
          title    = "요청 수 (5분 합계)"
          region   = "us-east-1"
          view     = "timeSeries"
          period   = local.dashboard_period
          timezone = local.dashboard_timezone
          metrics = [
            concat(["AWS/CloudFront", "Requests"], local.cf_dims, [{ stat = "Sum", label = "요청" }]),
          ]
          yAxis = { left = { min = 0 } }
        }
      },
      {
        type   = "metric"
        height = 6
        properties = {
          title    = "오류율 (%)"
          region   = "us-east-1"
          view     = "timeSeries"
          stat     = "Average"
          period   = local.dashboard_period
          timezone = local.dashboard_timezone
          metrics = [
            concat(["AWS/CloudFront", "4xxErrorRate"], local.cf_dims, [{ label = "4xx %" }]),
            concat(["AWS/CloudFront", "5xxErrorRate"], local.cf_dims, [{ label = "5xx %" }]),
          ]
          yAxis = { left = { min = 0 } }
        }
      },
    ],
    [
      { type = "text", height = 1, properties = { markdown = "## WAF (${var.waf_mode} 모드)" } },
      {
        type   = "metric"
        height = 6
        properties = {
          title    = "WAF 요청 (5분 합계)"
          region   = "us-east-1"
          view     = "timeSeries"
          stat     = "Sum"
          period   = local.dashboard_period
          timezone = local.dashboard_timezone
          metrics = [
            concat(["AWS/WAFV2", "AllowedRequests"], local.waf_dims, [{ label = "허용" }]),
            concat(["AWS/WAFV2", "CountedRequests"], local.waf_dims, [{ label = "기록만(count)" }]),
            concat(["AWS/WAFV2", "BlockedRequests"], local.waf_dims, [{ label = "차단" }]),
          ]
          yAxis = { left = { min = 0 } }
        }
      },
    ],
    # Skipped when bedrock_model_id is empty (a for filter keeps the tuple types consistent).
    [for w in local.dashboard_ai_section : w if var.bedrock_model_id != ""],
    [
      { type = "text", height = 1, properties = { markdown = "## 데이터 (DynamoDB)" } },
      {
        type   = "metric"
        height = 6
        properties = {
          title    = "읽기·쓰기 용량 (5분 합계)"
          region   = var.region
          view     = "timeSeries"
          stat     = "Sum"
          period   = local.dashboard_period
          timezone = local.dashboard_timezone
          metrics = [
            concat(["AWS/DynamoDB", "ConsumedReadCapacityUnits"], local.ddb_dims, [{ label = "읽기" }]),
            concat(["AWS/DynamoDB", "ConsumedWriteCapacityUnits"], local.ddb_dims, [{ label = "쓰기" }]),
          ]
          yAxis = { left = { min = 0 } }
        }
      },
      {
        type   = "metric"
        height = 6
        properties = {
          title    = "오류 (5분 합계)"
          region   = var.region
          view     = "timeSeries"
          period   = local.dashboard_period
          timezone = local.dashboard_timezone
          metrics = [
            [{ id = "e1", expression = "SUM(${format(local.ddb_search, "ThrottledRequests")})", label = "한도 초과 (이 테이블)" }],
            [{ id = "e2", expression = "SUM(${format(local.ddb_search, "SystemErrors")})", label = "AWS 오류 (이 테이블)" }],
            # UserErrors has no table dimension: it counts the whole account in this region.
            ["AWS/DynamoDB", "UserErrors", { stat = "Sum", label = "요청 오류 (계정 전체, 서울)" }],
          ]
          yAxis = { left = { min = 0 } }
        }
      },
    ],
  ]

  dashboard_widgets_flat = flatten(local.dashboard_sections)
  dashboard_widgets = [
    for i, w in local.dashboard_widgets_flat : merge(w, {
      x     = 0
      y     = sum(concat([0], [for p in slice(local.dashboard_widgets_flat, 0, i) : p.height]))
      width = 24
    })
  ]
}

resource "aws_cloudwatch_dashboard" "main" {
  dashboard_name = local.name

  dashboard_body = jsonencode({
    start          = "-PT24H"
    periodOverride = "auto"
    widgets        = local.dashboard_widgets
  })
}
