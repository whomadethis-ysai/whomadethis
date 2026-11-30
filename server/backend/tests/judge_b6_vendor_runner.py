"""Child-process side of tests/test_judge_b6_vendor.py: runs the vendored handoff code.

  python -s -P -B tests/judge_b6_vendor_runner.py goldens <handoff>
  python -s -P -B tests/judge_b6_vendor_runner.py suite <handoff> bottom_up|optimization|phase1
  python -s -P -B tests/judge_b6_vendor_runner.py script <handoff> <code-relative .py> [args...]

The handoff modules edit sys.path on import, so they only ever run here, never in the pytest
process. -P keeps this file's directory off sys.path; the working directory (handoff/code, or
handoff/code/optimization for that suite) goes first, as `python -m unittest` would put it.
stdout carries one JSON line of hashes and counts only (no packet text); unittest output and
tracebacks go to stderr.
"""

from __future__ import annotations

import hashlib
import io
import json
import os
import runpy
import sys
import unittest
from pathlib import Path

# Tests that read the teammate's private archive or the BASELINE built from it; both inputs
# are absent from the vendored copy, which the runner asserts before removing them.
ARCHIVE_TESTS = {
    "bottom_up": (
        "test_bottom_up.ArchiveTests."
        "test_all_archived_packets_generation_citations_verification_and_tamper",
        "test_bottom_up.ArchiveTests.test_baselines_copy_source_and_do_not_invent_ai_requests",
    ),
    "optimization": (
        "test_optimization.IntegrationTests."
        "test_all_methods_restore_same_packet_and_reject_forged_quote",
        "test_optimization.IntegrationTests."
        "test_wire_accounting_adds_exactly_and_counts_exact_repeats",
    ),
    "phase1": (),
}
MODULES = {
    "bottom_up": "test_bottom_up",
    "optimization": "test_optimization",
    "phase1": "test_phase1",
}


def sha(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def use_path(handoff: Path) -> None:
    sys.path[:0] = [os.getcwd(), str(handoff / "code")]


def goldens(handoff: Path) -> dict:
    from handoff_cli import core, generate
    from phase1_cases import CASES, build
    from phase1_prepare import jsonbytes

    cases = {}
    for index, spec in enumerate(CASES, 1):
        b0, receipt, _ = build(index, spec)
        cases[f"U-{index:016x}"] = {
            "b0": sha(core.encode(b0)),
            "receipt": sha(jsonbytes(receipt)),
            "B6": sha(generate("B6", b0)),
        }
    return {"cases": cases, "hash_seed": os.environ.get("PYTHONHASHSEED")}


def flatten(suite):
    for item in suite:
        if isinstance(item, unittest.TestSuite):
            yield from flatten(item)
        else:
            yield item


def suite(handoff: Path, name: str) -> dict:
    module = __import__(MODULES[name])
    if name == "bottom_up":
        assert not Path(module.ARCHIVE).exists(), "archive present"
    if name == "optimization":
        assert not Path(module.BASELINE).exists(), "BASELINE present"
    tests = list(flatten(unittest.defaultTestLoader.loadTestsFromModule(module)))
    removed = sorted(t.id() for t in tests if t.id() in ARCHIVE_TESTS[name])
    assert removed == sorted(ARCHIVE_TESTS[name]), removed
    kept = unittest.TestSuite(t for t in tests if t.id() not in ARCHIVE_TESTS[name])
    stream = io.StringIO()
    result = unittest.TextTestRunner(stream=stream, verbosity=2).run(kept)
    sys.stderr.write(stream.getvalue())
    return {
        "ran": result.testsRun,
        "removed": removed,
        "failures": [t.id() for t, _ in result.failures],
        "errors": [t.id() for t, _ in result.errors],
        "skipped": len(result.skipped),
        "ok": result.wasSuccessful(),
    }


def script(handoff: Path, rel: str, args: list[str]) -> dict:
    path = handoff / "code" / rel
    sys.argv = [str(path), *args]
    stdout = io.StringIO()
    saved, sys.stdout = sys.stdout, stdout
    try:
        runpy.run_path(str(path), run_name="__main__")
    finally:
        sys.stdout = saved
    sys.stderr.write(stdout.getvalue())
    return {"script": rel, "ok": True}


def main() -> None:
    command, handoff = sys.argv[1], Path(sys.argv[2]).resolve()
    use_path(handoff)
    if command == "goldens":
        out = goldens(handoff)
    elif command == "suite":
        out = suite(handoff, sys.argv[3])
    elif command == "script":
        out = script(handoff, sys.argv[3], sys.argv[4:])
    else:
        raise SystemExit(f"unknown command {command}")
    print(json.dumps(out, sort_keys=True))


if __name__ == "__main__":
    main()
