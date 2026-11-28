# Judge worker (study only; enable_judge_worker): python -m judge_worker on Fargate, one task,
# no port (shell design draft section 8). Image: this environment's ECR repository, tag
# worker-<sha> (server/backend/Dockerfile --target worker). Task definition revisions come from
# server/backend/taskdef.judge-worker.template.json (scripts/render_taskdef.py --service
# judge-worker), registered by the lead's local deploy script; Terraform keeps only the service,
# roles, log group, security group and alarms.
#
# The service is created with desired_count 0 and Terraform then ignores desired_count: no worker
# runs before the lead's first paused deploy sets it to 1, and enqueue is never on before the
# worker (design 8 "켜는 순서"; server/infra/README.md "Judge 워커"). A deploy stops the old task before the new one starts
# (minimum 0 % / maximum 100 %), so two workers never run side by side.

locals {
  judge_worker   = var.enable_judge_worker ? 1 : 0
  judge_alarms   = var.enable_judge_worker && var.enable_service_alarms ? 1 : 0
  judge_worker_n = "${local.name}-judge-worker"
  # The only models the worker may call: the two Judge models of scripts/judge_converse.MODELS.
  # Nova 2 Lite through its global cross-region profile from Seoul (the regional profile, the model
  # in each region it routes to, and the region-less global model ARN; same form as
  # envs/pilot/main.tf) and DeepSeek V3.2 on demand in us-east-1 (envs/study/main.tf).
  # Account "*" keeps the account ID out of the repo; a profile ARN is always the caller's own.
  # No other model, ever (tests/test_judge_worker_deploy.py checks this list).
  judge_bedrock_model_arns = [
    "arn:aws:bedrock:ap-northeast-2:*:inference-profile/global.amazon.nova-2-lite-v1:0",
    "arn:aws:bedrock:*::foundation-model/amazon.nova-2-lite-v1:0",
    "arn:aws:bedrock:::foundation-model/amazon.nova-2-lite-v1:0",
    "arn:aws:bedrock:us-east-1::foundation-model/deepseek.v3.2",
  ]
  judge_metrics_namespace = "CoWrite/${var.env}"
}

resource "aws_cloudwatch_log_group" "judge_worker" {
  count             = local.judge_worker
  name              = "/ecs/${local.judge_worker_n}"
  retention_in_days = 30
}

# ---------- task role: what the worker itself may call ----------

resource "aws_iam_role" "judge_worker_task" {
  count              = local.judge_worker
  name               = "${local.judge_worker_n}-task"
  assume_role_policy = data.aws_iam_policy_document.ecs_tasks_assume.json
}

data "aws_iam_policy_document" "judge_worker_task" {
  count = local.judge_worker

  statement {
    sid       = "InvokeJudgeModels"
    actions   = ["bedrock:InvokeModel"]
    resources = local.judge_bedrock_model_arns
  }

  # The worker's own queue, JOB, ATTEMPT, CALL, CONTROL and RESULT items, and the frozen session it
  # exports (GetItem/Query). No Scan: the worker reads one session at a time.
  statement {
    sid = "TableItems"
    actions = [
      "dynamodb:GetItem",
      "dynamodb:PutItem",
      "dynamodb:UpdateItem",
      "dynamodb:DeleteItem",
      "dynamodb:Query",
      "dynamodb:TransactWriteItems",
      "dynamodb:ConditionCheckItem",
    ]
    resources = [aws_dynamodb_table.main.arn]
  }

  # Start-up clock check only (DynamoDB's Date header); returns table names, no items.
  statement {
    sid       = "ClockCheck"
    actions   = ["dynamodb:ListTables"]
    resources = ["*"]
  }

  # Reads the frozen session's snapshots and blobs; writes only raw model answers under
  # blobs/judge/ (once per key, IfNoneMatch). No s3:DeleteObject (decision 9): an orphan left by
  # a withdrawal race is removed by the operating procedure, not by the worker. No ListBucket.
  statement {
    sid     = "ReadSessionObjects"
    actions = ["s3:GetObject"]
    resources = [
      "${aws_s3_bucket.this["data"].arn}/snapshots/*",
      "${aws_s3_bucket.this["data"].arn}/blobs/*",
    ]
  }

  statement {
    sid       = "WriteJudgeAnswers"
    actions   = ["s3:PutObject"]
    resources = ["${aws_s3_bucket.this["data"].arn}/blobs/judge/*"]
  }
}

resource "aws_iam_role_policy" "judge_worker_task" {
  count  = local.judge_worker
  name   = "cowrite-judge-worker"
  role   = aws_iam_role.judge_worker_task[0].id
  policy = data.aws_iam_policy_document.judge_worker_task[0].json
}

# ---------- network: no ingress, egress for DynamoDB, S3, Bedrock, ECR and logs ----------

resource "aws_security_group" "judge_worker" {
  count       = local.judge_worker
  name        = local.judge_worker_n
  description = "Judge worker tasks: no ingress"
  vpc_id      = aws_vpc.main.id
}

resource "aws_vpc_security_group_egress_rule" "judge_worker_all" {
  count             = local.judge_worker
  security_group_id = aws_security_group.judge_worker[0].id
  description       = "Bedrock, DynamoDB, S3, ECR, logs"
  cidr_ipv4         = "0.0.0.0/0"
  ip_protocol       = "-1"
}

# ---------- task definition (first revision only) and service ----------

# Placeholder revision of family <name>-judge-worker so the service can exist. It never runs
# (desired_count 0) and would only exit: the real revisions come from the template above.
resource "aws_ecs_task_definition" "judge_worker_bootstrap" {
  count  = local.judge_worker
  family = local.judge_worker_n

  requires_compatibilities = ["FARGATE"]
  network_mode             = "awsvpc"
  cpu                      = "512"
  memory                   = "1024"
  execution_role_arn       = aws_iam_role.task_execution.arn
  task_role_arn            = aws_iam_role.judge_worker_task[0].arn

  runtime_platform {
    operating_system_family = "LINUX"
    cpu_architecture        = "X86_64"
  }

  container_definitions = jsonencode([{
    name        = "judge-worker"
    image       = "${aws_ecr_repository.api.repository_url}:${var.bootstrap_image_tag}"
    essential   = true
    stopTimeout = 120
    command     = ["python", "-c", "raise SystemExit('bootstrap revision: deploy the Judge worker image')"]
    linuxParameters = {
      initProcessEnabled = true
    }
    environment = [
      { name = "APP_ENV", value = var.env },
      { name = "JUDGE_WORKER_PAUSED", value = "true" },
      { name = "GIT_SHA", value = "bootstrap" },
    ]
    logConfiguration = {
      logDriver = "awslogs"
      options = {
        awslogs-group         = aws_cloudwatch_log_group.judge_worker[0].name
        awslogs-region        = var.region
        awslogs-stream-prefix = "judge-worker"
      }
    }
  }])
}

resource "aws_ecs_service" "judge_worker" {
  count           = local.judge_worker
  name            = local.judge_worker_n
  cluster         = aws_ecs_cluster.main.id
  task_definition = aws_ecs_task_definition.judge_worker_bootstrap[0].arn
  launch_type     = "FARGATE"
  desired_count   = 0

  # Stop the old task before starting the new one: one worker at a time.
  deployment_minimum_healthy_percent = 0
  deployment_maximum_percent         = 100

  network_configuration {
    subnets          = aws_subnet.public[*].id
    security_groups  = [aws_security_group.judge_worker[0].id]
    assign_public_ip = true
  }

  deployment_circuit_breaker {
    enable   = true
    rollback = true
  }

  # The lead's deploy script registers revisions and sets the count (0 stops the worker).
  lifecycle {
    ignore_changes = [task_definition, desired_count]
  }

  depends_on = [
    aws_iam_role_policy_attachment.task_execution_managed,
    aws_iam_role_policy.judge_worker_task,
    aws_route.public_internet,
    aws_route_table_association.public,
    aws_vpc_security_group_egress_rule.judge_worker_all,
  ]
}

# ---------- alarms (enable_service_alarms; the Seoul topic of account/alerts.tf) ----------
# Four log metric filters on the worker's JSON lines (judge_worker/obs.py) and one alarm each.
# Cost: 4 custom metrics and 4 alarms (see alarms.tf for the price note).

locals {
  judge_filters = {
    # One line every 60 s while the worker runs. Missing data is breaching: a stopped, crashed or
    # hung worker alarms (also while desired_count is still 0 before the first deploy).
    heartbeat = {
      pattern   = "{ $.event = \"worker_heartbeat\" }"
      metric    = "JudgeWorkerHeartbeat"
      threshold = 1
      operator  = "LessThanThreshold"
      missing   = "breaching"
      period    = 300
      text      = "No Judge worker heartbeat in 5 minutes (stopped, crashed or hung)."
    }
    job_closed = {
      pattern   = "{ ($.event = \"job_closed\") && (($.reason = \"deadline\") || ($.reason = \"job_failed\")) }"
      metric    = "JudgeJobFailedOrLate"
      threshold = 1
      operator  = "GreaterThanOrEqualToThreshold"
      missing   = "notBreaching"
      period    = 300
      text      = "A Judge JOB closed with deadline or job_failed."
    }
    budget_daily = {
      pattern   = "{ ($.event = \"budget_refused\") && ($.scope = \"daily\") }"
      metric    = "JudgeDailyBudgetRefused"
      threshold = 1
      operator  = "GreaterThanOrEqualToThreshold"
      missing   = "notBreaching"
      period    = 300
      text      = "The Judge daily cap refused a call (CONTROL daily_cap_usd reached)."
    }
    alarm = {
      pattern   = "{ $.event = \"alarm\" }"
      metric    = "JudgeWorkerAlarm"
      threshold = 1
      operator  = "GreaterThanOrEqualToThreshold"
      missing   = "notBreaching"
      period    = 300
      text      = "The Judge worker logged an alarm event (field kind names it)."
    }
  }
}

resource "aws_cloudwatch_log_metric_filter" "judge" {
  for_each = local.judge_alarms == 1 ? local.judge_filters : {}

  name           = "${local.judge_worker_n}-${each.key}"
  log_group_name = aws_cloudwatch_log_group.judge_worker[0].name
  pattern        = each.value.pattern

  metric_transformation {
    namespace = local.judge_metrics_namespace
    name      = each.value.metric
    value     = "1"
    unit      = "Count"
  }
}

resource "aws_cloudwatch_metric_alarm" "judge" {
  for_each = local.judge_alarms == 1 ? local.judge_filters : {}

  alarm_name          = "${local.judge_worker_n}-${each.key}"
  alarm_description   = "${each.value.text} Log group /ecs/${local.judge_worker_n}."
  namespace           = local.judge_metrics_namespace
  metric_name         = each.value.metric
  statistic           = "Sum"
  period              = each.value.period
  evaluation_periods  = 1
  comparison_operator = each.value.operator
  threshold           = each.value.threshold
  treat_missing_data  = each.value.missing
  alarm_actions       = local.service_alarm_actions
  ok_actions          = local.service_alarm_actions

  depends_on = [aws_cloudwatch_log_metric_filter.judge]
}

# Per-task liveness (#104, several workers for a study session). The container health check
# (taskdef.judge-worker.template.json) fails when this task's heartbeat file is older than 180 s,
# and ECS replaces that task alone; the heartbeat alarm above only sums every worker's lines, so
# it stays quiet while any worker beats. This rule mails when a worker task stops unhealthy or its
# container exits (crash). Deploys and scaling stop tasks with other reasons and do not match.
resource "aws_cloudwatch_event_rule" "judge_worker_stopped" {
  count       = local.judge_alarms
  name        = "${local.judge_worker_n}-stopped"
  description = "A Judge worker task stopped unhealthy or its container exited."
  event_pattern = jsonencode({
    source        = ["aws.ecs"]
    "detail-type" = ["ECS Task State Change"]
    detail = {
      clusterArn = [aws_ecs_cluster.main.arn]
      group      = ["service:${local.judge_worker_n}"]
      lastStatus = ["STOPPED"]
      stoppedReason = [
        { prefix = "Task failed container health checks" },
        { prefix = "Essential container in task exited" },
      ]
    }
  })
}

resource "aws_cloudwatch_event_target" "judge_worker_stopped" {
  count     = local.judge_alarms == 1 && length(local.service_alarm_actions) == 1 ? 1 : 0
  rule      = aws_cloudwatch_event_rule.judge_worker_stopped[0].name
  target_id = "alerts"
  arn       = local.service_alarm_actions[0]
  input_transformer {
    input_paths = {
      reason  = "$.detail.stoppedReason"
      task    = "$.detail.taskArn"
      stopped = "$.detail.stoppedAt"
    }
    input_template = "\"Judge worker task stopped at <stopped>: <reason> (<task>). ECS starts a replacement; check /ecs/${local.judge_worker_n}.\""
  }
}
