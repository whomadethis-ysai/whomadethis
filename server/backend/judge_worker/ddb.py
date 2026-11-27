"""DynamoDB outcomes for the shell (draft sections 1, 4): every write ends as Ok, CondFailed(i)
(a ConditionalCheckFailed, item i of the transaction), Conflict (TransactionConflict or
throttling still there after the jittered retries) or Ambiguous (a timeout or 5xx: the write may
or may not have landed; the caller reads the item to decide). `classify_loss` reads the JOB after
a failed condition on it."""

from __future__ import annotations

import random
from dataclasses import dataclass
from datetime import datetime
from typing import Any

from botocore.exceptions import (
    BotoCoreError,
    ClientError,
    ConnectTimeoutError,
    EndpointConnectionError,
)

from app.judge_job import get_job
from app.store import get_client, iso, s, table
from judge_worker.clock import Clock

# Cancellation reasons and error codes that mean "try again": nothing was written.
RETRY_REASONS = frozenset(
    {
        "TransactionConflict",
        "ThrottlingError",
        "ProvisionedThroughputExceeded",
        "RequestLimitExceeded",
    }
)
RETRY_ERRORS = frozenset(
    {
        "TransactionConflictException",
        "ThrottlingException",
        "ProvisionedThroughputExceededException",
        "RequestLimitExceeded",
        "TransactionInProgressException",
    }
)
COND_ERRORS = frozenset({"ConditionalCheckFailedException"})
CONFLICT_BUDGET_SEC = 3.0  # draft 3C: a conflict not resolved in 3 s answers retry_later


@dataclass(frozen=True)
class Ok:
    value: Any = None


@dataclass(frozen=True)
class CondFailed:
    index: int
    codes: tuple[str, ...] = ()


@dataclass(frozen=True)
class Conflict:
    pass


@dataclass(frozen=True)
class Ambiguous:
    error: str


Outcome = Ok | CondFailed | Conflict | Ambiguous


def _classify(exc: Exception) -> Outcome | None:
    """An outcome for a failed request, or None to retry it."""
    if isinstance(exc, ClientError):
        error = exc.response.get("Error", {})
        code = error.get("Code", "")
        if code == "TransactionCanceledException":
            reasons = tuple(
                r.get("Code", "None") for r in exc.response.get("CancellationReasons", [])
            )
            for i, reason in enumerate(reasons):
                if reason == "ConditionalCheckFailed":
                    return CondFailed(i, reasons)
            if any(reason in RETRY_REASONS for reason in reasons):
                return None
            return Ambiguous(code)
        if code in COND_ERRORS:
            return CondFailed(0, (code,))
        if code in RETRY_ERRORS:
            return None
        status = exc.response.get("ResponseMetadata", {}).get("HTTPStatusCode", 0)
        if status >= 500:
            return Ambiguous(code or str(status))
        raise exc
    if isinstance(exc, (ConnectTimeoutError, EndpointConnectionError)):
        return None  # never reached the service
    if isinstance(exc, BotoCoreError):
        return Ambiguous(type(exc).__name__)
    raise exc


def _run(call, *, clock: Clock, budget_sec: float) -> Outcome:
    started = clock.mono()
    attempt = 0
    while True:
        try:
            return Ok(call())
        except Exception as exc:  # noqa: BLE001 - classified below, others re-raised
            outcome = _classify(exc)
        if outcome is not None:
            return outcome
        attempt += 1
        pause = min(0.8, 0.05 * 2**attempt) * random.uniform(0.5, 1.5)
        if clock.mono() + pause - started > budget_sec:
            return Conflict()
        clock.sleep(pause)


def transact(
    items: list[dict], *, clock: Clock, budget_sec: float = CONFLICT_BUDGET_SEC
) -> Outcome:
    return _run(
        lambda: get_client().transact_write_items(TransactItems=items),
        clock=clock,
        budget_sec=budget_sec,
    )


def update(kwargs: dict, *, clock: Clock, budget_sec: float = CONFLICT_BUDGET_SEC) -> Outcome:
    """update_item; Ok carries Attributes (claim_request asks ALL_NEW)."""
    return _run(
        lambda: get_client().update_item(**kwargs).get("Attributes"),
        clock=clock,
        budget_sec=budget_sec,
    )


LOSSES = (
    "withdrawn",  # the JOB is gone (withdraw_member)
    "cancelled",  # closed(cancelled) by scripts.judge_cancel
    "deadline_closed",  # closed for any other reason (deadline, worker_disabled, own close)
    "already_published",
    "published_by_me",  # published with this result_sha256 (an ambiguous publish that landed)
    "lost",  # another owner or epoch, or the lease ran out
    "held",  # still ours: the failed condition was not about the lease
)


def classify_loss(
    member: str, sid: str, *, me: str, epoch: int, now: datetime, result_sha256: str | None = None
) -> str:
    """Why a condition on the JOB failed (draft section 4 classify_loss), from a fresh read."""
    job = get_job(member, sid)
    if job is None:
        return "withdrawn"
    state = job["state"]["S"]
    if state == "closed":
        return (
            "cancelled" if job.get("end_reason", {}).get("S") == "cancelled" else "deadline_closed"
        )
    if state == "published":
        mine = result_sha256 and job.get("result_sha256", {}).get("S") == result_sha256
        return "published_by_me" if mine else "already_published"
    if (
        state == "running"
        and job.get("lease_owner", {}).get("S") == me
        and int(job.get("lease_epoch", {}).get("N", "0")) == epoch
        and job.get("lease_until", {}).get("S", "") > iso(now)
    ):
        return "held"
    return "lost"


def get_call_item(member: str, sid: str, item_key: dict) -> dict | None:
    return get_client().get_item(TableName=table(), Key=item_key, ConsistentRead=True).get("Item")


def list_attempts(member: str, sid: str) -> list[dict]:
    """The JOB's ATTEMPT items in epoch order (ConsistentRead, all pages)."""
    from app.judge_job import job_pk

    kwargs: dict[str, Any] = {
        "TableName": table(),
        "KeyConditionExpression": "PK = :pk AND begins_with(SK, :a)",
        "ExpressionAttributeValues": {":pk": s(job_pk(member, sid)), ":a": s("ATTEMPT#")},
        "ConsistentRead": True,
    }
    items: list[dict] = []
    while True:
        page = get_client().query(**kwargs)
        items.extend(page.get("Items", []))
        if "LastEvaluatedKey" not in page:
            return items
        kwargs["ExclusiveStartKey"] = page["LastEvaluatedKey"]
