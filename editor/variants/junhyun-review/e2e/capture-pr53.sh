#!/usr/bin/env bash
# Synthetic Live browser capture. The existing DynamoDB Local must be running.
set -euo pipefail
root=$(cd "$(dirname "$0")/../../../.." && pwd)
variant="$root/editor/variants/junhyun-review"
run=$(mktemp -d /tmp/cowrite-pr53-capture.XXXXXXXX)
export JUDGE_UI_CAPTURE=${JUDGE_UI_CAPTURE:-"$variant/docs/pr53-ui"}
mkdir -p "$JUDGE_UI_CAPTURE"
export JUDGE_UI_CAPTURE=$(cd "$JUDGE_UI_CAPTURE" && pwd)
test -z "$(ss -H -ltn '( sport = :8010 or sport = :3000 or sport = :3001 )')"
unset AWS_PROFILE AWS_DEFAULT_PROFILE
export BEDROCK_MODEL_ID= COWRITE_JUDGE_BILLABLE_TRANSPORT=
export DATA_BUCKET= CONFIG_BUCKET= TOKENS_PARAM_NAME= TOKENS_LOCAL_JSON=
export APP_ENV=local AWS_EC2_METADATA_DISABLED=true BEDROCK_MODEL_CHOICES='*'
export DDB_ENDPOINT_URL=http://127.0.0.1:8001 DDB_TABLE="cowrite-pr53-${run##*.}"
export DATA_LOCAL_DIR="$run/blobs" JUDGE_DISCLOSURE_ENABLED=true NEXT_PUBLIC_JUDGE_DISCLOSURE=1 JUDGE_E2E=1
export AI_RATE_PER_MIN=500 AI_RATE_PER_DAY=10000

cd "$root/server/backend"
uv run python -m scripts.create_table
uv run python - <<'PY'
from app.judge_disclosure import SLOT_DISCLOSURE_VERSION
from app.store import get_client, key, now_iso, s, table
for member, arm in (("member3", "A"), ("member4", "B")):
    sk = f"JUDGE-ASSIGNMENT#{SLOT_DISCLOSURE_VERSION}#local#main"
    get_client().put_item(TableName=table(), Item={**key(member, sk), "arm": s(arm), "at": s(now_iso())})
PY
export JUDGE_E2E_SEEDED=1
uv run uvicorn app.main:app --host 127.0.0.1 --port 8010 > "$run/api.log" 2>&1 &
api=$!
trap 'kill "$api" 2>/dev/null || true; wait "$api" 2>/dev/null || true' EXIT
for i in $(seq 1 60); do
  if curl -fsS --max-time 1 http://127.0.0.1:8010/api/v1/health > "$run/health.json" 2>/dev/null; then break; fi
  sleep .25
done
test -s "$run/health.json"
cd "$variant"
pnpm exec playwright test --project live --output "$run/playwright" -g "${1:-entire writing trace}"
printf 'Capture directory %s\n' "$JUDGE_UI_CAPTURE"
