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
    assert "프로필     default" in out and "최초 40번" in out and "최대 80번" in out


def _dry_run(tmp_path, *args):
    env = {k: v for k, v in os.environ.items() if not k.startswith("M6_")}
    env["HOME"] = str(tmp_path)
    return subprocess.run(
        ["bash", str(M6 / "judge-m6-run.sh"), "--dry-run", *args],
        capture_output=True,
        text=True,
        env=env,
        cwd=tmp_path,
    )


def test_m6_dry_run_real_size_profile_counts_chapters_and_calls(tmp_path):
    done = _dry_run(tmp_path, "--profile", "real-size", "--sessions", "5")
    assert done.returncode == 0, done.stderr
    out = done.stdout
    assert "프로필     real-size" in out and "글뭉치 합 19개" in out
    assert "최초 76번" in out and "최대 152번" in out
    assert "1.11달러" in out and "--judge-session-budget-usd 1.50" in out
    assert "--profile real-size" in out
    two = _dry_run(tmp_path, "--profile", "real-size", "--sessions", "2")
    assert two.returncode == 0 and "글뭉치 합 7개" in two.stdout and "최초 28번" in two.stdout
    # The run itself passes the profile to the client (never the default by accident).
    script = (M6 / "judge-m6-run.sh").read_text()
    assert 'client create "$OUT" "$COUNT" --profile "$PROFILE"' in script
    for args, message in [
        (["--profile", "real-size", "--sessions", "6"], "1–5"),
        (["--sessions", "3"], "1 또는 2"),
        (["--profile", "huge"], "default 또는 real-size"),
    ]:
        bad = _dry_run(tmp_path, *args)
        assert bad.returncode == 2 and message in bad.stderr
    assert not Path(tmp_path / "m6-runs").exists()


def _record(errors: list[str]) -> dict:
    return {"S": json.dumps({"validation": {"errors": errors}})}


def _call(unit: str, model: str, repeat: int, try_: int, status: str, **extra) -> dict:
    item = {"SK": {"S": f"CALL#{unit}#{model}#{repeat}#{try_}"}, "status": {"S": status}}
    item.update(extra)
    return item


def test_coverage_counts_validated_slots_per_unit_from_call_status_only():
    stats = _stats()
    calls = [
        # u1: all four slots validated (one on its extra try)
        _call("u1", "nova", 1, 1, "succeeded"),
        _call("u1", "nova", 2, 1, "succeeded"),
        _call("u1", "deepseek", 1, 1, "succeeded"),
        _call(
            "u1",
            "deepseek",
            2,
            1,
            "invalid_response",
            call_record=_record(["content:invalid_quote", "word:invalid_quote"]),
        ),
        _call("u1", "deepseek", 2, 2, "succeeded"),
        # u2: one validated, one answer after stop (never validated)
        _call("u2", "nova", 1, 1, "succeeded"),
        _call("u2", "nova", 2, 1, "unknown_billing", after_stop={"BOOL": True}),
        _call(
            "u2",
            "deepseek",
            1,
            1,
            "failed",
            call_record={"S": json.dumps({"error": {"type": "timeout"}})},
        ),
        # u3: tried, nothing validated; u4: no CALL at all
        _call("u3", "nova", 1, 1, "invalid_response", call_record=_record(["invalid_json"])),
    ]
    cov = stats.coverage(calls, 4, "published")
    assert cov["units"] == 4
    assert cov["valid_per_unit"] == {"0": 2, "1": 1, "2": 0, "3": 0, "4": 1}
    assert cov["zero_valid_units"] == 2
    assert cov["after_stop_calls"] == 1
    assert cov["missing_slots"] == 16 - 5
    assert cov["by_model"]["nova"] == {
        "validated_slots": 3,
        "slots_tried": 5,
        "slots_expected": 8,
        "rate": 0.375,
    }
    assert cov["by_model"]["deepseek"]["validated_slots"] == 2
    # Why not validated, per model: codes without the dimension prefix, the provider error type,
    # else the status (no call_record).
    assert cov["error_codes_by_model"] == {
        "deepseek": {"invalid_quote": 1, "timeout": 1},
        "nova": {"invalid_json": 1, "unknown_billing": 1},
    }
    assert stats.error_codes({"status": {"S": "failed"}, "call_record": {"S": "{"}}) == [
        "call_record_unreadable"
    ]
    # Not published: the projection has not shown anything yet.
    assert stats.coverage(calls, 4, "waiting")["missing_slots"] is None
    # No JOB row: the units seen in CALLs are all there is.
    assert stats.coverage(calls, None, None)["units"] == 3
