# IAM Access Analyzer, external access only (free): reports resources in this account that are
# shared outside it (buckets, roles, keys, ...). The unused-access analyzer is paid and not used.
resource "aws_accessanalyzer_analyzer" "external" {
  analyzer_name = "cowrite-external-access"
  type          = "ACCOUNT"
}
