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

  # The pilot environment is deleted after the final editor is chosen (SPEC 6.4) and may be made
  # again; a 30-day recovery window would block the same name. Study keeps the default.
  recovery_window_in_days = var.env == "pilot" ? 0 : 30
}

resource "aws_secretsmanager_secret_version" "origin_verify" {
  secret_id     = aws_secretsmanager_secret.origin_verify.id
  secret_string = random_password.origin_verify.result
}

# Member token hashes. Terraform creates the parameter with a placeholder; the lead enters the
# real value by hand (one of the two manual steps in SPEC 4) and Terraform never overwrites it.
resource "aws_ssm_parameter" "member_tokens" {
  name        = "/cowrite/${var.env}/member-tokens"
  description = "JSON map {\"<token sha256 hex>\": \"<member_id>\"}. Value is set by hand."
  type        = "SecureString"
  value       = "{}"

  lifecycle {
    ignore_changes = [value]
  }
}
