# ECR, logs, ECS cluster, bootstrap task definition and the API service (server SPEC 3.2, 4.2, 4.10).
# Terraform owns the service; GitHub Actions owns task definition revisions after the first one.

resource "aws_ecr_repository" "api" {
  name                 = "${local.name}-api"
  image_tag_mutability = "IMMUTABLE"
}

resource "aws_ecr_lifecycle_policy" "api" {
  repository = aws_ecr_repository.api.name

  policy = jsonencode({
    rules = [
      {
        # The bootstrap task definition (Terraform-managed) points at a bootstrap* tag. An image
        # matched here is not counted by the rule below, and 1000 is never reached in practice.
        rulePriority = 1
        description  = "Keep bootstrap images"
        selection = {
          tagStatus     = "tagged"
          tagPrefixList = ["bootstrap"]
          countType     = "imageCountMoreThan"
          countNumber   = 1000
        }
        action = { type = "expire" }
      },
      {
        rulePriority = 2
        description  = "Keep the latest 30 images"
        selection = {
          tagStatus   = "any"
          countType   = "imageCountMoreThan"
          countNumber = 30
        }
        action = { type = "expire" }
      },
    ]
  })
}

resource "aws_cloudwatch_log_group" "api" {
  name              = "/ecs/${local.name}-api"
  retention_in_days = 30
}

resource "aws_ecs_cluster" "main" {
  name = local.name
}

locals {
  container_name = "api"
  container_port = 8000
}

# First revision of family <name>-api (one family per environment). Later revisions come from backend/taskdef.template.json.
resource "aws_ecs_task_definition" "bootstrap" {
  family = "${local.name}-api"

  lifecycle {
    precondition {
      condition     = var.bootstrap_image != ""
      error_message = "Fill in bootstrap_image in envs/<env>/main.tf after pushing the image (README)."
    }
  }
  requires_compatibilities = ["FARGATE"]
  network_mode             = "awsvpc"
  cpu                      = "256"
  memory                   = "512"
  execution_role_arn       = aws_iam_role.task_execution.arn
  task_role_arn            = aws_iam_role.task.arn

  runtime_platform {
    operating_system_family = "LINUX"
    cpu_architecture        = "X86_64"
  }

  container_definitions = jsonencode([{
    name      = local.container_name
    image     = var.bootstrap_image
    essential = true
    portMappings = [{
      containerPort = local.container_port
      protocol      = "tcp"
    }]
    environment = [
      { name = "APP_ENV", value = var.env },
      { name = "AWS_REGION", value = var.region },
      { name = "DDB_TABLE", value = aws_dynamodb_table.main.name },
      # Empty on purpose: the app default is local DynamoDB (http://localhost:8001).
      { name = "DDB_ENDPOINT_URL", value = "" },
      { name = "DATA_BUCKET", value = aws_s3_bucket.this["data"].bucket },
      { name = "CONFIG_BUCKET", value = aws_s3_bucket.this["config"].bucket },
      { name = "TOKENS_PARAM_NAME", value = aws_ssm_parameter.member_tokens.name },
      { name = "GIT_SHA", value = "bootstrap" },
    ]
    secrets = [
      { name = "ORIGIN_VERIFY_HEADER", valueFrom = aws_secretsmanager_secret.origin_verify.arn },
    ]
    logConfiguration = {
      logDriver = "awslogs"
      options = {
        awslogs-group         = aws_cloudwatch_log_group.api.name
        awslogs-region        = var.region
        awslogs-stream-prefix = "api"
      }
    }
  }])
}

resource "aws_ecs_service" "api" {
  name            = "${local.name}-api"
  cluster         = aws_ecs_cluster.main.id
  task_definition = aws_ecs_task_definition.bootstrap.arn
  launch_type     = "FARGATE"
  # Fixed at 1, no autoscaling (SPEC 4.10).
  desired_count                     = 1
  health_check_grace_period_seconds = 30

  network_configuration {
    subnets          = aws_subnet.public[*].id
    security_groups  = [aws_security_group.task.id]
    assign_public_ip = true
  }

  load_balancer {
    target_group_arn = aws_lb_target_group.api.arn
    container_name   = local.container_name
    container_port   = local.container_port
  }

  deployment_circuit_breaker {
    enable   = true
    rollback = true
  }

  # Only task_definition is ignored; Terraform keeps managing everything else (SPEC 3.2).
  lifecycle {
    ignore_changes = [task_definition]
  }

  # The first apply waits until the task is healthy, so a broken start fails the apply
  # instead of leaving a FAILED deployment behind.
  wait_for_steady_state = true

  # Everything the first task needs must exist before the service starts it: the target group
  # attached to the ALB, the secret value, role permissions, the internet route and SG rules.
  depends_on = [
    aws_lb_listener_rule.origin_verified,
    aws_secretsmanager_secret_version.origin_verify,
    aws_iam_role_policy_attachment.task_execution_managed,
    aws_iam_role_policy.task_execution,
    aws_iam_role_policy.task,
    aws_route.public_internet,
    aws_route_table_association.public,
    aws_vpc_security_group_ingress_rule.task_from_alb,
    aws_vpc_security_group_egress_rule.task_all,
    aws_vpc_security_group_egress_rule.alb_to_tasks,
  ]
}
