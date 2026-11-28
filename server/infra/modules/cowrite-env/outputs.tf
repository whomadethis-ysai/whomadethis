# Values to register as GitHub Actions variables (server SPEC 3.2, 4.7) and to check after apply.

output "site_url" {
  description = "Base URL (SITE_BASE_URL). Variants live at <site_url>/v/<variant>/."
  value       = local.custom_domain ? "https://${var.site_domain}" : "https://${aws_cloudfront_distribution.main.domain_name}"
}

output "cloudfront_url" {
  description = "The default *.cloudfront.net address (keeps working with a custom domain)."
  value       = "https://${aws_cloudfront_distribution.main.domain_name}"
}

output "cloudfront_distribution_id" {
  value = aws_cloudfront_distribution.main.id
}

output "dashboard_url" {
  description = "CloudWatch operations dashboard (dashboard.tf). Also in the AWS mobile app under CloudWatch > Dashboards."
  value       = "https://${var.region}.console.aws.amazon.com/cloudwatch/home?region=${var.region}#dashboards/dashboard/${aws_cloudwatch_dashboard.main.dashboard_name}"
}

output "ecr_repository_url" {
  description = "Push the bootstrap image here before the full apply (README)."
  value       = aws_ecr_repository.api.repository_url
}

output "alb_dns_name" {
  description = "Should resolve to private IPs only (SPEC 4.5 smoke check)."
  value       = aws_lb.api.dns_name
}

# GitHub Actions variables for backend-deploy.yml (SPEC 4.7)
output "github_actions_backend" {
  value = {
    AWS_DEPLOY_ROLE_ARN = aws_iam_role.github["deploy-backend"].arn
    ECR_REPOSITORY      = aws_ecr_repository.api.name
    ECS_CLUSTER         = aws_ecs_cluster.main.name
    ECS_SERVICE         = aws_ecs_service.api.name
    TASK_EXEC_ROLE_ARN  = aws_iam_role.task_execution.arn
    TASK_ROLE_ARN       = aws_iam_role.task.arn
  }
}

# Values for backend/taskdef.template.json
output "task_settings" {
  value = {
    log_group          = aws_cloudwatch_log_group.api.name
    ecr_repository_url = aws_ecr_repository.api.repository_url
    ddb_table          = aws_dynamodb_table.main.name
    data_bucket        = aws_s3_bucket.this["data"].bucket
    config_bucket      = aws_s3_bucket.this["config"].bucket
    tokens_param_name  = aws_ssm_parameter.member_tokens.name
    origin_verify_arn  = aws_secretsmanager_secret.origin_verify.arn
  }
}

# GitHub Actions variables for the variant workflows (editor SPEC 3, 8.6)
output "github_actions_editor" {
  value = {
    SITE_BUCKET          = aws_s3_bucket.this["site"].bucket
    CONFIG_BUCKET        = aws_s3_bucket.this["config"].bucket
    DEPLOY_ROLE_ARN_LEAD = aws_iam_role.github["deploy-variant-lead"].arn
    # Preview builds (deploy-preview.yml): p/* and config/preview/* only.
    DEPLOY_ROLE_ARN_PREVIEW = var.enable_preview_deploy ? aws_iam_role.github["deploy-preview"].arn : null # null in study (no preview builds)
  }
}

output "infra_plan_role_arn" {
  value = aws_iam_role.github["infra-plan"].arn
}

# Values for backend/taskdef.judge-worker.template.json (render_taskdef --service judge-worker)
# and the lead's deploy script. null without enable_judge_worker.
output "judge_worker" {
  value = var.enable_judge_worker ? {
    task_role_arn = aws_iam_role.judge_worker_task[0].arn
    log_group     = aws_cloudwatch_log_group.judge_worker[0].name
    ecs_service   = aws_ecs_service.judge_worker[0].name
    family        = aws_ecs_task_definition.judge_worker_bootstrap[0].family
  } : null
}
