# Secret origin header and member tokens (server SPEC 4.2, 4.5, 4.7).

# X-Origin-Verify: CloudFront adds it, the ALB rule and the API check it.
# Letters and digits only: ALB header conditions treat * and ? as wildcards.
# The value is also in the Terraform state, so the state bucket must be encrypted and restricted.
resource "random_password" "origin_verify" {
  length  = 48
  special = false
}

resource "aws_secretsmanager_secret" "origin_verify" {
  name        = "cowrite/${var.env}/origin-verify"
  description = "X-Origin-Verify header value shared by CloudFront, the ALB rule and the API"

  # 0 lets a deleted environment be made again under the same name (pilot, SPEC 6.4).
  recovery_window_in_days = var.secret_recovery_window_days
}

resource "aws_secretsmanager_secret_version" "origin_verify" {
  secret_id     = aws_secretsmanager_secret.origin_verify.id
  secret_string = random_password.origin_verify.result
}

# Member token hashes. Terraform creates the parameter with a placeholder; the lead enters the
# real value by hand (one of the two manual steps in SPEC 4, the lead's issue-<env>-tokens.sh
# adds or rotates single accounts) and Terraform never overwrites it. The tier holds the map:
# Standard 4 KB is about 54 accounts, so the study uses Advanced (8 KB). Standard -> Advanced is an
# in-place update that re-sends the refreshed real value (provider v6.72.0 resourceParameterUpdate,
# with ignore_changes the planned value is the prior state). Advanced -> Standard, -replace or taint
# RECREATES the parameter with "{}" and wipes every token: never lower the tier. Apply with the
# normal refresh and never while issue-<env>-tokens.sh runs (the apply writes back the map it read).
resource "aws_ssm_parameter" "member_tokens" {
  name        = "/cowrite/${var.env}/member-tokens"
  description = "JSON map {\"<token sha256 hex>\": \"<member_id>\"}. Value is set by hand."
  type        = "SecureString"
  tier        = var.member_tokens_tier
  value       = "{}"

  lifecycle {
    ignore_changes = [value]
  }
}
