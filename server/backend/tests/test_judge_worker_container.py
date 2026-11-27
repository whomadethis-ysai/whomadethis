"""Container smoke of the Judge worker image (shell design draft section 9 item 9, M4).

Opt-in: runs only when JW_CONTAINER_IMAGE names a locally built worker image, e.g.

    docker build --platform linux/amd64 -f server/backend/Dockerfile --target worker \\
        -t cowrite-judge-worker:local .            # from the repository root
    JW_CONTAINER_IMAGE=cowrite-judge-worker:local \\
        uv run pytest -q tests/test_judge_worker_container.py

The image's own entry point (python -m judge_worker --once, the bundled Node Runner in mock mode,
FakeTransport with APP_ENV=local) claims a frozen session from this test's DynamoDB Local table
and publishes it. Run this file on its own: the real worker claims any queued JOB of the table.
JW_CONTAINER_DDB is the DynamoDB Local address seen from inside the container (default
http://host.docker.internal:8001, Docker Desktop). No AWS, no paid call.
"""

from __future__ import annotations

import json
import os
import subprocess
from collections import Counter
from datetime import UTC, datetime
from pathlib import Path

import pytest

from app.judge_job import get_job, list_calls
from app.store import table
from judge_worker.config import MOCK_PRICES
from tests.judge_worker_invariants import check_invariants
from tests.test_judge_job import judge_on, participants  # noqa: F401 (fixtures)
from tests.test_judge_shell import control  # noqa: F401 (fixture)
from tests.test_judge_worker_integration import released
from tests.test_judge_worker_ipc import frozen  # noqa: F401 (fixture)

IMAGE = os.environ.get("JW_CONTAINER_IMAGE", "")
BACKEND = Path(__file__).resolve().parents[1]
PRICES_IN_IMAGE = "/srv/server/backend/judge_worker/prices.verified.json"  # deploy-study.sh
DDB = os.environ.get("JW_CONTAINER_DDB", "http://host.docker.internal:8001")

pytestmark = pytest.mark.skipif(not IMAGE, reason="JW_CONTAINER_IMAGE is not set (opt-in)")


def _docker(*args: str, timeout: float = 240) -> subprocess.CompletedProcess:
    return subprocess.run(["docker", *args], capture_output=True, text=True, timeout=timeout)


def test_image_layout():
    """What the worker needs is in the image, and the user is not root."""
    done = _docker(
        "run",
        "--rm",
        "--entrypoint",
        "sh",
        IMAGE,
        "-c",
        "id -u; node --version; test -s /srv/editor/dist/judge-worker-entry.mjs && echo bundle; "
        "test -s /srv/editor/scripts/experiments/issue15/JUDGE_PROMPT_V1.md && echo prompt; "
        "cd /srv/server/backend && .venv/bin/python -c "
        "'from scripts.publish_judge import approved_hashes; "
        "from judge_worker.config import check_models; check_models(); "
        "print(len(approved_hashes()))'",
    )
    assert done.returncode == 0, done.stderr
    uid, node, bundle, prompt, hashes = done.stdout.split()
    assert (
        uid != "0"
        and node.startswith("v24.")
        and (bundle, prompt, hashes)
        == (
            "bundle",
            "prompt",
            "2",
        )
    )


def test_study_without_billable_settings_refuses_to_start():
    """APP_ENV=study with no authorization: exit 2 before any AWS call (config check)."""
    done = _docker(
        "run",
        "--rm",
        "-e",
        "APP_ENV=study",
        "-e",
        "BEDROCK_MODEL_ID=deepseek.v3.2",
        "-e",
        "JUDGE_DISCLOSURE_ENABLED=true",
        "-e",
        "DDB_ENDPOINT_URL=http://127.0.0.1:9",
        IMAGE,
        "python",
        "-m",
        "judge_worker",
        "--once",
    )
    assert done.returncode == 2, done.stdout + done.stderr
    assert "JUDGE_AUTHORIZATION_ID" in done.stderr
    done = _docker(
        "run", "--rm", "-e", "APP_ENV=study", "-e", "BEDROCK_MODEL_ID=deepseek.v3.2",
        "-e", "JUDGE_DISCLOSURE_ENABLED=true", "-e", "JUDGE_TRANSPORT=fake",
        IMAGE, "python", "-m", "judge_worker", "--once",
    )  # fmt: skip
    assert done.returncode == 2 and "local only" in done.stderr


def test_check_mode_needs_the_verified_price_file_in_the_image(tmp_path):
    """The deploy script's start-up check (--check) with the paused study settings: refused while
    the image has no verified price file at the rendered path; passes with one. No AWS call."""
    env = []
    for item in (
        "APP_ENV=study", "BEDROCK_MODEL_ID=deepseek.v3.2", "JUDGE_DISCLOSURE_ENABLED=true",
        "JUDGE_TRANSPORT=bedrock", "JUDGE_AUTHORIZATION_ID=test-approval",
        "COWRITE_JUDGE_BILLABLE_TRANSPORT=explicitly-approved", "JUDGE_WORKER_PAUSED=true",
        f"JUDGE_PRICES_FILE={PRICES_IN_IMAGE}", "DDB_ENDPOINT_URL=http://127.0.0.1:9",
    ):  # fmt: skip
        env += ["-e", item]
    check = [IMAGE, "python", "-m", "judge_worker", "--check"]
    if not (BACKEND / "judge_worker/prices.verified.json").exists():
        done = _docker("run", "--rm", *env, *check)
        assert done.returncode == 2 and "prices.verified.json" in done.stderr, done.stderr
    cards = [{**card, "status": "verified", "verified_on": "2026-11-27"} for card in MOCK_PRICES]
    prices = tmp_path / "prices.verified.json"
    prices.write_text(json.dumps(cards))
    prices.chmod(0o644)
    mount = ["-v", f"{prices}:{PRICES_IN_IMAGE}:ro"]
    done = _docker("run", "--rm", *env, *mount, *check)
    assert done.returncode == 0, done.stderr
    assert json.loads(done.stdout.splitlines()[-1])["event"] == "config_ok"


def test_one_cycle_in_the_container_publishes_a_frozen_session(frozen, tmp_path, control):  # noqa: F811
    member, sid = released(frozen)
    blobs = Path(os.environ["DATA_LOCAL_DIR"])
    done = _docker(
        "run",
        "--rm",
        "--add-host=host.docker.internal:host-gateway",
        "-v",
        f"{blobs}:{blobs}",
        "-e",
        "APP_ENV=local",
        "-e",
        "JUDGE_TRANSPORT=fake",
        "-e",
        "JUDGE_DISCLOSURE_ENABLED=true",
        "-e",
        "JUDGE_WORKER_ID=container-smoke",
        "-e",
        f"DDB_TABLE={table()}",
        "-e",
        f"DDB_ENDPOINT_URL={DDB}",
        "-e",
        f"DATA_LOCAL_DIR={blobs}",
        "-e",
        "GIT_SHA=container-smoke",
        IMAGE,
        "python",
        "-m",
        "judge_worker",
        "--once",
    )
    assert done.returncode == 0, done.stderr[-3000:]
    events = [json.loads(line) for line in done.stdout.splitlines() if line.startswith("{")]
    names = [e.get("event") for e in events]
    assert "worker_start" in names and "claimed" in names and "worker_stop" in names
    assert any(e.get("event") == "worker_heartbeat" and e.get("git_sha") for e in events)
    job = get_job(member, sid)
    assert (job["state"]["S"], job["end_reason"]["S"]) == ("published", "complete")
    statuses = Counter(c["status"]["S"] for c in list_calls(member, sid))
    assert set(statuses) == {"succeeded"}
    check_invariants(member, sid, converse_count=sum(statuses.values()), day=datetime.now(UTC))
