"""One Judge worker process for the multi-process tests (shell design draft section 9 item 7).

  python -m tests.judge_worker_proc [--once]

Runs judge_worker.__main__.main() (the real entry point: boot clean-up, SIGTERM handler, queue
loop, NodeRunner with the built bundle in mock mode) with test-only settings that the worker's
own config never allows:

  - a 20 s lease (claim and heartbeat), a heartbeat every 3 s, local lease validity 17 s
  - SIGTERM sends stop after 2 s (not 90 s); answers still out are waited for 15 s at most
  - the queue limited to one session (JW_PROC_MEMBER/JW_PROC_SID): the test table holds the
    JOBs of other tests, which this process must neither claim nor settle
  - the converse is a FakeTransport (mock answer, APP_ENV=local only) that appends
    {pid, n, model_key, packet_sha256} to JW_PROC_LOG before answering, and from the
    (JW_PROC_FAST + 1)-th call on waits while the file JW_PROC_GATE exists (at most 60 s)
  - JW_PROC_CLAIM_AT (epoch seconds): every claim waits until then, so two processes that both
    read a claimable JOB send their conditional claims at the same moment

No AWS, no paid call.
"""

from __future__ import annotations

import functools
import itertools
import json
import os
import sys
import threading
import time
from pathlib import Path

LEASE_SEC = 20


def main(argv: list[str]) -> int:
    from app import judge_job
    from judge_worker import __main__ as entry
    from judge_worker import obs
    from judge_worker import queue as worker_queue
    from judge_worker import session as worker_session
    from judge_worker.config import MODEL_BY_KEY
    from judge_worker.transport import FakeTransport, mock_converse

    member, sid = os.environ["JW_PROC_MEMBER"], os.environ["JW_PROC_SID"]
    log = Path(os.environ["JW_PROC_LOG"])
    gate = Path(os.environ.get("JW_PROC_GATE", "/nonexistent-gate"))
    fast = int(os.environ.get("JW_PROC_FAST", "0"))
    claim_at = float(os.environ.get("JW_PROC_CLAIM_AT", "0"))

    worker_queue.claim_request = functools.partial(judge_job.claim_request, lease_sec=LEASE_SEC)
    worker_session.heartbeat_request = functools.partial(
        judge_job.heartbeat_request, lease_sec=LEASE_SEC
    )
    worker_session.HEARTBEAT_SEC = 3
    worker_session.LEASE_LOCAL_SEC = LEASE_SEC - 3
    worker_session.SIGTERM_STOP_SEC = 2
    worker_session.DRAIN_SEC = 15
    entry.CYCLE_SEC = 0.5

    candidates, stale = judge_job.queue_candidates, judge_job.queue_stale
    worker_queue.queue_candidates = lambda now, limit: [
        p for p in candidates(now, 1000) if (p.member, p.sid) == (member, sid)
    ][:limit]
    worker_queue.queue_stale = lambda now, limit: [
        p for p in stale(now, 1000) if (p.member, p.sid) == (member, sid)
    ][:limit]

    claim = worker_queue.Worker._claim

    def timed_claim(self, *args, **kwargs):
        time.sleep(max(0.0, claim_at - time.time()))
        obs.log("test_claim_attempt", kind=args[2] if len(args) > 2 else None)
        return claim(self, *args, **kwargs)

    worker_queue.Worker._claim = timed_claim

    key_of = {model_id: key for key, (model_id, _region) in MODEL_BY_KEY.items()}
    counter = itertools.count(1)
    lock = threading.Lock()

    def script(request: dict) -> dict:
        packet = json.loads(request["body"]["messages"][0]["content"][0]["text"])
        with lock:
            n = next(counter)
            line = {
                "pid": os.getpid(),
                "n": n,
                "model_key": key_of[request["body"]["modelId"]],
                "packet_sha256": packet["packet_sha256"],
            }
            with log.open("a", encoding="utf-8") as out:
                out.write(json.dumps(line) + "\n")
        if n > fast:
            until = time.monotonic() + 60
            while gate.exists() and time.monotonic() < until:
                time.sleep(0.05)
        return mock_converse(request)

    entry.make_transport = lambda _kind, *_answer: FakeTransport(script)
    return entry.main(argv)


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
