"""Server side of the Judge worker shell (contract 2.29.0; shell design draft sections 2, 5, 6, 7
and 9 items 1-2): the shell's request builders in app/judge_job.py against DynamoDB Local,
blobs.put_json_new, the publish_judge split (validate_entry / build_result_item) and the lead's
scripts judge_control / judge_cancel. No worker process, no AWS, no model call.
"""

import hashlib
import json
from datetime import UTC, datetime, timedelta
from decimal import Decimal
from uuid import uuid4

import pytest
from botocore.exceptions import ClientError

from app import blobs, judge_job
from app.chapter_study import INDEPENDENT_JUDGE_UI_VERSION
from app.config import get_settings
from app.hashing import json_sha256
from app.judge_disclosure import result_sk
from app.judge_job import (
    CALL_COST_FIELDS,
    STOP_MARGIN_SEC,
    QueuePointer,
    attempt_end_request,
    attempt_item_key,
    attempt_start_items,
    call_cost_reconcile_items,
    call_item_key,
    call_unknown_billing_items,
    cancel_job_items,
    close_job_items,
    control_day,
    control_item_key,
    control_reserve_item,
    get_job,
    list_calls,
    publish_transaction,
    queue_candidates,
    queue_item_key,
    queue_stale,
    settle_job,
    usd,
)
from app.store import cancel_codes, get_client, get_item, iso, key, s, table
from scripts import judge_cancel, judge_control, publish_judge
from scripts.publish_judge import RESULT_MAX_BYTES, build_result_item, publish, validate_entry
from tests.test_aws import stubbed  # noqa: F401 (fixture)
from tests.test_judge_disclosure import synthetic_publication
from tests.test_judge_job import (  # noqa: F401 (fixtures)
    _call_items,
    _claim,
    _finish,
    _start,
    _unit,
    freeze,
    get_item_by_key,
    judge_on,
    jw_items,
    participants,
    queue_items,
    ready_to_wait,
    v7_session,
)


@pytest.fixture
def worker_job(client, monkeypatch, participants):  # noqa: F811
    """A v7 JOB in the worker queue, claimed (epoch 1) by w1 at t0. deadline = t0 + 1000 s."""
    monkeypatch.setattr(get_settings(), "judge_enqueue_enabled", True)
    monkeypatch.setattr(get_settings(), "judge_deadline_sec", 1000)
    session, manifest, frozen = ready_to_wait(client, monkeypatch)
    member, sid = participants[0], session.sid
    t0 = datetime.now(UTC)
    job = _claim(member, sid, "first", "w1", t0)
    return member, sid, manifest, frozen, job, t0


@pytest.fixture
def control():
    """CONTROL is one shared item: start and end every test without it."""
    db = get_client()
    db.delete_item(TableName=table(), Key=control_item_key())
    yield
    db.delete_item(TableName=table(), Key=control_item_key())


def _maybe(item_key: dict) -> dict | None:
    return get_client().get_item(TableName=table(), Key=item_key, ConsistentRead=True).get("Item")


def _codes(exc_info) -> list[str]:
    return cancel_codes(exc_info.value)


def _tx(items: list[dict]) -> None:
    get_client().transact_write_items(TransactItems=items)


# --- reads: list_calls and the queue ------------------------------------------------------------


def test_list_calls_reads_every_page_in_order(worker_job):
    member, sid, manifest, _frozen, _job, t0 = worker_job
    w = {"me": "w1", "epoch": 1, "now": t0}
    units = [_unit(manifest, 0), _unit(manifest, 1)]
    for unit in units:
        for model in ("nova", "deepseek"):
            _start(member, sid, unit, model, 1, 1, "initial", **w)
    expected = sorted(i["SK"]["S"] for i in _call_items(member, sid))
    assert len(expected) == 4
    assert [c["SK"]["S"] for c in list_calls(member, sid, page_size=1)] == expected
    assert [c["SK"]["S"] for c in list_calls(member, sid)] == expected
    # JOB and ATTEMPT items in the same partition are never listed as calls.
    _tx(attempt_start_items(member, sid, claim_kind="first", worker_git_sha="g", **w))
    assert len(list_calls(member, sid, page_size=2)) == 4
    assert list_calls("nobody", str(uuid4())) == []


def _pointer(deadline: str, sid: str, member: str = "qm") -> dict:
    return {**queue_item_key(deadline, sid), "member": s(member), "sid": s(sid)}


def test_queue_candidates_and_stale_split_at_the_margins():
    db = get_client()
    future = datetime(2099, 1, 1, tzinfo=UTC)
    past = datetime(1999, 1, 1, tzinfo=UTC)
    rows = {
        "edge": _pointer(iso(future + timedelta(seconds=85)), "q-edge"),
        "early": _pointer(iso(future + timedelta(seconds=84)), "q-early"),
        "late": _pointer(iso(future + timedelta(seconds=400)), "q-late"),
        "stale1": _pointer(iso(past - timedelta(seconds=10)), "q-stale1"),
        "stale2": _pointer(iso(past - timedelta(seconds=5)), "q-stale2"),
        "now": _pointer(iso(past), "q-now"),
    }
    for row in rows.values():
        db.put_item(TableName=table(), Item=row)
    try:
        # Candidates: at least CLAIM_MARGIN_SEC (85 s) before the deadline, earliest first.
        got = queue_candidates(future, 10)
        assert [p.sid for p in got] == ["q-edge", "q-late"]
        assert got[0] == QueuePointer("qm", "q-edge", iso(future + timedelta(seconds=85)))
        assert [p.sid for p in queue_candidates(future, 1)] == ["q-edge"]
        # Stale: deadline strictly before now, oldest first (a deadline equal to now waits).
        assert [p.sid for p in queue_stale(past, 10)] == ["q-stale1", "q-stale2"]
        assert [p.sid for p in queue_stale(past, 1)] == ["q-stale1"]
        with pytest.raises(ValueError):
            queue_stale(past, 0)
    finally:
        for row in rows.values():
            db.delete_item(TableName=table(), Key={"PK": row["PK"], "SK": row["SK"]})


def test_the_stop_margin_leaves_room_for_the_partial_result():
    assert judge_job.PUBLISH_MARGIN_SEC < STOP_MARGIN_SEC < judge_job.CALL_MARGIN_SEC
    assert judge_job.CALL_MARGIN_SEC < judge_job.CLAIM_MARGIN_SEC


# --- ATTEMPT ------------------------------------------------------------------------------------


def test_attempt_start_needs_the_lease_and_never_recreates(worker_job):
    member, sid, _manifest, _frozen, _job, t0 = worker_job
    w = {"me": "w1", "epoch": 1, "now": t0}
    # Fencing fails (wrong owner, wrong epoch): no ATTEMPT is written.
    for bad in ({**w, "me": "w2"}, {**w, "epoch": 2}):
        with pytest.raises(ClientError) as fenced:
            _tx(attempt_start_items(member, sid, claim_kind="first", worker_git_sha="g", **bad))
        assert _codes(fenced)[0] == "ConditionalCheckFailed"
    assert _maybe(attempt_item_key(member, sid, 2)) is None
    assert _maybe(attempt_item_key(member, sid, 1)) is None
    _tx(
        attempt_start_items(
            member,
            sid,
            claim_kind="first",
            worker_git_sha="abc123",
            fields={"runner_bundle_sha256": s("b" * 64)},
            **w,
        )
    )
    row = get_item_by_key(attempt_item_key(member, sid, 1))
    assert {k: row[k] for k in ("epoch", "lease_owner", "claim_kind", "worker_git_sha")} == {
        "epoch": {"N": "1"},
        "lease_owner": s("w1"),
        "claim_kind": s("first"),
        "worker_git_sha": s("abc123"),
    }
    assert row["started_at"] == s(iso(t0)) and row["runner_bundle_sha256"] == s("b" * 64)
    with pytest.raises(ClientError) as twice:  # one ATTEMPT per epoch
        _tx(attempt_start_items(member, sid, claim_kind="first", worker_git_sha="g", **w))
    assert _codes(twice)[1] == "ConditionalCheckFailed"
    # Withdrawn (JOB gone): the transaction fails and the partition stays empty.
    for item in jw_items(member, sid):
        get_client().delete_item(TableName=table(), Key={"PK": item["PK"], "SK": item["SK"]})
    with pytest.raises(ClientError):
        _tx(attempt_start_items(member, sid, claim_kind="first", worker_git_sha="g", **w))
    assert jw_items(member, sid) == []
    for bad in (
        lambda: attempt_start_items(member, sid, claim_kind="later", worker_git_sha="g", **w),  # type: ignore[arg-type]
        lambda: attempt_start_items(
            member, sid, claim_kind="first", worker_git_sha="g", fields={"epoch": s("9")}, **w
        ),
        lambda: attempt_start_items(
            member, sid, claim_kind="first", worker_git_sha="g", fields={"ended_at": s("x")}, **w
        ),
    ):
        with pytest.raises(ValueError):
            bad()


def test_attempt_end_is_written_once_and_never_creates(worker_job):
    member, sid, _manifest, _frozen, _job, t0 = worker_job
    db = get_client()
    ccf = db.exceptions.ConditionalCheckFailedException
    with pytest.raises(ccf):  # no ATTEMPT#0001 yet: nothing is created
        db.update_item(**attempt_end_request(member, sid, 1, now=t0, outcome="released"))
    assert _maybe(attempt_item_key(member, sid, 1)) is None
    _tx(
        attempt_start_items(
            member, sid, me="w1", epoch=1, now=t0, claim_kind="first", worker_git_sha="g"
        )
    )
    later = t0 + timedelta(seconds=30)
    db.update_item(
        **attempt_end_request(
            member, sid, 1, now=later, outcome="runner_crash", fields={"cause": s("exit_1")}
        )
    )
    row = get_item_by_key(attempt_item_key(member, sid, 1))
    assert (row["outcome"], row["ended_at"], row["cause"]) == (
        s("runner_crash"),
        s(iso(later)),
        s("exit_1"),
    )
    with pytest.raises(ccf):  # the first end stays
        db.update_item(**attempt_end_request(member, sid, 1, now=later, outcome="published"))
    for bad in (
        lambda: attempt_end_request(member, sid, 1, now=t0, outcome="maybe"),
        lambda: attempt_end_request(
            member, sid, 1, now=t0, outcome="published", fields={"outcome": s("x")}
        ),
        lambda: attempt_end_request(member, sid, 0, now=t0, outcome="published"),
    ):
        with pytest.raises(ValueError):
            bad()


# --- CONTROL: the daily reservation ---------------------------------------------------------


def _reserve(day: str, r: str, cap: str) -> None:
    _tx([control_reserve_item(day, r, cap)])


def _control() -> dict:
    return get_client().get_item(TableName=table(), Key=control_item_key(), ConsistentRead=True)[
        "Item"
    ]


def test_control_reserve_boundaries_pause_and_cap(control):
    day = "20991231"
    field = f"reserved_usd_{day}"
    # The first reservation creates CONTROL; one over the cap alone never passes.
    with pytest.raises(ClientError):
        _reserve(day, "15.000001", "15")
    _reserve(day, "14.5", "15")
    assert Decimal(_control()[field]["N"]) == Decimal("14.5")
    # reserved <= cap - r passes when equal...
    _reserve(day, "0.5", "15")
    assert Decimal(_control()[field]["N"]) == Decimal("15")
    # ...and fails by 0.000001 over.
    with pytest.raises(ClientError) as over:
        _reserve(day, "0.000001", "15")
    assert _codes(over) == ["ConditionalCheckFailed"]
    assert Decimal(_control()[field]["N"]) == Decimal("15")
    other = "20991230"  # another UTC day has its own sum
    _reserve(other, "0.25", "15")
    # Paused: nothing is reserved.
    get_client().update_item(
        TableName=table(),
        Key=control_item_key(),
        UpdateExpression="SET paused = :t",
        ExpressionAttributeValues={":t": {"BOOL": True}},
    )
    with pytest.raises(ClientError):
        _reserve(other, "0.25", "15")
    judge_control.set_paused(False, datetime.now(UTC))
    _reserve(other, "0.25", "15")
    assert Decimal(_control()[f"reserved_usd_{other}"]["N"]) == Decimal("0.5")
    # The lead lowered daily_cap_usd below the cap the worker read: the reservation fails.
    judge_control.set_daily_cap(Decimal("1"), datetime.now(UTC))
    with pytest.raises(ClientError):
        _reserve(other, "0.25", "15")
    _reserve(other, "0.5", "1")  # min(15, 1) = 1: 0.5 <= 1 - 0.5
    with pytest.raises(ClientError):
        _reserve(other, "0.000001", "1")
    for bad in (
        lambda: control_reserve_item("2099-12-31", "1", "15"),
        lambda: control_reserve_item(day, "0", "15"),
        lambda: control_reserve_item(day, "-1", "15"),
        lambda: control_reserve_item(day, 0.1, "15"),  # type: ignore[arg-type]
        lambda: control_reserve_item(day, "NaN", "15"),
        lambda: control_reserve_item(day, "1", "-1"),
    ):
        with pytest.raises(ValueError):
            bad()
    assert control_day(datetime(2026, 11, 27, 23, 59, tzinfo=UTC)) == "20261127"
    assert usd("1.00") == judge_job.SESSION_BUDGET_USD


def test_paid_call_start_commits_with_its_reservation_or_not_at_all(worker_job, control):
    member, sid, manifest, _frozen, _job, t0 = worker_job
    unit = _unit(manifest, 0)
    day = control_day(t0)
    start = judge_job.call_start_items(
        member,
        sid,
        unit,
        "nova",
        1,
        1,
        "initial",
        me="w1",
        epoch=1,
        now=t0,
        attempt_id="a:1",
        independent_call_id="c",
        packet_sha256="f" * 64,
        reserved_usd="0.0123",
    )
    judge_control.set_paused(True, t0)
    with pytest.raises(ClientError) as paused:
        _tx([*start, control_reserve_item(day, "0.0123", "15")])
    assert _codes(paused)[2] == "ConditionalCheckFailed"
    assert list_calls(member, sid) == []  # no CALL, so no converse
    judge_control.set_paused(False, t0)
    _tx([*start, control_reserve_item(day, "0.0123", "15")])
    assert len(list_calls(member, sid)) == 1
    assert Decimal(_control()[f"reserved_usd_{day}"]["N"]) == Decimal("0.0123")


# --- the worker's own close, and the lead's cancel ----------------------------------------------


@pytest.mark.parametrize("reason", ["no_success", "job_failed"])
def test_close_job_items_closes_only_under_the_lease(worker_job, client, reason):
    member, sid, _manifest, _frozen, job, t0 = worker_job
    assert len(queue_items(sid)) == 1
    with pytest.raises(ClientError) as fenced:
        _tx(close_job_items(job, me="w2", epoch=1, now=t0, end_reason=reason))
    assert _codes(fenced)[0] == "ConditionalCheckFailed"
    _tx(close_job_items(job, me="w1", epoch=1, now=t0, end_reason=reason))
    after = get_job(member, sid)
    assert (after["state"], after["end_reason"], after["ended_at"]) == (
        s("closed"),
        s(reason),
        s(iso(t0)),
    )
    assert queue_items(sid) == [] and get_item(member, result_sk(sid)) is None
    assert settle_job(member, sid).state == "closed"
    with pytest.raises(ClientError):  # closed once
        _tx(close_job_items(job, me="w1", epoch=1, now=t0, end_reason="job_failed"))
    with pytest.raises(ValueError):
        close_job_items(job, me="w1", epoch=1, now=t0, end_reason="deadline")  # type: ignore[arg-type]


def test_cancel_closes_an_open_job_and_fences_the_worker(worker_job):
    member, sid, _manifest, _frozen, job, t0 = worker_job
    _tx(cancel_job_items(job, now=t0))
    after = get_job(member, sid)
    assert (after["state"], after["end_reason"]) == (s("closed"), s("cancelled"))
    assert queue_items(sid) == []
    with pytest.raises(get_client().exceptions.ConditionalCheckFailedException):
        get_client().update_item(
            **judge_job.heartbeat_request(member, sid, me="w1", epoch=1, now=t0)
        )
    with pytest.raises(ClientError):  # cancelled once; an ended JOB stays ended
        _tx(cancel_job_items(job, now=t0))


# --- CALLs another lease left, and calls that end after the JOB --------------------------------


def test_unknown_billing_takes_only_an_earlier_epochs_started_call(worker_job):
    member, sid, manifest, _frozen, _job, t0 = worker_job
    u = _unit(manifest, 0)
    w1 = {"me": "w1", "epoch": 1, "now": t0}
    _start(member, sid, u, "nova", 1, 1, "initial", **w1)
    _start(member, sid, u, "nova", 2, 1, "initial", **w1)
    _finish(member, sid, u, "nova", 2, 1, "failed", error="x", **w1)
    t1 = t0 + timedelta(seconds=125)
    _claim(member, sid, "expired", "w2", t1)
    w2 = {"me": "w2", "epoch": 2, "now": t1}
    _start(member, sid, u, "deepseek", 1, 1, "initial", **w2)
    with pytest.raises(ValueError):  # the current epoch's own call is not abandoned
        call_unknown_billing_items(member, sid, u, "deepseek", 1, 1, old_epoch=2, **w2)
    with pytest.raises(ValueError):
        call_unknown_billing_items(member, sid, u, "nova", 1, 1, old_epoch=0, **w2)
    with pytest.raises(ClientError) as fenced:  # the old owner cannot do it
        _tx(
            call_unknown_billing_items(
                member, sid, u, "nova", 1, 1, old_epoch=1, **{**w2, "me": "w1"}
            )
        )
    assert _codes(fenced)[0] == "ConditionalCheckFailed"
    with pytest.raises(ClientError) as ended:  # an ended CALL stays as it is
        _tx(call_unknown_billing_items(member, sid, u, "nova", 2, 1, old_epoch=1, **w2))
    assert _codes(ended) == ["None", "ConditionalCheckFailed"]
    _tx(
        call_unknown_billing_items(
            member, sid, u, "nova", 1, 1, old_epoch=1, fields={"cause": s("abandoned")}, **w2
        )
    )
    row = get_item_by_key(call_item_key(member, sid, u, "nova", 1, 1))
    assert (row["status"], row["abandoned_by_epoch"], row["attempt_epoch"], row["cause"]) == (
        s("unknown_billing"),
        {"N": "2"},
        {"N": "1"},
        s("abandoned"),
    )
    assert row["reserved_usd"] == {"N": "0.0123"}  # the reservation stays spent
    with pytest.raises(ClientError):  # once
        _tx(call_unknown_billing_items(member, sid, u, "nova", 1, 1, old_epoch=1, **w2))
    # The old worker's late write cannot change it any more.
    with pytest.raises(ClientError):
        get_client().update_item(
            **judge_job.call_late_request(member, sid, u, "nova", 1, 1, epoch=1, now=t1)
        )
    with pytest.raises(ValueError):
        call_unknown_billing_items(
            member, sid, u, "nova", 1, 1, old_epoch=1, fields={"abandoned_by_epoch": s("9")}, **w2
        )


def _usage(member, sid, name="r1") -> dict:
    return {
        "usage": s('{"input_tokens":10,"output_tokens":5}'),
        "input_tokens": {"N": "10"},
        "output_tokens": {"N": "5"},
        "raw_response_s3_key": s(f"{judge_job.call_blob_prefix(member, sid)}{name}.json"),
    }


def test_cost_reconcile_after_close_records_usage_only(worker_job):
    member, sid, manifest, _frozen, job, t0 = worker_job
    u0, u1 = _unit(manifest, 0), _unit(manifest, 1)
    w = {"me": "w1", "epoch": 1, "now": t0}
    _start(member, sid, u0, "nova", 1, 1, "initial", **w)
    _finish(member, sid, u0, "nova", 1, 1, "succeeded", judgment='{"sealed":1}', **w)
    _start(member, sid, u1, "nova", 1, 1, "initial", **w)  # still running at the close
    _start(member, sid, u1, "deepseek", 1, 1, "initial", **w)
    _finish(member, sid, u1, "deepseek", 1, 1, "unknown_billing", cause="abandoned", **w)
    usage = _usage(member, sid)
    # While the JOB is open the cost-only path is refused (a live lease finishes normally).
    with pytest.raises(ClientError) as open_job:
        _tx(call_cost_reconcile_items(member, sid, u1, "nova", 1, 1, epoch=1, now=t0, fields=usage))
    assert _codes(open_job)[0] == "ConditionalCheckFailed"
    deadline = datetime.fromisoformat(job["deadline_at"]["S"])
    assert settle_job(member, sid, deadline).end_reason == "deadline"
    before_job = get_job(member, sid)
    later = deadline + timedelta(seconds=3)
    _tx(call_cost_reconcile_items(member, sid, u1, "nova", 1, 1, epoch=1, now=later, fields=usage))
    _tx(
        call_cost_reconcile_items(
            member, sid, u1, "deepseek", 1, 1, epoch=1, now=later, fields=_usage(member, sid, "r2")
        )
    )
    row = get_item_by_key(call_item_key(member, sid, u1, "nova", 1, 1))
    assert row["status"] == s("started")  # status untouched: cost only
    assert row["cost_reconciled_at"] == s(iso(later))
    assert {k: row[k] for k in usage} == usage
    other = get_item_by_key(call_item_key(member, sid, u1, "deepseek", 1, 1))
    assert other["status"] == s("unknown_billing") and "cost_reconciled_at" in other
    # Never validated_units, RESULT or EXPOSURE.
    assert get_job(member, sid) == before_job
    assert get_item(member, result_sk(sid)) is None
    assert get_item(member, f"S#{sid}#JUDGE#EXPOSURE") is None
    with pytest.raises(ClientError):  # once
        _tx(
            call_cost_reconcile_items(
                member, sid, u1, "nova", 1, 1, epoch=1, now=later, fields=usage
            )
        )
    with pytest.raises(ClientError):  # a validated CALL is never reconciled
        _tx(
            call_cost_reconcile_items(
                member, sid, u0, "nova", 1, 1, epoch=1, now=later, fields=usage
            )
        )
    with pytest.raises(ClientError):  # another epoch's call
        _tx(
            call_cost_reconcile_items(
                member, sid, u1, "nova", 1, 1, epoch=2, now=later, fields=usage
            )
        )
    with pytest.raises(ClientError):  # no CALL: never created
        _tx(
            call_cost_reconcile_items(
                member, sid, u1, "nova", 2, 1, epoch=1, now=later, fields=usage
            )
        )
    assert _maybe(call_item_key(member, sid, u1, "nova", 2, 1)) is None
    for fields in (
        {},
        {"judgment": s("{}")},
        {"status": s("succeeded")},
        {**usage, "error": s("x")},
        {"raw_response_s3_key": s("blobs/judge/other/sid/x.json")},
    ):
        with pytest.raises(ValueError):
            call_cost_reconcile_items(
                member, sid, u1, "nova", 1, 1, epoch=1, now=later, fields=fields
            )
    assert {"judgment", "status", "validated_units"}.isdisjoint(CALL_COST_FIELDS)


def test_cost_reconcile_refused_after_cancel(worker_job):
    """Draft 4: a cancelled JOB gets no write after the cancel (a withdrawal may follow)."""
    member, sid, manifest, _frozen, job, t0 = worker_job
    u0 = _unit(manifest, 0)
    w = {"me": "w1", "epoch": 1, "now": t0}
    _start(member, sid, u0, "nova", 1, 1, "initial", **w)
    _tx(cancel_job_items(get_job(member, sid), now=t0))
    usage = _usage(member, sid)
    with pytest.raises(ClientError) as cancelled:
        _tx(call_cost_reconcile_items(member, sid, u0, "nova", 1, 1, epoch=1, now=t0, fields=usage))
    assert _codes(cancelled)[0] == "ConditionalCheckFailed"
    row = get_item_by_key(call_item_key(member, sid, u0, "nova", 1, 1))
    assert row["status"] == s("started") and "cost_reconciled_at" not in row


def test_cost_reconcile_after_publish_and_after_withdrawal(worker_job):
    member, sid, manifest, frozen, job, t0 = worker_job
    u0 = _unit(manifest, 0)
    w = {"me": "w1", "epoch": 1, "now": t0}
    _start(member, sid, u0, "deepseek", 2, 1, "initial", **w)
    entry = synthetic_publication(member, sid, manifest, frozen)
    entry["projection"]["run_id"] = job["run_id"]["S"]
    entry["projection_sha256"] = json_sha256(entry["projection"])
    item, result_sha256 = build_result_item(entry, "a" * 64, run_id=job["run_id"]["S"], now=t0)
    _tx(
        publish_transaction(
            job,
            me="w1",
            epoch=1,
            now=t0,
            result_item=item,
            result_sha256=result_sha256,
            end_reason="partial",
        )
    )
    assert get_job(member, sid)["result_sha256"] == s(result_sha256)
    usage = _usage(member, sid)
    _tx(call_cost_reconcile_items(member, sid, u0, "deepseek", 2, 1, epoch=1, now=t0, fields=usage))
    assert get_item(member, result_sk(sid)) == item
    # Withdrawn: every JW# item is gone; the reconcile fails and recreates nothing.
    for row in jw_items(member, sid):
        get_client().delete_item(TableName=table(), Key={"PK": row["PK"], "SK": row["SK"]})
    with pytest.raises(ClientError):
        _tx(
            call_cost_reconcile_items(
                member, sid, u0, "deepseek", 1, 1, epoch=1, now=t0, fields=usage
            )
        )
    assert jw_items(member, sid) == []


# --- blobs.put_json_new ---------------------------------------------------------------------


def test_put_json_new_writes_once_locally():
    blob_key = f"{judge_job.CALL_BLOB_ROOT}m/{uuid4()}/r.json"
    assert blobs.put_json_new(blob_key, {"b": 1, "a": "글"}) is True
    assert blobs.put_json_new(blob_key, {"other": True}) is False
    assert blobs.get_json(blob_key) == {"a": "글", "b": 1}
    (blobs.root() / blob_key).unlink()


def test_put_json_new_uses_if_none_match_on_s3(stubbed, monkeypatch):  # noqa: F811
    monkeypatch.setattr(get_settings(), "data_bucket", "data-b")
    value = {"text": "응답"}
    expected = {
        "Bucket": "data-b",
        "Key": "blobs/judge/m/s/r.json",
        "Body": blobs.jcs_bytes(value),
        "ContentType": "application/json",
        "IfNoneMatch": "*",
    }
    s3 = stubbed("s3")
    s3.add_response("put_object", {}, expected)
    s3.add_client_error(
        "put_object",
        service_error_code="PreconditionFailed",
        http_status_code=412,
        expected_params=expected,
    )
    s3.add_client_error(
        "put_object",
        service_error_code="ConditionalRequestConflict",
        http_status_code=409,
        expected_params=expected,
    )
    assert blobs.put_json_new("blobs/judge/m/s/r.json", value) is True
    assert blobs.put_json_new("blobs/judge/m/s/r.json", value) is False
    with pytest.raises(ClientError):  # a concurrent write in flight is not "already there"
        blobs.put_json_new("blobs/judge/m/s/r.json", value)


# --- publish_judge split (design section 6) ---------------------------------------------------


def _v6_frozen(client, monkeypatch, participants):  # noqa: F811
    session, manifest = v7_session(client, monkeypatch, ui=INDEPENDENT_JUDGE_UI_VERSION)
    frozen = freeze(client, session, manifest)
    return participants[0], session.sid, manifest, frozen


def test_cli_publish_output_and_item_are_unchanged(
    client,
    monkeypatch,
    participants,  # noqa: F811
    tmp_path,
    capsys,
):
    member, sid, manifest, frozen = _v6_frozen(client, monkeypatch, participants)
    assert get_job(member, sid) is None
    entry = synthetic_publication(member, sid, manifest, frozen)
    content = json.dumps([entry], ensure_ascii=False).encode()
    source = tmp_path / "participant-import.json"
    source.write_bytes(content)
    digest = hashlib.sha256(content).hexdigest()
    fixed = datetime(2026, 11, 27, 1, 2, 3, 456000, tzinfo=UTC)
    monkeypatch.setattr(publish_judge, "now_dt", lambda: fixed)
    monkeypatch.setattr("sys.argv", ["publish_judge", str(source), digest])
    publish_judge.main()
    assert capsys.readouterr().out == "published 1 immutable Judge projections\n"
    projection = entry["projection"]
    # The item the pre-split publish() wrote, field by field.
    assert get_item(member, result_sk(sid)) == {
        **key(member, result_sk(sid)),
        "projection": s(json.dumps(projection, ensure_ascii=False)),
        "projection_sha256": s(entry["projection_sha256"]),
        "run_id": s(projection["run_id"]),
        "published_at": s("2026-11-27T01:02:03.456Z"),
        "source_sha256": s(digest),
    }
    publish_judge.main()  # the same projection again is a no-op
    assert capsys.readouterr().out == "published 1 immutable Judge projections\n"
    changed = json.loads(json.dumps(entry))
    changed["projection"]["chapters"][0]["calls"][1]["attempt_id"] = "attempt-2"
    changed["projection_sha256"] = json_sha256(changed["projection"])
    with pytest.raises(ValueError, match="a different Judge projection is already frozen"):
        publish(changed, digest)


def test_build_result_item_limits_and_binds(client, monkeypatch, participants):  # noqa: F811
    member, sid, manifest, frozen = _v6_frozen(client, monkeypatch, participants)
    entry = synthetic_publication(member, sid, manifest, frozen)
    validate_entry(entry, "a" * 64)
    now = datetime(2026, 11, 27, tzinfo=UTC)
    item, result_sha256 = build_result_item(entry, "a" * 64, run_id="fixture", now=now)
    stored = json.dumps(entry["projection"], ensure_ascii=False).encode()
    assert result_sha256 == hashlib.sha256(stored).hexdigest()
    assert build_result_item(entry, "a" * 64, run_id="fixture", now=now + timedelta(1))[1] == (
        result_sha256
    )  # the same on a retry
    assert item["projection"] == s(stored.decode()) and item["published_at"] == s(iso(now))
    with pytest.raises(ValueError, match="run ID"):
        build_result_item(entry, "a" * 64, run_id="jw-other", now=now)

    def padded(size: int) -> dict:
        big = json.loads(json.dumps(entry))
        big["projection"]["pad"] = ""
        base = len(json.dumps(big["projection"], ensure_ascii=False).encode())
        big["projection"]["pad"] = "x" * (size - base)
        assert len(json.dumps(big["projection"], ensure_ascii=False).encode()) == size
        return big

    build_result_item(padded(RESULT_MAX_BYTES), "a" * 64, run_id="fixture", now=now)
    with pytest.raises(ValueError, match="exceeds storage limit"):
        build_result_item(padded(RESULT_MAX_BYTES + 1), "a" * 64, run_id="fixture", now=now)
    assert RESULT_MAX_BYTES == 350_000


def test_cli_still_refuses_a_worker_managed_session(worker_job):
    member, sid, manifest, frozen, job, _t0 = worker_job
    entry = synthetic_publication(member, sid, manifest, frozen)
    validate_entry(entry, "a" * 64)  # the checks pass; the worker builds the item itself
    with pytest.raises(ValueError, match="worker-managed session"):
        publish(entry, "a" * 64)
    assert get_item(member, result_sk(sid)) is None
    with pytest.raises(ValueError, match="trusted source"):
        validate_entry(entry, "not-a-digest")


# --- lead scripts: judge_control, judge_cancel ------------------------------------------------


def test_judge_control_pause_resume_cap_and_show(control, capsys):
    assert judge_control.main(["--show"]) == 0
    out = capsys.readouterr().out
    assert "paused=no" in out and "적용=30" in out
    assert judge_control.main(["--pause"]) == 0
    assert _control()["paused"] == {"BOOL": True}
    assert judge_control.main(["--daily-cap", "4.50"]) == 0
    out = capsys.readouterr().out
    assert "paused=yes" in out and "적용=4.5" in out
    assert Decimal(_control()["daily_cap_usd"]["N"]) == Decimal("4.5")
    assert judge_control.main(["--resume"]) == 0
    assert _control()["paused"] == {"BOOL": False}
    capsys.readouterr()
    assert judge_control.main(["--daily-cap", "-1"]) == 2
    assert judge_control.main(["--pause", "--member", "m", "--session", "s"]) == 2
    assert judge_control.main(["--show", "--member", "m"]) == 2
    with pytest.raises(SystemExit):
        judge_control.main(["--pause", "--resume"])


def test_judge_cancel_then_show_until_ready_for_withdrawal(worker_job, capsys):
    member, sid, manifest, _frozen, _job, t0 = worker_job
    u = _unit(manifest, 0)
    _start(member, sid, u, "nova", 1, 1, "initial", me="w1", epoch=1, now=t0)
    args = ["--member", member, "--session", sid]
    assert judge_cancel.main(args) == 0  # report only
    assert "--apply" in capsys.readouterr().out
    assert get_job(member, sid)["state"] == s("running")
    assert judge_cancel.main([*args, "--apply"]) == 0
    out = capsys.readouterr().out
    assert "cancelled" in out and "탈퇴 준비  아직" in out  # the lease has not expired yet
    assert get_job(member, sid)["end_reason"] == s("cancelled")
    assert judge_cancel.main([*args, "--apply"]) == 0  # already ended: left alone
    assert "이미 끝난 JOB" in capsys.readouterr().out
    summary = judge_control.session_summary(member, sid, t0 + timedelta(seconds=10))
    assert summary["calls_by_status"] == {"started": 1} and not summary["ready_for_withdrawal"]
    ready = judge_control.session_summary(member, sid, t0 + timedelta(seconds=200))
    assert ready["ready_for_withdrawal"] and ready["started_by_epoch"] == {1: 1}
    assert judge_cancel.main(["--member", member, "--session", str(uuid4())]) == 1
    # Counts, states and times only: never a model answer or participant text.
    assert judge_control.main(["--show", *args]) == 0
    out = capsys.readouterr().out
    assert "CALL      1개" in out and "judgment" not in out
