# Custom site address (optional): pilot.whomadethis.dev → this environment's CloudFront.
# The domain and its public hosted zone are bought in the console and stay outside Terraform
# (registrant details stay out of code and state; a destroy can never release the domain).
# Here: an ACM certificate in us-east-1 (CloudFront requires it), its DNS validation records,
# and alias records for the site address. The *.cloudfront.net address keeps working.

locals {
  custom_domain = var.site_domain != ""
}

data "aws_route53_zone" "site" {
  count        = local.custom_domain ? 1 : 0
  name         = var.dns_zone_name
  private_zone = false

  lifecycle {
    postcondition {
      condition     = endswith(var.site_domain, ".${self.name}") || var.site_domain == self.name
      error_message = "site_domain must be inside dns_zone_name."
    }
  }
}

resource "aws_acm_certificate" "site" {
  count             = local.custom_domain ? 1 : 0
  provider          = aws.us_east_1
  domain_name       = var.site_domain
  validation_method = "DNS"

  lifecycle {
    create_before_destroy = true
  }
}

resource "aws_route53_record" "site_validation" {
  for_each = local.custom_domain ? {
    for o in aws_acm_certificate.site[0].domain_validation_options : o.domain_name => o
  } : {}

  zone_id         = data.aws_route53_zone.site[0].zone_id
  name            = each.value.resource_record_name
  type            = each.value.resource_record_type
  records         = [each.value.resource_record_value]
  ttl             = 300
  allow_overwrite = true
}

resource "aws_acm_certificate_validation" "site" {
  count                   = local.custom_domain ? 1 : 0
  provider                = aws.us_east_1
  certificate_arn         = aws_acm_certificate.site[0].arn
  validation_record_fqdns = [for r in aws_route53_record.site_validation : r.fqdn]
}

resource "aws_route53_record" "site" {
  for_each = local.custom_domain ? toset(["A", "AAAA"]) : toset([])

  zone_id = data.aws_route53_zone.site[0].zone_id
  name    = var.site_domain
  type    = each.value

  alias {
    name                   = aws_cloudfront_distribution.main.domain_name
    zone_id                = aws_cloudfront_distribution.main.hosted_zone_id
    evaluate_target_health = false
  }
}
