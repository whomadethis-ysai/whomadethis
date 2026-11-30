"""Parity of the vendored teammate handoff (judge_worker/bottom_up/handoff, B0/B6 frozen 11/29).

The copy must be byte-identical to cowrite-judge-handoff v2 (vendor_check against
package-files.json) and must reproduce the teammate's own results under this repository's
Python: the six phase1 goldens (b0, receipt, B6) byte for byte under two hash seeds, the
teammate suites (test_bottom_up 10, test_optimization 8, test_phase1 9, with exactly the four
tests that need the absent private archive removed), smoke.py and the phase1 preflight.

Every vendored computation runs in a child process (tests/judge_b6_vendor_runner.py,
`python -s -P -B`, no PYTHONPATH from outside) because the handoff edits sys.path on import.
No network, no AWS.
"""

from __future__ import annotations

import hashlib
import json
import os
import shutil
import subprocess
import sys
from pathlib import Path

import pytest

from judge_worker.bottom_up.vendor_check import verify_vendor

BACKEND = Path(__file__).resolve().parents[1]
VENDOR = BACKEND / "judge_worker" / "bottom_up"
HANDOFF = VENDOR / "handoff"
CODE = HANDOFF / "code"
RUNNER = Path(__file__).resolve().parent / "judge_b6_vendor_runner.py"

PINS = {
    "source": "cowrite-judge-handoff v2 2026-11-29",
    "package_files_sha256": "762f18bcbf4e6638b96332ad6de731e8568df2d6d6d4f59ab44c15e534ff353f",
    "candidate_manifest_sha256": (
        "8bbf6098bbcfd3b4695a47e454f01a67c364e770793cbcf8a6e3a52d733c9049"
    ),
    "prompt_sha256": "f07f7bdc02adf30bb16aaf4943463dd8190a27349af123acd8fa499aa1ff07b7",
}
B6_PREFIXES = {
    "U-0000000000000001": "36fc87dd",
    "U-0000000000000002": "0ff52ecf",
    "U-0000000000000003": "218c5a29",
    "U-0000000000000004": "f99c3908",
    "U-0000000000000005": "9451b1ae",
    "U-0000000000000006": "9d73b908",
}


def child(*args: str, cwd: Path = CODE, extra_env: dict[str, str] | None = None) -> dict:
    env = {k: v for k, v in os.environ.items() if k != "PYTHONPATH"}
    env["PYTHONDONTWRITEBYTECODE"] = "1"
    env.update(extra_env or {})
    proc = subprocess.run(
        [sys.executable, "-s", "-P", "-B", str(RUNNER), *args],
        cwd=cwd,
        env=env,
        capture_output=True,
        text=True,
        timeout=600,
    )
    assert proc.returncode == 0, proc.stderr[-4000:]
    return json.loads(proc.stdout.strip().splitlines()[-1])


def sha(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def test_python_is_at_least_3_14():
    assert sys.version_info >= (3, 14)


def test_vendor_matches_pins():
    assert verify_vendor() == PINS


@pytest.mark.parametrize(
    "tamper",
    ["flip_byte", "unlisted_file", "missing_file", "prompt_byte"],
)
def test_vendor_check_rejects_tampering(tmp_path, tamper):
    copy = tmp_path / "bottom_up"
    shutil.copytree(VENDOR, copy, ignore=shutil.ignore_patterns("__pycache__"))
    assert verify_vendor(copy) == PINS
    handoff = copy / "handoff"
    if tamper == "flip_byte":
        target = handoff / "code" / "optimization" / "representations.py"
        data = bytearray(target.read_bytes())
        data[0] ^= 1
        target.write_bytes(bytes(data))
    elif tamper == "unlisted_file":
        (handoff / "code" / "extra.py").write_text("")
    elif tamper == "missing_file":
        (handoff / "phase1" / "run-plan.json").unlink()
    else:
        target = handoff / "prompts" / "P-noexample.system.txt"
        target.write_bytes(target.read_bytes() + b" ")
    with pytest.raises(ValueError):
        verify_vendor(copy)


def test_vendor_check_ignores_pycache(tmp_path):
    copy = tmp_path / "bottom_up"
    shutil.copytree(VENDOR, copy, ignore=shutil.ignore_patterns("__pycache__"))
    cache = copy / "handoff" / "code" / "__pycache__"
    cache.mkdir()
    (cache / "bottom_up.cpython-314.pyc").write_bytes(b"x")
    assert verify_vendor(copy) == PINS


@pytest.mark.parametrize("seed", ["0", "1"])
def test_phase1_goldens_byte_identical(seed):
    out = child("goldens", str(HANDOFF), extra_env={"PYTHONHASHSEED": seed})
    assert out["hash_seed"] == seed
    assert sorted(out["cases"]) == sorted(B6_PREFIXES)
    for unit, got in out["cases"].items():
        case = HANDOFF / "phase1" / "cases" / unit
        assert got["b0"] == sha(case / "b0.json"), unit
        assert got["receipt"] == sha(case / "receipt.json"), unit
        assert got["B6"] == sha(case / "B6.json"), unit
        assert got["B6"].startswith(B6_PREFIXES[unit]), unit


@pytest.mark.parametrize(
    ("name", "cwd", "env", "ran"),
    [
        ("bottom_up", CODE, {}, 10),
        ("optimization", CODE / "optimization", {"PYTHONPATH": ".."}, 8),
        ("phase1", CODE, {}, 9),
    ],
)
def test_teammate_suites_pass(name, cwd, env, ran):
    out = child("suite", str(HANDOFF), name, cwd=cwd, extra_env=env)
    assert out["failures"] == [] and out["errors"] == []
    assert out["ok"] and out["ran"] == ran and out["skipped"] == 0
    assert len(out["removed"]) == (0 if name == "phase1" else 2)


@pytest.mark.parametrize(
    "args",
    [("smoke.py",), ("phase1_prepare.py", "preflight", "../phase1")],
)
def test_handoff_scripts_exit_zero(args):
    assert child("script", str(HANDOFF), *args)["ok"]


def test_suites_leave_vendor_unchanged():
    # The suites and scripts above write only to temporary directories.
    assert verify_vendor() == PINS
