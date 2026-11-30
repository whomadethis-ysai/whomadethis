"""Use DynamoDB Local, the approved V1 validator, and the bundled Node IPC entrypoint."""

import json
import os
import queue
import subprocess
import threading
import time
from datetime import UTC, datetime
from hashlib import sha256
from pathlib import Path
from uuid import uuid4

import pytest

from app.config import get_settings
from app.hashing import json_sha256
from app.judge_job import (
    MODEL_KEYS,
    call_finish_items,
    call_start_items,
    claim_request,
    extra_round_slots,
    get_job,
    progress_percent,
    publish_transaction,
    release_request,
    validated_units,
)
from app.store import get_client, s
from scripts.export import export_session
from scripts.publish_judge import build_result_item, validate_entry
from tests.helpers import Session, doc_of, prov
from tests.test_judge_job import _call_items, create_body, judge_on, participants  # noqa: F401

ROOT = Path(__file__).resolve().parents[3]
EDITOR = ROOT / "editor"
BUNDLE = EDITOR / "dist/judge-worker-entry.mjs"
COMPUTE = EDITOR / "packages/editor-sdk/test/fixtures/judge-worker/compute-evidence.mts"
# The V1 cases; lines with a "method" (B6, judge-b6-pnoexample-2x2) are the SDK's B6 pins.
SCENARIO_LINES = (ROOT / "contract/judge-worker/scenarios.jsonl").read_text().splitlines()
SCENARIOS = [case for case in map(json.loads, SCENARIO_LINES) if "method" not in case]
DIMENSIONS = ("content", "structure", "expression", "word")
PRICES = [
    {
        "model_id": model,
        "region": region,
        "input_usd_per_million": "0.30",
        "output_usd_per_million": "2.50",
        "version": "synthetic-v1",
        "source": "synthetic",
        "source_url": "https://example.invalid/",
        "configured_on": "2026-11-01",
        "official_effective_date": None,
        "verified_on": None,
        "status": "provisional",
    }
    for model, region in [
        ("global.amazon.nova-2-lite-v1:0", "ap-northeast-2"),
        ("deepseek.v3.2", "us-east-1"),
    ]
]


def _now():
    return datetime.now(UTC)


@pytest.fixture(scope="module", autouse=True)
def require_worker_bundle():
    if not BUNDLE.is_file():
        pytest.fail(
            "Build the Worker bundle first: cd editor && "
            "pnpm --filter @whomade/editor-sdk build:judge-worker"
        )


@pytest.fixture
def frozen(client, monkeypatch, participants, tmp_path):  # noqa: F811
    monkeypatch.setattr(get_settings(), "judge_enqueue_enabled", True)
    monkeypatch.setattr("app.judge_disclosure.secrets.choice", lambda _: "B")
    response = client.post("/api/v1/sessions", json=create_body())
    assert response.status_code == 200, response.text
    session = Session(client, response.json()["session_id"], str(uuid4()))
    assert session.lease().status_code == 200
    paragraphs = [
        (f"합성 문단 {i}: " + "기록을 검증하는 합성 문장입니다. " * 6).strip() for i in range(5)
    ]
    text = "\n".join(paragraphs)
    doc = doc_of(*[[(paragraph, prov())] for paragraph in paragraphs])
    session.send(
        payload={
            "steps": [
                {"stepType": "replace", "from": 0, "to": 2, "slice": {"content": doc["content"]}}
            ],
            "chars": {"inserted": sum(map(len, paragraphs)), "deleted": 0},
        }
    )
    submitted = session.submit(doc, text=text)
    assert submitted.status_code == 200, submitted.text
    pre = client.post(
        f"{session.url}/survey/pre",
        json={"self_pct": 65, "reason": "PRIVATE_HUMAN_ASSESSMENT", "author_claim": "yes"},
    )
    assert pre.status_code == 200, pre.text
    member = participants[0]
    before = tmp_path / "unfrozen"
    export_session(before, member, session.sid)
    computed = subprocess.run(
        ["node", "--import", "tsx", str(COMPUTE), str(before / member / session.sid)],
        cwd=EDITOR,
        capture_output=True,
        check=True,
        timeout=15,
    )
    evidence = json.loads(computed.stdout)
    assert len(evidence["manifest"]["chapters"]) == 5
    receipt = client.post(f"{session.url}/chapters", json=evidence)
    assert receipt.status_code == 200, receipt.text
    db = get_client()
    db.update_item(
        **claim_request(
            member, session.sid, "first", me="ipc-test", now=_now(), authorization_id="synthetic"
        )
    )
    return member, session.sid


def _start(tmp_path, member, sid, prior_calls=(), used_tries=None):
    directory = tmp_path / f"export-{uuid4().hex}"
    started = time.perf_counter()
    export_session(directory, member, sid)
    export_ms = (time.perf_counter() - started) * 1000
    manifest_sha = sha256((directory / "manifest.json").read_bytes()).hexdigest()
    job = get_job(member, sid)
    assert job is not None
    return (
        {
            "op": "start",
            "protocol": "judge-worker-ipc-v1",
            "export_dir": str(directory),
            "manifest_sha256": manifest_sha,
            "member": member,
            "sid": sid,
            "run_id": job["run_id"]["S"],
            "prior_calls": list(prior_calls),
            "used_tries": used_tries or {},
            "slot_max_tries": 2,
            "per_model_concurrency": 2,
            "settings": {"temperature": 0, "max_tokens": 2048, "timeout_ms": 60_000},
            "prices": PRICES,
            "mode": "mock",
        },
        export_ms,
    )


def _reply(invoke, success):
    request = invoke["request"]
    packet = json.loads(request["body"]["messages"][0]["content"][0]["text"])
    assert set(packet) == {"schema", "unit_id", "chapter_text", "evidence", "packet_sha256"}
    assert packet["packet_sha256"] == invoke["packet_sha256"]
    citation = next(
        row for row in packet["evidence"] if row["level"] in ("direct", "candidate", "global")
    )
    text = (
        json.dumps(
            {
                "ratings": {axis: "3" for axis in DIMENSIONS},
                "rationale": {
                    axis: {
                        "evidence_id": citation["id"],
                        "quote": citation["text"][:20],
                        "explanation": "Synthetic quote validation.",
                    }
                    for axis in DIMENSIONS
                },
            }
        )
        if success
        else "{invalid"
    )
    return {
        "op": "reply",
        "id": invoke["id"],
        "ok": True,
        "receipt": {
            "output": {"message": {"role": "assistant", "content": [{"text": text}]}},
            "stopReason": "end_turn",
            "usage": {"inputTokens": 1200, "outputTokens": 120},
        },
    }


def _drive(start, scenario, *, persist=False, epoch=1):
    member, sid = start["member"], start["sid"]
    db = get_client()
    events = queue.Queue()
    begun = time.perf_counter()
    wire_timeout = scenario == "wire_timeout"
    with subprocess.Popen(
        ["node", str(BUNDLE)],
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
    ) as child:

        def read_output():
            for line in child.stdout:
                events.put(line)
            events.put(None)

        threading.Thread(target=read_output, daemon=True).start()

        def send(message):
            child.stdin.write((json.dumps(message, ensure_ascii=False) + "\n").encode())
            child.stdin.flush()

        try:
            # Split a UTF-8 JSONL frame across writes.
            encoded = (json.dumps(start, ensure_ascii=False) + "\n").encode()
            child.stdin.write(encoded[:13])
            child.stdin.flush()
            child.stdin.write(encoded[13:])
            child.stdin.flush()
            invokes, records, batch, units = [], [], [], []
            replied = set()
            allowed_extra = None
            max_bytes = 0
            stop_sent = None
            peak = 0
            peak_by_model = {}
            startup_ms = None
            while True:
                raw = events.get(timeout=85 if wire_timeout else 15)
                assert raw is not None, child.stderr.read().decode()
                max_bytes = max(max_bytes, len(raw))
                message = json.loads(raw)
                if message["op"] == "result":
                    break
                if message["op"] == "record":
                    record = message["record"]
                    assert message["id"] in replied
                    assert "raw_response" not in record
                    records.append(record)
                    if persist:
                        db.transact_write_items(
                            TransactItems=call_finish_items(
                                member,
                                sid,
                                record["unit_id"],
                                record["model_key"],
                                record["repeat_index"],
                                record["try"],
                                me="ipc-test",
                                epoch=epoch,
                                now=_now(),
                                status=record["status"],
                                fields=(
                                    {
                                        "judgment": s(
                                            json.dumps(record["judgment"], ensure_ascii=False)
                                        )
                                    }
                                    if record["status"] == "succeeded"
                                    else {}
                                ),
                            )
                        )
                    continue
                assert message["op"] == "invoke"
                if startup_ms is None:
                    startup_ms = (time.perf_counter() - begun) * 1000
                invokes.append(message)
                held = [row for row in invokes if row["id"] not in replied]
                peak = max(peak, len(held))
                for model in ("nova", "deepseek"):
                    count = sum(row["slot"]["model_key"] == model for row in held)
                    peak_by_model[model] = max(peak_by_model.get(model, 0), count)
                    assert count <= 2
                assert len(held) <= 4
                request_text = json.dumps(message["request"], ensure_ascii=False)
                assert all(
                    field not in request_text
                    for field in (
                        start["member"],
                        start["sid"],
                        "judge_arm",
                        "PRIVATE_HUMAN_ASSESSMENT",
                        "author_claim",
                        "display_sha256",
                    )
                )
                slot = message["slot"]
                unit = slot["unit_id"]
                if unit not in units:
                    units.append(unit)
                if persist:
                    if message["round"] == "extra":
                        if allowed_extra is None:
                            allowed_extra = set(
                                extra_round_slots(_call_items(member, sid), units, epoch)
                            )
                        assert (unit, slot["model_key"], slot["repeat_index"]) in allowed_extra
                    db.transact_write_items(
                        TransactItems=call_start_items(
                            member,
                            sid,
                            unit,
                            slot["model_key"],
                            slot["repeat_index"],
                            message["try"],
                            message["round"],
                            me="ipc-test",
                            epoch=epoch,
                            now=_now(),
                            attempt_id=message["attempt_id"],
                            independent_call_id=message["independent_call_id"],
                            packet_sha256=message["packet_sha256"],
                            reserved_usd=message["reserve_usd"],
                        )
                    )
                batch.append(message)
                if len(invokes) < 4:
                    continue
                if scenario == "seed_takeover" and len(invokes) in (4, 5):
                    batch = [batch.pop()]
                elif scenario in ("stop", "seed_takeover") and len(invokes) == 4:
                    batch = [batch.pop()]
                elif scenario in ("stop", "seed_takeover"):
                    stop_sent = time.perf_counter()
                    send({"op": "stop", "reason": "deadline"})
                    # A response already in the pipe does not enter the partial result.
                    send(_reply(message, True))
                    continue
                for request in reversed(batch):
                    if wire_timeout and request["try"] == 2:
                        continue
                    current = request["slot"]
                    success = (
                        scenario
                        in (
                            "all_success",
                            "takeover",
                            "stop",
                            "seed_takeover",
                            "wire_timeout",
                            "retry_budget",
                        )
                        or (
                            scenario == "one_per_unit"
                            and current["model_key"] == "nova"
                            and current["repeat_index"] == 1
                        )
                        or (
                            scenario in ("recover_one_unit", "technical_retry")
                            and (
                                current["unit_id"] != units[0]
                                or (
                                    request["round"] == "extra"
                                    and current["repeat_index"] == 1
                                    and current["model_key"] == "nova"
                                )
                            )
                        )
                    )
                    result = _reply(request, success)
                    if scenario == "budget":
                        result = {
                            "op": "reply",
                            "id": request["id"],
                            "ok": False,
                            "reason": "budget",
                        }
                    if (
                        scenario == "technical_retry"
                        and current["unit_id"] == units[0]
                        and current["model_key"] == "deepseek"
                        and current["repeat_index"] == 1
                    ):
                        result = {
                            "op": "reply",
                            "id": request["id"],
                            "ok": False,
                            "reason": "transport_error",
                            "detail": "timeout",
                        }
                    if (
                        scenario in ("retry_budget", "wire_timeout")
                        and current == invokes[0]["slot"]
                    ):
                        result = {
                            "op": "reply",
                            "id": request["id"],
                            "ok": False,
                            "reason": "transport_error" if request["try"] == 1 else "budget",
                        }
                        if request["try"] == 1:
                            result["detail"] = "timeout"
                    send(result)
                    replied.add(request["id"])
                batch.clear()

            assert peak == 4 and peak_by_model == {"nova": 2, "deepseek": 2}
            assert child.wait(timeout=5) == 0, child.stderr.read().decode()
            assert child.stdout.read() == b""
            assert child.stderr.read() == b""
            assert json_sha256(message["participant_import"]) == message["import_sha256"]
            assert len({row["attempt_id"] for row in invokes}) == len(invokes)
            assert max(row["tries_used"] for row in message["slots"]) <= 2
            print(
                f"{scenario}: runner_ms={(time.perf_counter() - begun) * 1000:.1f} "
                f"startup_ms={startup_ms:.1f} max_ipc_bytes={max_bytes} peak={peak_by_model}"
                + (f" stop_ms={(time.perf_counter() - stop_sent) * 1000:.1f}" if stop_sent else "")
            )
            if stop_sent:
                assert time.perf_counter() - stop_sent < 5
            return message, invokes, records
        finally:
            if child.poll() is None:
                child.kill()


@pytest.mark.parametrize(
    "case",
    [case for case in SCENARIOS if case["name"] != "takeover"],
    ids=lambda case: case["name"],
)
def test_scoped_export_through_node_ipc(frozen, tmp_path, case):
    member, sid = frozen
    start, export_ms = _start(tmp_path, member, sid)
    print(f"export_ms={export_ms:.1f}")
    persist = case["name"] in ("all_success", "recover_one_unit")
    result, invokes, records = _drive(start, case["name"], persist=persist)
    assert len(invokes) == case["calls"]
    assert sum(row["round"] == "extra" for row in invokes) == case["extra"]
    assert sum(row["status"] == "succeeded" for row in result["slots"]) == case["succeeded"]
    assert len(records) == (
        0 if case["name"] == "budget" else 1 if case["name"] == "stop" else case["calls"]
    )
    assert bool(result["participant_import"]) == bool(case["succeeded"])
    if persist:
        assert progress_percent(len(validated_units(member, sid)), 5) == 83
        # The worker's own publish path (shell draft section 6): validate_entry, then
        # build_result_item with JOB.run_id, then the fenced publish_transaction.
        entry, source = result["participant_import"][0], result["import_sha256"]
        job = get_job(member, sid)
        validate_entry(entry, source)
        item, result_sha = build_result_item(entry, source, run_id=job["run_id"]["S"], now=_now())
        assert item["projection_sha256"]["S"] == entry["projection_sha256"]
        get_client().transact_write_items(
            TransactItems=publish_transaction(
                job,
                me="ipc-test",
                epoch=1,
                now=_now(),
                result_item=item,
                result_sha256=result_sha,
                end_reason="complete" if case["succeeded"] == 20 else "partial",
            )
        )
        published = get_job(member, sid)
        assert (published["state"]["S"], published["result_sha256"]["S"]) == (
            "published",
            result_sha,
        )


@pytest.mark.parametrize(
    "payload",
    [
        b"{invalid}\n",
        b'{"op":"reply","id":1,"ok":false,"reason":"budget"}\n',
        b'{"op":"start","protocol":"judge-worker-ipc-v2"}\n',
        b'{"op":"unknown"}\n',
        b'{"op":"\xff"}\n',
        b" " * 1_000_001 + b"\n",
        b"",
    ],
    ids=["malformed", "reply-before-start", "protocol", "operation", "utf8", "limit", "eof"],
)
def test_ipc_rejects_invalid_stream_without_emitting_results(payload):
    result = subprocess.run(["node", str(BUNDLE)], input=payload, capture_output=True, timeout=5)
    assert result.returncode == 1
    assert result.stdout == b""
    assert result.stderr.startswith(b"judge worker: ")
    assert len(result.stderr) < 4096


def test_reuse_and_packet_drift(frozen, tmp_path):
    member, sid = frozen
    first, _ = _start(tmp_path, member, sid)
    partial, invokes, records = _drive(first, "seed_takeover", persist=True)
    assert len(invokes) == 6
    assert len(records) == 2
    assert sum(slot["status"] == "unknown_billing" for slot in partial["slots"]) == 4
    db = get_client()
    db.update_item(**release_request(member, sid, me="ipc-test", epoch=1, now=_now()))
    db.update_item(
        **claim_request(
            member, sid, "released", me="ipc-test", now=_now(), authorization_id="synthetic-2"
        )
    )
    used = {"{unit_id}#{model_key}#{repeat_index}".format(**call["slot"]): 1 for call in invokes}
    later, _ = _start(tmp_path, member, sid, records, used)
    assert later["manifest_sha256"] != first["manifest_sha256"]
    forged = {**records[0], "packet_sha256": "f" * 64}
    drift = {**later, "prior_calls": [forged, records[1]]}
    with subprocess.Popen(
        ["node", str(BUNDLE)],
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
    ) as child:
        child.stdin.write((json.dumps(drift) + "\n").encode())
        child.stdin.flush()
        assert child.wait(timeout=5) == 1
        assert child.stdout.read() == b""
        assert child.stderr.read() == b"judge worker: packet_drift\n"

    final, new_invokes, _ = _drive(later, "takeover", persist=True, epoch=2)
    case = next(case for case in SCENARIOS if case["name"] == "takeover")
    assert len(new_invokes) == case["calls"]
    assert sum(slot["status"] == "succeeded" for slot in final["slots"]) == case["succeeded"]
    assert sum(call["try"] == 2 for call in new_invokes) == 4
    assert sum(call["round"] == "extra" for call in new_invokes) == 0
    assert not (
        {item["independent_call_id"] for item in records}
        & {item["independent_call_id"] for item in new_invokes}
    )
    for prior in records:
        retried = next(slot for slot in final["slots"] if slot["attempt_id"] == prior["attempt_id"])
        assert retried["status"] == "succeeded" and retried["tries_used"] == 1


def _rewrite_export(start, files):
    directory = Path(start["export_dir"])
    manifest_path = directory / "manifest.json"
    manifest = json.loads(manifest_path.read_bytes())
    for name, value in files.items():
        path = directory / start["member"] / start["sid"] / name
        encoded = (
            value if isinstance(value, bytes) else json.dumps(value, ensure_ascii=False).encode()
        )
        path.write_bytes(encoded)
        manifest["files"][str(path.relative_to(directory))] = sha256(encoded).hexdigest()
    manifest_path.write_bytes(json.dumps(manifest).encode())
    return {**start, "manifest_sha256": sha256(manifest_path.read_bytes()).hexdigest()}


def test_judge_requests_ignore_arm_assessments_and_exposure(frozen, tmp_path):
    member, sid = frozen
    original, _ = _start(tmp_path, member, sid)
    a_arm, _ = _start(tmp_path, member, sid)
    meta = json.loads((Path(a_arm["export_dir"]) / member / sid / "meta.json").read_bytes())
    assert meta["judge_arm"] == "B"
    a_arm = _rewrite_export(
        a_arm,
        {
            "meta.json": {**meta, "judge_arm": "A"},
            "surveys.json": {"pre": {"self_pct": 0}, "post": {"self_pct": 100}},
            "chapter_reviews.json": [{"ownership": 1}],
            "judge_disclosure.json": {
                "EXPOSURE": {"status": "unavailable"},
                "WAIT": {"first_status": "waiting", "first_at": "2026-11-26T02:00:00Z"},
            },
            "display.json": {"SYNTHETIC_PRIVATE_BIAS": 1},
        },
    )
    assert a_arm["manifest_sha256"] != original["manifest_sha256"]
    _, b_invokes, _ = _drive(original, "all_success")
    _, a_invokes, _ = _drive(a_arm, "all_success")
    assert {row["attempt_id"]: row["request"] for row in a_invokes} == {
        row["attempt_id"]: row["request"] for row in b_invokes
    }


@pytest.mark.parametrize(
    ("override", "diagnostic"),
    [
        ({"mode": "bedrock"}, b"price_cards"),
        ({"settings": {"temperature": 1, "max_tokens": 2048, "timeout_ms": 60_000}}, b"settings"),
        ({"manifest_sha256": "a" * 64}, b"invalid_work"),
        ({"used_tries": {"U:C01#nova#1": 2}}, b"used_tries"),
    ],
)
def test_unsafe_start_produces_no_call(frozen, tmp_path, override, diagnostic):
    start, _ = _start(tmp_path, *frozen)
    with subprocess.Popen(
        ["node", str(BUNDLE)],
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
    ) as child:
        child.stdin.write((json.dumps({**start, **override}) + "\n").encode())
        child.stdin.flush()
        assert child.wait(timeout=5) == 1
        assert child.stdout.read() == b""
        assert child.stderr.read() == b"judge worker: " + diagnostic + b"\n"


@pytest.mark.parametrize("fault", ["duplicate", "unknown", "second-start", "active-eof", "kill"])
def test_active_ipc_fault_never_emits_result(frozen, tmp_path, fault):
    start, _ = _start(tmp_path, *frozen)

    def frame(message):
        return (json.dumps(message) + "\n").encode()

    with subprocess.Popen(
        ["node", str(BUNDLE)],
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
    ) as child:
        try:
            child.stdin.write(frame(start))
            child.stdin.flush()
            pending = queue.Queue()

            def first_batch():
                for _ in range(4):
                    pending.put(child.stdout.readline())

            reader = threading.Thread(target=first_batch, daemon=True)
            reader.start()
            calls = [json.loads(pending.get(timeout=5)) for _ in range(4)]
            reader.join(timeout=5)
            assert all(call["op"] == "invoke" for call in calls)
            first = calls[0]
            started = time.perf_counter()
            if fault == "active-eof":
                child.stdin.close()
            elif fault == "kill":
                child.kill()
            else:
                if fault == "duplicate":
                    invalid = frame(_reply(first, True)) * 2
                elif fault == "unknown":
                    invalid = frame({**_reply(first, True), "id": 123456})
                else:
                    invalid = frame(start)
                child.stdin.write(invalid)
                child.stdin.flush()
            code = child.wait(timeout=1 if fault == "active-eof" else 5)
            if fault == "active-eof":
                assert time.perf_counter() - started < 1
            assert code == (-9 if fault == "kill" else 1)
            assert all(json.loads(line)["op"] != "result" for line in child.stdout)
        finally:
            if child.poll() is None:
                child.kill()


def test_fast_model_can_advance_while_other_model_is_held(frozen, tmp_path):
    start, _ = _start(tmp_path, *frozen)
    with subprocess.Popen(
        ["node", str(BUNDLE)],
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
    ) as child:
        pending = queue.Queue()

        def consume():
            for line in child.stdout:
                pending.put(json.loads(line))

        def send(message):
            child.stdin.write((json.dumps(message) + "\n").encode())
            child.stdin.flush()

        threading.Thread(target=consume, daemon=True).start()
        try:
            send(start)
            calls = [pending.get(timeout=5) for _ in range(4)]
            slow = [call for call in calls if call["slot"]["model_key"] == "nova"]
            fast = [call for call in calls if call["slot"]["model_key"] == "deepseek"]
            assert len(slow) == len(fast) == 2
            # Leave both Nova calls unresolved. A pre-call refusal consumes no CALL.
            held = fast[1]
            send({"op": "reply", "id": held["id"], "ok": False, "reason": "retry_later"})
            retry = pending.get(timeout=5)
            assert retry["op"] == "invoke" and retry["id"] != held["id"]
            assert retry["attempt_id"] == held["attempt_id"] and retry["try"] == held["try"] == 1
            send(_reply(retry, True))
            assert pending.get(timeout=5)["op"] == "record"
            extra = pending.get(timeout=5)
            assert extra["op"] == "invoke" and extra["slot"]["model_key"] == "deepseek"
            vm_hwm = Path(f"/proc/{child.pid}/status")
            if vm_hwm.is_file():
                print(
                    next(
                        line
                        for line in vm_hwm.read_text().splitlines()
                        if line.startswith("VmHWM:")
                    )
                )
            send({"op": "stop", "reason": "cancel"})
            stopped = pending.get(timeout=5)
            assert stopped["op"] == "result"
            assert sum(slot["status"] == "succeeded" for slot in stopped["slots"]) == 1
            assert child.wait(timeout=5) == 0
        finally:
            if child.poll() is None:
                child.kill()


def test_the_runner_opens_as_many_lanes_per_model_as_the_start_asks(frozen, tmp_path):
    """JUDGE_PER_MODEL_CONCURRENCY above 2 (#110): with 3 lanes per model and every invoke held,
    the Runner asks for exactly 3 calls of each model, then waits."""
    start, _ = _start(tmp_path, *frozen)
    start["per_model_concurrency"] = 3
    with subprocess.Popen(
        ["node", str(BUNDLE)],
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
    ) as child:
        pending = queue.Queue()

        def consume():
            for line in child.stdout:
                pending.put(json.loads(line))

        def send(message):
            child.stdin.write((json.dumps(message) + "\n").encode())
            child.stdin.flush()

        threading.Thread(target=consume, daemon=True).start()
        try:
            send(start)
            calls = [pending.get(timeout=5) for _ in range(6)]
            assert all(call["op"] == "invoke" for call in calls)
            by_model = {
                key: sum(c["slot"]["model_key"] == key for c in calls) for key in MODEL_KEYS
            }
            assert by_model == {key: 3 for key in MODEL_KEYS}
            with pytest.raises(queue.Empty):
                pending.get(timeout=1)  # no seventh call while all six are held
            send(_reply(calls[0], True))
            assert pending.get(timeout=5)["op"] == "record"
            follow = pending.get(timeout=5)
            assert follow["op"] == "invoke"
            assert follow["slot"]["model_key"] == calls[0]["slot"]["model_key"]
            send({"op": "stop", "reason": "cancel"})
            stopped = pending.get(timeout=5)
            assert stopped["op"] == "result"
            assert child.wait(timeout=5) == 0
        finally:
            if child.poll() is None:
                child.kill()


@pytest.mark.parametrize("source", ["snapshot", "event", "ai", "manifest"])
def test_rehashed_export_cannot_replace_frozen_source(frozen, tmp_path, source):
    start, _ = _start(tmp_path, *frozen)
    directory = Path(start["export_dir"]) / start["member"] / start["sid"]
    if source == "snapshot":
        path = "snapshots/1.json"
        changed = json.loads((directory / path).read_bytes())
        changed["content"][0]["content"][0]["text"] += " 다른 원문"
    elif source == "event":
        path = "events.jsonl"
        event = json.loads((directory / path).read_bytes())
        event["payload"]["steps"][0]["slice"]["content"][0]["content"][0]["text"] += " 변경"
        changed = (json.dumps(event) + "\n").encode()
    elif source == "ai":
        path = "ai.jsonl"
        changed = (
            json.dumps(
                {
                    "SK": f"S#{start['sid']}#AI#synthetic#REQ",
                    "button_id": "continue",
                    "stage": "generate",
                    "output": "continue",
                    "status": "dismissed",
                    "base_seq": 1,
                    "started_at": "2026-11-26T02:00:00Z",
                }
            )
            + "\n"
        ).encode()
    else:
        path = "chapter_manifest.json"
        changed = json.loads((directory / path).read_bytes())
        changed["manifest"]["chapters"][0]["text"] += " 변경"
    rehashed = _rewrite_export(start, {path: changed})
    assert rehashed["manifest_sha256"] != start["manifest_sha256"]
    with subprocess.Popen(
        ["node", str(BUNDLE)],
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
    ) as child:
        child.stdin.write((json.dumps(rehashed) + "\n").encode())
        child.stdin.flush()
        assert child.wait(timeout=5) == 1
        assert child.stdout.read() == b""
        assert child.stderr.read() == b"judge worker: packet_drift\n"


def _projection_slot(result, first):
    key = first["slot"]
    chapter_id = key["unit_id"].rsplit(":", 1)[1]
    chapter = next(
        row
        for row in result["participant_import"][0]["projection"]["chapters"]
        if row["chapter_id"] == chapter_id
    )
    return next(
        call
        for call in chapter["calls"]
        if all(call[field] == key[field] for field in ("model_key", "repeat_index"))
    )


def test_retry_denied_by_budget_keeps_last_paid_attempt_in_summary_and_import(frozen, tmp_path):
    start, _ = _start(tmp_path, *frozen)
    result, invokes, records = _drive(start, "retry_budget")
    first = invokes[0]
    second = next(call for call in invokes if call["try"] == 2)
    assert second["slot"] == first["slot"]
    assert len(invokes) == 21 and len(records) == 20
    assert all(record["attempt_id"] != second["attempt_id"] for record in records)
    summary = next(slot for slot in result["slots"] if slot["attempt_id"] == first["attempt_id"])
    projection = _projection_slot(result, first)
    assert summary["status"] == projection["status"] == "timeout"
    assert summary["tries_used"] == 1 and projection["attempt_id"] == first["attempt_id"]


@pytest.mark.skipif(
    os.environ.get("JUDGE_TEST_REAL_IPC_TIMEOUT") != "1",
    reason="opt-in real 75-second IPC timeout",
)
def test_real_wire_timeout_preserves_unknown_billing(frozen, tmp_path):
    start, _ = _start(tmp_path, *frozen)
    before = time.perf_counter()
    result, invokes, records = _drive(start, "wire_timeout")
    elapsed = time.perf_counter() - before
    assert 77 <= elapsed < 85
    assert len(invokes) == 21 and len(records) == 20
    assert sum(slot["status"] == "succeeded" for slot in result["slots"]) == 19
    first = invokes[0]
    second = next(call for call in invokes if call["try"] == 2)
    assert first["slot"] == second["slot"]
    unknown = [slot for slot in result["slots"] if slot["status"] == "unknown_billing"]
    assert len(unknown) == 1 and unknown[0]["attempt_id"] == second["attempt_id"]
    assert unknown[0]["tries_used"] == 1
    assert all(record["attempt_id"] != second["attempt_id"] for record in records)
    assert _projection_slot(result, first)["status"] == "missing"


@pytest.mark.parametrize(
    "case",
    [
        "same_write",
        "several_replies",
        "record_first",
        "stop_first",
        "no_reply",
        "before_invoke",
        "retry_stop",
        "retry_later",
        "budget",
    ],
)
def test_stop_preserves_only_unsettled_invocation_ids(frozen, tmp_path, case):
    start, _ = _start(tmp_path, *frozen)
    stop = {"op": "stop", "reason": "deadline"}
    with subprocess.Popen(
        ["node", str(BUNDLE)], stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE
    ) as child:
        messages = queue.Queue()

        def read():
            for line in child.stdout:
                messages.put(json.loads(line))

        threading.Thread(target=read, daemon=True).start()

        def send(*frames):
            child.stdin.write(b"".join((json.dumps(frame) + "\n").encode() for frame in frames))
            child.stdin.flush()

        try:
            if case == "before_invoke":
                send(start, stop)
                cases = []
            else:
                send(start)
                calls = [messages.get(timeout=5) for _ in range(4)]
                assert all(call["op"] == "invoke" for call in calls)
                first = calls[0]
                cases = [(call, "unknown_billing", 0, call["attempt_id"]) for call in calls]
                if case in ("same_write", "several_replies"):
                    count = 1 if case == "same_write" else 3
                    send(*(_reply(call, True) for call in calls[:count]), stop)
                elif case == "record_first":
                    send(_reply(first, True))
                    record = messages.get(timeout=5)
                    assert record["op"] == "record" and record["id"] == first["id"]
                    assert record["record"]["attempt_id"] == first["attempt_id"]
                    next_call = messages.get(timeout=5)
                    assert next_call["op"] == "invoke"
                    cases[0] = (first, "succeeded", 1, first["attempt_id"])
                    cases.append((next_call, "unknown_billing", 0, next_call["attempt_id"]))
                    send(stop)
                elif case == "stop_first":
                    send(stop, _reply(first, True))
                elif case == "no_reply":
                    send(stop)
                elif case in ("retry_later", "budget"):
                    send({"op": "reply", "id": first["id"], "ok": False, "reason": case}, stop)
                    cases[0] = (first, "missing", 0, None)
                else:
                    assert case == "retry_stop"
                    send(
                        {
                            "op": "reply",
                            "id": first["id"],
                            "ok": False,
                            "reason": "transport_error",
                            "detail": "timeout",
                        }
                    )
                    record = messages.get(timeout=5)
                    assert record["op"] == "record" and record["record"]["status"] == "timeout"
                    assert record["record"]["attempt_id"] == first["attempt_id"]
                    second = messages.get(timeout=5)
                    assert second["op"] == "invoke" and second["slot"] == first["slot"]
                    assert second["try"] == 2
                    cases[0] = (second, "unknown_billing", 1, second["attempt_id"])
                    send(_reply(second, True), stop)

            result = messages.get(timeout=5)
            assert result["op"] == "result"
            slots = {(s["unit_id"], s["model_key"], s["repeat_index"]): s for s in result["slots"]}
            for call, status, tries, attempt_id in cases:
                slot = slots.pop(
                    tuple(call["slot"][key] for key in ("unit_id", "model_key", "repeat_index"))
                )
                assert (slot["status"], slot["tries_used"], slot["attempt_id"]) == (
                    status,
                    tries,
                    attempt_id,
                )
            assert all(
                (s["status"], s["tries_used"], s["attempt_id"]) == ("missing", 0, None)
                for s in slots.values()
            )
            assert bool(result["participant_import"]) == (case == "record_first")
            assert child.wait(timeout=5) == 0, child.stderr.read().decode()
            assert messages.empty()
            assert child.stderr.read() == b""
        finally:
            if child.poll() is None:
                child.kill()
