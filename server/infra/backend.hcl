# Shared S3 backend setting for every root here (account/, envs/pilot/, envs/study/). Committed (not
# secret); CI plan needs it too. Each root sets its own state key.
#   terraform init -backend-config=../backend.hcl        (account/)
#   terraform init -backend-config=../../backend.hcl     (envs/<env>/)
# Fill in the state bucket name (made by hand once; also state_bucket_name in envs/<env>/main.tf).
bucket = "cowrite-ysai-tfstate"
