"""Opt-in local samples for W08. Use the actual router and DynamoDB Local, with no provider."""

import json
import os
import resource
import threading
import time
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime
from math import ceil

import pytest

from app.config import get_settings
from app.judge_job import get_job, wait_sk
from app.store import get_client, get_item
from tests.test_judge_job import _client, judge_on, participants, ready_to_wait  # noqa: F401


@pytest.mark.skipif(os.environ.get("W08_TEST_LOAD") != "1", reason="opt-in local traffic sample")
def test_loopback_status_concurrency(monkeypatch):
    from app.auth import token_hash

    settings = get_settings()
    assert settings.is_local and settings.ddb_endpoint_url and not settings.bedrock_model_id
    monkeypatch.setattr(settings, "judge_enqueue_enabled", True)
    members = [f"w08-load-{i}" for i in range(20)]
    monkeypatch.setattr(
        "app.auth._static_map",
        lambda: {token_hash(f"dev-w08-load-{i}"): member for i, member in enumerate(members)},
    )
    clients = [_client(f"dev-w08-load-{i}") for i in range(20)]
    sessions = [
        ready_to_wait(client, monkeypatch, arm="A" if i % 2 == 0 else "B")[0]
        for i, client in enumerate(clients)
    ]
    db = get_client()
    traffic = Counter()
    lock = threading.Lock()

    def instrument(operation):
        original = getattr(db, operation)

        def call(**kwargs):
            is_worker_query = operation == "query" and "JW#" in json.dumps(kwargs)
            with lock:
                traffic[operation] += 1
                traffic["consistent"] += kwargs.get("ConsistentRead") is True
                traffic["worker_query"] += is_worker_query
            return original(**kwargs)

        monkeypatch.setattr(db, operation, call)

    for operation in ("get_item", "query", "put_item", "update_item", "transact_write_items"):
        instrument(operation)

    def ping(index):
        before = time.perf_counter()
        response = clients[index].post(f"{sessions[index].url}/judge-preparation", json={})
        return (time.perf_counter() - before) * 1000, response.status_code, response.json()

    for size in (1, 5, 10, 20):
        started = time.perf_counter()
        cpu = time.process_time()
        with ThreadPoolExecutor(max_workers=size) as pool:
            samples = list(pool.map(ping, list(range(size)) * ceil(100 / size)))
        times = sorted(value[0] for value in samples)
        assert all(
            status == 200 and body["status"] == "waiting" and body["progress_percent"] == 0
            for _, status, body in samples
        )
        print(
            json.dumps(
                {
                    "clients": size,
                    "requests": len(times),
                    "errors": 0,
                    "p50_ms": round(times[ceil(len(times) * 0.5) - 1], 2),
                    "p95_ms": round(times[ceil(len(times) * 0.95) - 1], 2),
                    "p99_ms": round(times[ceil(len(times) * 0.99) - 1], 2),
                    "wall_ms": round((time.perf_counter() - started) * 1000, 2),
                    "cpu_ms": round((time.process_time() - cpu) * 1000, 2),
                    "test_process_peak_rss_kib": resource.getrusage(resource.RUSAGE_SELF).ru_maxrss,
                }
            )
        )
    assert traffic["worker_query"] == 0
    print(json.dumps({"ddb": traffic}))
    for client in clients:
        client.close()
    for member, session in zip(members, sessions, strict=True):
        assert get_item(member, wait_sk(session.sid)) is not None


@pytest.mark.skipif(
    os.environ.get("W08_TEST_REAL_DEADLINE") != "1", reason="opt-in real 300s deadline"
)
def test_worker_absent_for_the_real_deadline(client, monkeypatch, participants):  # noqa: F811
    monkeypatch.setattr(get_settings(), "judge_enqueue_enabled", True)
    session = ready_to_wait(client, monkeypatch)[0]
    url = f"{session.url}/judge-preparation"
    first = client.post(url, json={})
    assert first.status_code == 200 and first.json()["progress_percent"] == 0
    assert get_job(participants[0], session.sid)["state"]["S"] == "queued"
    deadline = datetime.fromisoformat(first.json()["deadline_at"])
    before = time.perf_counter()
    until = (deadline - datetime.now(UTC)).total_seconds()
    assert 285 < until <= 300
    time.sleep(until + 0.2)
    assert client.post(url, json={}).json() == {"status": "done"}
    assert get_job(participants[0], session.sid)["state"]["S"] == "closed"
    assert client.get(f"{session.url}/metrics").status_code == 200
    print(json.dumps({"real_deadline_wait_sec": round(time.perf_counter() - before, 2)}))
