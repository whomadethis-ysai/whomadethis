"""One lease of one session (draft section 3): the state machine on the main thread.

Timeline, D = JOB deadline_at (provisional until the paid run, decision 7):

  claim        ATTEMPT Put (fenced), CALLs an earlier epoch left started -> unknown_billing,
               used tries / prior records / session spend from list_calls, the scoped export,
               Node spawn and `start`
  running      invokes through the gate, records persisted in stdout order, heartbeat and
               CONTROL every 30 s (paused -> stop{paused}), local lease validity sent + 110 s
  D-82         new invokes are held (no reply); with nothing in flight -> stop{deadline}
  D-22         no result yet -> stop{deadline} (SIGTERM moves it to min(D-22, SIGTERM + 90 s))
  D-17         still no result -> kill Node, no publish (settle_job closes the JOB at D)
  D-16         a converse still out -> its CALL ends unknown_billing (abandoned_at)
  before D-15  publish or free close begins; conflict retries until D-5

Every event (Runner output, a started call, a converse answer) comes through one inbox and is
handled here, so the JW# writes of this process are ordered; the converse threads only run the
start transaction and the model call. Every JW# write of the process, the main thread's
included, goes through one lock (draft section 1), so a start and a heartbeat, finish, publish
or close never meet as a TransactionConflict on the JOB item.
"""

from __future__ import annotations

import hashlib
import json
import queue
import shutil
import threading
from collections.abc import Callable
from dataclasses import dataclass, field
from datetime import datetime
from decimal import Decimal
from pathlib import Path
from typing import Any

from app import blobs
from app.hashing import jcs_bytes
from app.judge_job import (
    CALL_COST_FIELDS,
    CALL_END_STATUSES,
    LATE_STATUS,
    METHOD,
    METHOD_B6,
    STOP_MARGIN_SEC,
    VALIDATED_STATUS,
    attempt_end_request,
    attempt_item_key,
    attempt_start_items,
    call_cost_reconcile_items,
    call_finish_items,
    call_item_key,
    call_late_items,
    call_unknown_billing_items,
    close_job_items,
    control_item_key,
    extra_round_slots,
    get_job,
    heartbeat_request,
    list_calls,
    release_request,
    usd,
)
from app.store import get_client, iso, s, table
from judge_worker import ddb, obs
from judge_worker.calls import (
    Began,
    CallContext,
    CallTask,
    Conversed,
    Executor,
    HookCtx,
    Invocation,
    ProtocolViolation,
    StartError,
    on_reply_after_stop,
    parse_invoke,
    raw_key,
    usage_fields,
)
from judge_worker.clock import Clock
from judge_worker.config import RUNNER_SETTINGS, WorkerConfig
from judge_worker.runner_ipc import PROTOCOL, Runner, RunnerExit, RunnerMessage
from judge_worker.transport import Transport

HOLD_SEC = 82  # new invokes held from D-82 (the server's CALL_MARGIN_SEC is 80)
KILL_SEC = 17
ABANDON_SEC = 16
PUBLISH_CUTOFF_SEC = 15
PUBLISH_RETRY_END_SEC = 5
HEARTBEAT_SEC = 30
LEASE_LOCAL_SEC = 110
REPLY_LIMIT_SEC = 72  # the Runner drops an invoke at 75 s
SIGTERM_STOP_SEC = 90
SIGTERM_KILL_SEC = 5
DRAIN_SEC = 70  # read timeout 60 s + connect 5 s: answers still out after the end
# The latest an answer can come after its invoke: start (3 s conflict budget) + connect 5 s +
# read 60 s, and the Runner drops the invoke at 75 s. A CALL already ended (abandoned) is waited
# for only until then, for its usage.
ANSWER_WAIT_SEC = 75
SIGTERM_END_SEC = 110  # ECS sends SIGKILL 120 s after SIGTERM (stopTimeout): end before it
TICK_SEC = 0.5
STALE_CALL_TRIES = 3  # claim-time unknown_billing of an earlier epoch's started CALL
# Runner diagnostics that cannot change on a retry: close job_failed at once (decision 16).
DETERMINISTIC = frozenset(
    {
        "packet_drift",
        "prior_judgment",
        "missing_prior_success",
        "job_binding",
        "export_scope",
        "price_cards",
        "settings",
        "call_history",
        # B6 JOBs (judge-b6-pnoexample-2x2): the vendored adapter cannot build B0 or its B6 wire
        # fails the integrity check, a rebuilt wire differs from the one a CALL pinned, or the
        # JOB names a method the Runner does not know. b0_build/b6_integrity only when the adapter
        # printed its own {"error"} line: an adapter child that timed out or died without it is
        # adapter_timeout/adapter_unavailable, left out here so runner_crash retries the lease.
        "b0_build",
        "b6_integrity",
        "wire_drift",
        "unknown_method",
    }
)
# A B6 JOB's call_record (the Runner's judge-call-record-v2); a V1 record has no record_version.
B6_RECORD_VERSION = "judge-call-record-v2"
# classify_loss -> the stop reason the Runner gets, and the ATTEMPT outcome.
LOSS_STOP = {
    "withdrawn": "cancel",
    "cancelled": "cancel",
    "deadline_closed": "deadline",
    "already_published": "deadline",
    "lost": "lease_lost",
}
LOSS_OUTCOME = {
    "cancelled": "cancelled",
    "deadline_closed": "deadline",
    "already_published": "deadline",
    "lost": "lost_lease",
}


def parse_iso(value: str) -> datetime:
    return datetime.fromisoformat(value.replace("Z", "+00:00"))


@dataclass
class Lease:
    member: str
    sid: str
    epoch: int
    me: str
    claim_kind: str
    job: dict  # the JOB attributes right after the claim (ALL_NEW)

    @property
    def deadline(self) -> datetime:
        return parse_iso(self.job["deadline_at"]["S"])

    @property
    def run_id(self) -> str:
        return self.job["run_id"]["S"]

    @property
    def chapters(self) -> int:
        return int(self.job["chapters"]["N"])

    @property
    def method(self) -> str:
        """The JOB's Judge method (claim_kind leased it only when supported)."""
        return self.job.get("method", {}).get("S", METHOD)


@dataclass
class SessionEnd:
    outcome: str | None  # ATTEMPT outcome (None: nothing written, e.g. withdrawn)
    reclaim: bool = False  # released after a Runner crash or a shell error: claim('released')
    loss: str | None = None
    dirty: bool = False  # the work folder could not be removed: refuse further claims


@dataclass
class Control:
    paused: bool = False
    daily_cap: Decimal | None = None

    def cap(self, config_cap: Decimal) -> Decimal:
        return config_cap if self.daily_cap is None else min(config_cap, self.daily_cap)


def read_control() -> Control:
    item = (
        get_client()
        .get_item(TableName=table(), Key=control_item_key(), ConsistentRead=True)
        .get("Item")
    )
    if not item:
        return Control()
    cap = item.get("daily_cap_usd", {}).get("N")
    return Control(item.get("paused", {}).get("BOOL", False), usd(cap) if cap else None)


def slot_name(slot: tuple[str, str, int]) -> str:
    return f"{slot[0]}#{slot[1]}#{slot[2]}"


def call_slot(item: dict) -> tuple[str, str, int, int]:
    _, unit, model, repeat, try_ = item["SK"]["S"].split("#")
    return unit, model, int(repeat), int(try_)


Exporter = Callable[[Path, str, str], Any]
Hook = Callable[[HookCtx], Any]


@dataclass
class Deps:
    clock: Clock
    transport: Transport
    runner_factory: Callable[[Callable[[Any], None]], Runner]
    executor_factory: Callable[[], Executor]
    exporter: Exporter
    hook: Hook = on_reply_after_stop
    validate: Callable | None = None  # publish_judge.validate_entry (tests may pass a stub)
    build: Callable | None = None  # publish_judge.build_result_item
    sigterm: Callable[[], float | None] = lambda: None
    # The process heartbeat (obs.Heartbeat.tick): called on every session tick too, so a long
    # lease keeps the worker_heartbeat alarm quiet while a session that hangs still silences it.
    alive: Callable[[], Any] = lambda: None
    extra: dict = field(default_factory=dict)


class Session:
    def __init__(self, lease: Lease, cfg: WorkerConfig, deps: Deps):
        self.lease, self.cfg, self.deps = lease, cfg, deps
        self.clock = deps.clock
        self.inbox: queue.Queue = queue.Queue()
        self.jw_lock = threading.Lock()
        self.ctx = CallContext(
            lease.member, lease.sid, lease.me, lease.epoch, self.clock, self.jw_lock, deps.transport
        )
        self.invs: dict[int, Invocation] = {}
        self.ledger: dict[tuple[str, str, int, int], str] = {}
        self.extra_allowed: dict[str, set] = {}
        # Slots whose answer this shell already took after `stop` under a valid lease (CALL
        # after_stop=true): never called again, in this lease or the next (#83 decision 11/27).
        self.consumed: set[tuple[str, str, int]] = set()
        # B6: unit -> SHA-256 of the wire its CALLs were sent (every lease of the JOB), so a
        # Runner whose rebuilt wire differs is stopped before any call (wire_drift).
        self.wire_pins: dict[str, str] = {}
        self.session_reserved = Decimal(0)
        self.control = Control()
        self.runner: Runner | None = None
        self.executor: Executor | None = None
        self.work_dir = cfg.work_root / lease.run_id / f"e{lease.epoch}"
        # state
        self.stop_sent: str | None = None
        self.loss: str | None = None
        self.job_gone = False
        self.terminal = False  # this lease published or closed the JOB
        self.finished = False  # the lease's end is decided (outcome set)
        self.outcome: str | None = None
        self.reclaim = False
        self.result: dict | None = None
        self.runner_exit: RunnerExit | None = None
        self.crash: RunnerExit | None = None
        self.killed = False
        self.attempt_written = False
        self.blob_keys: list[str] = []
        self.drain_until: float | None = None
        self.abandoned = False
        # timers (monotonic)
        now_mono, now_wall = self.clock.mono(), self.clock.wall()
        self.d_mono = now_mono + (lease.deadline - now_wall).total_seconds()
        self.last_heartbeat = now_mono
        self.lease_valid_until = now_mono + LEASE_LOCAL_SEC
        self.stop_at = self.d_mono - STOP_MARGIN_SEC
        self.kill_at = self.d_mono - KILL_SEC
        self.sigterm_seen = False
        self.sigterm_mono: float | None = None

    # --- logging -----------------------------------------------------------------------------

    def log(self, event: str, **fields: Any) -> None:
        obs.log(event, sid=self.lease.sid, epoch=self.lease.epoch, **fields)

    def at(self, before_deadline: float) -> bool:
        return self.clock.mono() >= self.d_mono - before_deadline

    # --- JW# writes (one lock per process) ---------------------------------------------------

    def transact(self, items: list[dict]) -> ddb.Outcome:
        with self.jw_lock:
            return ddb.transact(items, clock=self.clock)

    def update(self, kwargs: dict) -> ddb.Outcome:
        with self.jw_lock:
            return ddb.update(kwargs, clock=self.clock)

    # --- run ---------------------------------------------------------------------------------

    def run(self) -> SessionEnd:
        try:
            try:
                if self._prepare():
                    self._loop()
            except Exception as exc:  # noqa: BLE001 - a shell error releases the lease (draft 4)
                obs.alarm("shell_exception", sid=self.lease.sid, error=type(exc).__name__)
                try:
                    self._shell_error()
                except Exception as again:  # noqa: BLE001 - the lease runs out; expired takes it
                    obs.alarm("shell_error_failed", sid=self.lease.sid, error=type(again).__name__)
                    self._set_end(self.outcome)
            return self._close()
        finally:
            self._remove_work_dir()  # draft 1/2 (#95 open item 4): rmtree in finally

    def _prepare(self) -> bool:
        lease = self.lease
        now = self.clock.wall()
        out = self.transact(
            attempt_start_items(
                lease.member,
                lease.sid,
                me=lease.me,
                epoch=lease.epoch,
                now=now,
                claim_kind=lease.claim_kind,  # type: ignore[arg-type]
                worker_git_sha=self.cfg.git_sha,
            )
        )
        if isinstance(out, ddb.CondFailed) and out.index == 0:
            self._lose(self._classify())
            return False
        if not isinstance(out, ddb.Ok) and not self._attempt_landed():
            # Conflict, or an ambiguous write that did not land: hand the lease back at once
            # (claim('released'), epoch + 1) instead of leaving it to run out as 'expired'.
            self.log("attempt_start_failed", kind=type(out).__name__)
            self._release("released", reclaim=True)
            return False
        self.attempt_written = True
        self.log("lease_started", claim_kind=lease.claim_kind)
        for item in list_calls(lease.member, lease.sid):
            old = int(item["attempt_epoch"]["N"])
            if item["status"]["S"] == "started" and old < lease.epoch:
                if not self._settle_stale_call(item, old):
                    return False
        calls = list_calls(lease.member, lease.sid)
        used: dict[str, int] = {}
        prior: list[dict] = []
        drift = False
        for item in calls:
            unit, model, repeat, try_ = call_slot(item)
            name = slot_name((unit, model, repeat))
            used[name] = max(used.get(name, 0), try_)
            self.ledger[(unit, model, repeat, try_)] = item["status"]["S"]
            self.session_reserved += usd(item["reserved_usd"]["N"])
            if item.get("after_stop", {}).get("BOOL"):
                self.consumed.add((unit, model, repeat))
            if lease.method == METHOD_B6 and "wire_sha256" in item:
                wire = item["wire_sha256"]["S"]
                drift = self.wire_pins.setdefault(unit, wire) != wire or drift
            if "call_record" in item and item["status"]["S"] in CALL_END_STATUSES:
                prior.append(json.loads(item["call_record"]["S"]))
        if drift:
            # Two CALLs of one unit sent different wires: nothing of this JOB can be resumed.
            obs.alarm("wire_drift", sid=lease.sid)
            self._close_job("job_failed")
            return False
        self.control = read_control()
        export = self.work_dir / "export"
        self.deps.exporter(export, lease.member, lease.sid)
        manifest_sha = hashlib.sha256((export / "manifest.json").read_bytes()).hexdigest()
        self.executor = self.deps.executor_factory()
        self.runner = self.deps.runner_factory(self.inbox.put)
        self.runner.spawn(
            {
                "op": "start",
                "protocol": PROTOCOL,
                "export_dir": str(export),
                "manifest_sha256": manifest_sha,
                "member": lease.member,
                "sid": lease.sid,
                "run_id": lease.run_id,
                "prior_calls": prior,
                "used_tries": used,
                "slot_max_tries": 2,
                "per_model_concurrency": self.cfg.per_model_concurrency,
                "settings": dict(RUNNER_SETTINGS),
                "prices": self.cfg.prices,
                "mode": self.cfg.runner_mode,
            }
        )
        self.log(
            "runner_started",
            prior_calls=len(prior),
            used_slots=len(used),
            consumed_slots=len(self.consumed),
        )
        return True

    def _attempt_landed(self) -> bool:
        lease = self.lease
        item = (
            get_client()
            .get_item(
                TableName=table(),
                Key=attempt_item_key(lease.member, lease.sid, lease.epoch),
                ConsistentRead=True,
            )
            .get("Item")
        )
        return item is not None and item.get("lease_owner", {}).get("S") == lease.me

    def _settle_stale_call(self, item: dict, old: int) -> bool:
        """An earlier epoch's started CALL ends unknown_billing under this lease (draft 9-8: an
        ended JOB keeps no started CALL). A conflict or an ambiguous write is retried after a
        read; a CALL that left `started` meanwhile (the old owner's late record) is settled.
        Still started after the tries: a shell error, so the lease is released and the next
        one tries again. False when the lease was lost."""
        lease = self.lease
        unit, model, repeat, try_ = call_slot(item)
        key = call_item_key(lease.member, lease.sid, unit, model, repeat, try_)
        for _ in range(STALE_CALL_TRIES):
            result = self.transact(
                call_unknown_billing_items(
                    lease.member,
                    lease.sid,
                    unit,
                    model,
                    repeat,
                    try_,
                    me=lease.me,
                    epoch=lease.epoch,
                    old_epoch=old,
                    now=self.clock.wall(),
                )
            )
            if isinstance(result, ddb.Ok):
                return True
            if isinstance(result, ddb.CondFailed) and result.index == 0:
                self._lose(self._classify())
                return False
            now = ddb.get_call_item(lease.member, lease.sid, key)
            if now is None or now["status"]["S"] != "started":
                return True
        raise RuntimeError("stale_call_unsettled")

    def _loop(self) -> None:
        while True:
            self.deps.alive()
            self._timers()
            if self._done():
                return
            event = self.clock.wait(self.inbox, TICK_SEC)
            if event is not None:
                self._handle(event)

    def _done(self) -> bool:
        if self.job_gone:
            return True
        if not self.finished:
            return False
        runner_gone = self.runner is None or self.runner_exit is not None or self.killed
        if not runner_gone:
            if self.drain_until is not None and self.clock.mono() >= self.drain_until:
                self._kill()
                return True
            return False
        now = self.clock.mono()
        pending = any(
            inv.in_flight or (inv.awaiting_answer and now < inv.received_mono + ANSWER_WAIT_SEC)
            for inv in self.invs.values()
        )
        return not pending or (self.drain_until is not None and now >= self.drain_until)

    def _handle(self, event: Any) -> None:
        if isinstance(event, RunnerMessage):
            op = event.message["op"]
            if self.job_gone:
                return
            if op == "invoke":
                self._on_invoke(event.message)
            elif op == "record":
                self._on_record(event.message)
            else:
                self._on_result(event.message)
        elif isinstance(event, RunnerExit):
            self.runner_exit = event
            self.log("runner_exit", code=event.code, diagnostic=event.diagnostic)
            if self.result is None and not self.finished and not self.job_gone:
                if event.violation:
                    self._violation(event.violation)
                else:
                    self.crash = event
                    self.stop_sent = self.stop_sent or "crash"
        elif isinstance(event, Began):
            self._on_began(event)
        elif isinstance(event, StartError):
            self._on_start_error(event)
        elif isinstance(event, Conversed):
            self._on_conversed(event)

    # --- timers --------------------------------------------------------------------------------

    def _timers(self) -> None:
        if self.job_gone:
            return
        now = self.clock.mono()
        sigterm = self.deps.sigterm()
        if sigterm is not None and not self.sigterm_seen:
            self.sigterm_seen = True
            self.sigterm_mono = sigterm
            self.stop_at = min(self.stop_at, sigterm + SIGTERM_STOP_SEC)
            self.kill_at = min(self.kill_at, self.stop_at + SIGTERM_KILL_SEC)
            self.log("sigterm", stop_in=round(self.stop_at - now, 3))
        open_lease = not self.terminal and self.loss is None and not self.finished
        if open_lease and now - self.last_heartbeat >= HEARTBEAT_SEC:
            self._heartbeat()
        if self.loss is None and not self.finished:
            if now >= self.lease_valid_until and self.stop_sent is None:
                self.log("lease_unconfirmed")
                self._stop("lease_lost")
            if self.at(HOLD_SEC) and self.stop_sent is None and not self._in_flight():
                self._stop("deadline")
            if now >= self.stop_at and self.result is None and self.stop_sent is None:
                self._stop("deadline")
            if now >= self.kill_at and self.result is None:
                self.log("runner_killed", reason="no_result")
                self._kill()
                self._abandon("deadline_kill")
                if self.sigterm_seen and not self.at(KILL_SEC):
                    self._release("released")
                else:
                    self._set_end("deadline")
        if self.crash is not None and not self.finished:
            if not self._in_flight() or self.at(ABANDON_SEC):
                self._resolve_crash()
        if self.at(ABANDON_SEC) and not self.abandoned and self.loss is None:
            self._abandon("deadline_abandon")

    def _heartbeat(self) -> None:
        lease = self.lease
        sent = self.clock.mono()
        self.last_heartbeat = sent
        out = self.update(
            heartbeat_request(
                lease.member, lease.sid, me=lease.me, epoch=lease.epoch, now=self.clock.wall()
            )
        )
        if isinstance(out, ddb.Ok):
            self.lease_valid_until = sent + LEASE_LOCAL_SEC
        elif isinstance(out, ddb.CondFailed):
            self._lose(self._classify())
            return
        self.control = read_control()
        if (self.control.paused or self.cfg.paused_env) and self.stop_sent is None:
            self.log("paused_stop")
            self._stop("paused")

    def _in_flight(self) -> bool:
        return any(inv.in_flight for inv in self.invs.values())

    # --- stop, loss, end ---------------------------------------------------------------------

    def _stop(self, reason: str) -> None:
        if self.stop_sent is not None and self.stop_sent != "crash":
            return
        self.stop_sent = reason
        self.log("stop_sent", reason=reason)
        if self.runner is not None and self.runner_exit is None and not self.killed:
            self.runner.send({"op": "stop", "reason": reason})

    def _kill(self) -> None:
        if self.runner is not None and not self.killed and self.runner_exit is None:
            self.runner.kill()
        self.killed = True

    def _set_end(self, outcome: str | None, *, reclaim: bool = False) -> None:
        if self.finished:
            return
        self.finished = True
        self.outcome = outcome
        self.reclaim = reclaim
        self.drain_until = self.clock.mono() + DRAIN_SEC
        if self.sigterm_mono is not None:
            self.drain_until = min(self.drain_until, self.sigterm_mono + SIGTERM_END_SEC)
        self.log("lease_end", outcome=outcome, reclaim=reclaim)

    def _classify(self, result_sha256: str | None = None) -> str:
        lease = self.lease
        return ddb.classify_loss(
            lease.member,
            lease.sid,
            me=lease.me,
            epoch=lease.epoch,
            now=self.clock.wall(),
            result_sha256=result_sha256,
        )

    def _lose(self, loss: str) -> None:
        """Draft section 4 classify_loss: stop the Runner and stop writing as the loss says."""
        if loss in ("held", "published_by_me") or self.loss is not None:
            return
        self.loss = loss
        self.log("lease_loss", loss=loss)
        if loss == "withdrawn":
            self.job_gone = True
            self.log("withdrawn_stop", blob_keys=len(self.blob_keys))
        self._stop(LOSS_STOP[loss])
        if loss == "withdrawn":
            self._kill()
            self._remove_work_dir()
            self._set_end(None)
        else:
            self._set_end(LOSS_OUTCOME[loss])

    def _release(self, outcome: str, *, reclaim: bool = False) -> None:
        lease = self.lease
        out = self.update(
            release_request(
                lease.member, lease.sid, me=lease.me, epoch=lease.epoch, now=self.clock.wall()
            )
        )
        if isinstance(out, ddb.CondFailed):
            self._lose(self._classify())
            return
        self._set_end(outcome, reclaim=reclaim and isinstance(out, ddb.Ok))

    def _close_job(self, reason: str) -> bool:
        lease = self.lease
        out = self.transact(
            close_job_items(
                lease.job, me=lease.me, epoch=lease.epoch, now=self.clock.wall(), end_reason=reason
            )  # type: ignore[arg-type]
        )
        if isinstance(out, ddb.Ok):
            self.terminal = True
            self.log("job_closed", reason=reason)
            self._set_end(reason)
            return True
        if isinstance(out, ddb.CondFailed) and out.index == 0:
            self._lose(self._classify())
        else:
            self._set_end(None)
        return False

    def _violation(self, code: str) -> None:
        """Draft 4: stop{cancel} -> calls still out end unknown_billing -> job_failed -> alarm."""
        obs.alarm("protocol_violation", sid=self.lease.sid, code=code)
        self._stop("cancel")
        self._kill()
        if self.finished or self.loss is not None:
            return
        self._abandon("protocol_violation")
        if self.loss is None:
            self._close_job("job_failed")

    def _shell_error(self) -> None:
        self._kill()
        if self.finished or self.job_gone or not self.attempt_written:
            self._set_end(self.outcome)
            return
        self._abandon("shell_error")
        if self.loss is None:
            self._release("released", reclaim=True)

    def _resolve_crash(self) -> None:
        """Draft 4, Node died with no result: a deterministic diagnostic closes job_failed;
        otherwise a second crash in a row closes job_failed, a first one releases the lease for
        claim('released') (epoch + 1)."""
        crash = self.crash
        assert crash is not None
        self._abandon("runner_crash")
        if self.loss is not None:
            return
        if crash.diagnostic in DETERMINISTIC:
            obs.alarm("runner_deterministic", sid=self.lease.sid, diagnostic=crash.diagnostic)
            self._close_job("job_failed")
            return
        earlier = [
            a
            for a in ddb.list_attempts(self.lease.member, self.lease.sid)
            if int(a["epoch"]["N"]) < self.lease.epoch
        ]
        if earlier and earlier[-1].get("outcome", {}).get("S") == "runner_crash":
            obs.alarm("runner_crash_twice", sid=self.lease.sid, diagnostic=crash.diagnostic)
            self._close_job("job_failed")
            return
        self._release("runner_crash", reclaim=True)

    def _close(self) -> SessionEnd:
        lease = self.lease
        if self.runner is not None:
            if self.runner_exit is None and not self.killed and not self.finished:
                self._kill()
            try:
                self.runner.close()
            except Exception:  # noqa: BLE001
                self.runner.kill()
        if self.executor is not None:
            self.executor.shutdown()
        try:
            if self.attempt_written and self.outcome is not None and not self.job_gone:
                self.update(
                    attempt_end_request(
                        lease.member,
                        lease.sid,
                        lease.epoch,
                        now=self.clock.wall(),
                        outcome=self.outcome,
                    )
                )
        except Exception as exc:  # noqa: BLE001 - the ATTEMPT keeps no end; the folder goes
            obs.alarm("attempt_end_failed", sid=lease.sid, error=type(exc).__name__)
        finally:
            dirty = not self._remove_work_dir()
        self.log("session_end", outcome=self.outcome, loss=self.loss, dirty=dirty)
        return SessionEnd(self.outcome, self.reclaim, self.loss, dirty)

    def _remove_work_dir(self) -> bool:
        if not self.work_dir.exists():
            return True
        shutil.rmtree(self.work_dir, ignore_errors=True)
        parent = self.work_dir.parent
        try:
            parent.rmdir()  # the run folder, when no other epoch is in it
        except OSError:
            pass
        if self.work_dir.exists():
            obs.alarm("work_dir_left", sid=self.lease.sid)
            return False
        return True

    # --- invokes -------------------------------------------------------------------------------

    def _reply(self, inv: Invocation, **fields: Any) -> None:
        if self.runner is None or self.runner_exit is not None or self.killed:
            return
        if self.stop_sent is not None:
            return  # the Runner abandoned every pending invoke at stop
        self.runner.send({"op": "reply", "id": inv.id, **fields})
        inv.replied = True

    def _on_invoke(self, message: dict) -> None:
        try:
            inv = parse_invoke(
                message,
                self.invs,
                self.clock.mono(),
                method=self.lease.method,
                prices=self.cfg.prices,
                pins=self.wire_pins,
            )
        except ProtocolViolation as violation:
            self._violation(violation.code)
            return
        self.invs[inv.id] = inv
        if (
            self.finished
            or self.stop_sent is not None
            or self.loss is not None
            or self.at(HOLD_SEC)
            or self.clock.mono() >= self.lease_valid_until
        ):
            inv.state = "held"
            self.log("invoke_held", id=inv.id)
            return
        if inv.slot in self.consumed:
            # #99 review P1: the answer of this slot was already taken after stop (raw answer
            # and usage on its CALL, after_stop=true). The Runner does not get that answer back
            # (no recovery path in ipc-v1 yet), so it asks again as try 2; refusing before any
            # CALL Put keeps the model from being called twice for one slot. `budget` makes the
            # Runner give up the slot (no stop); its summary keeps it unknown_billing, and the
            # publication shows it as missing.
            inv.state = "refused"
            self.log("after_stop_slot_refused", id=inv.id, round=inv.round, try_=inv.try_)
            self._reply(inv, ok=False, reason="budget")
            return
        unit = inv.slot[0]
        if inv.round == "extra":
            if unit not in self.extra_allowed:
                calls = list_calls(self.lease.member, self.lease.sid)
                self.extra_allowed[unit] = set(extra_round_slots(calls, [unit], self.lease.epoch))
                self.log("extra_fixed", slots=len(self.extra_allowed[unit]))
            if inv.slot not in self.extra_allowed[unit]:
                inv.state = "refused"
                self.log("extra_refused", id=inv.id)
                self._reply(inv, ok=False, reason="budget")
                return
        if self.session_reserved + inv.reserve > self.cfg.session_budget_usd:
            inv.state = "refused"
            self.log("budget_refused", scope="session", id=inv.id)
            self._reply(inv, ok=False, reason="budget")
            return
        self.session_reserved += inv.reserve
        inv.state = "starting"
        cap = self.control.cap(self.cfg.daily_cap_usd)
        assert self.executor is not None
        self.executor.submit(CallTask(self.ctx, inv, cap), self.inbox.put)

    def _on_began(self, began: Began) -> None:
        inv, out = began.inv, began.outcome
        if inv.state != "starting":
            return  # already decided from the CALL item when the lease began to end
        if self.ctx.closing:
            # The lease is ending: _settle_starting reads the CALL itself; nothing to reply.
            return
        if isinstance(out, ddb.Ok):
            inv.state = "started"
            inv.call_started = True
            self.ledger[inv.call_key] = "started"
            self.log("call_started", id=inv.id, round=inv.round, try_=inv.try_)
            return
        inv.state = "refused"
        self.session_reserved -= inv.reserve
        if isinstance(out, ddb.CondFailed) and out.index == 0:
            loss = self._classify()
            reason = LOSS_STOP.get(loss, "deadline")
            self._reply(inv, ok=False, reason=reason)
            if loss in LOSS_STOP:
                self._lose(loss)
            else:
                # Still ours, but no room for a whole call before the deadline: the Runner
                # stopped itself on the reply.
                self.stop_sent = self.stop_sent or "deadline"
        elif isinstance(out, ddb.CondFailed) and out.index == 1:
            obs.alarm("call_exists", sid=self.lease.sid, id=inv.id)
            self._reply(inv, ok=False, reason="budget")
        elif isinstance(out, ddb.CondFailed):
            self.control = read_control()
            if self.control.paused:
                self._reply(inv, ok=False, reason="paused")
                self.stop_sent = self.stop_sent or "paused"
                self.log("paused_stop", id=inv.id)
            else:
                self.log("budget_refused", scope="daily", id=inv.id)
                self._reply(inv, ok=False, reason="budget")
        else:
            self.log("start_retry_later", id=inv.id, kind=type(out).__name__)
            self._reply(inv, ok=False, reason="retry_later")

    def _on_start_error(self, error: StartError) -> None:
        """begin() raised: settle the CALL from the table, then end as a shell error (release,
        claim('released')). A CALL that landed never reached the model: unknown_billing."""
        inv = error.inv
        if inv.state == "starting":
            self._settle_starting_one(inv, cause="start_error")
        raise RuntimeError(f"start_error:{error.error}")

    def _settle_starting_one(self, inv: Invocation, *, cause: str | None = None) -> None:
        """Decide a start whose Began has not been handled from its CALL item (ours: this
        attempt and epoch). Called with no start transaction in flight (ctx.closing set under
        the JW# lock, or the start already raised)."""
        lease = self.lease
        unit, model, repeat = inv.slot
        item = ddb.get_call_item(
            lease.member,
            lease.sid,
            call_item_key(lease.member, lease.sid, unit, model, repeat, inv.try_),
        )
        mine = (
            item is not None
            and item.get("attempt_id", {}).get("S") == inv.attempt_id
            and item.get("attempt_epoch", {}).get("N") == str(lease.epoch)
        )
        if not mine:
            inv.state = "refused"
            self.session_reserved -= inv.reserve
            self.log("start_not_landed", id=inv.id)
            return
        inv.state = "started"
        inv.call_started = True
        self.ledger[inv.call_key] = item["status"]["S"]  # type: ignore[index]
        self.log("call_started", id=inv.id, round=inv.round, try_=inv.try_, settled=True)
        if cause is not None and item["status"]["S"] == "started":  # type: ignore[index]
            inv.conversed = True  # no model call will happen for it
            self._finish(
                inv,
                "unknown_billing",
                {"abandoned_at": s(iso(self.clock.wall())), "abandon_cause": s(cause)},
            )

    def _settle_starting(self) -> None:
        """The lease begins to end (draft section 6: before the publish no CALL of this epoch
        stays started). Under the JW# lock no start transaction is in flight, and after
        `closing` no new one is written, so every start still waiting for its Began is decided
        from the table now."""
        with self.jw_lock:
            self.ctx.closing = True
        for inv in list(self.invs.values()):
            if inv.state == "starting":
                self._settle_starting_one(inv)

    def _can_reply(self, inv: Invocation) -> bool:
        return (
            not self.finished
            and self.loss is None
            and self.stop_sent is None
            and self.runner is not None
            and self.runner_exit is None
            and not self.killed
            and self.clock.mono() - inv.received_mono <= REPLY_LIMIT_SEC
        )

    def _on_conversed(self, conversed: Conversed) -> None:
        inv, answer = conversed.inv, conversed.answer
        inv.conversed = True
        if conversed.skipped:
            # No answer will come (the lease was ending, or the converse thread failed).
            if inv.call_started and not inv.finished and self.loss is None and not self.job_gone:
                self._finish(
                    inv,
                    "unknown_billing",
                    {"abandoned_at": s(iso(self.clock.wall())), "abandon_cause": s("no_answer")},
                )
            return
        if answer is None:
            self._violation("model_mismatch")
            return
        inv.answer = answer
        if self._can_reply(inv):
            self._reply(inv, **answer.reply)
            return
        self._settle_unreplied(inv)

    # --- CALL ends -----------------------------------------------------------------------------

    def _store_raw(self, inv: Invocation) -> str | None:
        if inv.raw_key is not None:
            return inv.raw_key
        if inv.answer is None or inv.answer.receipt is None or self.job_gone:
            return None
        if self.loss == "cancelled":
            return None  # draft 4: nothing is written after a cancel (a withdrawal may follow)
        if self.loss is not None and not self._job_takes_late_writes():
            return None
        key = raw_key(self.lease.member, self.lease.sid, inv.attempt_id)
        if blobs.put_json_new(key, inv.answer.receipt):
            self.blob_keys.append(key)
        inv.raw_key = key
        return key

    def _job_takes_late_writes(self) -> bool:
        """After a loss, read the JOB again before a late write (#99 review P0): a JOB cancelled
        since the loss was classified (judge_cancel, which a withdrawal may follow) or gone takes
        nothing more, neither a raw answer nor a CALL write (#83 cancel decision). The loss
        becomes `cancelled` so every later answer of this lease skips its writes too."""
        job = get_job(self.lease.member, self.lease.sid)
        if job is None:
            # After a cancel the operator may withdraw while calls are still out (draft 7): a
            # late answer must not recreate blobs/judge/<m>/<sid>/ once the JOB is gone.
            self.job_gone = True
            self.log("withdrawn_after_loss", blob_keys=len(self.blob_keys))
            return False
        if job["state"]["S"] == "closed" and job.get("end_reason", {}).get("S") == "cancelled":
            if self.loss != "cancelled":
                self.log("cancelled_after_loss", loss=self.loss)
                self.loss = "cancelled"
            return False
        return True

    def _finish(self, inv: Invocation, status: str, fields: dict) -> ddb.Outcome:
        """The fenced finish of this lease's CALL; on a lost JOB check, the loss decides."""
        lease = self.lease
        unit, model, repeat = inv.slot
        if self.loss is not None or self.job_gone:
            self._after_loss(inv, fields)
            return ddb.CondFailed(0)
        out: ddb.Outcome = ddb.Conflict()
        for _ in range(2):
            out = self.transact(
                call_finish_items(
                    lease.member,
                    lease.sid,
                    unit,
                    model,
                    repeat,
                    inv.try_,
                    me=lease.me,
                    epoch=lease.epoch,
                    now=self.clock.wall(),
                    status=status,
                    fields=fields,
                )
            )
            if not isinstance(out, ddb.Ambiguous):
                break
            item = ddb.get_call_item(lease.member, lease.sid, _call_key(lease, inv))
            if item is not None and item["status"]["S"] == status:
                out = ddb.Ok()
                break
        if isinstance(out, ddb.Ok):
            inv.finished = True
            self.ledger[inv.call_key] = status
            self.log("call_finished", id=inv.id, status=status)
            return out
        if isinstance(out, ddb.CondFailed) and out.index == 0:
            loss = self._classify()
            if loss in ("held", "published_by_me"):
                return out
            self._lose(loss)
            self._after_loss(inv, fields)
        elif isinstance(out, ddb.CondFailed):
            obs.alarm("call_not_started", sid=lease.sid, id=inv.id)
            inv.finished = True
        else:
            obs.alarm("finish_failed", sid=lease.sid, id=inv.id)
            self._stop("cancel")
            self._kill()
            self._abandon("finish_failed")
            if self.loss is None:
                self._release("released", reclaim=False)
        return out

    def _after_loss(self, inv: Invocation, fields: dict) -> None:
        """A call that ends after the loss: late (lease lost, JOB open) or cost only (JOB closed
        at the deadline or published). Cancelled or withdrawn: nothing more is written (draft 4),
        the CALL stays started."""
        if inv.finished or not inv.call_started or self.job_gone:
            return
        if self.loss == "cancelled":
            self.log("call_after_cancel", id=inv.id)
            return
        lease = self.lease
        unit, model, repeat = inv.slot
        usage = {k: v for k, v in fields.items() if k in CALL_COST_FIELDS}
        out: ddb.Outcome | None = None
        if self.loss == "lost":
            # In one transaction with a check that the JOB is still open: a JOB cancelled after
            # the loss fails it and nothing is written (#99 review P0).
            out = self.transact(
                call_late_items(
                    lease.member,
                    lease.sid,
                    unit,
                    model,
                    repeat,
                    inv.try_,
                    epoch=lease.epoch,
                    now=self.clock.wall(),
                    fields=usage,
                )
            )
            if isinstance(out, ddb.Ok):
                self.ledger[inv.call_key] = LATE_STATUS
            elif isinstance(out, ddb.CondFailed) and out.index == 0:
                # The JOB left `open` since the loss: cancelled or gone takes nothing; closed at
                # the deadline or published takes the cost-only write below.
                if not self._job_takes_late_writes():
                    self.log("call_after_cancel", id=inv.id)
                    return
                out = None
        if out is None:
            if not usage:
                return  # nothing known yet: the CALL stays as it is
            out = self.transact(
                call_cost_reconcile_items(
                    lease.member,
                    lease.sid,
                    unit,
                    model,
                    repeat,
                    inv.try_,
                    epoch=lease.epoch,
                    now=self.clock.wall(),
                    fields=usage,
                )
            )
        inv.finished = True
        self.log("call_after_loss", id=inv.id, loss=self.loss, ok=isinstance(out, ddb.Ok))

    def _settle_unreplied(self, inv: Invocation) -> None:
        """An answer the Runner will not get (after stop, after 72 s, after a crash or a loss)."""
        if not inv.call_started or self.job_gone:
            return
        raw = self._store_raw(inv)
        fields = usage_fields(inv.answer, raw)
        if self.loss is not None:
            self._after_loss(inv, fields)
            return
        if self.terminal or inv.finished:
            # This lease already ended the JOB (or abandoned the CALL): usage only.
            self._cost_only(inv, fields)
            return
        if self.crash is not None:
            self._finish(inv, "unknown_billing", {**fields, "abandon_cause": s("runner_crash")})
            return
        self.log("reply_after_stop", id=inv.id)
        self.consumed.add(inv.slot)
        self.deps.hook(
            HookCtx(
                lease=self.lease,
                inv=inv,
                answer=inv.answer,
                lease_held=True,
                store_raw=lambda: self._store_raw(inv),
                finish=lambda status, extra: self._finish(inv, status, extra),
            )
        )

    def _cost_only(self, inv: Invocation, fields: dict) -> None:
        lease = self.lease
        usage = {k: v for k, v in fields.items() if k in CALL_COST_FIELDS}
        if not usage:
            return
        unit, model, repeat = inv.slot
        out = self.transact(
            call_cost_reconcile_items(
                lease.member,
                lease.sid,
                unit,
                model,
                repeat,
                inv.try_,
                epoch=lease.epoch,
                now=self.clock.wall(),
                fields=usage,
            )
        )
        self.log("call_cost_reconciled", id=inv.id, ok=isinstance(out, ddb.Ok))

    def _abandon(self, cause: str) -> None:
        """Every CALL of this lease still started and not answered ends unknown_billing. Each
        caller ends the lease, so starts are closed first and a start still waiting for its
        Began is decided from the table (it may have committed)."""
        if cause == "deadline_abandon":
            self.abandoned = True
        if self.loss is not None or self.job_gone:
            return
        self._settle_starting()
        for inv in list(self.invs.values()):
            if inv.call_started and not inv.finished and not inv.conversed:
                if self.loss is not None or self.job_gone:
                    return
                self._finish(
                    inv,
                    "unknown_billing",
                    {"abandoned_at": s(iso(self.clock.wall())), "abandon_cause": s(cause)},
                )
            elif inv.call_started and not inv.finished and inv.conversed and not inv.recorded:
                if self.loss is not None or self.job_gone:
                    return
                raw = self._store_raw(inv)
                self._finish(
                    inv,
                    "unknown_billing",
                    {**usage_fields(inv.answer, raw), "abandon_cause": s(cause)},
                )

    # --- records and the result --------------------------------------------------------------

    def _on_record(self, message: dict) -> None:
        inv = self.invs.get(message.get("id"))  # type: ignore[arg-type]
        record = message.get("record")
        if inv is None or not inv.replied or inv.recorded or not isinstance(record, dict):
            self._violation("record_unknown")
            return
        status = record.get("status")
        unit, model, repeat = inv.slot
        if (
            record.get("unit_id") != unit
            or record.get("model_key") != model
            or record.get("repeat_index") != repeat
            or record.get("try") != inv.try_
            or record.get("round") != inv.round
            or record.get("attempt_id") != inv.attempt_id
            or status not in CALL_END_STATUSES
            or (status == VALIDATED_STATUS) != isinstance(record.get("judgment"), dict)
            or not self._record_version_ok(inv, record)
        ):
            self._violation("record_mismatch")
            return
        inv.recorded = True
        raw = self._store_raw(inv)
        fields = usage_fields(inv.answer, raw)
        if self.loss is not None or self.job_gone:
            self._after_loss(inv, fields)
            return
        fields["call_record"] = s(jcs_bytes(record).decode())
        if isinstance(record.get("raw_response_sha256"), str):
            fields["raw_response_sha256"] = s(record["raw_response_sha256"])
        if status == VALIDATED_STATUS:
            fields["judgment"] = s(json.dumps(record["judgment"], ensure_ascii=False))
        if inv.finished:
            # Abandoned at D-16 before its record came: usage only.
            self._cost_only(inv, usage_fields(inv.answer, raw))
            return
        self._finish(inv, status, fields)

    def _record_version_ok(self, inv: Invocation, record: dict) -> bool:
        """A V1 JOB's record has no record_version (its keys stay as they were); a B6 JOB's is
        judge-call-record-v2 of this JOB's method and names the wire this CALL was started with."""
        if self.lease.method != METHOD_B6:
            return "record_version" not in record
        return (
            record.get("record_version") == B6_RECORD_VERSION
            and record.get("method") == self.lease.method
            and inv.wire_sha256 is not None
            and record.get("wire_sha256") == inv.wire_sha256
        )

    def _on_result(self, message: dict) -> None:
        if self.finished or self.result is not None:
            self.log("result_ignored")
            return
        if (
            not isinstance(message.get("participant_import"), list)
            or not isinstance(message.get("import_sha256"), str)
            or not isinstance(message.get("slots"), list)
        ):
            self._violation("result_shape")
            return
        self.result = message
        from judge_worker.publish import finish_session

        finish_session(self, message)


def _call_key(lease: Lease, inv: Invocation) -> dict:
    from app.judge_job import call_item_key

    unit, model, repeat = inv.slot
    return call_item_key(lease.member, lease.sid, unit, model, repeat, inv.try_)
