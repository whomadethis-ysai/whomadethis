#!/usr/bin/env bash
# Synthetic Live browser capture. The existing DynamoDB Local must be running.
set -euo pipefail
if ! command -v python3 >/dev/null 2>&1; then
  echo "python3 is required to verify that the capture ports are free." >&2
  exit 1
fi
python3 - <<'PYPORT'
import errno
import socket
import sys

for port in (8010, 3000, 3001):
    for family, address in ((socket.AF_INET, "127.0.0.1"), (socket.AF_INET6, "::1")):
        try:
            with socket.socket(family, socket.SOCK_STREAM) as sock:
                sock.settimeout(1)
                sock.connect((address, port))
        except OSError as exc:
            if exc.errno == errno.ECONNREFUSED:
                continue
            if family == socket.AF_INET6 and exc.errno in (
                errno.EAFNOSUPPORT, errno.EADDRNOTAVAIL, errno.EPROTONOSUPPORT,
            ):
                continue
            sys.exit(f"Could not verify capture port {address}:{port}: {exc}")
        sys.exit(f"Capture port {port} is already in use on {address}. Stop its listener before testing.")
PYPORT
if [[ "${1:-}" == --check-ports ]]; then exit 0; fi
root=$(cd "$(dirname "$0")/../../../.." && pwd)
variant="$root/editor/variants/junhyun-review"
# The Backend started below must speak the contract this checkout's SDK was built for.
contract=$(sed -n 's/^export const CONTRACT_VERSION = "\([0-9][0-9.]*\)";$/\1/p' "$root/editor/packages/editor-sdk/src/api.ts")
if [[ ! "$contract" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
  echo "Could not read CONTRACT_VERSION from editor/packages/editor-sdk/src/api.ts." >&2
  exit 1
fi
run=$(mktemp -d "${TMPDIR:-/tmp}/cowrite-pr53-capture.XXXXXXXX")
export JUDGE_UI_CAPTURE=${JUDGE_UI_CAPTURE:-"$variant/docs/pr53-ui"}
mkdir -p "$JUDGE_UI_CAPTURE"
export JUDGE_UI_CAPTURE=$(cd "$JUDGE_UI_CAPTURE" && pwd)
unset AWS_PROFILE AWS_DEFAULT_PROFILE
export BEDROCK_MODEL_ID= COWRITE_JUDGE_BILLABLE_TRANSPORT=
export DATA_BUCKET= CONFIG_BUCKET= TOKENS_PARAM_NAME= TOKENS_LOCAL_JSON=
export APP_ENV=local AWS_EC2_METADATA_DISABLED=true BEDROCK_MODEL_CHOICES='*'
export DDB_ENDPOINT_URL=http://127.0.0.1:8001 DDB_TABLE="cowrite-pr53-${run##*.}"
export GIT_SHA="judge-capture-${run##*.}"
export DATA_LOCAL_DIR="$run/blobs" JUDGE_DISCLOSURE_ENABLED=true NEXT_PUBLIC_JUDGE_DISCLOSURE=1 JUDGE_E2E=1
export AI_RATE_PER_MIN=500 AI_RATE_PER_DAY=10000

cd "$root/server/backend"
uv run python -m scripts.create_table
uv run python - <<'PY'
from app.judge_disclosure import AB_DISCLOSURE_VERSION
from app.store import get_client, key, now_iso, s, table
for member, arm in (("member3", "A"), ("member4", "B")):
    sk = f"JUDGE-ASSIGNMENT#{AB_DISCLOSURE_VERSION}#local#main"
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
if ! kill -0 "$api" 2>/dev/null || ! python3 - "$run/health.json" "$contract" <<'PYHEALTH'
import json
import os
import sys

with open(sys.argv[1]) as stream:
    health = json.load(stream)
sys.exit(health.get("contract_version") != sys.argv[2] or health.get("git_sha") != os.environ["GIT_SHA"])
PYHEALTH
then
  echo "Capture requires this run's Backend with contract $contract. See $run/api.log." >&2
  exit 1
fi
cd "$variant"
pnpm exec playwright test --project live --output "$run/playwright" -g "${1:-entire writing trace}"
printf 'Capture directory %s\n' "$JUDGE_UI_CAPTURE"
