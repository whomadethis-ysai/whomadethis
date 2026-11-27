"""The M6 paid-run tools (scripts/m6/, editor/scripts/m6-client.mts; #99 review): the queue
check that refuses a resume while a non-test session is queued, and the dry run (no network,
AWS, uv or node). The paid run itself is the lead's (README.md next to the script)."""

import importlib.util
import json
import os
import subprocess
from pathlib import Path

from app.config import REPO_ROOT, get_settings
from app.store import get_client, meta_sk, table
from tests.test_judge_job import (  # noqa: F401 (fixtures)
    freeze,
    judge_on,
    participants,
    v7_session,
)

M6 = REPO_ROOT / "server/backend/scripts/m6"


def _stats():
    spec = importlib.util.spec_from_file_location("m6_stats", M6 / "m6_stats.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def _set_is_test(member: str, sid: str) -> None:
    get_client().update_item(
        TableName=table(),
        Key={"PK": {"S": f"M#{member}"}, "SK": {"S": meta_sk(sid)}},
        UpdateExpression="SET is_test = :t",
        ExpressionAttributeValues={":t": {"BOOL": True}},
    )


def test_check_queue_refuses_a_pointer_that_is_not_a_test_session(
    client,
    monkeypatch,
    participants,  # noqa: F811
    judge_on,  # noqa: F811
    tmp_path,
    capsys,
):
    stats = _stats()
    monkeypatch.setattr(get_settings(), "judge_enqueue_enabled", True)
    session, manifest = v7_session(client, monkeypatch)
    freeze(client, session, manifest)
    member = participants[0]
    ours = [p for p in stats.queue_pointers() if p["sid"]["S"] == session.sid]
    assert len(ours) == 1
    # Only this test's pointer (the test table is shared by the whole run).
    monkeypatch.setattr(stats, "queue_pointers", lambda: ours)
    assert stats.check_queue([]) == 1  # a participant session: refused, never asked
    _set_is_test(member, session.sid)
    assert stats.check_queue([]) == 0
    out = capsys.readouterr().out
    assert member not in out and "포인터 1개" in out
    # A local rehearsal (no is_test): only this run's sessions pass.
    state = tmp_path / "state.json"
    state.write_text(json.dumps({"created_sids": [session.sid]}))
    assert stats.check_queue(["--local", str(state)]) == 0
    assert stats.check_queue(["--local"]) == 1
    state.write_text(json.dumps({"created_sids": ["another"]}))
    assert stats.check_queue(["--local", str(state)]) == 1


def test_m6_dry_run_shows_the_queue_gate_and_the_rollback(tmp_path):
    env = {k: v for k, v in os.environ.items() if not k.startswith("M6_")}
    env["HOME"] = str(tmp_path)
    done = subprocess.run(
        ["bash", str(M6 / "judge-m6-run.sh"), "--dry-run"],
        capture_output=True,
        text=True,
        env=env,
        cwd=tmp_path,
    )
    assert done.returncode == 0, done.stderr
    out = done.stdout
    assert f"저장소     {REPO_ROOT}" in out  # the repository the script is in
    assert "--check-queue" in out and "묻지 않음" in out
    assert "--judge-enqueue-enabled false" in out and "paused=yes" in out
    assert not Path(tmp_path / "m6-runs").exists()  # a dry run writes nothing
