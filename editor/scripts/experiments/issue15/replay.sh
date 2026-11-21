#!/usr/bin/env bash
# Local reproduction of the Issue #15 synthetic fixtures. No services or model calls.
set -euo pipefail
umask 077

here=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)
editor=$(cd -- "$here/../../.." && pwd -P)
backend="$editor/../server/backend"
if [[ -L "$here/data" ]]; then
  echo "Replay output directory must not be a symbolic link: $here/data" >&2
  exit 1
fi
mkdir -p -- "$here/data"
run=$(mktemp -d "$here/data/replay.XXXXXXXX")
echo "Synthetic replay output: $run"

export PYTHONDONTWRITEBYTECODE=1
export PYTHONUTF8=1
export COREPACK_ENABLE_NETWORK=0
export npm_config_offline=true
unset PYTHONPATH

(
  cd -- "$here/judge_sim"
  python3 -m unittest -v test_judge_protocol.py
  python3 mock_judge_pilot.py "$run/judge_sim/out"
  python3 judge_protocol.py --packets "$run/judge_sim/out/judge_packets.jsonl" \
    --ratings "$run/judge_sim/out/judge_ratings.jsonl"
)

python3 "$here/generate.py" "$run/engineering"
python3 - "$run/engineering/summary.json" "$here/summary.json" <<'PY'
import json
import sys
from pathlib import Path

actual, pinned = (json.loads(Path(path).read_text(encoding="utf-8")) for path in sys.argv[1:])
if actual != pinned or sum(actual[arm]["sessions"] for arm in ("B", "C")) != 60:
    raise SystemExit("Synthetic summary or session count differs from the pinned result")
print("Engineering summary and 60-session count: PASS")
PY

validate_traces() {
  (cd -- "$editor" && node --import tsx "$here/validate_sdk.mts" "$1")
  (cd -- "$backend" && uv run --offline --frozen --no-sync python "$here/validate_backend.py" "$1")
}
validate_traces "$run/engineering/sessions.jsonl"

# The archived scripts find fixtures and data relative to their own location.
# Isolate each run without editing those scripts or copying previous generated data.
mkdir -- "$run/role_sim"
cp -- "$here"/role_sim/{simulate_roles,score_evidence,manual_judge,integrity_audit}.py \
  "$here"/role_sim/manual_blind_{cases.jsonl,key.json} "$run/role_sim/"
(
  cd -- "$run/role_sim"
  export PYTHONPATH="$here"
  python3 simulate_roles.py
  python3 score_evidence.py
  python3 manual_judge.py
  python3 integrity_audit.py
  cd -- data
  sha256sum -c "$here/role_sim/expected.sha256"
)
validate_traces "$run/role_sim/data/sessions.jsonl"
echo "Issue #15 synthetic replay: PASS ($run)"
