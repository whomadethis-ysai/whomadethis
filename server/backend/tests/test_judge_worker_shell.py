"""The Judge worker shell (judge_worker/, contract 2.29.0; shell design draft section 9 items
3-5): the session state machine with a FakeClock, a stub Runner and FakeTransport against
DynamoDB Local, the converse exception map (botocore Stubber), the DynamoDB outcome map, the
Runner pipe checks, the queue cycle and the model rule. No AWS, no paid call, no Node child
except the IPC frame checks against the built bundle's refusal path."""

import dataclasses
import json
import sys
from datetime import UTC, datetime, timedelta
from decimal import Decimal
from pathlib import Path

import boto3
import pytest
from botocore.exceptions import ClientError, EndpointConnectionError, ReadTimeoutError
from botocore.stub import Stubber

from app import blobs, judge_job
from app.config import REPO_ROOT, get_settings
from app.hashing import json_sha256, str_sha256
from app.judge_job import (
    METHOD_B6,
    call_item_key,
    cancel_job_items,
    claim_request,
    control_day,
    control_item_key,
    get_job,
    job_item_key,
    list_calls,
    release_request,
    settle_job,
)
from app.store import get_client, s, table
from judge_worker import config as worker_config
from judge_worker import ddb, obs
from judge_worker import session as session_mod
from judge_worker.calls import (
    SYSTEM_SHA256,
    Began,
    Conversed,
    Invocation,
    ProtocolViolation,
    StartError,
    ThreadExecutor,
    parse_invoke,
)
from judge_worker.config import MOCK_PRICES, MODEL_BY_KEY, ConfigError, WorkerConfig
from judge_worker.queue import Worker, claim_kind
from judge_worker.runner_ipc import NodeRunner, RunnerExit, RunnerMessage
from judge_worker.session import Deps, Lease, Session
from judge_worker.transport import (
    BedrockTransport,
    FakeTransport,
    map_exception,
    mock_converse,
)
from scripts.publish_judge import B6_PROMPT, approved_pair
from tests.judge_worker_fakes import FakeClock, FakeExecutor, StubRunner
from tests.judge_worker_invariants import check_invariants
from tests.test_judge_disclosure import synthetic_publication
from tests.test_judge_job import (  # noqa: F401 (fixtures)
    _unit,
    judge_on,
    jw_items,
    participants,
    ready_to_wait,
)
from tests.test_judge_shell import control  # noqa: F401 (fixture)
from tests.test_judge_worker_ipc import frozen  # noqa: F401 (fixture)

ME = "w-test"


# --- fixtures and helpers -------------------------------------------------------------------------


@pytest.fixture
def logs():
    lines: list[dict] = []
    previous = obs.set_sink(lambda line: lines.append(json.loads(line)))
    yield lines
    obs.set_sink(previous)


@pytest.fixture
def job(client, monkeypatch, participants, control):  # noqa: F811
    """A frozen v7 session in the worker queue (deadline = freeze + 300 s), not claimed."""
    monkeypatch.setattr(get_settings(), "judge_enqueue_enabled", True)
    session, manifest, receipt = ready_to_wait(client, monkeypatch)
    member, sid = participants[0], session.sid
    units = [_unit(manifest, i) for i in range(len(manifest["chapters"]))]
    return member, sid, manifest, receipt, units


def cfg(tmp_path, **kw) -> WorkerConfig:
    base = dict(
        app_env="local",
        transport="fake",
        me=ME,
        authorization_id="local-fake",
        bundle=Path("unused"),
        work_root=tmp_path / "judge",
        prices=MOCK_PRICES,
        git_sha="test",
    )
    base.update(kw)
    return WorkerConfig(**base)


def fake_export(out: Path, member: str, sid: str) -> None:
    out.mkdir(parents=True)
    (out / "manifest.json").write_text(json.dumps({"files": {}}))
    (out / member).mkdir()
    (out / member / "PRIVATE.txt").write_text("participant text")


def clock_at_claim(member, sid) -> FakeClock:
    deadline = datetime.fromisoformat(
        get_job(member, sid)["deadline_at"]["S"].replace("Z", "+00:00")
    )
    return FakeClock(deadline - timedelta(seconds=295))


def claim(member, sid, clock, kind="first", me=ME) -> Lease:
    attrs = get_client().update_item(
        **claim_request(member, sid, kind, me=me, now=clock.wall(), authorization_id="local-fake")
    )["Attributes"]
    return Lease(member, sid, int(attrs["lease_epoch"]["N"]), me, kind, attrs)


def importer(job_fixture):
    """participant_import built from the StubRunner's succeeded records (the way the Runner builds
    its publication), on the synthetic publication's frame with the JOB's run_id, so
    validate_entry, build_result_item and the projection-vs-CALL check accept it."""
    member, sid, manifest, receipt, _ = job_fixture

    def make(records):
        entry = synthetic_publication(member, sid, manifest, receipt)
        projection = entry["projection"]
        projection["run_id"] = get_job(member, sid)["run_id"]["S"]
        for chapter in projection["chapters"]:
            for row in chapter["calls"]:
                for name in ("judgment", "model_id", "region", "packet_sha256"):
                    row.pop(name, None)
                row.pop("attempt_id", None)
                row.pop("independent_call_id", None)
                row.update(status="missing", judgment=None)
        for record in records:
            chapter = next(
                c
                for c in projection["chapters"]
                if record["unit_id"].endswith(":" + c["chapter_id"])
            )
            row = next(
                r
                for r in chapter["calls"]
                if (r["model_key"], r["repeat_index"])
                == (record["model_key"], record["repeat_index"])
            )
            row.update(
                {
                    name: record[name]
                    for name in (
                        "status",
                        "judgment",
                        "attempt_id",
                        "independent_call_id",
                        "packet_sha256",
                        "region",
                        "model_id",
                    )
                }
            )
        entry["projection_sha256"] = json_sha256(projection)
        return [entry]

    return make


class Harness:
    def __init__(
        self,
        job_fixture,
        tmp_path,
        *,
        delay=lambda inv: 1.0,
        runner_kw=None,
        config=None,
        exporter=fake_export,
        script=None,
        clock=None,
        hook=None,
    ):
        self.member, self.sid, self.manifest, self.frozen, self.units = job_fixture
        self.clock = clock or clock_at_claim(self.member, self.sid)
        self.cfg = config or cfg(tmp_path)
        self.transport = FakeTransport(script or mock_receipt)
        self.executor = FakeExecutor(self.clock, delay)
        self.runner_kw = runner_kw or {}
        self.runners: list[StubRunner] = []
        kw = {} if hook is None else {"hook": hook}
        self.deps = Deps(
            clock=self.clock,
            transport=self.transport,
            runner_factory=self._runner,
            executor_factory=lambda: self.executor,
            exporter=exporter,
            **kw,
        )

    def _runner(self, post):
        runner = StubRunner(post, self.clock, self.units, **self.runner_kw)
        self.runners.append(runner)
        return runner

    @property
    def runner(self) -> StubRunner:
        return self.runners[-1]

    def run(self, kind="first"):
        self.lease = claim(self.member, self.sid, self.clock, kind)
        self.session = Session(self.lease, self.cfg, self.deps)
        return self.session.run()

    def calls(self) -> list[dict]:
        return list_calls(self.member, self.sid)

    def attempt(self, epoch=1) -> dict:
        return get_client().get_item(
            TableName=table(),
            Key=judge_job.attempt_item_key(self.member, self.sid, epoch),
            ConsistentRead=True,
        )["Item"]

    def stops(self) -> list[tuple[float, str]]:
        return [(t, m["reason"]) for t, m in self.runner.sent if m["op"] == "stop"]

    def before_deadline(self, t: float) -> float:
        return 295 - t


def mock_receipt(request):
    return {
        "output": {"message": {"role": "assistant", "content": [{"text": "{}"}]}},
        "stopReason": "end_turn",
        "usage": {"inputTokens": 1200, "outputTokens": 120},
        "ResponseMetadata": {"RequestId": "req-1", "HTTPStatusCode": 200},
    }


def only(slot):
    return lambda s_, t, r: "succeeded" if s_ == slot else "invalid_response"


def control_item() -> dict:
    return (
        get_client()
        .get_item(TableName=table(), Key=control_item_key(), ConsistentRead=True)
        .get("Item", {})
    )


def assert_invariants(h: Harness, *, crash_path=False):
    """Draft 9 item 8 (tests/judge_worker_invariants.py). FakeExecutor may never answer a call,
    so the converse count is only bounded by the CALLs here."""
    check_invariants(
        h.member,
        h.sid,
        converse_count=len(h.transport.calls),
        crash_path=crash_path,
        day=h.clock.wall(),
    )


# --- the state machine (draft 9 item 3) ----------------------------------------------------------


def test_publishes_once_with_the_real_export_and_removes_it(job, tmp_path, logs):
    unit0 = job[4][0]
    h = Harness(
        job,
        tmp_path,
        runner_kw={"policy": only((unit0, "nova", 2)), "import_for": importer(job)},
        exporter=lambda out, m, sid: __import__("scripts.export", fromlist=["x"]).export_session(
            out, m, sid
        ),
    )
    end = h.run()
    assert end.outcome == "published" and not end.reclaim and not end.dirty
    start = h.runner.start
    assert start["protocol"] == "judge-worker-ipc-v1" and start["mode"] == "mock"
    assert start["used_tries"] == {} and start["prior_calls"] == []
    assert start["run_id"] == h.lease.run_id
    assert not Path(start["export_dir"]).exists() and not h.session.work_dir.exists()
    job_item = get_job(h.member, h.sid)
    assert job_item["state"]["S"] == "published" and job_item["end_reason"]["S"] == "partial"
    calls = h.calls()
    # Units without a success also had their extra round (D02).
    assert len(calls) == 4 * len(h.units) + 4 * (len(h.units) - 1)
    assert {c["status"]["S"] for c in calls} <= {"succeeded", "invalid_response"}
    succeeded = next(c for c in calls if c["status"]["S"] == "succeeded")
    record = json.loads(succeeded["call_record"]["S"])
    assert record["attempt_id"] == succeeded["attempt_id"]["S"]
    assert succeeded["raw_response_s3_key"]["S"].startswith(f"blobs/judge/{h.member}/{h.sid}/")
    assert succeeded["input_tokens"]["N"] == "1200" and succeeded["bedrock_request_id"]["S"]
    assert h.attempt()["outcome"]["S"] == "published"
    assert_invariants(h)
    # No member id in any log line.
    assert all(h.member not in json.dumps(line) for line in logs)
    assert any(line["event"] == "published" for line in logs)


def test_no_success_closes_for_free(job, tmp_path):
    h = Harness(job, tmp_path, runner_kw={"policy": lambda *a: "invalid_response"})
    end = h.run()
    assert end.outcome == "no_success"
    job_item = get_job(h.member, h.sid)
    assert (job_item["state"]["S"], job_item["end_reason"]["S"]) == ("closed", "no_success")
    # D02: every unit failed its initial round, so every slot also had its extra call.
    calls = h.calls()
    assert len(calls) == 8 * len(h.units)
    assert sum(c["round"]["S"] == "extra" for c in calls) == 4 * len(h.units)
    assert_invariants(h)


def test_new_invokes_are_held_from_d_minus_82_then_stop(job, tmp_path, logs):
    # 60 s per call: rounds start at 0, 60, 120, 180, 240 s after the claim (D-295).
    unit0 = job[4][0]
    h = Harness(
        job,
        tmp_path,
        delay=lambda inv: 60.0,
        runner_kw={"policy": only((unit0, "nova", 2)), "import_for": importer(job)},
    )
    end = h.run()
    held = [line for line in logs if line["event"] == "invoke_held"]
    started = h.calls()
    rounds = 1 + (295 - 82) // 60  # rounds that start before D-82
    assert len(started) == min(4 * rounds, 4 * len(h.units) * 2)
    if len(h.units) * 4 > 4 * rounds:
        assert held
        ((t, reason),) = h.stops()
        assert reason == "deadline" and 295 - t <= 82
    assert end.outcome == "published"
    assert_invariants(h)


def test_worker_heartbeat_keeps_beating_inside_a_long_session(job, tmp_path, logs):
    # The judge-worker-heartbeat alarm wants >= 1 line per 300 s period. A lease runs inside one
    # Worker.cycle(), so the session tick loop must beat too: no gap above 60 s + one tick.
    unit0 = job[4][0]
    h = Harness(
        job,
        tmp_path,
        delay=lambda inv: 60.0,
        runner_kw={"policy": only((unit0, "nova", 2)), "import_for": importer(job)},
    )
    beat = obs.Heartbeat("sha-test", h.clock.mono)
    beats: list[float] = []
    h.deps = dataclasses.replace(h.deps, alive=lambda: beat.tick() and beats.append(h.clock.mono()))
    t0 = h.clock.mono()
    end = h.run()
    assert end.outcome == "published"
    assert h.clock.mono() - t0 > 200  # the session really ran for minutes
    marks = [t0, *beats, h.clock.mono()]
    assert len(beats) >= 4
    assert max(b - a for a, b in zip(marks, marks[1:], strict=False)) <= 60 + session_mod.TICK_SEC
    assert sum(line["event"] == "worker_heartbeat" for line in logs) == len(beats)


def slow_rounds(inv):
    """Initial calls take 70 s (rounds at D-295, D-225, D-155); the extra round starts at D-85
    and takes 65 s, so it is still out at D-22."""
    return 70.0 if inv.round == "initial" else 65.0


def test_stop_at_d_minus_22_then_the_partial_result(job, tmp_path):
    h = Harness(
        job, tmp_path, delay=slow_rounds, runner_kw={"policy": lambda *a: "invalid_response"}
    )
    end = h.run()
    (t, reason) = h.stops()[0]
    assert reason == "deadline" and h.before_deadline(t) == pytest.approx(22, abs=0.6)
    assert end.outcome == "no_success"
    calls = h.calls()
    out = [c for c in calls if c["round"]["S"] == "extra"]
    assert len(out) == 4  # the next extra calls would start after D-82: held
    # The extra calls were still out at the close: unknown_billing first, then (their answers
    # came after the JOB closed) usage only, status unchanged.
    assert {c["status"]["S"] for c in out} == {"unknown_billing"}
    assert all(c["abandon_cause"]["S"] == "before_publish" for c in out)
    assert all("cost_reconciled_at" in c and c["input_tokens"]["N"] == "1200" for c in out)
    assert_invariants(h)


def test_kill_at_d_minus_17_without_publishing(job, tmp_path):
    h = Harness(
        job,
        tmp_path,
        # The extra calls answer only at D-5, after the kill.
        delay=lambda inv: 70.0 if inv.round == "initial" else 80.0,
        runner_kw={"policy": lambda *a: "invalid_response", "ignore_stop": True},
    )
    end = h.run()
    assert h.runner.killed
    assert end.outcome == "deadline"
    assert get_job(h.member, h.sid)["state"]["S"] == "running"  # settle_job closes it at D
    out = [c for c in h.calls() if c["round"]["S"] == "extra"]
    assert {c["status"]["S"] for c in out} == {"unknown_billing"}
    assert all(c["abandon_cause"]["S"] == "deadline_kill" for c in out)
    after = h.clock.start + timedelta(seconds=300)
    assert settle_job(h.member, h.sid, after).end_reason == "deadline"
    assert h.attempt()["outcome"]["S"] == "deadline"


def test_publish_is_not_started_after_d_minus_15(job, tmp_path):
    unit0 = job[4][0]
    h = Harness(
        job,
        tmp_path,
        runner_kw={"policy": only((unit0, "nova", 2)), "import_for": importer(job)},
    )
    h.lease = claim(h.member, h.sid, h.clock)
    session = Session(h.lease, h.cfg, h.deps)
    h.session = session
    assert session._prepare()
    h.clock.sleep(295 - 14)  # D-14
    session._on_result({"participant_import": [], "import_sha256": json_sha256([]), "slots": []})
    assert session.outcome == "deadline" and get_job(h.member, h.sid)["state"]["S"] == "running"


def test_publish_conflicts_retry_until_d_minus_5(job, tmp_path, monkeypatch):
    unit0 = job[4][0]
    h = Harness(
        job,
        tmp_path,
        runner_kw={"policy": only((unit0, "nova", 2)), "import_for": importer(job)},
    )
    faulty = FaultyClient(get_client())
    faulty.rules.append(lambda kw: _is_publish(kw) and conflict(len(kw["TransactItems"])))
    monkeypatch.setattr(ddb, "get_client", lambda: faulty)
    end = h.run()
    assert end.outcome == "deadline"
    assert h.before_deadline(h.clock.now) <= 5
    assert get_job(h.member, h.sid)["state"]["S"] == "running"


def test_extra_is_fixed_per_unit_and_refused_outside(job, tmp_path, logs):
    units = job[4]
    if len(units) < 2:
        pytest.skip("needs two Chapter units")
    u0, u1 = units[0], units[1]

    def delay(inv):
        unit, model, _ = inv.slot
        if unit == u0:
            return 1.0 if model == "nova" else 5.0
        return 20.0

    h = Harness(
        job,
        tmp_path,
        delay=delay,
        runner_kw={"policy": lambda *a: "invalid_response", "eager_extra": True},
    )
    end = h.run()
    assert end.outcome == "no_success"
    extra = [c for c in h.calls() if c["round"]["S"] == "extra"]
    # u0's extra began while u1's initial calls were still out; u1 still got its own extra.
    assert {c["unit_id"]["S"] for c in extra} >= {u0, u1}
    fixed = [line for line in logs if line["event"] == "extra_fixed"]
    assert len(fixed) == len(units)


def test_extra_outside_the_fixed_set_gets_budget(job, tmp_path, logs):
    u0 = job[4][0]
    h = Harness(job, tmp_path, runner_kw={"forced_extra": [(u0, "nova", 1)]})
    h.run()
    assert [line for line in logs if line["event"] == "extra_refused"]
    keys = {c["SK"]["S"] for c in h.calls()}
    assert f"CALL#{u0}#nova#1#2" not in keys
    assert {"op": "reply", "id": h.runner.invokes[-1]["id"], "ok": False, "reason": "budget"} in [
        m for _, m in h.runner.sent
    ]


def test_a_reply_after_72_seconds_goes_to_the_hook(job, tmp_path):
    u0 = job[4][0]
    slow = (u0, "nova", 1)
    h = Harness(job, tmp_path, delay=lambda inv: 73.0 if inv.slot == slow else 1.0)
    h.run()
    call = get_client().get_item(
        TableName=table(), Key=call_item_key(h.member, h.sid, *slow, 1), ConsistentRead=True
    )["Item"]
    assert call["status"]["S"] == "unknown_billing" and call["after_stop"]["BOOL"] is True
    assert call["raw_response_s3_key"]["S"] and call["input_tokens"]["N"] == "1200"
    slow_id = next(
        i["id"]
        for i in h.runner.invokes
        if i["slot"]["unit_id"] == u0
        and i["slot"]["model_key"] == "nova"
        and i["slot"]["repeat_index"] == 1
    )
    assert not [m for _, m in h.runner.sent if m.get("id") == slow_id and m["op"] == "reply"]


def test_success_after_stop_is_kept_as_unknown_billing_without_progress(job, tmp_path):
    """#83 decision: under a valid lease, an answer after stop is persisted, not discarded.
    The extra calls start at D-85 and answer at D-20, after stop{deadline} at D-22 and before
    the partial result (D-19)."""
    hooked = []
    from judge_worker.calls import on_reply_after_stop

    def hook(ctx):
        hooked.append(ctx.inv.slot)
        assert ctx.lease_held
        return on_reply_after_stop(ctx)

    h = Harness(
        job,
        tmp_path,
        delay=lambda inv: 70.0 if inv.round == "initial" else 65.0,
        runner_kw={
            "policy": lambda slot, t, r: "invalid_response" if r == "initial" else "succeeded",
            "result_delay": 3.0,
        },
        hook=hook,
    )
    end = h.run()
    assert len(hooked) == 4
    out = [c for c in h.calls() if c["round"]["S"] == "extra"]
    assert len(out) == 4
    for call in out:
        assert call["status"]["S"] == "unknown_billing" and call["after_stop"]["BOOL"] is True
        assert call["raw_response_s3_key"]["S"] and call["input_tokens"]["N"] == "1200"
        assert "judgment" not in call and "call_record" not in call
    # Progress C counts only validated CALLs: the late successes never count.
    assert "validated_units" not in get_job(h.member, h.sid)
    assert end.outcome == "no_success"
    assert_invariants(h)


def test_session_budget_refuses_in_memory(job, tmp_path, logs):
    h = Harness(job, tmp_path, config=cfg(tmp_path, session_budget_usd=Decimal("0.05")))
    h.run()
    assert len(h.calls()) == 4  # 4 x 0.0123 = 0.0492 <= 0.05 < 5 x 0.0123
    assert [
        line for line in logs if line["event"] == "budget_refused" and line["scope"] == "session"
    ]
    assert_invariants(h)


def test_the_runner_start_carries_the_configured_concurrency(job, tmp_path):
    h = Harness(job, tmp_path, config=cfg(tmp_path, per_model_concurrency=5))
    h.run()
    assert h.runners[0].start["per_model_concurrency"] == 5
    assert_invariants(h)


def test_daily_cap_refuses_atomically(job, tmp_path, logs):
    get_client().put_item(
        TableName=table(), Item={**control_item_key(), "daily_cap_usd": {"N": "0.03"}}
    )
    h = Harness(job, tmp_path)
    h.run()
    assert len(h.calls()) == 2
    assert [line for line in logs if line["event"] == "budget_refused" and line["scope"] == "daily"]
    day = f"reserved_usd_{control_day(h.clock.wall())}"
    assert Decimal(control_item()[day]["N"]) == Decimal("0.0246")
    assert_invariants(h)


def test_pause_midway_stops_and_publishes_what_succeeded(job, tmp_path):
    u0 = job[4][0]

    def pause_at_third(message):
        if len(h.runner.invokes) == 9:
            get_client().update_item(
                TableName=table(),
                Key=control_item_key(),
                UpdateExpression="SET paused = :t",
                ExpressionAttributeValues={":t": {"BOOL": True}},
            )

    h = Harness(
        job,
        tmp_path,
        delay=lambda inv: 10.0,
        runner_kw={
            "policy": only((u0, "nova", 2)),
            "import_for": importer(job),
            "on_invoke": pause_at_third,
        },
    )
    end = h.run()
    if len(h.units) * 4 <= 8:
        pytest.skip("needs more than two call rounds")
    assert [m for _, m in h.runner.sent if m.get("reason") == "paused"]
    assert end.outcome == "published"  # decision 15: what succeeded is published
    assert_invariants(h)


class FaultyClient:
    """get_client() stand-in: rules see transact_write_items kwargs and may raise (before or
    after the real write)."""

    def __init__(self, real):
        self.real = real
        self.rules: list = []
        self.hits = 0

    def transact_write_items(self, **kw):
        for rule in self.rules:
            fault = rule(kw)
            if fault:
                self.hits += 1
                exc, after = fault if isinstance(fault, tuple) else (fault, False)
                if after:
                    self.real.transact_write_items(**kw)
                raise exc
        return self.real.transact_write_items(**kw)

    def __getattr__(self, name):
        return getattr(self.real, name)


def conflict(count: int) -> ClientError:
    return ClientError(
        {
            "Error": {"Code": "TransactionCanceledException", "Message": "conflict"},
            "CancellationReasons": [{"Code": "TransactionConflict"}]
            + [{"Code": "None"}] * (count - 1),
            "ResponseMetadata": {"HTTPStatusCode": 400},
        },
        "TransactWriteItems",
    )


def _is_start(kw) -> bool:
    return any(
        "Put" in i and i["Put"]["Item"]["SK"]["S"].startswith("CALL#") for i in kw["TransactItems"]
    )


def _is_publish(kw) -> bool:
    return any(
        "Put" in i and i["Put"]["Item"]["SK"]["S"].endswith("#JUDGE#RESULT")
        for i in kw["TransactItems"]
    )


def test_conflict_and_ambiguous_starts(job, tmp_path, monkeypatch, logs):
    faulty = FaultyClient(get_client())
    seen = {"n": 0}

    def rule(kw):
        if not _is_start(kw):
            return None
        seen["n"] += 1
        if seen["n"] == 1:
            return conflict(3)  # resolved by the jittered retry
        if seen["n"] == 3:
            return (ReadTimeoutError(endpoint_url="ddb"), True)  # landed: a CALL read says so
        if seen["n"] == 5:
            return (ReadTimeoutError(endpoint_url="ddb"), False)  # did not land: retry_later
        return None

    faulty.rules.append(rule)
    monkeypatch.setattr(ddb, "get_client", lambda: faulty)
    h = Harness(job, tmp_path, runner_kw={"import_for": importer(job)})
    end = h.run()
    assert end.outcome == "published"
    assert [line for line in logs if line["event"] == "start_retry_later"]
    replies = [m for _, m in h.runner.sent if m.get("reason") == "retry_later"]
    assert len(replies) == 1
    # Every slot still got exactly its one CALL: the landed ambiguous start was not repeated.
    assert len(h.calls()) == 4 * len(h.units)
    assert len(h.transport.calls) == 4 * len(h.units)
    assert_invariants(h)


def test_a_conflict_that_lasts_answers_retry_later(job, tmp_path, monkeypatch):
    faulty = FaultyClient(get_client())
    faulty.rules.append(lambda kw: _is_start(kw) and conflict(3))
    monkeypatch.setattr(ddb, "get_client", lambda: faulty)
    h = Harness(job, tmp_path)
    h.run()
    assert h.calls() == []
    assert [m for _, m in h.runner.sent if m.get("reason") == "retry_later"]


class LateBegan(FakeExecutor):
    """Starts of invokes received in [lo, hi) commit at once, but their Began reaches the inbox
    only `late` s later and no answer follows (a worker thread still in its start when the
    lease began to end)."""

    def __init__(self, clock, delay, lo, hi, late=200.0):
        super().__init__(clock, delay)
        self.lo, self.hi, self.late = lo, hi, late

    def submit(self, task, post) -> None:
        if self.lo <= self.clock.now < self.hi:
            began = task.begin()
            self.begun.append(began)
            self.clock.call_later(self.late, lambda: post(began))
            return
        super().submit(task, post)


def test_a_start_still_unanswered_at_the_result_is_settled_before_the_publish(job, tmp_path):
    u0 = job[4][0]
    h = Harness(
        job,
        tmp_path,
        delay=slow_rounds,
        runner_kw={"policy": only((u0, "nova", 2)), "import_for": importer(job)},
    )
    # The second round (t = 70) commits its CALLs, but the Began events are still out when the
    # SIGTERM stop (t = 100) brings the result.
    h.executor = LateBegan(h.clock, slow_rounds, 60.0, 100.0)
    h.deps.sigterm = lambda: 10.0
    end = h.run()
    assert end.outcome == "published"  # not result_ledger_mismatch -> job_failed
    late = [b.inv for b in h.executor.begun if b.inv.received_mono >= 60.0]
    assert late
    for inv in late:
        unit, model, repeat = inv.slot
        row = get_client().get_item(
            TableName=table(),
            Key=call_item_key(h.member, h.sid, unit, model, repeat, inv.try_),
            ConsistentRead=True,
        )["Item"]
        assert row["status"]["S"] == "unknown_billing"
        assert row["abandon_cause"]["S"] == "before_publish"
    assert_invariants(h)


class RaisingBegin(FakeExecutor):
    """The third start commits, then the confirming read raises (begin() never returns)."""

    def submit(self, task, post) -> None:
        if len(self.begun) == 2:
            self.begun.append(task.begin())
            post(StartError(task.inv, "ValidationException"))
            return
        super().submit(task, post)


def test_a_start_that_raises_settles_its_call_and_releases(job, tmp_path, logs):
    h = Harness(job, tmp_path, delay=lambda inv: 5.0)
    h.executor = RaisingBegin(h.clock, lambda inv: 5.0)
    end = h.run()
    assert end.outcome == "released" and end.reclaim
    assert get_job(h.member, h.sid)["released"]["BOOL"] is True
    inv = h.executor.begun[2].inv
    unit, model, repeat = inv.slot
    row = get_client().get_item(
        TableName=table(),
        Key=call_item_key(h.member, h.sid, unit, model, repeat, inv.try_),
        ConsistentRead=True,
    )["Item"]
    assert (row["status"]["S"], row["abandon_cause"]["S"]) == ("unknown_billing", "start_error")
    assert not [c for c in h.calls() if c["status"]["S"] == "started"]
    assert [x for x in logs if x["event"] == "alarm" and x["kind"] == "shell_exception"]


def test_the_thread_executor_posts_a_start_error_and_skips_a_closing_converse():
    inv = Invocation(1, ("u", "nova", 1), 1, "initial", "a:1", "a", "f" * 64, {}, Decimal(1), 0.0)

    class Boom:
        def __init__(self):
            self.inv, self.ctx = inv, type("C", (), {"closing": False})()

        def begin(self):
            raise RuntimeError("ValidationException")

    class Closing(Boom):
        def begin(self):
            self.ctx.closing = True  # the lease began to end right after the start committed
            return Began(inv, ddb.Ok())

        def converse(self):
            raise AssertionError("no model call once the lease is ending")

    for task, expected in ((Boom(), [StartError]), (Closing(), [Began, Conversed])):
        posted: list = []
        executor = ThreadExecutor(1)
        executor.submit(task, posted.append)
        executor.pool.shutdown(wait=True)
        assert [type(p) for p in posted] == expected
    assert posted[-1].skipped


def test_jw_writes_of_the_main_thread_take_the_lock(job, tmp_path, monkeypatch):
    locks: list = []
    real_lock = session_mod.threading.Lock

    def recording_lock():
        lock = real_lock()
        locks.append(lock)
        return lock

    unlocked: list[str] = []
    real_transact, real_update = ddb.transact, ddb.update

    def transact(items, **kw):
        if not locks[-1].locked():
            unlocked.append("transact")
        return real_transact(items, **kw)

    def update(kwargs, **kw):
        if not locks[-1].locked():
            unlocked.append(kwargs.get("UpdateExpression", "")[:40])
        return real_update(kwargs, **kw)

    monkeypatch.setattr(session_mod.threading, "Lock", recording_lock)
    monkeypatch.setattr(ddb, "transact", transact)
    monkeypatch.setattr(ddb, "update", update)
    u0 = job[4][0]
    h = Harness(
        job,
        tmp_path,
        delay=slow_rounds,  # long enough for heartbeats
        runner_kw={"policy": only((u0, "nova", 2)), "import_for": importer(job)},
    )
    end = h.run()
    assert end.outcome == "published"
    assert unlocked == []


def _old_epoch_started_call(h) -> None:
    """Epoch 1 starts one CALL and hands the lease back; the Harness then claims epoch 2."""
    from tests.test_judge_job import _start

    lease = claim(h.member, h.sid, h.clock)
    _start(h.member, h.sid, h.units[0], "nova", 1, 1, "initial", me=ME, epoch=1, now=h.clock.wall())
    get_client().update_item(
        **release_request(h.member, h.sid, me=ME, epoch=lease.epoch, now=h.clock.wall())
    )


def _is_stale_settle(kw) -> bool:
    return any(
        "Update" in i and "abandoned_by_epoch" in str(i["Update"]) for i in kw["TransactItems"]
    )


def test_an_old_started_call_that_cannot_be_settled_releases(job, tmp_path, monkeypatch, logs):
    h = Harness(job, tmp_path)
    _old_epoch_started_call(h)
    faulty = FaultyClient(get_client())
    faulty.rules.append(lambda kw: _is_stale_settle(kw) and conflict(2))
    monkeypatch.setattr(ddb, "get_client", lambda: faulty)
    end = h.run(kind="released")
    assert end.outcome == "released" and end.reclaim
    assert h.runners == []  # never spawned: the claim-time cleanup did not finish
    assert [x for x in logs if x["event"] == "alarm" and x["kind"] == "shell_exception"]
    old = [c for c in h.calls() if c["attempt_epoch"]["N"] == "1"]
    assert [c["status"]["S"] for c in old] == ["started"]  # the next lease tries again


def test_an_old_started_call_settles_after_an_ambiguous_write(job, tmp_path, monkeypatch):
    h = Harness(job, tmp_path, runner_kw={"policy": lambda *a: "invalid_response"})
    _old_epoch_started_call(h)
    faulty = FaultyClient(get_client())
    once = {"n": 0}

    def rule(kw):
        if _is_stale_settle(kw) and once["n"] == 0:
            once["n"] += 1
            return (ReadTimeoutError(endpoint_url="ddb"), True)  # landed
        return None

    faulty.rules.append(rule)
    monkeypatch.setattr(ddb, "get_client", lambda: faulty)
    end = h.run(kind="released")
    assert end.outcome == "no_success"
    old = [c for c in h.calls() if c["attempt_epoch"]["N"] == "1"]
    assert [c["status"]["S"] for c in old] == ["unknown_billing"]


def _is_attempt_start(kw) -> bool:
    return any(
        "Put" in i and i["Put"]["Item"]["SK"]["S"].startswith("ATTEMPT#")
        for i in kw["TransactItems"]
    )


def test_an_attempt_start_that_does_not_land_releases_at_once(job, tmp_path, monkeypatch):
    faulty = FaultyClient(get_client())
    faulty.rules.append(lambda kw: _is_attempt_start(kw) and conflict(2))
    monkeypatch.setattr(ddb, "get_client", lambda: faulty)
    h = Harness(job, tmp_path)
    end = h.run()
    assert end.outcome == "released" and end.reclaim
    job_item = get_job(h.member, h.sid)
    assert job_item["released"]["BOOL"] is True  # not left to run out as 'expired'
    item = get_client().get_item(
        TableName=table(),
        Key=judge_job.attempt_item_key(h.member, h.sid, 1),
        ConsistentRead=True,
    )
    assert "Item" not in item


def test_an_ambiguous_attempt_start_that_landed_goes_on(job, tmp_path, monkeypatch):
    faulty = FaultyClient(get_client())
    once = {"n": 0}

    def rule(kw):
        if _is_attempt_start(kw) and once["n"] == 0:
            once["n"] += 1
            return (ReadTimeoutError(endpoint_url="ddb"), True)
        return None

    faulty.rules.append(rule)
    monkeypatch.setattr(ddb, "get_client", lambda: faulty)
    h = Harness(job, tmp_path, runner_kw={"policy": lambda *a: "invalid_response"})
    end = h.run()
    assert end.outcome == "no_success"
    assert h.attempt()["outcome"]["S"] == "no_success"


def test_the_work_folder_goes_even_when_the_attempt_end_fails(job, tmp_path, monkeypatch, logs):
    def broken(*a, **kw):
        raise RuntimeError("AccessDeniedException")

    monkeypatch.setattr(session_mod, "attempt_end_request", broken)
    h = Harness(job, tmp_path, runner_kw={"policy": lambda *a: "invalid_response"})
    end = h.run()
    assert end.outcome == "no_success" and not end.dirty
    assert not h.session.work_dir.exists()
    assert [x for x in logs if x["event"] == "alarm" and x["kind"] == "attempt_end_failed"]


# --- classify_loss (draft section 4) --------------------------------------------------------------


def _set_job(member, sid, expression, values):
    kwargs = {"ExpressionAttributeNames": {"#state": "state"}} if "#state" in expression else {}
    get_client().update_item(
        TableName=table(),
        Key=job_item_key(member, sid),
        UpdateExpression=expression,
        ExpressionAttributeValues=values,
        **kwargs,
    )


def test_classify_loss_branches(job):
    member, sid = job[0], job[1]
    clock = clock_at_claim(member, sid)
    lease = claim(member, sid, clock)
    now = clock.wall()

    def classify(**kw):
        return ddb.classify_loss(member, sid, me=ME, epoch=lease.epoch, now=now, **kw)

    assert classify() == "held"
    _set_job(member, sid, "SET lease_owner = :o", {":o": s("other")})
    assert classify() == "lost"
    _set_job(member, sid, "SET lease_owner = :o, lease_epoch = :e", {":o": s(ME), ":e": {"N": "9"}})
    assert classify() == "lost"
    _set_job(
        member, sid, "SET #state = :p, result_sha256 = :r", {":p": s("published"), ":r": s("x")}
    )
    assert classify() == "already_published"
    assert classify(result_sha256="x") == "published_by_me"
    _set_job(
        member, sid, "SET #state = :c, end_reason = :r", {":c": s("closed"), ":r": s("deadline")}
    )
    assert classify() == "deadline_closed"
    _set_job(member, sid, "SET end_reason = :r", {":r": s("cancelled")})
    assert classify() == "cancelled"
    get_client().delete_item(TableName=table(), Key=job_item_key(member, sid))
    assert classify() == "withdrawn"


def test_cancel_midway_stops_and_writes_nothing_more(job, tmp_path):
    def cancel_at_six(message):
        if len(h.runner.invokes) == 6:
            get_client().transact_write_items(
                TransactItems=cancel_job_items(get_job(h.member, h.sid), now=h.clock.wall())
            )

    h = Harness(job, tmp_path, delay=lambda inv: 3.0, runner_kw={"on_invoke": cancel_at_six})
    end = h.run()
    if len(h.units) * 4 <= 6:
        pytest.skip("needs more than six calls")
    assert end.outcome == "cancelled" and end.loss == "cancelled"
    assert "cancel" in [r for _, r in h.stops()]
    job_item = get_job(h.member, h.sid)
    assert job_item["end_reason"]["S"] == "cancelled"
    calls = h.calls()
    # Draft 4: calls that answered after the cancel are not written (a withdrawal may follow):
    # their CALLs stay started with no usage, raw answer or cost reconcile.
    left = [c for c in calls if c["status"]["S"] == "started"]
    assert left and all("cost_reconciled_at" not in c for c in calls)
    assert all("raw_response_s3_key" not in c and "input_tokens" not in c for c in left)
    held = {c["attempt_id"]["S"].replace(":", "-") for c in left}
    stored = blobs.list_keys((judge_job.call_blob_prefix(h.member, h.sid),))
    # The first answer after the cancel is the write that finds it (its raw answer is kept just
    # before the fenced finish fails, and its key is logged); every later one writes nothing.
    assert len([k for k in stored if any(a in k for a in held)]) <= 1
    assert h.attempt()["outcome"]["S"] == "cancelled"


def test_lost_lease_writes_late_calls(job, tmp_path):
    def steal_at_six(message):
        if len(h.runner.invokes) == 6:
            _set_job(h.member, h.sid, "SET lease_owner = :o", {":o": s("thief")})

    h = Harness(job, tmp_path, delay=lambda inv: 3.0, runner_kw={"on_invoke": steal_at_six})
    end = h.run()
    if len(h.units) * 4 <= 6:
        pytest.skip("needs more than six calls")
    assert end.outcome == "lost_lease"
    assert "lease_lost" in [r for _, r in h.stops()]
    late = [c for c in h.calls() if c["status"]["S"] == "late_after_lease_loss"]
    assert late and all("call_record" not in c for c in late)
    assert h.attempt()["outcome"]["S"] == "lost_lease"


def test_withdrawn_midway_writes_nothing_more(job, tmp_path):
    def withdraw_at_six(message):
        if len(h.runner.invokes) == 6:
            for item in jw_items(h.member, h.sid):
                get_client().delete_item(
                    TableName=table(), Key={"PK": item["PK"], "SK": item["SK"]}
                )

    h = Harness(job, tmp_path, delay=lambda inv: 3.0, runner_kw={"on_invoke": withdraw_at_six})
    end = h.run()
    if len(h.units) * 4 <= 6:
        pytest.skip("needs more than six calls")
    assert end.outcome is None and end.loss == "withdrawn"
    assert jw_items(h.member, h.sid) == []  # nothing recreated: no JOB, ATTEMPT or CALL
    assert not h.session.work_dir.exists()


def test_withdrawn_after_a_lost_lease_keeps_no_late_blob(job, tmp_path, logs):
    """Lease lost (the JOB still open), then the session is withdrawn while calls are out: the
    late answers find no JOB and write neither a raw answer nor a late CALL."""

    def steal_then_withdraw(message):
        if len(h.runner.invokes) == 6:
            _set_job(h.member, h.sid, "SET lease_owner = :o", {":o": s("thief")})
            h.clock.call_later(1.0, withdraw)

    def withdraw():
        for item in jw_items(h.member, h.sid):
            get_client().delete_item(TableName=table(), Key={"PK": item["PK"], "SK": item["SK"]})
        for key in blobs.list_keys((judge_job.call_blob_prefix(h.member, h.sid),)):
            (blobs.root() / key).unlink()

    h = Harness(job, tmp_path, delay=lambda inv: 3.0, runner_kw={"on_invoke": steal_then_withdraw})
    end = h.run()
    if len(h.units) * 4 <= 6:
        pytest.skip("needs more than six calls")
    assert end.loss == "lost"
    assert [x for x in logs if x["event"] == "withdrawn_after_loss"]
    assert jw_items(h.member, h.sid) == []
    assert list(blobs.list_keys((judge_job.call_blob_prefix(h.member, h.sid),))) == []


def test_cancelled_after_a_lost_lease_writes_nothing_more(job, tmp_path, monkeypatch, logs):
    """#99 review P0: the worker first sees a lost lease (JOB open), then judge_cancel closes the
    JOB while its calls are still out. From the cancel on, nothing more is written: no raw
    answer, no late_after_lease_loss and no usage on any CALL (#83 cancel decision)."""
    prefix = (judge_job.call_blob_prefix(job[0], job[1]),)
    snap: dict = {}
    real_lose = Session._lose

    def lose(self, loss):
        real_lose(self, loss)
        if loss == "lost" and not snap:
            get_client().transact_write_items(
                TransactItems=cancel_job_items(
                    get_job(self.lease.member, self.lease.sid), now=h.clock.wall()
                )
            )
            snap["calls"] = {c["SK"]["S"]: c for c in h.calls()}
            snap["blobs"] = set(blobs.list_keys(prefix))

    monkeypatch.setattr(Session, "_lose", lose)

    def steal_at_six(message):
        if len(h.runner.invokes) == 6:
            _set_job(h.member, h.sid, "SET lease_owner = :o", {":o": s("thief")})

    h = Harness(job, tmp_path, delay=lambda inv: 3.0, runner_kw={"on_invoke": steal_at_six})
    end = h.run()
    if len(h.units) * 4 <= 6:
        pytest.skip("needs more than six calls")
    assert snap, "the lease loss was never seen"
    # Calls were still out when the cancel came, and their answers arrived after it.
    started = [c for c in snap["calls"].values() if c["status"]["S"] == "started"]
    assert started
    assert {c["SK"]["S"]: c for c in h.calls()} == snap["calls"]
    assert set(blobs.list_keys(prefix)) == snap["blobs"]
    assert not [c for c in h.calls() if c["status"]["S"] == judge_job.LATE_STATUS]
    assert [x for x in logs if x["event"] == "cancelled_after_loss"]
    assert end.loss == "cancelled"
    assert h.attempt()["outcome"]["S"] == "lost_lease"
    assert get_job(h.member, h.sid)["end_reason"]["S"] == "cancelled"


def test_a_late_call_write_checks_the_job_is_still_open(job):
    """call_late_items: a JOB cancelled (or gone) after the lease loss fails index 0."""
    member, sid, *_ = job
    clock = clock_at_claim(member, sid)
    lease = claim(member, sid, clock)
    unit = job[4][0]
    w = {"me": ME, "epoch": lease.epoch, "now": clock.wall()}
    get_client().transact_write_items(
        TransactItems=judge_job.call_start_items(
            member,
            sid,
            unit,
            "nova",
            1,
            1,
            "initial",
            attempt_id="c:1",
            independent_call_id="c",
            packet_sha256="f" * 64,
            reserved_usd="0.01",
            **w,
        )
    )
    _set_job(member, sid, "SET lease_owner = :o", {":o": s("thief")})
    get_client().transact_write_items(
        TransactItems=cancel_job_items(get_job(member, sid), now=clock.wall())
    )
    items = judge_job.call_late_items(
        member, sid, unit, "nova", 1, 1, epoch=lease.epoch, now=clock.wall()
    )
    out = ddb.transact(items, clock=clock)
    assert isinstance(out, ddb.CondFailed) and out.index == 0
    call = ddb.get_call_item(member, sid, call_item_key(member, sid, unit, "nova", 1, 1))
    assert call["status"]["S"] == "started"


# --- the projection against the persisted CALLs (#99 review P1) ----------------------------------


def _tampered(job_fixture, change):
    make = importer(job_fixture)

    def tampered(records):
        entries = make(records)
        change(entries)
        for entry in entries:
            entry["projection_sha256"] = json_sha256(entry["projection"])
        return entries

    return tampered


def _success_rows(entries):
    return [
        row
        for entry in entries
        for chapter in entry["projection"]["chapters"]
        for row in chapter["calls"]
        if row["status"] == "succeeded"
    ]


def _missing(row):
    for name in ("judgment", "model_id", "region", "packet_sha256", "attempt_id"):
        row.pop(name, None)
    row.pop("independent_call_id", None)
    row.update(status="missing", judgment=None)


@pytest.mark.parametrize(
    "case",
    ["empty_import", "success_dropped", "success_forged", "attempt_differs", "judgment_differs"],
)
def test_a_projection_that_differs_from_the_calls_is_not_published(job, tmp_path, logs, case):
    u0, u1 = job[4][0], job[4][1]
    succeeded = {(u0, "nova", 2), (u1, "deepseek", 1)}

    def change(entries):
        rows = _success_rows(entries)
        if case == "success_dropped":
            _missing(rows[0])
        elif case == "success_forged":
            chapter = next(
                c
                for c in entries[0]["projection"]["chapters"]
                if u1.endswith(":" + c["chapter_id"])
            )
            target = next(
                r for r in chapter["calls"] if (r["model_key"], r["repeat_index"]) == ("nova", 1)
            )
            target.update(
                {k: v for k, v in rows[1].items() if k not in ("model_key", "repeat_index")}
            )
            target["model_id"], target["region"] = MODEL_BY_KEY["nova"]
            target["attempt_id"], target["independent_call_id"] = "forged:1", "forged"
            from tests.judge_worker_fakes import sealed_judgment

            target["judgment"] = sealed_judgment(u1, 1)
        elif case == "attempt_differs":
            rows[0]["attempt_id"] = rows[0]["independent_call_id"] + ":2"
        elif case == "judgment_differs":
            from tests.judge_worker_fakes import sealed_judgment

            judgment = sealed_judgment(rows[0]["judgment"]["unit_id"], rows[0]["repeat_index"])
            judgment["ratings"]["content"] = "B"
            body = {k: v for k, v in judgment.items() if k != "response_sha256"}
            rows[0]["judgment"] = {**body, "response_sha256": json_sha256(body)}

    import_for = (lambda records: []) if case == "empty_import" else _tampered(job, change)
    h = Harness(
        job,
        tmp_path,
        runner_kw={
            "policy": lambda slot, t, r: "succeeded" if slot in succeeded else "invalid_response",
            "import_for": import_for,
        },
    )
    end = h.run()
    assert end.outcome == "job_failed"
    job_item = get_job(h.member, h.sid)
    assert (job_item["state"]["S"], job_item["end_reason"]["S"]) == ("closed", "job_failed")
    alarms = [x for x in logs if x["event"] == "alarm" and x["kind"] == "projection_call_mismatch"]
    assert len(alarms) == 1
    assert (
        not get_client()
        .get_item(
            TableName=table(), Key={"PK": s(f"M#{h.member}"), "SK": s(f"S#{h.sid}#JUDGE#RESULT")}
        )
        .get("Item")
    )
    assert_invariants(h)


def test_a_projection_that_matches_the_calls_is_published(job, tmp_path, logs):
    u0, u1 = job[4][0], job[4][1]
    succeeded = {(u0, "nova", 2), (u1, "deepseek", 1)}
    h = Harness(
        job,
        tmp_path,
        runner_kw={
            "policy": lambda slot, t, r: "succeeded" if slot in succeeded else "invalid_response",
            "import_for": importer(job),
        },
    )
    assert h.run().outcome == "published"
    assert not [x for x in logs if x.get("kind") == "projection_call_mismatch"]


# --- Node crash, protocol, model rule --------------------------------------------------------


def test_runner_crash_reclaims_then_fails_on_the_second(job, tmp_path):
    h = Harness(job, tmp_path, runner_kw={"crash": (0, "invalid_work")})
    worker = Worker(h.cfg, h.deps)
    lease = claim(h.member, h.sid, h.clock)
    end = worker.run_lease(lease)
    assert len(h.runners) == 2  # one spawn per lease, a new lease for the second
    assert end.outcome == "job_failed"
    job_item = get_job(h.member, h.sid)
    assert (job_item["state"]["S"], job_item["end_reason"]["S"]) == ("closed", "job_failed")
    assert job_item["lease_epoch"]["N"] == "2" and job_item["handoffs"]["N"] == "1"
    assert h.attempt(1)["outcome"]["S"] == "runner_crash"
    assert h.attempt(2)["outcome"]["S"] == "job_failed"


def test_a_deterministic_diagnostic_fails_at_once(job, tmp_path):
    h = Harness(job, tmp_path, runner_kw={"crash": (0, "packet_drift")})
    end = h.run()
    assert end.outcome == "job_failed" and not end.reclaim
    assert get_job(h.member, h.sid)["end_reason"]["S"] == "job_failed"


def test_a_crash_midway_settles_the_calls_then_releases(job, tmp_path):
    h = Harness(job, tmp_path, delay=lambda inv: 2.0, runner_kw={"crash": (2, None)})
    end = h.run()
    assert end.outcome == "runner_crash" and end.reclaim
    job_item = get_job(h.member, h.sid)
    assert job_item["released"]["BOOL"] is True
    calls = h.calls()
    assert calls and {c["status"]["S"] for c in calls} == {"unknown_billing"}
    assert all(c["abandon_cause"]["S"] == "runner_crash" for c in calls)


@pytest.mark.parametrize(
    "mutation",
    [
        lambda m: {
            **m,
            "request": {
                **m["request"],
                "body": {**m["request"]["body"], "modelId": "x.unlisted-model-v1"},
            },
        },
        lambda m: {**m, "request": {**m["request"], "region": "us-west-2"}},
        lambda m: {
            **m,
            "slot": {
                **m["slot"],
                "model_key": "deepseek" if m["slot"]["model_key"] == "nova" else "nova",
            },
        },
        lambda m: {**m, "reserve_usd": "0"},
        # Finite and positive, but DynamoDB N would reject it in the start transaction.
        lambda m: {**m, "reserve_usd": "1E-200"},
        lambda m: {**m, "round": "extra"},
    ],
    ids=[
        "unlisted-model",
        "wrong-region",
        "model-vs-slot",
        "zero-reserve",
        "exponent-reserve",
        "extra-try-1",
    ],
)
def test_an_invalid_invoke_fails_the_job_without_a_call(job, tmp_path, logs, mutation):
    h = Harness(job, tmp_path, runner_kw={"mutate": mutation})
    end = h.run()
    assert end.outcome == "job_failed"
    assert h.calls() == [] and h.transport.calls == []
    assert [
        line for line in logs if line["event"] == "alarm" and line["kind"] == "protocol_violation"
    ]


def test_parse_invoke_accepts_only_the_allow_listed_models():
    clock = FakeClock(datetime.now(UTC))
    runner = StubRunner(lambda _m: None, clock, ["U:x:C01"])
    runner.spawn({"used_tries": {}})
    for message in runner.invokes:
        inv = parse_invoke(message, {}, 0.0)
        assert (inv.request["body"]["modelId"], inv.request["region"]) == MODEL_BY_KEY[inv.slot[1]]
    bad = {
        **runner.invokes[0],
        "request": {"region": "us-east-1", "body": {"modelId": "deepseek.v3.2"}},
    }
    if runner.invokes[0]["slot"]["model_key"] == "nova":
        with pytest.raises(ProtocolViolation, match="model_mismatch"):
            parse_invoke(bad, {}, 0.0)


FORBIDDEN = ("anth" + "ropic", "cla" + "ude")


def test_no_forbidden_model_strings_in_the_worker():
    """Draft 9 item 5: the worker package, its taskdef and its IAM never name another vendor's
    model (the Judge is Nova + DeepSeek only)."""
    worker = Path(__file__).resolve().parents[1] / "judge_worker"
    paths = list(worker.rglob("*.py"))
    for extra in (
        Path(__file__).resolve().parents[1] / "taskdef.judge-worker.template.json",
        REPO_ROOT / "server/infra/modules/cowrite-env/judge_worker.tf",
    ):
        if extra.exists():
            paths.append(extra)
    assert paths
    for path in paths:
        text = path.read_text(encoding="utf-8").lower()
        assert not any(word in text for word in FORBIDDEN), path
    assert {model_id for model_id, _ in MODEL_BY_KEY.values()} == {
        "global.amazon.nova-2-lite-v1:0",
        "deepseek.v3.2",
    }


# --- transport: the exception map (draft 9 item 4) ------------------------------------------------


def _stubbed_bedrock():
    client = boto3.client(
        "bedrock-runtime", region_name="us-east-1", aws_access_key_id="x", aws_secret_access_key="y"
    )
    return client, Stubber(client)


def _request(model="deepseek"):
    model_id, region = MODEL_BY_KEY[model]
    return {
        "region": region,
        "body": {"modelId": model_id, "messages": [{"role": "user", "content": [{"text": "{}"}]}]},
    }


@pytest.mark.parametrize(
    ("code", "status", "expected"),
    [
        (
            "ThrottlingException",
            429,
            {"ok": False, "reason": "transport_error", "detail": "throttle"},
        ),
        (
            "ServiceQuotaExceededException",
            400,
            {"ok": False, "reason": "transport_error", "detail": "throttle"},
        ),
        (
            "InternalServerException",
            500,
            {"ok": False, "reason": "transport_error", "detail": "5xx"},
        ),
        (
            "ServiceUnavailableException",
            503,
            {"ok": False, "reason": "transport_error", "detail": "5xx"},
        ),
        ("ValidationException", 400, "error-receipt"),
        ("AccessDeniedException", 403, "error-receipt"),
    ],
)
def test_converse_client_errors_map_with_stubber(code, status, expected):
    client, stub = _stubbed_bedrock()
    stub.add_client_error("converse", service_error_code=code, http_status_code=status)
    with stub:
        answer = BedrockTransport(lambda *a, **k: client).converse(_request())
    stub.assert_no_pending_responses()
    if expected == "error-receipt":
        assert answer.ok and answer.reply["receipt"]["Error"]["Code"] == code
    else:
        assert answer.reply == expected and answer.receipt is None


def test_converse_success_with_stubber_keeps_the_receipt():
    client, stub = _stubbed_bedrock()
    response = {
        "output": {"message": {"role": "assistant", "content": [{"text": "{}"}]}},
        "stopReason": "end_turn",
        "usage": {"inputTokens": 10, "outputTokens": 2, "totalTokens": 12},
        "metrics": {"latencyMs": 5},
    }
    stub.add_response("converse", response)
    with stub:
        answer = BedrockTransport(lambda *a, **k: client).converse(_request())
    assert answer.ok and answer.usage() == (10, 2)
    assert answer.reply["receipt"]["usage"]["inputTokens"] == 10


@pytest.mark.parametrize(
    ("exc", "detail"),
    [
        (EndpointConnectionError(endpoint_url="https://bedrock"), "timeout"),
        (
            __import__("botocore.exceptions", fromlist=["x"]).ConnectTimeoutError(endpoint_url="e"),
            "timeout",
        ),
        (ReadTimeoutError(endpoint_url="https://bedrock"), "unknown_billing"),
        (
            __import__("botocore.exceptions", fromlist=["x"]).ConnectionClosedError(
                endpoint_url="e"
            ),
            "unknown_billing",
        ),
        (RuntimeError("other"), "unknown_billing"),
    ],
)
def test_converse_transport_exceptions_map(exc, detail):
    class Raising:
        def converse(self, **_):
            raise exc

    answer = BedrockTransport(lambda *a, **k: Raising()).converse(_request("nova"))
    assert answer.reply == {"ok": False, "reason": "transport_error", "detail": detail}
    assert map_exception(exc).reply == answer.reply


def test_converse_refuses_an_unlisted_model():
    with pytest.raises(ValueError, match="unapproved"):
        BedrockTransport(lambda *a, **k: None).converse(
            {"region": "us-east-1", "body": {"modelId": "x.unlisted-model-v1"}}
        )


def test_fake_transport_and_config_are_local_only(monkeypatch, tmp_path):
    assert FakeTransport(mock_converse)
    monkeypatch.setattr(get_settings(), "app_env", "study")
    with pytest.raises(RuntimeError, match="local only"):
        FakeTransport(mock_converse)
    with pytest.raises(ConfigError, match="local only"):
        worker_config.load({"JUDGE_TRANSPORT": "fake"})
    with pytest.raises(ConfigError, match="JUDGE_AUTHORIZATION_ID"):
        worker_config.load({})
    with pytest.raises(ConfigError, match="explicitly-approved"):
        worker_config.load({"JUDGE_AUTHORIZATION_ID": "a"})
    prices = tmp_path / "prices.json"
    prices.write_text(json.dumps(MOCK_PRICES))
    env = {
        "JUDGE_AUTHORIZATION_ID": "a",
        "COWRITE_JUDGE_BILLABLE_TRANSPORT": "explicitly-approved",
        "JUDGE_PRICES_FILE": str(prices),
    }
    with pytest.raises(ConfigError, match="verified"):
        worker_config.load(env)
    verified = [{**card, "status": "verified", "verified_on": "2026-11-27"} for card in MOCK_PRICES]
    prices.write_text(json.dumps(verified))
    with pytest.raises(ConfigError, match="official_effective_date"):
        worker_config.load(env)  # the Runner refuses a verified card without it
    verified = [{**card, "official_effective_date": "2026-11-25"} for card in verified]
    prices.write_text(json.dumps(verified))
    loaded = worker_config.load(env)
    assert loaded.transport == "bedrock" and loaded.runner_mode == "bedrock"
    monkeypatch.setattr(get_settings(), "judge_disclosure_enabled", False)
    with pytest.raises(ConfigError, match="JUDGE_DISCLOSURE_ENABLED"):
        worker_config.load(env)  # every publish would fail validate_entry
    monkeypatch.setattr(get_settings(), "app_env", "pilot")
    with pytest.raises(ConfigError, match="local and study"):
        worker_config.load(env)


def _verified_cards() -> list[dict]:
    return json.loads((REPO_ROOT / "server/backend/judge_worker/prices.verified.json").read_text())


@pytest.mark.parametrize(
    "change, message",
    [
        ({"input_usd_per_million": "-0.36"}, "nonnegative decimal"),
        ({"output_usd_per_million": "2.9600001"}, "nonnegative decimal"),
        ({"output_usd_per_million": 2.96}, "nonnegative decimal"),
        ({"verified_on": "2026/11/27"}, "verified_on is not a YYYY-MM-DD date"),
        ({"verified_on": "2026-02-30"}, "verified_on is not a YYYY-MM-DD date"),
        ({"verified_on": None}, "needs verified_on"),
        ({"official_effective_date": None}, "needs official_effective_date"),
        ({"official_effective_date": "25 Nov 2026"}, "official_effective_date is not"),
        ({"configured_on": "2026-11-27T00:00:00Z"}, "configured_on is not"),
        ({"source_url": ""}, "source_url is missing"),
        ({"status": "approved"}, "provisional or verified"),
    ],
)
def test_check_prices_refuses_what_the_runner_refuses(change, message):
    """#99 review P2: `--check` (check_prices verified=True) refuses every card the Node Runner's
    validatePriceCards refuses (and the same date format on both sides)."""
    cards = _verified_cards()
    worker_config.check_prices(cards, verified=True)
    cards[0].update(change)
    with pytest.raises(ConfigError, match=message):
        worker_config.check_prices(cards, verified=True)


def test_check_prices_needs_one_card_per_model():
    cards = _verified_cards()
    with pytest.raises(ConfigError, match="more than one"):
        worker_config.check_prices([*cards, cards[0]], verified=True)
    with pytest.raises(ConfigError, match="exactly 2"):
        worker_config.check_prices(cards[:1], verified=True)
    other = {**cards[0], "model_id": "other-model"}
    with pytest.raises(ConfigError, match="exactly 2"):
        worker_config.check_prices([*cards, other], verified=True)
    with pytest.raises(ConfigError, match="JSON list"):
        worker_config.check_prices({"cards": cards}, verified=True)
    worker_config.check_prices(MOCK_PRICES, verified=False)


def test_config_refuses_a_constant_that_drifts():
    loaded = worker_config.load({"JUDGE_LEASE_SEC": "120"})
    assert loaded.transport == "fake" and loaded.runner_mode == "mock"
    with pytest.raises(ConfigError, match="JUDGE_STOP_MARGIN_SEC"):
        worker_config.load({"JUDGE_STOP_MARGIN_SEC": "30"})
    with pytest.raises(ConfigError, match="JUDGE_DAILY_CAP_USD"):
        worker_config.load({"JUDGE_DAILY_CAP_USD": "100.01"})


def test_config_spend_and_concurrency_settings():
    """Defaults stay what they were; the task definition may raise them up to the ceilings."""
    loaded = worker_config.load({})
    assert loaded.daily_cap_usd == Decimal("30")
    assert loaded.session_budget_usd == Decimal("1.00")
    assert loaded.per_model_concurrency == 2
    loaded = worker_config.load(
        {
            "JUDGE_DAILY_CAP_USD": "100",
            "JUDGE_SESSION_BUDGET_USD": "4.5",
            "JUDGE_PER_MODEL_CONCURRENCY": "8",
        }
    )
    assert loaded.daily_cap_usd == Decimal("100")
    assert loaded.session_budget_usd == Decimal("4.5")
    assert loaded.per_model_concurrency == 8
    assert worker_config.load({"JUDGE_DAILY_CAP_USD": "0"}).daily_cap_usd == Decimal("0")
    for name, value in [
        ("JUDGE_SESSION_BUDGET_USD", "10.01"),
        ("JUDGE_SESSION_BUDGET_USD", "0"),
        ("JUDGE_SESSION_BUDGET_USD", "10.5"),
        ("JUDGE_DAILY_CAP_USD", "-1"),
        ("JUDGE_DAILY_CAP_USD", "abc"),
        ("JUDGE_PER_MODEL_CONCURRENCY", "0"),
        ("JUDGE_PER_MODEL_CONCURRENCY", "9"),
        ("JUDGE_PER_MODEL_CONCURRENCY", "2.0"),
        ("JUDGE_PER_MODEL_CONCURRENCY", ""),
    ]:
        with pytest.raises(ConfigError, match=name):
            worker_config.load({name: value})


# --- DynamoDB outcome map (Stubber) ---------------------------------------------------------------


def test_ddb_outcomes_with_stubber(monkeypatch):
    client = boto3.client(
        "dynamodb", region_name="ap-northeast-2", aws_access_key_id="x", aws_secret_access_key="y"
    )
    stub = Stubber(client)
    monkeypatch.setattr(ddb, "get_client", lambda: client)
    clock = FakeClock(datetime.now(UTC))
    items = [
        {
            "ConditionCheck": {
                "TableName": "t",
                "Key": {"PK": s("a"), "SK": s("b")},
                "ConditionExpression": "attribute_exists(SK)",
            }
        }
    ]
    stub.add_client_error(
        "transact_write_items",
        service_error_code="TransactionCanceledException",
        modeled_fields={
            "CancellationReasons": [{"Code": "None"}, {"Code": "ConditionalCheckFailed"}]
        },
    )
    stub.add_client_error(
        "transact_write_items",
        service_error_code="TransactionCanceledException",
        modeled_fields={"CancellationReasons": [{"Code": "TransactionConflict"}]},
    )
    stub.add_response("transact_write_items", {})
    stub.add_client_error(
        "transact_write_items", service_error_code="InternalServerError", http_status_code=500
    )
    stub.add_client_error("update_item", service_error_code="ConditionalCheckFailedException")
    with stub:
        assert ddb.transact(items, clock=clock) == ddb.CondFailed(
            1, ("None", "ConditionalCheckFailed")
        )
        assert isinstance(ddb.transact(items, clock=clock), ddb.Ok)  # conflict, then retried
        assert isinstance(ddb.transact(items, clock=clock), ddb.Ambiguous)
        assert isinstance(ddb.update({"TableName": "t", "Key": {}}, clock=clock), ddb.CondFailed)
    stub.assert_no_pending_responses()


# --- queue and Runner pipe ---------------------------------------------------------------------


def test_claim_kind_reads_the_job():
    now = datetime(2026, 11, 27, tzinfo=UTC)
    base = {"worker_expected": {"BOOL": True}, "attempts": {"N": "1"}}
    assert claim_kind(None, now) is None
    assert claim_kind({**base, "state": s("queued")}, now) == "first"
    assert (
        claim_kind({**base, "state": s("running"), "released": {"BOOL": True}}, now) == "released"
    )
    running = {**base, "state": s("running"), "lease_until": s("2026-11-26T00:00:00.000Z")}
    assert claim_kind(running, now) == "expired"
    assert claim_kind({**running, "attempts": {"N": "3"}}, now) is None
    assert claim_kind({**running, "lease_until": s("2026-11-28T00:00:00.000Z")}, now) is None
    assert claim_kind({**base, "state": s("published")}, now) is None
    assert (
        claim_kind({**base, "state": s("queued"), "worker_expected": {"BOOL": False}}, now) is None
    )


def test_worker_cycle_respects_pause_and_a_dirty_work_dir(control, tmp_path, monkeypatch):  # noqa: F811
    clock = FakeClock(datetime.now(UTC))
    deps = Deps(
        clock=clock,
        transport=FakeTransport(mock_receipt),
        runner_factory=None,  # type: ignore[arg-type]
        executor_factory=None,
        exporter=fake_export,
    )  # type: ignore[arg-type]
    worker = Worker(cfg(tmp_path), deps)
    calls = []
    monkeypatch.setattr("judge_worker.queue.queue_candidates", lambda *a: calls.append(a) or [])
    assert worker.cycle() is False and len(calls) == 1
    get_client().put_item(TableName=table(), Item={**control_item_key(), "paused": {"BOOL": True}})
    assert worker.cycle() is False and len(calls) == 1
    get_client().delete_item(TableName=table(), Key=control_item_key())
    worker.dirty = True
    assert worker.cycle() is False and len(calls) == 1


def test_boot_cleanup_removes_leftover_exports(tmp_path):
    from judge_worker.__main__ import clean_work_root

    root = tmp_path / "judge"
    (root / "jw-1" / "e1" / "export").mkdir(parents=True)
    (root / "jw-1" / "e1" / "export" / "x.json").write_text("{}")
    assert clean_work_root(root) and list(root.iterdir()) == []


def _python_child(code: str) -> list[str]:
    return [sys.executable, "-c", code]


@pytest.mark.parametrize(
    ("code", "violation"),
    [
        ('import sys; sys.stdout.write(\'{"op":"bogus"}\\n\')', "unknown_op"),
        ('import sys; sys.stdout.buffer.write(b\'{"op":"\\xff"}\\n\')', "invalid_json"),
        ("import sys; sys.stdout.write('[1]\\n')", "unknown_op"),
        ("import sys; sys.stdout.write(' ' * 1000001 + '\\n')", "message_size"),
    ],
)
def test_runner_frames_are_checked(code, violation):
    import queue as stdlib_queue

    inbox: stdlib_queue.Queue = stdlib_queue.Queue()
    runner = NodeRunner(
        Path("unused"), inbox.put, argv=_python_child(code + "; import time; time.sleep(5)")
    )
    runner.spawn({"op": "start"})
    event = inbox.get(timeout=10)
    assert isinstance(event, RunnerExit) and event.violation == violation
    with pytest.raises(RuntimeError, match="one Runner spawn"):
        runner.spawn({"op": "start"})
    runner.close()


def test_runner_passes_messages_and_reads_only_the_diagnostic():
    import queue as stdlib_queue

    inbox: stdlib_queue.Queue = stdlib_queue.Queue()
    code = (
        "import sys, json; line = sys.stdin.readline(); "
        "sys.stdout.write(json.dumps({'op': 'record', 'echo': json.loads(line)['op']}) + '\\n'); "
        "sys.stdout.flush(); "
        "sys.stderr.write('judge worker: packet_drift\\n' + 'x' * 9000); sys.exit(1)"
    )
    runner = NodeRunner(Path("unused"), inbox.put, argv=_python_child(code))
    runner.spawn({"op": "start"})
    message = inbox.get(timeout=10)
    assert isinstance(message, RunnerMessage) and message.message == {
        "op": "record",
        "echo": "start",
    }
    exit_event = inbox.get(timeout=10)
    assert exit_event == RunnerExit(1, "packet_drift", None)
    assert len(runner._stderr) <= 4096
    runner.close()


def test_the_node_bundle_refuses_a_bad_start_through_the_runner():
    import queue as stdlib_queue

    bundle = REPO_ROOT / "editor/dist/judge-worker-entry.mjs"
    if not bundle.is_file():
        pytest.skip("Node bundle not built (pnpm --filter @whomade/editor-sdk build:judge-worker)")
    inbox: stdlib_queue.Queue = stdlib_queue.Queue()
    runner = NodeRunner(bundle, inbox.put)
    runner.spawn({"op": "start", "protocol": "judge-worker-ipc-v2"})
    event = inbox.get(timeout=10)
    assert isinstance(event, RunnerExit) and event.code == 1 and event.diagnostic is not None
    runner.close()


# --- SIGTERM (decision 6) and the queue cycle -----------------------------------------------------


def test_sigterm_moves_the_stop_and_publishes_what_is_there(job, tmp_path):
    u0 = job[4][0]
    h = Harness(
        job,
        tmp_path,
        delay=slow_rounds,
        runner_kw={"policy": only((u0, "nova", 2)), "import_for": importer(job)},
    )
    h.deps.sigterm = lambda: 10.0  # SIGTERM at D-285: stop at SIGTERM + 90 s
    end = h.run()
    (t, reason) = h.stops()[0]
    assert reason == "deadline" and t == pytest.approx(100, abs=0.6)
    assert end.outcome == "published"
    assert_invariants(h)


def test_sigterm_does_not_wait_for_abandoned_calls_past_the_kill(job, tmp_path):
    # No call ever answers: they end unknown_billing at the kill (SIGTERM + 95 s) and the
    # process must end before ECS sends SIGKILL (SIGTERM + 120 s) to write the ATTEMPT end.
    h = Harness(job, tmp_path, delay=lambda inv: None, runner_kw={"ignore_stop": True})
    h.deps.sigterm = lambda: 10.0
    end = h.run()
    assert end.outcome == "released"
    assert h.clock.now < 10.0 + 120
    assert h.attempt()["outcome"]["S"] == "released"


def test_in_flight_ignores_a_call_already_ended():
    inv = Invocation(1, ("u", "nova", 1), 1, "initial", "a:1", "a", "f" * 64, {}, Decimal(1), 0.0)
    inv.state, inv.call_started = "started", True
    assert inv.in_flight and inv.awaiting_answer
    inv.finished = True  # abandoned as unknown_billing; the model may still answer
    assert not inv.in_flight and inv.awaiting_answer


def test_sigterm_without_a_result_releases(job, tmp_path):
    h = Harness(job, tmp_path, delay=slow_rounds, runner_kw={"ignore_stop": True})
    h.deps.sigterm = lambda: 10.0
    end = h.run()
    assert h.runner.killed and end.outcome == "released" and not end.reclaim
    assert h.clock.now == pytest.approx(105, abs=1) or h.clock.now > 105
    assert get_job(h.member, h.sid)["released"]["BOOL"] is True
    assert h.attempt()["outcome"]["S"] == "released"


def test_worker_cycle_claims_from_the_queue_and_runs_the_session(job, tmp_path, monkeypatch):
    member, sid = job[0], job[1]
    u0 = job[4][0]
    h = Harness(
        job, tmp_path, runner_kw={"policy": only((u0, "nova", 2)), "import_for": importer(job)}
    )
    pointer = judge_job.QueuePointer(member, sid, get_job(member, sid)["deadline_at"]["S"])
    monkeypatch.setattr("judge_worker.queue.queue_candidates", lambda now, limit: [pointer])
    monkeypatch.setattr("judge_worker.queue.queue_stale", lambda now, limit: [])
    worker = Worker(h.cfg, h.deps)
    assert worker.cycle() is True
    job_item = get_job(member, sid)
    assert job_item["state"]["S"] == "published" and job_item["lease_owner"]["S"] == ME
    # A published JOB is never a candidate again.
    assert worker.cycle() is False


# --- smoke: the real Node bundle in mock mode (the full M3 run is draft 9 item 6) ----------------


def test_real_node_mock_session_publishes(frozen, tmp_path, control):  # noqa: F811
    from judge_worker.calls import ThreadExecutor
    from judge_worker.clock import SystemClock
    from judge_worker.transport import FakeTransport
    from scripts.export import export_session

    bundle = REPO_ROOT / "editor/dist/judge-worker-entry.mjs"
    if not bundle.is_file():
        pytest.skip("Node bundle not built (pnpm --filter @whomade/editor-sdk build:judge-worker)")
    member, sid = frozen  # claimed by "ipc-test" at epoch 1: release it to this worker
    get_client().update_item(
        **judge_job.release_request(member, sid, me="ipc-test", epoch=1, now=datetime.now(UTC))
    )
    clock = SystemClock()
    transport = FakeTransport(mock_converse)
    deps = Deps(
        clock=clock,
        transport=transport,
        runner_factory=lambda post: NodeRunner(bundle, post),
        executor_factory=lambda: ThreadExecutor(4),
        exporter=export_session,
    )
    lease = claim(member, sid, clock, "released")
    end = Session(lease, cfg(tmp_path), deps).run()
    assert end.outcome == "published"
    job_item = get_job(member, sid)
    assert (job_item["state"]["S"], job_item["end_reason"]["S"]) == ("published", "complete")
    calls = list_calls(member, sid)
    assert len(calls) == 20 and {c["status"]["S"] for c in calls} == {"succeeded"}
    assert len(transport.calls) == 20
    record = json.loads(calls[0]["call_record"]["S"])
    assert (
        record["execution_mode"] == "mock" and record["attempt_id"] == calls[0]["attempt_id"]["S"]
    )
    assert not (tmp_path / "judge").exists() or not any((tmp_path / "judge").rglob("*.json"))


def test_heartbeat_touches_the_health_check_file(tmp_path, logs):
    # The container health check reads this file's mtime (taskdef healthCheck, #104).
    now = [0.0]
    f = tmp_path / "beat"
    beat = obs.Heartbeat("sha-test", lambda: now[0], file=f)
    assert beat.tick() and f.exists()
    first = f.stat().st_mtime_ns
    now[0] = 30.0
    assert not beat.tick()  # at most once a minute
    now[0] = 61.0
    import os

    os.utime(f, ns=(first - 10**9, first - 10**9))
    assert beat.tick() and f.stat().st_mtime_ns >= first
    # An unwritable file logs an alarm instead of raising (the health check then replaces the task).
    bad = obs.Heartbeat("sha-test", lambda: now[0], file=tmp_path / "missing-dir" / "beat")
    assert bad.tick()
    assert any(line["event"] == "alarm" and line.get("kind") == "heartbeat_file" for line in logs)


# --- B6 JOBs (judge-b6-pnoexample-2x2): system/wire pins, reserve floor, record v2 -------------


def b6_wire(unit: str) -> str:
    """A stand-in for the adapter's exact wire (the shell only hashes and sizes it)."""
    return json.dumps({"schema": "chapter-bottom-up-optimization-v1", "unit": unit})


@pytest.fixture
def b6_job(client, monkeypatch, participants, control):  # noqa: F811
    """The `job` fixture's session, frozen while JUDGE_METHOD names B6."""
    monkeypatch.setattr(get_settings(), "judge_enqueue_enabled", True)
    monkeypatch.setattr(get_settings(), "judge_method", METHOD_B6)
    session, manifest, receipt = ready_to_wait(client, monkeypatch)
    member, sid = participants[0], session.sid
    units = [_unit(manifest, i) for i in range(len(manifest["chapters"]))]
    assert get_job(member, sid)["method"]["S"] == METHOD_B6
    return member, sid, manifest, receipt, units


def b6_importer(job_fixture):
    """importer() with the projection a B6 Runner builds: method named, P-noexample pair."""
    make = importer(job_fixture)

    def b6(records):
        entries = make(records)
        projection = entries[0]["projection"]
        projection["method"] = METHOD_B6
        projection["prompt_sha256"], projection["rubric_sha256"] = approved_pair(METHOD_B6)
        entries[0]["projection_sha256"] = json_sha256(projection)
        return entries

    return b6


def b6_runner(job_fixture, **kw) -> dict:
    return {"method": METHOD_B6, "wire": b6_wire, "import_for": b6_importer(job_fixture), **kw}


def violations(logs) -> list[str]:
    return [
        line["code"]
        for line in logs
        if line["event"] == "alarm" and line["kind"] == "protocol_violation"
    ]


def test_a_b6_job_pins_each_wire_and_publishes_v2_records(b6_job, tmp_path):
    h = Harness(b6_job, tmp_path, runner_kw=b6_runner(b6_job))
    end = h.run()
    assert end.outcome == "published"
    calls = h.calls()
    assert len(calls) == 4 * len(h.units)
    for call in calls:
        assert call["wire_sha256"]["S"] == str_sha256(b6_wire(call["unit_id"]["S"]))
        record = json.loads(call["call_record"]["S"])
        assert (record["record_version"], record["method"], record["wire_sha256"]) == (
            "judge-call-record-v2",
            METHOD_B6,
            call["wire_sha256"]["S"],
        )
    for request in h.transport.calls:
        assert str_sha256(request["body"]["system"][0]["text"]) == SYSTEM_SHA256[METHOD_B6]
    result = get_client().get_item(
        TableName=table(), Key={"PK": s(f"M#{h.member}"), "SK": s(f"S#{h.sid}#JUDGE#RESULT")}
    )["Item"]
    assert json.loads(result["projection"]["S"])["method"] == METHOD_B6
    assert_invariants(h)


def test_v1_records_keep_no_record_version_and_calls_no_wire(job, tmp_path):
    h = Harness(job, tmp_path, runner_kw={"import_for": importer(job)})
    assert h.run().outcome == "published"
    for call in h.calls():
        assert "wire_sha256" not in call
        assert "record_version" not in json.loads(call["call_record"]["S"])


def test_an_unknown_method_is_never_claimed(job, tmp_path, monkeypatch, logs):
    member, sid = job[0], job[1]
    get_client().update_item(
        TableName=table(),
        Key=job_item_key(member, sid),
        UpdateExpression="SET #m = :m",
        ExpressionAttributeNames={"#m": "method"},
        ExpressionAttributeValues={":m": s("judge-b7-2x2")},
    )
    job_item = get_job(member, sid)
    assert claim_kind(job_item, datetime.now(UTC)) is None
    assert claim_kind({**job_item, "method": s(METHOD_B6)}, datetime.now(UTC)) == "first"
    h = Harness(job, tmp_path)
    pointer = judge_job.QueuePointer(member, sid, job_item["deadline_at"]["S"])
    monkeypatch.setattr("judge_worker.queue.queue_candidates", lambda now, limit: [pointer])
    monkeypatch.setattr("judge_worker.queue.queue_stale", lambda now, limit: [])
    worker = Worker(h.cfg, h.deps)
    assert worker.cycle() is False and worker.cycle() is False
    assert [line["sid"] for line in logs if line["event"] == "unknown_method"] == [sid]
    assert get_job(member, sid)["state"]["S"] == "queued" and h.runners == []


@pytest.mark.parametrize("fixture", ["job", "b6_job"])
def test_a_system_text_of_another_method_is_prompt_mismatch(request, tmp_path, logs, fixture):
    """A V1 JOB refuses the P-noexample text and a B6 JOB the V1 slice, before any CALL."""
    job_fixture = request.getfixturevalue(fixture)
    other = METHOD_B6 if fixture == "job" else judge_job.METHOD
    kw = {"method": other, "wire": b6_wire}
    h = Harness(job_fixture, tmp_path, runner_kw=kw)
    assert h.run().outcome == "job_failed"
    assert h.calls() == [] and h.transport.calls == []
    assert violations(logs) == ["prompt_mismatch"]


def test_a_b6_reserve_below_the_wire_floor_is_refused(b6_job, tmp_path, logs):
    h = Harness(b6_job, tmp_path, runner_kw=b6_runner(b6_job, reserve="0.000001"))
    assert h.run().outcome == "job_failed"
    assert h.calls() == [] and h.transport.calls == []
    assert violations(logs) == ["reserve_usd"]


def test_the_reserve_floor_counts_the_system_and_the_wire_bytes():
    clock = FakeClock(datetime.now(UTC))
    runner = StubRunner(
        lambda _m: None, clock, ["U:x:C01"], method=METHOD_B6, wire=lambda u: "한글 wire"
    )
    runner.spawn({"used_tries": {}})
    message = runner.invokes[0]
    model_id, region = MODEL_BY_KEY[message["slot"]["model_key"]]
    card = next(c for c in MOCK_PRICES if (c["model_id"], c["region"]) == (model_id, region))
    tokens = len(B6_PROMPT.read_bytes()) + len("한글 wire".encode()) + 256
    floor = (
        tokens * Decimal(card["input_usd_per_million"])
        + 2048 * Decimal(card["output_usd_per_million"])
    ) / Decimal(1_000_000)
    floor = floor.quantize(Decimal("1e-12"), rounding="ROUND_FLOOR")
    kw = {"method": METHOD_B6, "prices": MOCK_PRICES}
    inv = parse_invoke({**message, "reserve_usd": str(floor)}, {}, 0.0, **kw)
    assert inv.wire_sha256 == str_sha256("한글 wire")
    below = str(floor - Decimal("1e-12"))
    with pytest.raises(ProtocolViolation, match="reserve_usd"):
        parse_invoke({**message, "reserve_usd": below}, {}, 0.0, **kw)
    pins = {"U:x:C01": "0" * 64}
    with pytest.raises(ProtocolViolation, match="wire_drift"):
        parse_invoke({**message, "reserve_usd": str(floor)}, {}, 0.0, **kw, pins=pins)
    # A V1 invoke has no floor, no wire pin and no price lookup.
    v1 = StubRunner(lambda _m: None, clock, ["U:x:C01"])
    v1.spawn({"used_tries": {}})
    assert parse_invoke({**v1.invokes[0], "reserve_usd": "0.000001"}, {}, 0.0).wire_sha256 is None


@pytest.mark.parametrize("same_wire", [True, False], ids=["resume", "wire-drift"])
def test_a_b6_wire_is_pinned_across_leases(b6_job, tmp_path, logs, same_wire):
    """Lease 1 crashes after three invokes (its CALLs keep their wire); lease 2 resumes with
    the same wire and publishes, or rebuilds another wire and is stopped before any CALL."""
    h = Harness(b6_job, tmp_path, runner_kw=b6_runner(b6_job, crash=(3, None)))
    first = h.run()
    assert first.outcome == "runner_crash" and first.reclaim
    before = h.calls()
    assert before and all("wire_sha256" in c for c in before)
    wire = b6_wire if same_wire else (lambda unit: b6_wire(unit) + " ")
    h.runner_kw = b6_runner(b6_job, wire=wire)
    second = h.run("released")
    if same_wire:
        assert second.outcome == "published"
        assert violations(logs) == []
    else:
        assert second.outcome == "job_failed"
        assert violations(logs) == ["wire_drift"]
        # No unit that already had a CALL was sent another wire; each unit keeps one wire.
        pinned = {c["unit_id"]["S"] for c in before}
        after = h.calls()
        assert {c["SK"]["S"] for c in after if c["unit_id"]["S"] in pinned} == {
            c["SK"]["S"] for c in before
        }
        wires: dict[str, set] = {}
        for c in after:
            wires.setdefault(c["unit_id"]["S"], set()).add(c["wire_sha256"]["S"])
        assert all(len(v) == 1 for v in wires.values())
    assert_invariants(h, crash_path=True)


@pytest.mark.parametrize(
    "change",
    [
        lambda r: {k: v for k, v in r.items() if k != "record_version"},
        lambda r: {**r, "record_version": "judge-call-record-v1"},
        lambda r: {**r, "method": judge_job.METHOD},
        lambda r: {**r, "wire_sha256": "0" * 64},
    ],
    ids=["no-version", "other-version", "other-method", "other-wire"],
)
def test_a_b6_record_that_differs_from_its_call_is_record_mismatch(b6_job, tmp_path, logs, change):
    h = Harness(b6_job, tmp_path, runner_kw=b6_runner(b6_job, mutate_record=change))
    assert h.run().outcome == "job_failed"
    assert "record_mismatch" in violations(logs)
    assert not [c for c in h.calls() if c["status"]["S"] == "succeeded"]


def test_a_v1_record_with_a_record_version_is_record_mismatch(job, tmp_path, logs):
    change = lambda r: {**r, "record_version": "judge-call-record-v2"}  # noqa: E731
    h = Harness(job, tmp_path, runner_kw={"mutate_record": change})
    assert h.run().outcome == "job_failed"
    assert "record_mismatch" in violations(logs)


def test_the_b6_diagnostics_close_job_failed_at_once(b6_job, tmp_path):
    for code in ("b0_build", "b6_integrity", "wire_drift", "unknown_method"):
        assert code in session_mod.DETERMINISTIC
    h = Harness(b6_job, tmp_path, runner_kw={**b6_runner(b6_job), "crash": (0, "b0_build")})
    assert h.run().outcome == "job_failed"
    assert h.calls() == []


@pytest.mark.parametrize("code", ["adapter_timeout", "adapter_unavailable"])
def test_a_b6_adapter_child_that_did_not_answer_releases_for_a_retry(b6_job, tmp_path, code):
    """A slow or killed adapter child (tools/bottom-up-adapter.ts) is transient: the JOB is not
    closed job_failed; the lease is released for claim('released') like any runner_crash."""
    assert code not in session_mod.DETERMINISTIC
    entry = (REPO_ROOT / "editor/packages/editor-sdk/tools/judge-worker-entry.ts").read_text()
    assert f'"{code}"' in entry  # the Runner may emit it as its diagnostic
    h = Harness(b6_job, tmp_path, runner_kw={**b6_runner(b6_job), "crash": (0, code)})
    end = h.run()
    assert end.outcome == "runner_crash" and end.reclaim
    assert get_job(h.member, h.sid)["state"]["S"] != "closed"


def test_the_runner_child_gets_the_b6_adapter_and_this_python(monkeypatch):
    from judge_worker import runner_ipc

    env = runner_ipc.runner_env()
    assert env["JUDGE_B6_PYTHON"] == sys.executable
    assert Path(env["JUDGE_B6_ADAPTER"]) == REPO_ROOT / (
        "server/backend/judge_worker/bottom_up/adapter.py"
    )
    assert Path(env["JUDGE_B6_ADAPTER"]).is_file()
