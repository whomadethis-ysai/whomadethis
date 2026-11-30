"""The Judge worker shell with the real Node bundle (contract 2.29.0; shell design draft section 9
items 6-8): DynamoDB Local, the real scoped export, the bundle in mock mode and FakeTransport
(APP_ENV=local). No AWS, no paid call.

  item 6  every contract/judge-worker/scenarios.jsonl case through Session (the same invoke,
          extra-round and success counts as the #95 harness), and the takeover from
          CALL.call_record after a Runner crash (Worker.run_lease claims 'released')
  item 7  worker processes (tests/judge_worker_proc.py: python -m judge_worker's main() with a
          20 s lease): a concurrent claim, kill -9 then an expired takeover with no duplicate
          model call, SIGTERM, judge_cancel while calls are out, and withdraw_member
          --judge-stopped while calls are out (no JW# item, blob or partition comes back)
  item 8  tests/judge_worker_invariants.check_invariants at the end of every test
"""

from __future__ import annotations

import itertools
import json
import os
import signal
import subprocess
import sys
import threading
import time
from collections import Counter
from datetime import UTC, datetime, timedelta
from decimal import Decimal
from pathlib import Path

import pytest
from botocore.exceptions import EndpointConnectionError

import scripts.withdraw_member as wm
from app import judge_job
from app.config import REPO_ROOT, get_settings
from app.hashing import str_sha256
from app.judge_job import attempt_item_key, get_job, list_calls, queue_item_key
from app.store import get_client, pk, table
from judge_worker import runner_ipc
from judge_worker.calls import ThreadExecutor
from judge_worker.clock import SystemClock
from judge_worker.queue import Worker
from judge_worker.runner_ipc import NodeRunner, RunnerExit, RunnerMessage
from judge_worker.session import Deps, Session
from judge_worker.transport import FakeTransport, mock_converse, mock_converse_fenced
from scripts import judge_cancel
from scripts.export import export_session
from tests import judge_b6_flaky_adapter
from tests.judge_b6_sessions import Size, b6_session
from tests.judge_worker_invariants import check_invariants, judge_blobs, jw_items
from tests.test_judge_b6_adapter import b6_env  # noqa: F401 (fixture)
from tests.test_judge_job import judge_on, participants  # noqa: F401 (fixtures)
from tests.test_judge_shell import control  # noqa: F401 (fixture)
from tests.test_judge_worker_ipc import SCENARIOS, frozen  # noqa: F401 (fixture)
from tests.test_judge_worker_shell import cfg, claim

BUNDLE = REPO_ROOT / "editor/dist/judge-worker-entry.mjs"
BACKEND = Path(__file__).resolve().parents[1]
CASES = {case["name"]: case for case in SCENARIOS}
_local = threading.local()


@pytest.fixture(scope="module", autouse=True)
def require_worker_bundle():
    if not BUNDLE.is_file():
        pytest.fail(
            "Build the Worker bundle first: cd editor && "
            "pnpm --filter @whomade/editor-sdk build:judge-worker"
        )


def released(frozen_session) -> tuple[str, str]:
    """The frozen session's JOB, released by the #95 fixture's claimant (epoch 1)."""
    member, sid = frozen_session
    get_client().update_item(
        **judge_job.release_request(member, sid, me="ipc-test", epoch=1, now=datetime.now(UTC))
    )
    return member, sid


def ok(request: dict) -> dict:
    return mock_converse(request)


def invalid(request: dict) -> dict:
    return {
        "output": {"message": {"role": "assistant", "content": [{"text": "{invalid"}]}},
        "stopReason": "end_turn",
        "usage": {"inputTokens": 1200, "outputTokens": 120},
    }


def attempt(member: str, sid: str, epoch: int) -> dict:
    return get_client().get_item(
        TableName=table(), Key=attempt_item_key(member, sid, epoch), ConsistentRead=True
    )["Item"]


def status_counts(member: str, sid: str) -> Counter:
    return Counter(c["status"]["S"] for c in list_calls(member, sid))


def no_files(root: Path) -> bool:
    return not root.exists() or not any(p.is_file() for p in root.rglob("*"))


# --- in process: Session + NodeRunner + converse threads (draft 9 item 6) -------------------------


class SlotExecutor(ThreadExecutor):
    """ThreadExecutor that lets the scripted transport see which slot it answers (the request
    alone does not name the repeat)."""

    def __init__(self, rig: NodeRig):
        super().__init__(4)
        self.rig = rig

    def submit(self, task, post) -> None:
        self.rig.on_submit(task.inv)

        def run() -> None:
            began = task.begin()
            post(began)
            if began.ok:
                _local.inv = task.inv
                post(task.converse())

        self.pool.submit(run)


class TapRunner(NodeRunner):
    """The real Node child; keeps the start frame and the invokes, and tells the rig about stop."""

    def __init__(self, rig: NodeRig, post):
        self.rig, self.invokes, self.start = rig, [], None

        def tap(event) -> None:
            if isinstance(event, RunnerMessage) and event.message.get("op") == "invoke":
                self.invokes.append(event.message)
            post(event)

        super().__init__(BUNDLE, tap)

    def spawn(self, start: dict) -> None:
        self.start = start
        super().spawn(start)

    def send(self, message: dict) -> None:
        if message.get("op") == "stop":
            self.rig.gate.set()
        super().send(message)


class NodeRig:
    def __init__(self, member, sid, tmp_path, answer, *, config=None):
        self.member, self.sid = member, sid
        self.answer = answer  # (rig, inv, n, request) -> converse response (or raises)
        self.clock = SystemClock()
        self.cfg = config or cfg(tmp_path)
        self.transport = FakeTransport(self._script)
        self.runners: list[TapRunner] = []
        self.units: list[str] = []
        self.conversed: list[tuple[str, str]] = []
        self.counter = itertools.count(1)
        self.lock = threading.Lock()
        self.gate = threading.Event()  # set when the shell sends stop (or by the answer)
        self.sigterm_at: float | None = None
        self.session: Session | None = None
        self.deps = Deps(
            clock=self.clock,
            transport=self.transport,
            runner_factory=self._runner,
            executor_factory=lambda: SlotExecutor(self),
            exporter=export_session,
            sigterm=lambda: self.sigterm_at,
        )

    def _runner(self, post) -> TapRunner:
        runner = TapRunner(self, post)
        self.runners.append(runner)
        return runner

    def on_submit(self, inv) -> None:
        if inv.slot[0] not in self.units:
            self.units.append(inv.slot[0])

    def _script(self, request: dict) -> dict:
        inv = _local.inv
        packet = json.loads(request["body"]["messages"][0]["content"][0]["text"])
        # A V1 packet names its own hash; a B6 wire does not (the invoke carries the V1 one).
        sealed = packet["packet_sha256"] if isinstance(packet["evidence"], list) else None
        with self.lock:
            n = next(self.counter)
            self.conversed.append((inv.slot[1], sealed or inv.packet_sha256))
        return self.answer(self, inv, n, request)

    def run_session(self):
        lease = claim(self.member, self.sid, self.clock, "released")
        self.session = Session(lease, self.cfg, self.deps)
        return self.session.run()

    def run_worker(self):
        lease = claim(self.member, self.sid, self.clock, "released")
        return Worker(self.cfg, self.deps).run_lease(lease)

    def check(self, **kw) -> dict:
        return check_invariants(
            self.member, self.sid, conversed=self.conversed, day=self.clock.wall(), **kw
        )


def scenario_answer(name: str):
    """The #95 harness's reply policy per scenario, decided from the slot of the call."""

    def answer(rig: NodeRig, inv, n, request):
        unit, model, repeat = inv.slot
        first = rig.units[0]
        if name == "technical_retry" and (unit, model, repeat) == (first, "deepseek", 1):
            raise EndpointConnectionError(endpoint_url="https://bedrock-runtime.invalid")
        if name in ("all_success", "budget"):
            success = True
        elif name == "one_per_unit":
            success = (model, repeat) == ("nova", 1)
        elif name in ("recover_one_unit", "technical_retry"):
            success = unit != first or (inv.round == "extra" and (model, repeat) == ("nova", 1))
        else:
            assert name == "all_failed"
            success = False
        return ok(request) if success else invalid(request)

    return answer


@pytest.mark.parametrize(
    "case",
    [case for case in SCENARIOS if case["name"] not in ("stop", "takeover")],
    ids=lambda case: case["name"],
)
def test_scenarios_through_the_shell(frozen, tmp_path, control, case):  # noqa: F811
    member, sid = released(frozen)
    name = case["name"]
    # budget: every invoke is refused before any CALL (the session cap is in memory).
    config = cfg(tmp_path, session_budget_usd=Decimal("0.000001")) if name == "budget" else None
    rig = NodeRig(member, sid, tmp_path, scenario_answer(name), config=config)
    end = rig.run_session()

    invokes = rig.runners[0].invokes
    assert len(invokes) == case["calls"]
    assert sum(m["round"] == "extra" for m in invokes) == case["extra"]
    result = rig.session.result
    assert result is not None
    assert sum(row["status"] == "succeeded" for row in result["slots"]) == case["succeeded"]
    summary = rig.check()
    calls = list_calls(member, sid)
    assert summary["statuses"]["succeeded"] == case["succeeded"]
    if name == "budget":
        assert calls == [] and rig.conversed == [] and summary["statuses"] == Counter()
    else:
        # Every invoke started exactly one CALL, and every CALL kept the Runner's record.
        assert len(calls) == case["calls"] == len(rig.conversed)
        assert all("call_record" in c for c in calls)
        assert not [c for c in calls if c["status"]["S"] == "started"]
    job = get_job(member, sid)
    if case["succeeded"] == 0:
        assert end.outcome == "no_success"
        assert (job["state"]["S"], job["end_reason"]["S"]) == ("closed", "no_success")
    else:
        assert end.outcome == "published"
        reason = "complete" if case["succeeded"] == 20 else "partial"
        assert (job["state"]["S"], job["end_reason"]["S"]) == ("published", reason)
    assert no_files(tmp_path / "judge")


def test_stop_keeps_answers_after_stop_as_unknown_billing(frozen, tmp_path, control, monkeypatch):  # noqa: F811
    """scenarios.jsonl `stop`: one answer, a fifth invoke, then stop (here the SIGTERM path with
    a 0 s delay). The four answers that come after stop are not discarded (#83 hook or the
    D-16/publish abandon): unknown_billing with usage, no progress."""
    monkeypatch.setattr("judge_worker.session.SIGTERM_STOP_SEC", 0)
    case = CASES["stop"]

    def answer(rig: NodeRig, inv, n, request):
        if n == 4:
            return ok(request)
        if n == 5:
            rig.sigterm_at = rig.clock.mono()
        rig.gate.wait(20)
        return ok(request)

    member, sid = released(frozen)
    rig = NodeRig(member, sid, tmp_path, answer)
    end = rig.run_session()
    assert len(rig.runners[0].invokes) == case["calls"]
    result = rig.session.result
    assert sum(row["status"] == "succeeded" for row in result["slots"]) == case["succeeded"]
    assert end.outcome == "published"
    job = get_job(member, sid)
    assert (job["state"]["S"], job["end_reason"]["S"]) == ("published", "partial")
    summary = rig.check()
    assert summary["statuses"] == Counter(succeeded=1, unknown_billing=4)
    for call in list_calls(member, sid):
        if call["status"]["S"] == "unknown_billing":
            assert call.get("after_stop", {}).get("BOOL") or "abandon_cause" in call
    assert len(rig.conversed) == 5 and job["validated_units"]["SS"] == [
        c["unit_id"]["S"] for c in list_calls(member, sid) if c["status"]["S"] == "succeeded"
    ]


def test_takeover_after_a_runner_crash_resumes_from_call_records(frozen, tmp_path, control):  # noqa: F811
    """scenarios.jsonl `takeover`: the first lease answers 2 of 6 calls, then Node dies. The
    shell settles the other 4 as unknown_billing (runner_crash), releases, and run_lease claims
    'released' (epoch + 1). The new Runner gets the 2 records from CALL.call_record and the used
    tries, so it calls 18 more (4 of them try 2) and never repeats a succeeded call."""
    case = CASES["takeover"]

    def answer(rig: NodeRig, inv, n, request):
        if n in (4, 5) or n > 6:
            return ok(request)
        if n == 6:
            rig.runners[-1].kill()
            rig.gate.set()
        rig.gate.wait(20)
        return ok(request)

    member, sid = released(frozen)
    rig = NodeRig(member, sid, tmp_path, answer)
    end = rig.run_worker()
    assert end.outcome == "published"
    first, second = rig.runners
    assert len(first.invokes) == 6
    assert len(second.start["prior_calls"]) == 2
    assert {r["status"] for r in second.start["prior_calls"]} == {"succeeded"}
    assert sum(second.start["used_tries"].values()) == 6
    assert len(second.invokes) == case["calls"]
    assert sum(m["try"] == 2 for m in second.invokes) == 4
    assert sum(m["round"] == "extra" for m in second.invokes) == 0
    reused = {r["independent_call_id"] for r in second.start["prior_calls"]}
    assert not reused & {m["independent_call_id"] for m in second.invokes}
    job = get_job(member, sid)
    assert (job["state"]["S"], job["end_reason"]["S"]) == ("published", "complete")
    assert attempt(member, sid, 2)["outcome"]["S"] == "runner_crash"
    assert attempt(member, sid, 3)["claim_kind"]["S"] == "released"
    assert attempt(member, sid, 3)["outcome"]["S"] == "published"
    summary = rig.check()
    assert summary["statuses"] == Counter(succeeded=case["succeeded"], unknown_billing=4)
    crashed = [c for c in list_calls(member, sid) if c["status"]["S"] == "unknown_billing"]
    assert {c["abandon_cause"]["S"] for c in crashed} == {"runner_crash"}
    assert {c["attempt_epoch"]["N"] for c in crashed} == {"2"}
    assert len(rig.conversed) == 6 + case["calls"]
    assert no_files(tmp_path / "judge")


def test_an_answer_taken_after_stop_is_never_asked_again_by_the_next_lease(
    frozen,  # noqa: F811
    tmp_path,
    control,  # noqa: F811
    monkeypatch,
):
    """#99 review P1 (the reviewer's scenario with the real Runner): calls start, `stop` goes out
    under a valid lease, and their answers come after it. The shell keeps them (raw answer,
    usage, unknown_billing + after_stop). The first Runner's result never reaches the shell
    (dropped here) and the lease is handed off on SIGTERM, so a second lease starts from those
    CALLs: used_tries 1 and no prior record for each such slot, which the Runner retries as
    try 2 round initial. The shell refuses those invokes before any CALL, so the model is never
    called twice for one slot (#83 decision 11/27)."""
    monkeypatch.setattr("judge_worker.session.SIGTERM_STOP_SEC", 0)
    monkeypatch.setattr("judge_worker.session.SIGTERM_KILL_SEC", 1)
    first_lease = {"on": True}

    def answer(rig: NodeRig, inv, n, request):
        if first_lease["on"]:
            if n == 1:
                rig.sigterm_at = rig.clock.mono()
            rig.gate.wait(20)
            time.sleep(0.2)  # the stop frame is out before the answer comes back
        return ok(request)

    class DroppingRunner(TapRunner):
        """The first Runner's result and exit never reach the shell (so the lease ends by the
        SIGTERM hand-off, not by a publish)."""

        def __init__(self, rig, post):
            def filtered(event):
                if first_lease["on"] and (
                    isinstance(event, RunnerExit)
                    or (isinstance(event, RunnerMessage) and event.message.get("op") == "result")
                ):
                    return
                post(event)

            super().__init__(rig, filtered)

    member, sid = released(frozen)
    rig = NodeRig(member, sid, tmp_path, answer)
    rig._runner = lambda post: rig.runners.append(DroppingRunner(rig, post)) or rig.runners[-1]
    rig.deps.runner_factory = rig._runner
    first = rig.run_session()
    assert first.outcome == "released"
    kept = [c for c in list_calls(member, sid) if c.get("after_stop", {}).get("BOOL")]
    assert kept, "no answer was taken after stop"
    for call in kept:
        assert call["status"]["S"] == "unknown_billing" and call["try"]["N"] == "1"
        assert call["raw_response_s3_key"]["S"] and "input_tokens" in call
    kept_slots = {
        (c["unit_id"]["S"], c["model_key"]["S"], int(c["repeat_index"]["N"])) for c in kept
    }
    conversed_first = len(rig.conversed)

    first_lease["on"] = False
    rig.sigterm_at = None
    rig.gate.clear()
    second = rig.run_session()
    runner = rig.runners[-1]
    for unit, model, repeat in kept_slots:
        assert runner.start["used_tries"][f"{unit}#{model}#{repeat}"] == 1
    retried = [
        m
        for m in runner.invokes
        if (m["slot"]["unit_id"], m["slot"]["model_key"], m["slot"]["repeat_index"]) in kept_slots
    ]
    # The Runner did ask again (try 2, round initial), and the shell refused before a CALL.
    assert retried and all(m["try"] == 2 and m["round"] == "initial" for m in retried)
    calls = list_calls(member, sid)
    assert not [
        c
        for c in calls
        if (c["unit_id"]["S"], c["model_key"]["S"], int(c["repeat_index"]["N"])) in kept_slots
        and c["try"]["N"] == "2"
    ]
    asked_twice = Counter(
        (c["unit_id"]["S"], c["model_key"]["S"], int(c["repeat_index"]["N"])) for c in calls
    )
    assert all(asked_twice[slot] == 1 for slot in kept_slots)
    assert len(rig.conversed) == conversed_first + 20 - len(kept_slots)
    assert second.outcome == "published"
    job = get_job(member, sid)
    assert (job["state"]["S"], job["end_reason"]["S"]) == ("published", "partial")
    rig.check()
    assert no_files(tmp_path / "judge")


# --- worker processes (draft 9 item 7) -----------------------------------------------------------


class Proc:
    def __init__(self, tmp_path: Path, name: str, member: str, sid: str, **env: str):
        self.name, self.tmp = name, tmp_path
        self.out = tmp_path / f"{name}.out"
        self.err = tmp_path / f"{name}.err"
        environment = {
            **os.environ,
            "JUDGE_TRANSPORT": "fake",
            "JUDGE_DISCLOSURE_ENABLED": "true",
            "JUDGE_WORKER_ID": f"proc-{name}",
            "JUDGE_WORK_ROOT": str(tmp_path / "judge"),
            "JUDGE_WORKER_BUNDLE": str(BUNDLE),
            "JW_PROC_MEMBER": member,
            "JW_PROC_SID": sid,
            "JW_PROC_LOG": str(tmp_path / "converse.jsonl"),
            **env,
        }
        once = environment.pop("ONCE", "1") == "1"
        with self.out.open("wb") as out, self.err.open("wb") as err:
            self.child = subprocess.Popen(
                [sys.executable, "-m", "tests.judge_worker_proc", *(["--once"] if once else [])],
                cwd=BACKEND,
                env=environment,
                stdout=out,
                stderr=err,
            )

    def events(self) -> list[dict]:
        rows = []
        for line in self.out.read_text(encoding="utf-8").splitlines():
            try:
                rows.append(json.loads(line))
            except ValueError:
                continue
        return rows

    def saw(self, event: str, **fields) -> bool:
        return any(
            e.get("event") == event and all(e.get(k) == v for k, v in fields.items())
            for e in self.events()
        )

    def wait(self, timeout: float) -> int:
        try:
            return self.child.wait(timeout=timeout)
        except subprocess.TimeoutExpired:
            self.child.kill()
            self.child.wait()
            raise AssertionError(
                f"{self.name} did not exit: {self.err.read_text()[-2000:]}"
            ) from None

    def kill(self) -> None:
        if self.child.poll() is None:
            self.child.kill()
            self.child.wait()


@pytest.fixture
def procs():
    started: list[Proc] = []
    yield started
    for proc in started:
        proc.kill()


def conversed(tmp_path: Path) -> list[dict]:
    path = tmp_path / "converse.jsonl"
    if not path.exists():
        return []
    return [json.loads(line) for line in path.read_text().splitlines() if line]


def made(tmp_path: Path) -> list[tuple[str, str]]:
    return [(row["model_key"], row["packet_sha256"]) for row in conversed(tmp_path)]


def wait_for(predicate, timeout: float, what: str) -> None:
    until = time.monotonic() + timeout
    while time.monotonic() < until:
        if predicate():
            return
        time.sleep(0.1)
    raise AssertionError(f"timed out waiting for {what}")


def test_two_processes_claim_at_once_and_only_one_runs(frozen, tmp_path, control, procs):  # noqa: F811
    member, sid = released(frozen)
    at = str(time.time() + 6)
    a = Proc(tmp_path, "a", member, sid, JW_PROC_CLAIM_AT=at)
    b = Proc(tmp_path, "b", member, sid, JW_PROC_CLAIM_AT=at)
    procs.extend([a, b])
    assert a.wait(90) == 0 and b.wait(90) == 0
    # Both sent the conditional claim at the same moment; DynamoDB let exactly one through.
    assert a.saw("test_claim_attempt", kind="released")
    assert b.saw("test_claim_attempt", kind="released")
    claimed = [p.name for p in (a, b) if p.saw("claimed")]
    assert len(claimed) == 1, (a.events(), b.events())
    job = get_job(member, sid)
    assert (job["state"]["S"], job["end_reason"]["S"]) == ("published", "complete")
    assert job["lease_owner"]["S"] == f"proc-{claimed[0]}"
    assert len({row["pid"] for row in conversed(tmp_path)}) == 1
    summary = check_invariants(member, sid, conversed=made(tmp_path), day=datetime.now(UTC))
    assert summary["statuses"] == Counter(succeeded=20)


def test_kill_9_then_expired_takeover_without_a_duplicate_call(frozen, tmp_path, control, procs):  # noqa: F811
    member, sid = released(frozen)
    gate = tmp_path / "gate"
    gate.touch()
    a = Proc(tmp_path, "a", member, sid, JW_PROC_GATE=str(gate))
    procs.append(a)
    wait_for(lambda: len(conversed(tmp_path)) >= 4, 60, "4 calls of process a")
    time.sleep(0.5)  # all 4 lanes are held: no fifth call can start
    os.kill(a.child.pid, signal.SIGKILL)
    a.child.wait()
    gate.unlink()
    assert len(conversed(tmp_path)) == 4
    assert not no_files(tmp_path / "judge")  # a's export is left behind
    lease_until = datetime.fromisoformat(get_job(member, sid)["lease_until"]["S"])
    wait_for(lambda: datetime.now(UTC) > lease_until + timedelta(seconds=1), 30, "lease expiry")

    b = Proc(tmp_path, "b", member, sid)
    procs.append(b)
    assert b.wait(120) == 0, b.err.read_text()[-2000:]
    assert b.saw("claimed", kind="expired")
    job = get_job(member, sid)
    assert (job["state"]["S"], job["end_reason"]["S"]) == ("published", "complete")
    assert job["lease_owner"]["S"] == "proc-b" and job["lease_epoch"]["N"] == "3"
    assert "outcome" not in attempt(member, sid, 2)
    assert attempt(member, sid, 3)["claim_kind"]["S"] == "expired"
    rows = conversed(tmp_path)
    assert Counter(row["pid"] for row in rows) == {a.child.pid: 4, b.child.pid: 20}
    summary = check_invariants(member, sid, conversed=made(tmp_path), day=datetime.now(UTC))
    assert summary["statuses"] == Counter(succeeded=20, unknown_billing=4)
    calls = list_calls(member, sid)
    old = [c for c in calls if c["attempt_epoch"]["N"] == "2"]
    assert len(old) == 4 and {c["status"]["S"] for c in old} == {"unknown_billing"}
    # Each slot a started was retried as try 2 by b, never called again as try 1.
    retried = {c["SK"]["S"][: -len("#1")] for c in old}
    assert {c["SK"]["S"][: -len("#2")] for c in calls if c["SK"]["S"].endswith("#2")} == retried
    assert no_files(tmp_path / "judge")  # b's boot clean-up removed a's export


def test_sigterm_stops_and_publishes_what_succeeded(frozen, tmp_path, control, procs):  # noqa: F811
    member, sid = released(frozen)
    gate = tmp_path / "gate"
    gate.touch()
    a = Proc(tmp_path, "a", member, sid, ONCE="0", JW_PROC_GATE=str(gate), JW_PROC_FAST="4")
    procs.append(a)
    wait_for(lambda: len(conversed(tmp_path)) >= 8, 60, "8 calls")
    a.child.send_signal(signal.SIGTERM)
    wait_for(lambda: a.saw("stop_sent", reason="deadline"), 15, "stop after SIGTERM")
    gate.unlink()
    assert a.wait(60) == 0, a.err.read_text()[-2000:]
    assert a.saw("sigterm") and a.saw("worker_stop")
    job = get_job(member, sid)
    assert (job["state"]["S"], job["end_reason"]["S"]) == ("published", "partial")
    summary = check_invariants(member, sid, conversed=made(tmp_path), day=datetime.now(UTC))
    assert summary["statuses"] == Counter(succeeded=4, unknown_billing=4)
    assert no_files(tmp_path / "judge")


def test_judge_cancel_midway_writes_nothing_more(frozen, tmp_path, control, procs):  # noqa: F811
    member, sid = released(frozen)
    gate = tmp_path / "gate"
    gate.touch()
    a = Proc(tmp_path, "a", member, sid, JW_PROC_GATE=str(gate), JW_PROC_FAST="4")
    procs.append(a)
    wait_for(lambda: len(conversed(tmp_path)) >= 8, 60, "8 calls")
    assert judge_cancel.main(["--member", member, "--session", sid, "--apply"]) == 0
    wait_for(lambda: a.saw("lease_loss", loss="cancelled"), 15, "the cancel seen by the worker")
    gate.unlink()
    assert a.wait(60) == 0, a.err.read_text()[-2000:]
    job = get_job(member, sid)
    assert (job["state"]["S"], job["end_reason"]["S"]) == ("closed", "cancelled")
    assert attempt(member, sid, 2)["outcome"]["S"] == "cancelled"
    summary = check_invariants(member, sid, conversed=made(tmp_path), day=datetime.now(UTC))
    assert summary["statuses"] == Counter(succeeded=4, started=4)
    # Draft 4: the four answers that came after the cancel are not written (no usage, no raw
    # answer blob), so a withdrawal right after the cancel has nothing to race with.
    late = [c for c in list_calls(member, sid) if c["status"]["S"] == "started"]
    assert all("cost_reconciled_at" not in c and "input_tokens" not in c for c in late)
    assert all("raw_response_s3_key" not in c for c in late)
    assert len(judge_blobs(member, sid)) == 4
    assert a.saw("call_after_cancel")
    assert no_files(tmp_path / "judge")


def test_withdraw_while_calls_are_out_leaves_nothing(frozen, tmp_path, control, procs):  # noqa: F811
    member, sid = released(frozen)
    deadline_at = get_job(member, sid)["deadline_at"]["S"]
    gate = tmp_path / "gate"
    gate.touch()
    a = Proc(tmp_path, "a", member, sid, JW_PROC_GATE=str(gate), JW_PROC_FAST="4")
    procs.append(a)
    wait_for(lambda: len(conversed(tmp_path)) >= 8, 60, "8 calls")
    assert judge_blobs(member, sid)  # the four answered calls kept their raw answers
    assert judge_cancel.main(["--member", member, "--session", sid, "--apply"]) == 0
    wait_for(lambda: a.saw("lease_loss", loss="cancelled"), 15, "the cancel seen by the worker")
    argv = ["--member", member, "--apply", "--yes", "--token-revoked", "--judge-stopped"]
    assert wm.main(argv) == 0
    assert jw_items(member, sid) == [] and judge_blobs(member, sid) == []
    gate.unlink()  # the four calls still out now answer
    assert a.wait(60) == 0, a.err.read_text()[-2000:]
    # After the cancel nothing is written (draft 4), so the late answers never reach the table
    # or the blob store, whether or not the withdrawal came first.
    assert a.saw("call_after_cancel")
    # Nothing came back: no JW# partition, no raw answer, no queue pointer, no member item.
    assert jw_items(member, sid) == [] and judge_blobs(member, sid) == []
    assert (
        get_client()
        .get_item(TableName=table(), Key=queue_item_key(deadline_at, sid), ConsistentRead=True)
        .get("Item")
        is None
    )
    assert wm.query_pk(pk(member)) == []
    check_invariants(member, sid)
    assert len(conversed(tmp_path)) == 8
    assert no_files(tmp_path / "judge")


# --- B6 JOBs: the real bundle and the real vendored adapter (judge-b6-pnoexample-2x2) ---------

B6_CASES = {
    case["name"]: case
    for case in map(
        json.loads, (REPO_ROOT / "contract/judge-worker/scenarios.jsonl").read_text().splitlines()
    )
    if case.get("method") == judge_job.METHOD_B6
}
B6_SYSTEM_SHA256 = "f07f7bdc02adf30bb16aaf4943463dd8190a27349af123acd8fa499aa1ff07b7"


@pytest.fixture
def b6_frozen(client, b6_env, monkeypatch, participants, control, tmp_path):  # noqa: F811
    """A synthetic v7 session with typing bursts and AI requests (tests/judge_b6_sessions),
    frozen while JUDGE_METHOD names B6, then claimed and released like `frozen` (epoch 1)."""
    monkeypatch.setattr(get_settings(), "judge_method", judge_job.METHOD_B6)
    # Five paragraphs -> five Chapters, the 4 x 5 = 20 slots the scenarios pin (like `frozen`).
    member, sid = b6_session(client, participants[0], tmp_path, Size(paragraphs=5, sentences=4))
    job = get_job(member, sid)
    assert job["method"]["S"] == judge_job.METHOD_B6 and job["chapters"]["N"] == "5"
    get_client().update_item(
        **judge_job.claim_request(
            member, sid, "first", me="ipc-test", now=datetime.now(UTC), authorization_id="b6"
        )
    )
    return released((member, sid))


def b6_result(member: str, sid: str) -> dict:
    item = get_client().get_item(
        TableName=table(),
        Key={"PK": {"S": pk(member)}, "SK": {"S": f"S#{sid}#JUDGE#RESULT"}},
        ConsistentRead=True,
    )["Item"]
    return json.loads(item["projection"]["S"])


@pytest.mark.parametrize("name", ["b6_all_success", "b6_fenced"])
def test_b6_scenarios_publish_ev_ids_through_the_shell(b6_frozen, tmp_path, control, name):  # noqa: F811
    case = B6_CASES[name]
    member, sid = b6_frozen
    reply = mock_converse_fenced if name == "b6_fenced" else mock_converse
    rig = NodeRig(member, sid, tmp_path, lambda rig, inv, n, request: reply(request))
    end = rig.run_session()
    assert end.outcome == "published"
    invokes = rig.runners[0].invokes
    assert len(invokes) == case["calls"]
    assert sum(m["round"] == "extra" for m in invokes) == case["extra"]
    wires = {}
    for message in invokes:
        body = message["request"]["body"]
        assert str_sha256(body["system"][0]["text"]) == B6_SYSTEM_SHA256
        wire = body["messages"][0]["content"][0]["text"]
        assert json.loads(wire)["schema"] == "chapter-bottom-up-optimization-v1"
        wires.setdefault(message["slot"]["unit_id"], set()).add(str_sha256(wire))
    assert all(len(v) == 1 for v in wires.values())
    calls = list_calls(member, sid)
    assert len(calls) == case["calls"] == len(rig.conversed)
    for call in calls:
        assert {call["wire_sha256"]["S"]} == wires[call["unit_id"]["S"]]
        record = json.loads(call["call_record"]["S"])
        assert (record["record_version"], record["method"]) == (
            case["record_version"] if "record_version" in case else "judge-call-record-v2",
            judge_job.METHOD_B6,
        )
        assert record["wire_sha256"] == call["wire_sha256"]["S"]
        assert record["verdict_mode"] == "SINGLE_FENCE_NORMALIZED"
        assert record["normalization"]["applied"] is case.get("normalization_applied", False)
        if "record_keys" in case:
            assert sorted(record) == case["record_keys"]
    job = get_job(member, sid)
    assert (job["state"]["S"], job["end_reason"]["S"]) == ("published", "complete")
    projection = b6_result(member, sid)
    assert projection["method"] == judge_job.METHOD_B6
    succeeded = [
        row for chapter in projection["chapters"] for row in chapter["calls"] if row["judgment"]
    ]
    assert len(succeeded) == case["succeeded"]
    # Mapped before sealing: downstream sees V1 EV: ids only.
    for row in succeeded:
        for rationale in row["judgment"]["rationale"].values():
            assert rationale["evidence_id"].startswith("EV:")
    rig.check()
    assert no_files(tmp_path / "judge")


def test_b6_takeover_resumes_from_v2_call_records(b6_frozen, tmp_path, control):  # noqa: F811
    """scenarios.jsonl `b6_takeover`: like `takeover`, with the wire pinned on every CALL."""
    case = B6_CASES["b6_takeover"]

    def answer(rig: NodeRig, inv, n, request):
        if n in (4, 5) or n > 6:
            return ok(request)
        if n == 6:
            rig.runners[-1].kill()
            rig.gate.set()
        rig.gate.wait(20)
        return ok(request)

    member, sid = b6_frozen
    rig = NodeRig(member, sid, tmp_path, answer)
    end = rig.run_worker()
    assert end.outcome == "published"
    first, second = rig.runners
    assert len(first.invokes) == 6
    assert len(second.start["prior_calls"]) == 2
    assert {r["record_version"] for r in second.start["prior_calls"]} == {"judge-call-record-v2"}
    assert len(second.invokes) == case["calls"]
    assert sum(m["try"] == 2 for m in second.invokes) == 4
    reused = {r["independent_call_id"] for r in second.start["prior_calls"]}
    assert not reused & {m["independent_call_id"] for m in second.invokes}
    by_unit: dict[str, set] = {}
    for call in list_calls(member, sid):
        by_unit.setdefault(call["unit_id"]["S"], set()).add(call["wire_sha256"]["S"])
    assert all(len(v) == 1 for v in by_unit.values())
    job = get_job(member, sid)
    assert (job["state"]["S"], job["end_reason"]["S"]) == ("published", "complete")
    summary = rig.check()
    assert summary["statuses"] == Counter(succeeded=case["succeeded"], unknown_billing=4)
    assert no_files(tmp_path / "judge")


def test_b6_wire_drift_closes_job_failed_before_any_call(b6_frozen, tmp_path, control):  # noqa: F811
    """scenarios.jsonl `b6_wire_drift`: a CALL whose pinned wire is not the one the Runner
    rebuilds is never resumed; the Runner stops with wire_drift before any invoke."""
    case = B6_CASES["b6_wire_drift"]

    def answer(rig: NodeRig, inv, n, request):
        if n == 3:
            rig.runners[-1].kill()
            rig.gate.set()
        rig.gate.wait(20)
        return ok(request)

    member, sid = b6_frozen
    rig = NodeRig(member, sid, tmp_path, answer)
    assert rig.run_session().outcome == "runner_crash"
    before = list_calls(member, sid)
    assert before
    unit = before[0]["unit_id"]["S"]
    for call in before:
        if call["unit_id"]["S"] == unit:
            get_client().update_item(
                TableName=table(),
                Key={"PK": call["PK"], "SK": call["SK"]},
                UpdateExpression="SET wire_sha256 = :w",
                ExpressionAttributeValues={":w": {"S": "0" * 64}},
            )
    end = rig.run_session()
    assert end.outcome == "job_failed"
    second = rig.runners[-1]
    assert len(second.invokes) == case["calls"]
    assert rig.session.crash is not None and rig.session.crash.diagnostic == case["diagnostic"]
    assert len(list_calls(member, sid)) == len(before)
    job = get_job(member, sid)
    assert (job["state"]["S"], job["end_reason"]["S"]) == ("closed", "job_failed")
    assert no_files(tmp_path / "judge")


@pytest.mark.parametrize("how", ["exit1", "kill"])
def test_b6_a_failed_validate_child_ends_its_call_failed_and_the_job_publishes(
    b6_frozen,
    tmp_path,
    control,  # noqa: F811
    monkeypatch,
    how,
):
    """The first validate child after a paid answer exits non-zero with no JSON (or is killed).
    That CALL ends `failed` (b6_validate_error, usage kept), never unknown_billing, and the JOB
    still publishes the other 19 slots (tests/judge_b6_flaky_adapter.py)."""
    adapter = judge_b6_flaky_adapter.install(
        tmp_path / "flaky", runner_ipc.B6_ADAPTER, f"validate:{how}", once=True
    )
    monkeypatch.setattr(runner_ipc, "B6_ADAPTER", adapter)
    member, sid = b6_frozen
    rig = NodeRig(member, sid, tmp_path, lambda rig, inv, n, request: ok(request))
    end = rig.run_session()
    assert end.outcome == "published"
    calls = list_calls(member, sid)
    assert Counter(c["status"]["S"] for c in calls) == Counter(succeeded=19, failed=1)
    (bad,) = [c for c in calls if c["status"]["S"] == "failed"]
    record = json.loads(bad["call_record"]["S"])
    assert record["error"] == {
        "type": "b6_validate_error",
        "message": "adapter_unavailable",
        "retryable": False,
    }
    assert record["usage"]["input_tokens"] > 0 and record["cost"]["estimated_usd"] is not None
    assert record["normalization"]["applied"] is False
    assert "input_tokens" in bad  # the shell's billing fields from the receipt
    job = get_job(member, sid)
    # One slot without a judgment: published as partial (that slot is not missing for billing).
    assert (job["state"]["S"], job["end_reason"]["S"]) == ("published", "partial")
    rig.check()
    assert no_files(tmp_path / "judge")


def test_b6_a_build_child_that_crashes_releases_the_lease_not_job_failed(
    b6_frozen,
    tmp_path,
    control,  # noqa: F811
    monkeypatch,
):
    """A build child that exits with no {error} line is adapter_unavailable: no CALL, the JOB is
    released for claim('released') (runner_crash), not closed job_failed."""
    real = runner_ipc.B6_ADAPTER
    adapter = judge_b6_flaky_adapter.install(tmp_path / "flaky", real, "build:exit1")
    monkeypatch.setattr(runner_ipc, "B6_ADAPTER", adapter)
    member, sid = b6_frozen
    rig = NodeRig(member, sid, tmp_path, lambda rig, inv, n, request: ok(request))
    end = rig.run_session()
    assert end.outcome == "runner_crash" and end.reclaim
    assert rig.session.crash is not None
    assert rig.session.crash.diagnostic == "adapter_unavailable"
    assert list_calls(member, sid) == []
    assert get_job(member, sid)["state"]["S"] != "closed"
