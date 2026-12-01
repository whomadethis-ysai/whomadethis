# IAM roles (server SPEC 4.6). Lead roles only; per-member variant roles come later
# (the variant-name ↔ member prefix mapping is still to be redesigned, SPEC 4.6).

# ---------- ECS ----------

data "aws_iam_policy_document" "ecs_tasks_assume" {
  statement {
    actions = ["sts:AssumeRole"]
    principals {
      type        = "Service"
      identifiers = ["ecs-tasks.amazonaws.com"]
    }
  }
}

# Execution role: pull from ECR, write logs, read the origin-verify secret.
resource "aws_iam_role" "task_execution" {
  name               = "${local.name}-api-task-execution"
  assume_role_policy = data.aws_iam_policy_document.ecs_tasks_assume.json
}

resource "aws_iam_role_policy_attachment" "task_execution_managed" {
  role       = aws_iam_role.task_execution.name
  policy_arn = "arn:aws:iam::aws:policy/service-role/AmazonECSTaskExecutionRolePolicy"
}

data "aws_iam_policy_document" "task_execution" {
  statement {
    sid       = "ReadOriginVerifySecret"
    actions   = ["secretsmanager:GetSecretValue"]
    resources = [aws_secretsmanager_secret.origin_verify.arn]
  }
}

resource "aws_iam_role_policy" "task_execution" {
  name   = "origin-verify-secret"
  role   = aws_iam_role.task_execution.id
  policy = data.aws_iam_policy_document.task_execution.json
}

# Task role: what the API itself may call.
resource "aws_iam_role" "task" {
  name               = "${local.name}-api-task"
  assume_role_policy = data.aws_iam_policy_document.ecs_tasks_assume.json
}

data "aws_iam_policy_document" "task" {
  dynamic "statement" {
    for_each = length(var.bedrock_model_arns) > 0 ? [1] : []
    content {
      sid       = "InvokeChosenModels"
      actions   = ["bedrock:InvokeModel"]
      resources = var.bedrock_model_arns
    }
  }

  statement {
    sid = "TableItems"
    actions = [
      "dynamodb:GetItem",
      "dynamodb:BatchGetItem",
      "dynamodb:PutItem",
      "dynamodb:UpdateItem",
      "dynamodb:DeleteItem",
      "dynamodb:Query",
      "dynamodb:TransactWriteItems",
      "dynamodb:ConditionCheckItem",
    ]
    resources = [aws_dynamodb_table.main.arn]
  }

  statement {
    sid     = "DataObjects"
    actions = ["s3:GetObject", "s3:PutObject"]
    resources = [
      "${aws_s3_bucket.this["data"].arn}/snapshots/*",
      "${aws_s3_bucket.this["data"].arn}/blobs/*",
      "${aws_s3_bucket.this["data"].arn}/verification/*",
    ]
  }

  # Shared research dashboard snapshot (research/dashboard/snapshot.json): read only. The lead
  # uploads it from their PC; the API never writes under research/. With no s3:ListBucket on
  # this role, a missing key comes back as AccessDenied (403), not NoSuchKey.
  statement {
    sid       = "ResearchObjectsReadOnly"
    actions   = ["s3:GetObject"]
    resources = ["${aws_s3_bucket.this["data"].arn}/research/*"]
  }

  statement {
    sid       = "ConfigObjects"
    actions   = ["s3:GetObject"]
    resources = ["${aws_s3_bucket.this["config"].arn}/config/*"]
  }

  statement {
    sid       = "MemberTokens"
    actions   = ["ssm:GetParameter"]
    resources = [aws_ssm_parameter.member_tokens.arn]
  }
}

resource "aws_iam_role_policy" "task" {
  name   = "cowrite-api"
  role   = aws_iam_role.task.id
  policy = data.aws_iam_policy_document.task.json
}

# ---------- GitHub OIDC ----------

# The OIDC provider is account-wide, so account/ makes it once; both environments use it.

locals {
  # sub with include_claim_keys = ["repo", "context", "event_name", "actor"] (SPEC 4.6).
  # The @ids stay "*" until the real sub is checked (I0 prerequisite).
  github_sub_repo = "repo:${var.github_owner}@${var.github_owner_id}/${var.github_repo}@${var.github_repo_id}"
  lead            = var.lead_github_user

  github_role_subs = { for k, v in local.github_role_subs_all : k => v if k != "deploy-preview" || var.enable_preview_deploy }

  # Release deploys (deploy-study.yml): the lead's push of a release tag, and the lead's
  # Run workflow on main with an earlier tag (rollback). Empty pattern = none (pilot).
  release_subs = var.release_tag_pattern == "" ? [] : [
    "${local.github_sub_repo}:ref:refs/tags/${var.release_tag_pattern}:event_name:push:actor:${local.lead}",
    "${local.github_sub_repo}:ref:refs/heads/main:event_name:workflow_dispatch:actor:${local.lead}",
  ]

  github_role_subs_all = {
    deploy-backend = distinct(concat([
      "${local.github_sub_repo}:ref:refs/heads/main:event_name:push:actor:${local.lead}",
      "${local.github_sub_repo}:ref:refs/heads/main:event_name:workflow_dispatch:actor:${local.lead}", # rollback
    ], local.release_subs))
    infra-plan = [
      "${local.github_sub_repo}:pull_request:event_name:pull_request:actor:${local.lead}",
    ]
    deploy-variant-lead = concat([
      "${local.github_sub_repo}:ref:refs/heads/*:event_name:push:actor:${local.lead}",
    ], local.release_subs)
    # Preview builds: anyone with write access pushes preview/<variant>/<version> (editor SPEC
    # 8.7); deleting the branch runs the cleanup from main's workflow file (a delete event's
    # ref is the default branch). The policy below only reaches p/* and config/preview/*.
    deploy-preview = [
      "${local.github_sub_repo}:ref:refs/heads/preview/*:event_name:push:actor:*",
      "${local.github_sub_repo}:ref:refs/heads/main:event_name:delete:actor:*",
    ]
  }
}

data "aws_iam_policy_document" "github_assume" {
  for_each = local.github_role_subs

  statement {
    actions = ["sts:AssumeRoleWithWebIdentity"]

    principals {
      type        = "Federated"
      identifiers = [var.github_oidc_provider_arn]
    }

    condition {
      test     = "StringEquals"
      variable = "token.actions.githubusercontent.com:aud"
      values   = ["sts.amazonaws.com"]
    }

    condition {
      test     = "StringLike"
      variable = "token.actions.githubusercontent.com:sub"
      values   = each.value
    }
  }
}

resource "aws_iam_role" "github" {
  for_each = local.github_role_subs

  name                 = "${local.name}-${each.key}"
  assume_role_policy   = data.aws_iam_policy_document.github_assume[each.key].json
  max_session_duration = 3600
}

# deploy-backend: push one ECR repository, register task definitions, update one service.
data "aws_iam_policy_document" "deploy_backend" {
  statement {
    sid       = "EcrLogin"
    actions   = ["ecr:GetAuthorizationToken"]
    resources = ["*"]
  }

  statement {
    sid = "EcrPush"
    actions = [
      "ecr:BatchCheckLayerAvailability",
      "ecr:InitiateLayerUpload",
      "ecr:UploadLayerPart",
      "ecr:CompleteLayerUpload",
      "ecr:PutImage",
      "ecr:BatchGetImage",
      "ecr:DescribeImages",
    ]
    resources = [aws_ecr_repository.api.arn]
  }

  statement {
    sid       = "TaskDefinitions"
    actions   = ["ecs:RegisterTaskDefinition", "ecs:DescribeTaskDefinition"]
    resources = ["*"]
  }

  statement {
    sid       = "OneService"
    actions   = ["ecs:UpdateService", "ecs:DescribeServices"]
    resources = [aws_ecs_service.api.id]
  }

  statement {
    sid       = "PassTaskRoles"
    actions   = ["iam:PassRole"]
    resources = [aws_iam_role.task_execution.arn, aws_iam_role.task.arn]
    condition {
      test     = "StringEquals"
      variable = "iam:PassedToService"
      values   = ["ecs-tasks.amazonaws.com"]
    }
  }
}

resource "aws_iam_role_policy" "deploy_backend" {
  name   = "deploy-backend"
  role   = aws_iam_role.github["deploy-backend"].id
  policy = data.aws_iam_policy_document.deploy_backend.json
}

# infra-plan: read-only, but never research data (SPEC 4.6).
resource "aws_iam_role_policy_attachment" "infra_plan_readonly" {
  role       = aws_iam_role.github["infra-plan"].name
  policy_arn = "arn:aws:iam::aws:policy/ReadOnlyAccess"
}

data "aws_iam_policy_document" "infra_plan" {
  statement {
    sid       = "ListState"
    actions   = ["s3:ListBucket"]
    resources = ["arn:aws:s3:::${var.state_bucket_name}"]
  }

  # Only this environment's state: the other environment's state holds its origin-verify secret.
  statement {
    sid       = "ReadState"
    actions   = ["s3:GetObject"]
    resources = ["arn:aws:s3:::${var.state_bucket_name}/cowrite/${var.env}.tfstate"]
  }

  # ReadOnlyAccess allows s3:Get* on every object, so the narrow Allow above is not enough.
  # Deny reading any S3 object except this environment's state (and its lock file);
  # plan does not need other objects.
  statement {
    sid     = "NoOtherObjects"
    effect  = "Deny"
    actions = ["s3:GetObject*"]
    not_resources = [
      "arn:aws:s3:::${var.state_bucket_name}/cowrite/${var.env}.tfstate",
      "arn:aws:s3:::${var.state_bucket_name}/cowrite/${var.env}.tfstate.tflock",
    ]
  }

  # Parameters outside this environment's path (other environments' member token hashes).
  # ReadOnlyAccess allows ssm:GetParameter*, and the aws/ssm key lets any account principal decrypt
  # through SSM. This environment's own parameter stays readable because plan refreshes it.
  statement {
    sid           = "NoOtherTokens"
    effect        = "Deny"
    actions       = ["ssm:GetParameter*"]
    not_resources = ["arn:aws:ssm:*:${local.account_id}:parameter/cowrite/${var.env}/*"]
  }

  # GetParametersByPath is authorized on the requested path, not on each returned parameter, so
  # /cowrite with Recursive=true would bypass the Deny above. plan never calls it.
  statement {
    sid       = "NoPathReads"
    effect    = "Deny"
    actions   = ["ssm:GetParametersByPath"]
    resources = ["*"]
  }

  # Research data of every environment, not only this one: ReadOnlyAccess covers the whole
  # account, so a pilot role must not read study data either (and the other way round).
  statement {
    sid       = "NoResearchObjects"
    effect    = "Deny"
    actions   = ["s3:GetObject*"]
    resources = ["arn:aws:s3:::cowrite-*-data-${local.account_id}/*"]
  }

  statement {
    sid    = "NoResearchItems"
    effect = "Deny"
    # PartiQLSelect too: ReadOnlyAccess allows it, and ExecuteStatement SELECT would read the items.
    actions = ["dynamodb:GetItem", "dynamodb:BatchGetItem", "dynamodb:Query", "dynamodb:Scan", "dynamodb:PartiQLSelect"]
    resources = [
      "arn:aws:dynamodb:*:${local.account_id}:table/cowrite-*",
      "arn:aws:dynamodb:*:${local.account_id}:table/cowrite-*/*",
    ]
  }
}

resource "aws_iam_role_policy" "infra_plan" {
  name   = "infra-plan"
  role   = aws_iam_role.github["infra-plan"].id
  policy = data.aws_iam_policy_document.infra_plan.json

  lifecycle {
    precondition {
      condition     = var.state_bucket_name != ""
      error_message = "Fill in state_bucket_name in envs/<env>/main.tf (same as server/infra/backend.hcl)."
    }
  }
}

# deploy-variant-lead: every variant prefix, _template, _sdk, and invalidation of this distribution.
data "aws_iam_policy_document" "deploy_variant_lead" {
  statement {
    sid       = "SiteObjects"
    actions   = ["s3:PutObject", "s3:DeleteObject"]
    resources = ["${aws_s3_bucket.this["site"].arn}/v/*"]
  }

  statement {
    sid       = "ConfigObjects"
    actions   = ["s3:PutObject", "s3:DeleteObject"]
    resources = ["${aws_s3_bucket.this["config"].arn}/config/*"]
  }

  statement {
    sid       = "ListSite"
    actions   = ["s3:ListBucket"]
    resources = [aws_s3_bucket.this["site"].arn]
    condition {
      test     = "StringLike"
      variable = "s3:prefix"
      values   = ["v/*"]
    }
  }

  statement {
    sid       = "ListConfig"
    actions   = ["s3:ListBucket"]
    resources = [aws_s3_bucket.this["config"].arn]
    condition {
      test     = "StringLike"
      variable = "s3:prefix"
      values   = ["config/*"]
    }
  }

  # Release deploys also put the shared onboarding app and the site root page (deploy-study.sh).
  dynamic "statement" {
    for_each = var.release_tag_pattern == "" ? [] : [1]
    content {
      sid       = "ReleaseSiteObjects"
      actions   = ["s3:PutObject", "s3:DeleteObject"]
      resources = ["${aws_s3_bucket.this["site"].arn}/onboarding/*", "${aws_s3_bucket.this["site"].arn}/index.html"]
    }
  }

  dynamic "statement" {
    for_each = var.release_tag_pattern == "" ? [] : [1]
    content {
      sid       = "ReleaseListOnboarding"
      actions   = ["s3:ListBucket"]
      resources = [aws_s3_bucket.this["site"].arn]
      condition {
        test     = "StringLike"
        variable = "s3:prefix"
        values   = ["onboarding/*"]
      }
    }
  }

  statement {
    sid       = "Invalidate"
    actions   = ["cloudfront:CreateInvalidation"]
    resources = [aws_cloudfront_distribution.main.arn]
  }
}

resource "aws_iam_role_policy" "deploy_variant_lead" {
  name   = "deploy-variant-lead"
  role   = aws_iam_role.github["deploy-variant-lead"].id
  policy = data.aws_iam_policy_document.deploy_variant_lead.json
}

# deploy-preview: preview builds only (p/*, config/preview/*), never the main variants (v/*).
data "aws_iam_policy_document" "deploy_preview" {
  statement {
    sid       = "PreviewSiteObjects"
    actions   = ["s3:PutObject", "s3:DeleteObject"]
    resources = ["${aws_s3_bucket.this["site"].arn}/p/*"]
  }

  statement {
    sid       = "PreviewConfigObjects"
    actions   = ["s3:PutObject", "s3:DeleteObject"]
    resources = ["${aws_s3_bucket.this["config"].arn}/config/preview/*"]
  }

  statement {
    sid       = "ListPreviewSite"
    actions   = ["s3:ListBucket"]
    resources = [aws_s3_bucket.this["site"].arn]
    condition {
      test     = "StringLike"
      variable = "s3:prefix"
      values   = ["p/*"]
    }
  }

  statement {
    sid       = "ListPreviewConfig"
    actions   = ["s3:ListBucket"]
    resources = [aws_s3_bucket.this["config"].arn]
    condition {
      test     = "StringLike"
      variable = "s3:prefix"
      values   = ["config/preview/*"]
    }
  }

  statement {
    sid       = "Invalidate"
    actions   = ["cloudfront:CreateInvalidation"]
    resources = [aws_cloudfront_distribution.main.arn]
  }
}

resource "aws_iam_role_policy" "deploy_preview" {
  count  = var.enable_preview_deploy ? 1 : 0
  name   = "deploy-preview"
  role   = aws_iam_role.github["deploy-preview"].id
  policy = data.aws_iam_policy_document.deploy_preview.json
}
