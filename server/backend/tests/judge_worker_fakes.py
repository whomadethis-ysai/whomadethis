"""Test doubles for the Judge worker shell (draft section 9 item 3): a FakeClock that runs
scheduled work instead of sleeping, an executor whose converse answers arrive after a fake
delay, and a stub Runner that speaks ipc-v1 the way the Node child does (2 lanes per model,
technical retry, the extra round, stop, the 75 s drop) without Node."""

from __future__ import annotations

import hashlib
import heapq
import itertools
import queue
from collections.abc import Callable
from datetime import datetime, timedelta
from typing import Any

from app.config import REPO_ROOT
from app.hashing import json_sha256, str_sha256
from app.judge_job import METHOD, METHOD_B6
from judge_worker.config import MODEL_BY_KEY
from judge_worker.runner_ipc import RunnerExit, RunnerMessage
from scripts.publish_judge import B6_PROMPT

MODELS = ("nova", "deepseek")
STOPS = ("lease_lost", "deadline", "paused", "cancel")
RETRYABLE = ("throttle", "timeout", "5xx", "unknown_billing")


class FakeClock:
    def __init__(self, start: datetime):
        self.start = start
        self.now = 0.0
        self._tasks: list[tuple[float, int, Callable[[], None]]] = []
        self._seq = itertools.count()

    def wall(self) -> datetime:
        return self.start + timedelta(seconds=self.now)

    def mono(self) -> float:
        return self.now

    def call_later(self, delay: float, fn: Callable[[], None]) -> None:
        heapq.heappush(self._tasks, (self.now + delay, next(self._seq), fn))

    def _run_until(self, end: float, inbox: queue.Queue | None = None) -> bool:
        while self._tasks and self._tasks[0][0] <= end:
            when, _, fn = heapq.heappop(self._tasks)
            self.now = max(self.now, when)
            fn()
            if inbox is not None and not inbox.empty():
                return True
        self.now = max(self.now, end)
        return False

    def sleep(self, seconds: float) -> None:
        self._run_until(self.now + max(0.0, seconds))

    def wait(self, inbox: queue.Queue, timeout: float) -> Any | None:
        if inbox.empty():
            self._run_until(self.now + timeout, inbox)
        try:
            return inbox.get_nowait()
        except queue.Empty:
            return None


class FakeExecutor:
    """begin() at submit (the start transaction is real DynamoDB Local); the converse answer
    arrives `delay(inv)` fake seconds later, or never when delay returns None."""

    def __init__(self, clock: FakeClock, delay: Callable[[Any], float | None] = lambda inv: 1.0):
        self.clock, self.delay = clock, delay
        self.begun: list[Any] = []

    def submit(self, task, post) -> None:
        began = task.begin()
        self.begun.append(began)
        post(began)
        if began.ok:
            wait = self.delay(task.inv)
            if wait is not None:
                self.clock.call_later(wait, lambda: post(task.converse()))

    def shutdown(self) -> None:
        pass


DIMS = ("content", "structure", "expression", "word")
_V1_SOURCE = (REPO_ROOT / "editor/scripts/experiments/issue15/JUDGE_PROMPT_V1.md").read_text(
    encoding="utf-8"
)
# The system text the Runner sends per JOB method (the shell checks its SHA-256).
SYSTEM = {
    METHOD: _V1_SOURCE[
        _V1_SOURCE.index("You are evaluating") : _V1_SOURCE.index("## Repeated-call capture")
    ],
    METHOD_B6: B6_PROMPT.read_text(encoding="utf-8"),
}


def sealed_judgment(unit: str, repeat: int, packet_sha256: str = "f" * 64) -> dict:
    """A judgment sealed the way the Runner seals it (publish_judge.validate_entry accepts it)."""
    body = {
        "unit_id": unit,
        "packet_sha256": packet_sha256,
        "repeat_index": repeat,
        "ratings": dict.fromkeys(DIMS, "uncertain"),
        "rationale": {
            axis: {"evidence_id": None, "quote": None, "explanation": "stub"} for axis in DIMS
        },
    }
    return {**body, "response_sha256": json_sha256(body)}


def call_id(slot: tuple[str, str, int]) -> str:
    return hashlib.sha256("#".join(map(str, slot)).encode()).hexdigest()


class StubRunner:
    """policy(slot, try, round) -> the record status of an answered call. import_for gets the
    records of the succeeded slots (the Runner's publication is built from them)."""

    def __init__(
        self,
        post: Callable[[Any], None],
        clock: FakeClock,
        units: list[str],
        *,
        policy: Callable[[tuple, int, str], str] = lambda slot, t, r: "succeeded",
        import_for: Callable[[list], list] | None = None,
        eager_extra: bool = False,
        forced_extra: list[tuple] = (),
        result_delay: float = 0.0,
        ignore_stop: bool = False,
        crash: tuple[int, str | None] | None = None,
        reserve: str = "0.0123",
        on_invoke: Callable[[dict], None] | None = None,
        mutate: Callable[[dict], dict] | None = None,
        method: str = METHOD,
        wire: Callable[[str], str] = lambda unit: "{}",
        mutate_record: Callable[[dict], dict] | None = None,
    ):
        self.post, self.clock, self.units = post, clock, units
        self.policy, self.import_for = policy, import_for
        self.eager_extra, self.forced_extra = eager_extra, list(forced_extra)
        self.result_delay, self.ignore_stop, self.crash = result_delay, ignore_stop, crash
        self.reserve, self.on_invoke, self.mutate = reserve, on_invoke, mutate
        self.method, self.wire, self.mutate_record = method, wire, mutate_record
        self.start: dict | None = None
        self.sent: list[tuple[float, dict]] = []
        self.invokes: list[dict] = []
        self.pending: dict[int, tuple] = {}
        self.abandoned: set[int] = set()
        self.status: dict[tuple, str] = {}
        self.tries: dict[tuple, int] = {}
        self.last_id: dict[tuple, str] = {}
        self.records: dict[tuple, dict] = {}
        self.stopped: set[tuple] = set()
        self.extra_done: set[str] = set()
        self.queue: dict[str, list] = {m: [] for m in MODELS}
        self.active = dict.fromkeys(MODELS, 0)
        self.retries: dict[tuple, int] = {}
        self.ids = itertools.count(1)
        self.phase = "initial"
        self.stopping = False
        self.done = False
        self.killed = False
        self.spawns = 0

    # --- the Runner protocol -------------------------------------------------------------------

    def spawn(self, start: dict) -> None:
        self.spawns += 1
        assert self.spawns == 1
        self.start = start
        if self.crash is not None and self.crash[0] == 0:
            self._crash()
            return
        for unit in self.units:
            for model in MODELS:
                for repeat in (1, 2):
                    slot = (unit, model, repeat)
                    used = start["used_tries"].get(f"{unit}#{model}#{repeat}", 0)
                    self.tries[slot] = used
                    if used == 0:
                        self.queue[model].append((slot, 1, "initial"))
        self._pump()

    def send(self, message: dict) -> None:
        self.sent.append((self.clock.now, message))
        if self.done:
            return
        if message["op"] == "stop":
            self._on_stop()
            return
        assert message["op"] == "reply"
        ident = message["id"]
        if ident in self.abandoned:
            return
        assert ident in self.pending, f"unknown reply {ident}"
        slot, try_, round_ = self.pending.pop(ident)
        self.active[slot[1]] -= 1
        if message["ok"]:
            self._record(ident, slot, try_, round_, self.policy(slot, try_, round_))
        elif message["reason"] == "transport_error":
            detail = message.get("detail")
            self._record(ident, slot, try_, round_, "timeout" if detail == "timeout" else "failed")
            if detail in RETRYABLE and try_ == 1 and round_ == "initial":
                self.queue[slot[1]].insert(0, (slot, 2, "initial"))
        elif message["reason"] == "retry_later":
            count = self.retries.get((slot, try_), 0) + 1
            self.retries[(slot, try_)] = count
            if count <= 2:
                self.queue[slot[1]].insert(0, (slot, try_, round_))
            else:
                self.stopped.add(slot)
        elif message["reason"] == "budget":
            self.stopped.add(slot)
        elif message["reason"] in STOPS:
            self._on_stop()
            return
        self._pump()

    def kill(self) -> None:
        self.killed = True
        if not self.done:
            self.done = True
            self.post(RunnerExit(-9))

    def close(self) -> None:
        pass

    # --- inside ------------------------------------------------------------------------------

    def _crash(self) -> None:
        self.done = True
        self.post(RunnerExit(1, self.crash[1] if self.crash else None))

    def _invoke(self, slot: tuple, try_: int, round_: str) -> None:
        unit, model, repeat = slot
        model_id, region = MODEL_BY_KEY[model]
        icid = call_id(slot)
        ident = next(self.ids)
        message = {
            "op": "invoke",
            "id": ident,
            "slot": {"unit_id": unit, "model_key": model, "repeat_index": repeat},
            "try": try_,
            "round": round_,
            "attempt_id": f"{icid}:{try_}",
            "independent_call_id": icid,
            "packet_sha256": "f" * 64,
            "request": {
                "region": region,
                "body": {
                    "modelId": model_id,
                    "system": [{"text": SYSTEM[self.method]}],
                    "messages": [{"role": "user", "content": [{"text": self.wire(unit)}]}],
                    "inferenceConfig": {"temperature": 0, "maxTokens": 2048},
                },
            },
            "reserve_usd": self.reserve,
        }
        if self.mutate:
            message = self.mutate(message)
        self.pending[ident] = (slot, try_, round_)
        self.last_id[slot] = message["attempt_id"]
        self.active[model] += 1
        self.invokes.append(message)
        self.post(RunnerMessage(message))
        self.clock.call_later(75, lambda: self._drop(ident))
        if self.on_invoke:
            self.on_invoke(message)
        if self.crash is not None and len(self.invokes) == self.crash[0]:
            self._crash()

    def _drop(self, ident: int) -> None:
        if self.done or ident not in self.pending:
            return
        slot, _, _ = self.pending.pop(ident)
        self.abandoned.add(ident)
        self.active[slot[1]] -= 1
        self.status[slot] = "unknown_billing"
        self.stopped.add(slot)
        self._pump()

    def _record(self, ident: int, slot: tuple, try_: int, round_: str, status: str) -> None:
        unit, model, repeat = slot
        icid = call_id(slot)
        judgment = sealed_judgment(unit, repeat) if status == "succeeded" else None
        model_id, region = MODEL_BY_KEY[model]
        record = {
            "event": "attempt_finished",
            "unit_id": unit,
            "model_key": model,
            "repeat_index": repeat,
            "try": try_,
            "round": round_,
            "status": status,
            "attempt_id": f"{icid}:{try_}",
            "independent_call_id": icid,
            "packet_sha256": "f" * 64,
            "model_id": model_id,
            "region": region,
            "judgment": judgment,
            "raw_response_sha256": "a" * 64,
            "usage": {"input_tokens": 1200, "output_tokens": 120},
            "reserved_usd": self.reserve,
        }
        if self.method == METHOD_B6:
            # judge-call-record-v2: the method and the wire this slot was sent.
            record |= {
                "record_version": "judge-call-record-v2",
                "method": self.method,
                "wire_sha256": str_sha256(self.wire(unit)),
            }
        if self.mutate_record:
            record = self.mutate_record(record)
        self.post(RunnerMessage({"op": "record", "id": ident, "record": record}))
        self.records[slot] = record
        self.status[slot] = status
        self.tries[slot] = try_
        if self.eager_extra and round_ == "initial":
            self._queue_extra(unit)

    def _unit_failed(self, unit: str) -> bool:
        slots = [(unit, m, r) for m in MODELS for r in (1, 2)]
        in_flight = {pending[0] for pending in self.pending.values()}
        queued = {row[0] for rows in self.queue.values() for row in rows}
        return all(
            s in self.status
            and s not in in_flight
            and s not in queued
            and self.status[s] != "succeeded"
            for s in slots
        )

    def _queue_extra(self, unit: str) -> None:
        if unit in self.extra_done or not self._unit_failed(unit):
            return
        self.extra_done.add(unit)
        for model in MODELS:
            for repeat in (1, 2):
                slot = (unit, model, repeat)
                if self.tries.get(slot) == 1 and slot not in self.stopped:
                    self.queue[model].insert(0, (slot, 2, "extra"))

    def _pump(self) -> None:
        if self.done or self.stopping:
            return
        for model in MODELS:
            while self.active[model] < 2 and self.queue[model] and not self.done:
                self._invoke(*self.queue[model].pop(0))
        if self.done or any(self.active.values()) or any(self.queue.values()):
            return
        if self.phase == "initial":
            self.phase = "extra"
            for unit in self.units:
                self._queue_extra(unit)
            for slot in self.forced_extra:
                self.queue[slot[1]].append((slot, 2, "extra"))
            if any(self.queue.values()):
                self._pump()
                return
        self._result()

    def _on_stop(self) -> None:
        if self.stopping:
            return
        self.stopping = True
        for ident, (slot, _, _) in list(self.pending.items()):
            self.abandoned.add(ident)
            self.status[slot] = "unknown_billing"
        self.pending.clear()
        if not self.ignore_stop:
            self._result()

    def _result(self) -> None:
        if self.result_delay:
            self.clock.call_later(self.result_delay, self._emit_result)
        else:
            self._emit_result()

    def _emit_result(self) -> None:
        if self.done:
            return
        slots = []
        for unit in self.units:
            for model in MODELS:
                for repeat in (1, 2):
                    slot = (unit, model, repeat)
                    slots.append(
                        {
                            "unit_id": unit,
                            "model_key": model,
                            "repeat_index": repeat,
                            "status": self.status.get(slot, "missing"),
                            "tries_used": self.tries.get(slot, 0),
                            "attempt_id": self.last_id.get(slot),
                        }
                    )
        succeeded = [
            (row["unit_id"], row["model_key"], row["repeat_index"])
            for row in slots
            if row["status"] == "succeeded"
        ]
        records = [self.records[slot] for slot in succeeded]
        entries = self.import_for(records) if succeeded and self.import_for else []
        self.post(
            RunnerMessage(
                {
                    "op": "result",
                    "participant_import": entries,
                    "import_sha256": json_sha256(entries),
                    "slots": slots,
                }
            )
        )
        self.done = True
        self.post(RunnerExit(0))
