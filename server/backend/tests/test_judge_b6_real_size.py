"""M6 real-size synthetic packets for the B6 method (offline size, timing and cost checks).

Each session of scripts/m6/real-size-plan.json (editor/scripts/m6-real-size.mts) is replayed
through the TestClient with the local mock AI (tests/judge_b6_sessions.make_from_plan), frozen,
exported, turned into V1 packets (tools/b6-v1-packets.ts) and built by the B6 adapter. Then:

- no b0_build (the adapter builds every session);
- median B6 wire 22,100–27,100 B and max 36,600–40,400 B over all Chapters (the teammate's
  ordinary-session median 24.6 KB and B0 38.5 KB, reports/AUDIT-SUMMARY.txt);
- adapter build (bottom_up run + generate + verify) fits the worker's build timeout
  (tools/bottom-up-adapter.ts ADAPTER_TIMEOUT_MS.build) with 3x headroom on the worker's 0.5 vCPU:
  the child's CPU time (getrusage RUSAGE_CHILDREN, not wall time, so a busy machine does not make
  it flaky) / 0.5 < timeout / 3. The ratio to the timeout is printed for the M6 operator;
- the worker's reservation per call (tools/b6-reserve.ts: judgeRequest + reserveJudgeRequest with
  P-noexample and judge_worker/prices.verified.json) equals the formula from the Converse body
  bytes, is at least the shell's reserve_floor, and the worst case per session
  (Chapters x 2 models x 2 repeats x 2 tries) stays within 1.50 USD (JUDGE_SESSION_BUDGET_USD at
  the M6 deploy);
- the oracle of test_judge_b6_adapter (a) holds on the largest session: the vendored CLI
  `bottom_up.py generate` gives the same B0 bytes and evidence IDs.

Only aggregates are printed (counts, bytes, ms, USD). With M6_REAL_SIZE_DUMP=<empty folder> each
session's export and its adapter build request (export_dir relative to that folder) are kept
there, to time the build inside the worker image (scripts/m6/README.md, real-size section).
Opt-in: `pytest -m real_size` (it writes about 1,200 events through the TestClient). Synthetic
text only, no network, no AWS.
"""

import json
import os
import re
import resource
import shutil
import statistics
import subprocess
import sys
import time
from decimal import ROUND_CEILING, Decimal
from pathlib import Path

import pytest

from judge_worker.calls import reserve_floor
from scripts.export import export_session
from tests.judge_b6_sessions import EDITOR, load_plan, make_from_plan
from tests.test_judge_b6_adapter import (  # noqa: F401
    CODE,
    HANDOFF,
    _env,
    adapter,
    archive_layout,
    b6_env,
    build_request,
    sha,
    v1_packets,
)
from tests.test_judge_job import participants  # noqa: F401

pytestmark = pytest.mark.real_size

BACKEND = Path(__file__).resolve().parents[1]
PRICES = BACKEND / "judge_worker" / "prices.verified.json"
PROMPT = HANDOFF / "prompts" / "P-noexample.system.txt"
RESERVE = EDITOR / "packages/editor-sdk/tools/b6-reserve.ts"
MAX_TOKENS = 2048
SLOTS = 4  # 2 models x 2 repeats
TRIES = 2  # SLOT_MAX_TRIES (a technical retry or the extra round)
BUDGET = Decimal("1.50")
MEDIAN = (22_100, 27_100)
MAX = (36_600, 40_400)
WORKER_VCPU = 0.5  # taskdef.judge-worker.template.json cpu 512
ADAPTER_TS = EDITOR / "packages/editor-sdk/tools/bottom-up-adapter.ts"


def build_timeout_ms() -> int:
    found = re.search(r"ADAPTER_TIMEOUT_MS = \{build:([0-9_]+),", ADAPTER_TS.read_text())
    assert found, "ADAPTER_TIMEOUT_MS.build not found"
    return int(found.group(1).replace("_", ""))


def child_cpu_sec() -> float:
    usage = resource.getrusage(resource.RUSAGE_CHILDREN)
    return usage.ru_utime + usage.ru_stime


def reserve(wires: list[str]) -> list[list[dict]]:
    proc = subprocess.run(
        ["node", "--import", "tsx", str(RESERVE), str(PRICES), str(PROMPT)],
        cwd=EDITOR,
        input=json.dumps({"wires": wires}).encode(),
        capture_output=True,
        check=True,
        timeout=60,
    )
    return json.loads(proc.stdout)


def cost(card: dict, payload_bytes: int) -> Decimal:
    """reserveJudgeRequest: (body bytes + 256) input tokens and max_tokens output, exact."""
    return (
        (payload_bytes + 256) * Decimal(card["input_usd_per_million"])
        + MAX_TOKENS * Decimal(card["output_usd_per_million"])
    ) / Decimal(1_000_000)


def oracle(ex: dict, built: dict, tmp_path: Path) -> None:
    """test_judge_b6_adapter (a): the vendored CLI gives the same B0 bytes and evidence IDs."""
    tmp_path.mkdir()
    tgz = tmp_path / "archive.tgz"
    archive_layout(ex, tgz)
    out = tmp_path / "cli-out"
    proc = subprocess.run(
        [sys.executable, "-s", "-E", "-B", str(CODE / "bottom_up.py"), "generate", tgz, out],
        cwd=tmp_path,
        capture_output=True,
        env=_env(),
        timeout=120,
    )
    assert proc.returncode == 0, proc.stderr.decode()[-2000:]
    private = json.loads((out / "private" / "S01.json").read_bytes())
    for unit in built["units"]:
        assert unit["b0"].encode() == (out / "packets" / f"{unit['unit']}.json").read_bytes()
        binding = private["packets"][unit["unit"]]
        receipt = unit["receipt"]["packets"][unit["unit"]]
        assert receipt["evidence_ids"] == binding["evidence_ids"]
        assert receipt["bottom_up_sha256"] == binding["bottom_up_sha256"]


def test_real_size_plan_sizes_timing_and_cost(client, b6_env, participants, tmp_path):  # noqa: F811
    plan = load_plan()
    assert plan["schema"] == "m6-real-size-plan-v1" and len(plan["sessions"]) == 5
    cards = {c["model_id"]: c for c in json.loads(PRICES.read_text())}
    system = PROMPT.read_text()

    wire_bytes: list[int] = []
    largest: tuple[int, dict, dict] | None = None
    b0_build = 0
    timeout_ms = build_timeout_ms()
    print()
    for entry in plan["sessions"]:
        member, sid, counts = make_from_plan(client, entry, participants[0], tmp_path)
        directory = tmp_path / f"export-{entry['id']}"
        export_session(directory, member, sid)
        manifest_sha = sha((directory / "manifest.json").read_bytes())
        ex = {
            "member": member,
            "sid": sid,
            "dir": directory,
            "manifest_sha256": manifest_sha,
            "v1": v1_packets(directory, manifest_sha),
        }
        if dump := os.environ.get("M6_REAL_SIZE_DUMP"):
            shutil.copytree(directory, Path(dump) / entry["id"])
            request = {**build_request(ex), "export_dir": entry["id"]}
            (Path(dump) / f"{entry['id']}.request.json").write_text(json.dumps(request))
        started, cpu_before = time.monotonic(), child_cpu_sec()
        proc = adapter("build", build_request(ex))
        build_ms = round((time.monotonic() - started) * 1000)
        cpu_ms = round((child_cpu_sec() - cpu_before) * 1000)
        worker_ms = round(cpu_ms / WORKER_VCPU)
        if proc.returncode == 3 and proc.stdout == b'{"error":"b0_build"}\n':
            b0_build += 1
            print(f"{entry['id']}  b0_build")
            continue
        assert proc.returncode == 0, proc.stdout.decode()[-200:]
        built = json.loads(proc.stdout)
        units = built["units"]
        assert 3 <= len(units) <= 5, entry["id"]
        assert worker_ms * 3 < timeout_ms, (entry["id"], worker_ms, timeout_ms)
        sizes = [u["wire_bytes"] for u in units]
        assert sizes == [len(u["wire"].encode()) for u in units]
        wire_bytes += sizes

        rows = reserve([u["wire"] for u in units])
        worst = Decimal(0)
        for unit, per_model in zip(units, rows, strict=True):
            for row in per_model:
                card = cards[row["model_id"]]
                body = json.loads(row["body_json"])
                assert body["system"] == [{"text": system}]
                assert body["messages"][0]["content"] == [{"text": unit["wire"]}]
                assert body["inferenceConfig"]["maxTokens"] == MAX_TOKENS
                assert row["payload_bytes"] == len(row["body_json"].encode())
                assert row["input_token_reserve"] == row["payload_bytes"] + 256
                usd = Decimal(row["estimated_usd"])
                assert usd == cost(card, row["payload_bytes"])
                assert usd >= reserve_floor(system, unit["wire"], MAX_TOKENS, card)
                worst += usd * (SLOTS // 2) * TRIES
        assert worst <= BUDGET, entry["id"]
        if largest is None or max(sizes) > largest[0]:
            largest = (max(sizes), ex, built)
        print(
            f"{entry['id']}  chapters={len(units)}  human_input={counts['human_input']}"
            f"  ai={counts['ai']}  chars={counts['chars']}"
            f"  wire_bytes min={min(sizes)} median={statistics.median(sizes)}"
            f" max={max(sizes)}  build_ms={build_ms} cpu_ms={cpu_ms}"
            f"  at_0.5vcpu_ms={worker_ms} ({worker_ms / timeout_ms:.0%} of {timeout_ms} ms timeout)"
            f"  worst_reserve_usd={worst.quantize(Decimal('0.0001'), ROUND_CEILING)}"
        )

    assert b0_build == 0
    median = statistics.median(wire_bytes)
    print(
        f"all  chapters={len(wire_bytes)}  wire_bytes median={median} max={max(wire_bytes)}"
        f"  b0_build={b0_build}"
    )
    assert MEDIAN[0] <= median <= MEDIAN[1]
    assert MAX[0] <= max(wire_bytes) <= MAX[1]
    assert largest is not None
    oracle(largest[1], largest[2], tmp_path / "oracle")
