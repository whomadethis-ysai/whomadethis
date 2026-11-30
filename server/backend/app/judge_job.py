"""Automatic Judge JOB and the participant's wait (results UI -judge-ab-v7, contract 2.28.0;
the worker shell's builders, contract 2.29.0).

Items (one module owns the layout; issue #83 design, 2nd edition, section 1.1):

  PK JW#<member>#<sid>  SK JOB                          the job. The API creates it inside the
                                                         POST /chapters freeze transaction and
                                                         closes it at the deadline (settle_job);
                                                         the worker claims, renews and publishes
  PK JW#<member>#<sid>  SK ATTEMPT#<epoch:04d>           one lease (worker)
  PK JW#<member>#<sid>  SK CALL#<unit>#<model>#<repeat>#<try>   one paid call (worker; fields
                                                         below, call_start_items/call_finish_items)
  PK JUDGEQ#study       SK <deadline_at>#<sid>           queue pointer, only when worker_expected
                                                         (API puts it, API or worker deletes it)
  PK JUDGECTL#study     SK CONTROL                       pause switch and daily spend: `paused`,
                                                         `daily_cap_usd`, `reserved_usd_<UTC
                                                         yyyymmdd>` (scripts.judge_control,
                                                         worker control_reserve_item)
  PK M#<member>         SK S#<sid>#JUDGE#WAIT            the participant's wait record (API only;
                                                         export judge_disclosure.json "WAIT")
  blob blobs/judge/<member>/<sid>/...                    a CALL's raw model answer, when the worker
                                                         keeps it as a blob (CALL `*_s3_key`;
                                                         call_blob_prefix). scripts.withdraw_member
                                                         deletes a JW# item's blob only under it
                                                         (a CALL end refuses any other `*_key`)

JOB/CALL/ATTEMPT live outside M# so the worker role never needs Update or Delete on participant
partitions. Every time is app.store.iso() (UTC, ms, fixed width) and compared as a string.

CALL (issue #83 lead decisions D02 and D05). A slot is (unit, model, repeat): 2 models x 2 repeats
per Chapter unit. `try` counts from 1 across lease epochs and never exceeds SLOT_MAX_TRIES (2, the
first try included). `round` is "initial" (the four first evaluations of every unit and their
technical retry) or "extra" (the one extra round: after every initial slot of a unit has ended
with no validated evaluation, each of its slots that still has a try left - one try used, so no
technical retry yet - gets try 2 with round="extra", invalid format/citation answers included;
`extra_round_slots`). Extra calls keep the same deadline, budget and fencing, and the JOB is
still published once (all allowed tries done, or publish_cutoff).
`status` is "started" from the fenced Put until the fenced finish, then one of CALL_END_STATUSES,
or "late_after_lease_loss" (a finish after the lease was lost). `status = "succeeded"`
(VALIDATED_STATUS) is THE marker of a validated evaluation: the worker writes it only after the
Runner validated the answer (schema and citations) and sealed its `judgment`, in the fenced
finish transaction. Progress counts it and nothing else.

The participant never learns the arm, the scores or whether the Judge succeeded: the wait answer
is {"status": "waiting", "deadline_at", "progress_percent"} or {"status": "done"}, the same bytes
for A and B in the same JOB and CALL state. progress_percent = round_half_up(100*C/(N+1)), capped
at 99: C = distinct units with a VALIDATED_STATUS CALL, N = the JOB's frozen `chapters` (D05). It
reveals success coverage only indirectly (accepted as part of the v7 condition, AGENTS.md 7.5); no
scores, models, slots or failures. ready/closed and the close reason stay in the WAIT record.

Worker side: `claim_request`, `heartbeat_request`, `release_request` and `publish_transaction`
build the conditional writes of design sections 2 and 3.4, and `call_item_key`,
`attempt_item_key`, `control_item_key` name the worker's other items. They live here so the item
layout and the fencing rule are in one place and tested against DynamoDB Local; ONLY the worker
shell (server/backend/judge_worker, contract 2.29.0) sends them. The API never calls them, except
that POST /judge-preparation reads the CALL items for progress. `call_start_items` and
`call_finish_items` are the CALL halves of the paid-call transactions (design 2.2-1, 2.2-2); the
worker adds `control_reserve_item` (the day's spend, atomically) to the start.

Worker shell builders (contract 2.29.0, shell design draft sections 2-7): `list_calls`,
`queue_candidates` / `queue_stale` (reads), `attempt_start_items` / `attempt_end_request` (the
ATTEMPT of one lease), `control_reserve_item`, `close_job_items` (the worker's free close:
no_success / job_failed), `cancel_job_items` (scripts.judge_cancel), `call_unknown_billing_items`
(a CALL an earlier epoch left started) and `call_cost_reconcile_items` (a call that ended after
its JOB was closed or published: usage only, #83 lead decision 11/27). Every JW# write is one of
a fencing transaction, an `attribute_exists` update, or an `attribute_not_exists` Put in the same
transaction as a fencing check, so nothing recreates a withdrawn partition. A reply that comes
after the shell sent `stop` while it still holds the lease is not dropped: the shell keeps the
raw answer (blobs.put_json_new) and finishes that CALL with call_finish_items(status
"unknown_billing", fields after_stop=true + usage), never calling the model again, so the next
lease can reuse the record (the shell's pluggable on_reply_after_stop hook). call_late_request is
only for a lease that was lost while the JOB stays open; the worker sends it as `call_late_items`
(with a ConditionCheck that the JOB is still open, so a JOB cancelled after the loss gets
nothing).
"""

from __future__ import annotations

import hashlib
import re
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from decimal import Decimal, InvalidOperation
from typing import Any, Literal

from app.chapter_study import INDEPENDENT_JUDGE_UI_VERSION_V7
from app.config import get_settings
from app.store import (
    cancel_codes,
    canonical_json,
    get_client,
    is_cancelled,
    iso,
    key,
    n,
    now_dt,
    opt_s,
    s,
    table,
)

METHOD = "judge-v1-2x2"
# The B6 Evidence Packet (vendored judge_worker/bottom_up) with the P-noexample prompt, 2 models
# x 2 repeats like V1 (#106 decision 11/29). A JOB names one method; settings.judge_method picks it
# at the freeze, and a worker leases only a JOB whose method it supports.
METHOD_B6 = "judge-b6-pnoexample-2x2"
SUPPORTED_METHODS = (METHOD, METHOD_B6)
DEADLINE_POLICY = "frozen-plus-fixed-v1"
JOB_SK = "JOB"
QUEUE_PK = "JUDGEQ#study"
CONTROL_PK = "JUDGECTL#study"
CONTROL_SK = "CONTROL"
# Blob root of the worker's raw answers (under blobs/ like the AI texts, so the task role's
# blobs/* grant covers it). judge_worker.calls.raw_key writes under it.
CALL_BLOB_ROOT = "blobs/judge/"
OPEN_STATES = ("queued", "running")
# JOB end_reason values (design 1.1). The API writes only deadline / worker_disabled.
END_REASONS = (
    "complete",
    "partial",
    "deadline",
    "no_success",
    "job_failed",
    "cancelled",
    "worker_disabled",
)
CLOSE_REASONS = ("deadline", "no_success", "job_failed", "worker_disabled", "cancelled")
MODEL_KEYS = ("nova", "deepseek")
# Worker defaults (design 2, 1.3). The worker reads its own settings; these name the rule.
LEASE_SEC = 120
MAX_ATTEMPTS = 3
CALL_MARGIN_SEC = 80  # call worst case 65 s + publish 15 s
PUBLISH_MARGIN_SEC = 15
REPEATS = (1, 2)
SLOT_MAX_TRIES = 2  # per slot, the first try included (D02)
CALL_ROUNDS = ("initial", "extra")
VALIDATED_STATUS = "succeeded"
CALL_END_STATUSES = (
    VALIDATED_STATUS,
    "failed",
    "timeout",
    "invalid_response",
    "unknown_billing",
)
LATE_STATUS = "late_after_lease_loss"
PROGRESS_CAP = 99  # 100 only with "done" (the client shows it)
# Worker shell timeline (shell design draft section 3; provisional until the paid run, M6).
# The shell claims only while the deadline is more than CLAIM_MARGIN_SEC away (the server
# allows CALL_MARGIN_SEC), and sends the Runner `stop` STOP_MARGIN_SEC before the deadline.
CLAIM_MARGIN_SEC = 85
STOP_MARGIN_SEC = 22
# Spend rules (design section 5). Decimal only, never float. The daily cap is in UTC days.
# These are the defaults; the worker task definition may set others up to the ceilings below
# (JUDGE_SESSION_BUDGET_USD, JUDGE_DAILY_CAP_USD; judge_worker/config.py).
SESSION_BUDGET_USD = Decimal("1.00")
DAILY_CAP_USD = Decimal("30")
SESSION_BUDGET_MAX_USD = Decimal("10")
DAILY_CAP_MAX_USD = Decimal("100")
# Converse calls in flight per model for one session (the Runner's lanes, ipc-v1 `start`). The
# shell runs len(MODEL_KEYS) x this many converse threads. JUDGE_PER_MODEL_CONCURRENCY sets it.
PER_MODEL_CONCURRENCY = 2
PER_MODEL_CONCURRENCY_MAX = 8
# ATTEMPT#<epoch> `outcome` (attempt_end_request): how one lease ended.
ATTEMPT_OUTCOMES = (
    "published",
    "no_success",
    "job_failed",
    "deadline",
    "cancelled",
    "lost_lease",
    "released",
    "runner_crash",
)
CLAIM_KINDS = ("first", "released", "expired")
# A worker's own end of a JOB without a RESULT (close_job_items). settle_job writes deadline /
# worker_disabled and scripts.judge_cancel writes cancelled.
WORKER_CLOSE_REASONS = ("no_success", "job_failed")
# The only CALL fields call_cost_reconcile_items may write: usage and the raw answer's place.
CALL_COST_FIELDS = frozenset(
    {
        "usage",
        "input_tokens",
        "output_tokens",
        "bedrock_request_id",
        "raw_response_s3_key",
        "raw_response_sha256",
    }
)


class JobConflict(Exception):
    """settle_job's close collided with another transaction on the JOB (TransactionConflict).
    Nothing was written. The API answers 503 retry_later; the worker retries next cycle."""


# --- keys -------------------------------------------------------------------------------


def job_pk(member_id: str, sid: str) -> str:
    return f"JW#{member_id}#{sid}"


def job_item_key(member_id: str, sid: str) -> dict:
    return {"PK": s(job_pk(member_id, sid)), "SK": s(JOB_SK)}


def queue_item_key(deadline_at: str, sid: str) -> dict:
    return {"PK": s(QUEUE_PK), "SK": s(f"{deadline_at}#{sid}")}


def attempt_item_key(member_id: str, sid: str, epoch: int) -> dict:
    if epoch < 1:
        raise ValueError("lease epochs start at 1")
    return {"PK": s(job_pk(member_id, sid)), "SK": s(f"ATTEMPT#{epoch:04d}")}


def call_item_key(
    member_id: str, sid: str, unit_id: str, model_key: str, repeat_index: int, try_: int
) -> dict:
    if (
        model_key not in MODEL_KEYS
        or repeat_index not in REPEATS
        or not 1 <= try_ <= SLOT_MAX_TRIES
        or not unit_id
        or "#" in unit_id
    ):
        raise ValueError("invalid Judge call slot")
    return {
        "PK": s(job_pk(member_id, sid)),
        "SK": s(f"CALL#{unit_id}#{model_key}#{repeat_index}#{try_}"),
    }


def call_blob_prefix(member_id: str, sid: str) -> str:
    """Every blob a JW#<member>#<sid> item refers to lives under this prefix."""
    return f"{CALL_BLOB_ROOT}{member_id}/{sid}/"


def control_item_key() -> dict:
    return {"PK": s(CONTROL_PK), "SK": s(CONTROL_SK)}


def wait_sk(sid: str) -> str:
    return f"S#{sid}#JUDGE#WAIT"


# --- which sessions get a JOB --------------------------------------------------------------


def is_wait_session(meta: dict) -> bool:
    """A -judge-ab-v7 session with an active disclosure consent and an A/B arm."""
    from app.judge_disclosure import active_disclosure  # routes.chapters imports this module

    return (
        opt_s(meta, "results_ui_version") == INDEPENDENT_JUDGE_UI_VERSION_V7
        and active_disclosure(meta)
        and opt_s(meta, "judge_arm") in ("A", "B")
    )


def job_identity(
    member_id: str,
    sid: str,
    manifest_sha256: str,
    evidence_sha256: str,
    final_doc_sha256: str,
    method: str = METHOD,
) -> tuple[str, str]:
    """(job_key, run_id). run_id is fixed per JOB, so independent call ids do not depend on the
    lease epoch (design 3.1). The method is part of the key: a V1 JOB keeps its bytes."""
    job_key = hashlib.sha256(
        canonical_json(
            {
                "evidence_sha256": evidence_sha256,
                "final_doc_sha256": final_doc_sha256,
                "manifest_sha256": manifest_sha256,
                "member": member_id,
                "method": method,
                "sid": sid,
            }
        ).encode("utf-8")
    ).hexdigest()
    return job_key, f"jw-{job_key[:24]}"


def freeze_items(
    member_id: str,
    sid: str,
    meta: dict,
    *,
    manifest_sha256: str,
    evidence_sha256: str,
    chapters: int,
    frozen_at: datetime,
) -> list[dict]:
    """TransactItems to add to the POST /chapters freeze transaction: the JOB and, when the
    worker queue is enabled, its pointer. Nothing for any other session (bytes as before)."""
    if not is_wait_session(meta):
        return []
    settings = get_settings()
    final_doc_sha256 = meta["final_doc_sha256"]["S"]
    method = settings.judge_method
    if method not in SUPPORTED_METHODS:
        raise ValueError(f"unknown Judge method {method!r}")
    job_key, run_id = job_identity(
        member_id, sid, manifest_sha256, evidence_sha256, final_doc_sha256, method
    )
    deadline_at = iso(frozen_at + timedelta(seconds=settings.judge_deadline_sec))
    # The queue takes the JOB only when it is on and, in the study while
    # JUDGE_ENQUEUE_TEST_ONLY, only for a test session (META is_test): a participant session
    # never reaches the worker before v7 opens to participants (it closes worker_disabled).
    worker_expected = settings.judge_enqueue_allowed(
        is_test=meta.get("is_test", {}).get("BOOL", False)
    )
    job = {
        **job_item_key(member_id, sid),
        "member": s(member_id),
        "sid": s(sid),
        "state": s("queued"),
        "worker_expected": {"BOOL": worker_expected},
        "job_key": s(job_key),
        "run_id": s(run_id),
        "method": s(method),
        "manifest_sha256": s(manifest_sha256),
        "evidence_sha256": s(evidence_sha256),
        "final_doc_sha256": s(final_doc_sha256),
        "frozen_at": s(iso(frozen_at)),
        "deadline_at": s(deadline_at),
        "deadline_sec": n(settings.judge_deadline_sec),
        "deadline_policy": s(DEADLINE_POLICY),
        "chapters": n(chapters),
        "attempts": n(0),
        "handoffs": n(0),
        "lease_epoch": n(0),
        "created_at": s(iso(frozen_at)),
        "server_git_sha": s(settings.server_git_sha),
    }
    items: list[dict] = [
        {
            "Put": {
                "TableName": table(),
                "Item": job,
                "ConditionExpression": "attribute_not_exists(PK)",
            }
        }
    ]
    if worker_expected:
        items.append(
            {
                "Put": {
                    "TableName": table(),
                    "Item": {
                        **queue_item_key(deadline_at, sid),
                        "member": s(member_id),
                        "sid": s(sid),
                    },
                    "ConditionExpression": "attribute_not_exists(PK)",
                }
            }
        )
    return items


# --- settle_job: one rule for the API and the worker ------------------------------------


@dataclass(frozen=True)
class JobView:
    state: Literal["not_enqueued", "waiting", "published", "closed"]
    deadline_at: str | None = None
    end_reason: str | None = None
    chapters: int | None = None  # N, the JOB's frozen Chapter count (waiting views only)
    validated: int = 0  # C, len(JOB.validated_units) in the same read (waiting views only)

    @property
    def waiting(self) -> bool:
        return self.state == "waiting"

    def participant(self) -> dict:
        """POST /judge-preparation body: identical for A and B in the same JOB state. Waiting
        carries progress_percent from C and N of this one JOB read; done has none."""
        if self.waiting:
            if self.chapters is None:
                raise ValueError("a waiting Judge JOB without its Chapter count")
            return {
                "status": "waiting",
                "deadline_at": self.deadline_at,
                "progress_percent": progress_percent(self.validated, self.chapters),
            }
        return {"status": "done"}


def get_job(member_id: str, sid: str) -> dict | None:
    return (
        get_client()
        .get_item(TableName=table(), Key=job_item_key(member_id, sid), ConsistentRead=True)
        .get("Item")
    )


def _view(job: dict | None) -> JobView:
    if job is None:
        return JobView("not_enqueued")
    state = job["state"]["S"]
    deadline = opt_s(job, "deadline_at")
    if state in OPEN_STATES:
        chapters = int(job["chapters"]["N"]) if "chapters" in job else None
        validated = len(job.get("validated_units", {}).get("SS", []))
        return JobView("waiting", deadline, chapters=chapters, validated=validated)
    if state not in ("published", "closed"):
        raise RuntimeError(f"unknown Judge JOB state {state!r}")
    return JobView(state, deadline, opt_s(job, "end_reason"))  # type: ignore[arg-type]


def settle_job(member_id: str, sid: str, now: datetime | None = None) -> JobView:
    """Read the JOB (ConsistentRead) and, once its deadline has passed while it is still
    queued/running, close it as closed(deadline | worker_disabled) and delete its queue pointer
    in one conditional transaction. The first terminal write wins: a publish that landed first
    makes the close fail its condition, and the JOB is read again."""
    job = get_job(member_id, sid)
    view = _view(job)
    if not view.waiting or job is None:
        return view
    now_s = iso(now or now_dt())
    if now_s < view.deadline_at:  # type: ignore[operator]
        return view
    worker_expected = job.get("worker_expected", {}).get("BOOL", False)
    items: list[dict] = [
        {
            "Update": {
                "TableName": table(),
                "Key": job_item_key(member_id, sid),
                "UpdateExpression": "SET #state = :closed, end_reason = :reason, ended_at = :now",
                "ConditionExpression": "#state IN (:queued, :running)",
                "ExpressionAttributeNames": {"#state": "state"},
                "ExpressionAttributeValues": {
                    ":closed": s("closed"),
                    ":reason": s("deadline" if worker_expected else "worker_disabled"),
                    ":now": s(now_s),
                    ":queued": s("queued"),
                    ":running": s("running"),
                },
            }
        }
    ]
    if worker_expected:
        items.append(
            {
                "Delete": {
                    "TableName": table(),
                    "Key": queue_item_key(job["deadline_at"]["S"], sid),
                }
            }
        )
    try:
        get_client().transact_write_items(TransactItems=items)
    except Exception as exc:
        if not is_cancelled(exc):
            raise
        codes = cancel_codes(exc)
        if codes and codes[0] == "ConditionalCheckFailed":
            return _view(get_job(member_id, sid))  # ended by someone else first
        if "TransactionConflict" in codes:
            raise JobConflict from exc
        raise
    return _view(get_job(member_id, sid))


# --- progress (D05) --------------------------------------------------------------------------


def progress_percent(validated_units: int, chapters: int) -> int:
    """round(100*C/(N+1)) with halves rounded up (not Python's banker's rounding; the SDK mock's
    judgeProgressPercent is the same integer formula), C clamped to 0..N, capped at PROGRESS_CAP."""
    if chapters < 1:
        raise ValueError("a JOB has at least one Chapter")
    c = min(max(validated_units, 0), chapters)
    return min(PROGRESS_CAP, (200 * c + chapters + 1) // (2 * (chapters + 1)))


def validated_units(member_id: str, sid: str) -> set[str]:
    """Audit only (tests, analysis): units with at least one CALL in VALIDATED_STATUS, from a
    ConsistentRead Query of the JOB partition's CALL# range. The API never runs it per poll: it
    reads C as JOB.validated_units, which call_finish_items adds to in the same transaction that
    writes the validated CALL, so the two always agree."""
    db = get_client()
    units: set[str] = set()
    kwargs: dict[str, Any] = {
        "TableName": table(),
        "KeyConditionExpression": "PK = :pk AND begins_with(SK, :call)",
        "FilterExpression": "#status = :validated",
        "ProjectionExpression": "SK",
        "ExpressionAttributeNames": {"#status": "status"},
        "ExpressionAttributeValues": {
            ":pk": s(job_pk(member_id, sid)),
            ":call": s("CALL#"),
            ":validated": s(VALIDATED_STATUS),
        },
        "ConsistentRead": True,
    }
    while True:
        page = db.query(**kwargs)
        units.update(item["SK"]["S"].split("#")[1] for item in page.get("Items", []))
        if "LastEvaluatedKey" not in page:
            return units
        kwargs["ExclusiveStartKey"] = page["LastEvaluatedKey"]


def participant_answer(member_id: str, sid: str, view: JobView) -> dict:
    """The POST /judge-preparation body for this view (no extra read: C and N come with the JOB
    read settle_job already made, so the state and the progress are of one moment)."""
    return view.participant()


def require_judge_ready(member_id: str, sid: str, meta: dict) -> None:
    """GET /metrics at pre_done: a v7 session waits for its JOB (409 judge_preparing, no details,
    the same for A and B). Every other session passes unchanged."""
    from app.errors import ApiError

    if meta["status"]["S"] != "pre_done" or not is_wait_session(meta):
        return
    view = settle_for_api(member_id, sid)
    if view.waiting:
        raise ApiError(409, "judge_preparing", "the Judge preparation is still running")
    # The participant passes the gate here, at pre_done (this request reveals): a wait that
    # POST /judge-preparation started but never saw end (another tab, a direct navigation) gets
    # its end now, the same moment prep would have answered done. No WAIT is created here.
    record_wait(member_id, sid, view, only_started=True)


def settle_for_api(member_id: str, sid: str) -> JobView:
    from app.errors import ApiError

    try:
        return settle_job(member_id, sid)
    except JobConflict as exc:
        raise ApiError(503, "retry_later", "concurrent update, retry the same request") from exc


# --- the WAIT record (API only) --------------------------------------------------------------


def record_wait(
    member_id: str,
    sid: str,
    view: JobView,
    now: datetime | None = None,
    *,
    only_started: bool = False,
) -> None:
    """S#<sid>#JUDGE#WAIT (design 4.3): when the wait was first seen, and the first time it was
    done with the research outcome (ready = published, closed + close_reason). Written by
    POST /judge-preparation, and by the GET /metrics gate (only_started: the end of a wait prep
    already started, never a new record); never overwritten once the end is recorded."""
    if only_started and view.waiting:
        return
    db = get_client()
    now_s = iso(now or now_dt())
    item_key = key(member_id, wait_sk(sid))
    values: dict[str, Any] = {":now": s(now_s)}
    sets: list[str] = []
    if view.deadline_at is not None:
        sets.append("deadline_at = if_not_exists(deadline_at, :deadline)")
        values[":deadline"] = s(view.deadline_at)
    if view.waiting:
        sets[:0] = [
            "wait_started_at = if_not_exists(wait_started_at, :now)",
            "first_status = if_not_exists(first_status, :waiting)",
        ]
        values[":waiting"] = s("waiting")
        # Polled every second: write once. Every field here is if_not_exists, so a stale
        # (eventually consistent) read that misses the first write only repeats it harmlessly.
        seen = db.get_item(
            TableName=table(), Key=item_key, ProjectionExpression="wait_started_at, end_status"
        ).get("Item", {})
        if "wait_started_at" in seen or "end_status" in seen:
            return
        try:
            db.update_item(
                TableName=table(),
                Key=item_key,
                UpdateExpression="SET " + ", ".join(sets),
                # A stale "waiting" read that lands after a concurrent request recorded the end
                # must not add a start later than that end.
                ConditionExpression="attribute_not_exists(end_status)",
                ExpressionAttributeValues=values,
            )
        except db.exceptions.ConditionalCheckFailedException:
            pass
        return
    ready = view.state == "published"
    sets[:0] = [
        "first_status = if_not_exists(first_status, :done)",
        "wait_ended_at = :now",
        "end_status = :end",
    ]
    values.update({":done": s("done"), ":end": s("ready" if ready else "closed")})
    if not ready:
        sets.append("close_reason = :reason")
        values[":reason"] = s(view.end_reason or "not_enqueued")
    try:
        db.update_item(
            TableName=table(),
            Key=item_key,
            UpdateExpression="SET " + ", ".join(sets),
            ConditionExpression=(
                "attribute_exists(wait_started_at) AND attribute_not_exists(end_status)"
                if only_started
                else "attribute_not_exists(end_status)"
            ),
            ExpressionAttributeValues=values,
        )
    except db.exceptions.ConditionalCheckFailedException:
        pass  # the first end stays (or, from the gate, no wait was started)


# --- worker side: request builders (sent only by the worker shell, never by the API) ---------

FENCING = "#state = :running AND lease_owner = :me AND lease_epoch = :epoch AND lease_until > :now"


def fencing_values(me: str, epoch: int, now: datetime) -> dict:
    return {":running": s("running"), ":me": s(me), ":epoch": n(epoch), ":now": s(iso(now))}


ClaimKind = Literal["first", "released", "expired"]


def claim_request(
    member_id: str,
    sid: str,
    kind: ClaimKind,
    *,
    me: str,
    now: datetime,
    authorization_id: str,
    lease_sec: int = LEASE_SEC,
    max_attempts: int = MAX_ATTEMPTS,
    call_margin_sec: int = CALL_MARGIN_SEC,
) -> dict:
    """UpdateItem kwargs for claiming the JOB (design 2): (a) first, (b) after a clean release,
    (c) after the lease expired. Every claim needs worker_expected and a deadline that still
    leaves room for a call; the epoch grows by one each time. ReturnValues ALL_NEW."""
    values: dict[str, Any] = {
        ":true": {"BOOL": True},
        ":call_now": s(iso(now + timedelta(seconds=call_margin_sec))),
        ":running": s("running"),
        ":one": n(1),
        ":me": s(me),
        ":until": s(iso(now + timedelta(seconds=lease_sec))),
        ":auth": s(authorization_id),
    }
    common_set = (
        "lease_owner = :me, lease_until = :until, lease_epoch = lease_epoch + :one, "
        "authorization_id = :auth"
    )
    # Every claim leaves released=false: a lease taken over after expiry must not stay open to a
    # (b) claim, and a clean release is claimed only by (b) (handoffs, not attempts; design 2).
    values[":false"] = {"BOOL": False}
    if kind == "first":
        condition = "#state = :queued AND attempts < :max"
        update = (
            "SET #state = :running, released = :false, attempts = attempts + :one, " + common_set
        )
        values.update({":queued": s("queued"), ":max": n(max_attempts)})
    elif kind == "released":
        condition = "#state = :running AND released = :true"
        update = "SET released = :false, handoffs = handoffs + :one, " + common_set
    elif kind == "expired":
        condition = (
            "#state = :running AND lease_until < :now AND attempts < :max AND "
            "(attribute_not_exists(released) OR released = :false)"
        )
        update = "SET released = :false, attempts = attempts + :one, " + common_set
        values.update({":now": s(iso(now)), ":max": n(max_attempts)})
    else:
        raise ValueError(f"unknown claim kind {kind!r}")
    return {
        "TableName": table(),
        "Key": job_item_key(member_id, sid),
        "UpdateExpression": update,
        "ConditionExpression": "worker_expected = :true AND deadline_at > :call_now AND "
        + condition,
        "ExpressionAttributeNames": {"#state": "state"},
        "ExpressionAttributeValues": values,
        "ReturnValues": "ALL_NEW",
    }


def heartbeat_request(
    member_id: str, sid: str, *, me: str, epoch: int, now: datetime, lease_sec: int = LEASE_SEC
) -> dict:
    return {
        "TableName": table(),
        "Key": job_item_key(member_id, sid),
        "UpdateExpression": "SET lease_until = :until",
        "ConditionExpression": FENCING,
        "ExpressionAttributeNames": {"#state": "state"},
        "ExpressionAttributeValues": {
            **fencing_values(me, epoch, now),
            ":until": s(iso(now + timedelta(seconds=lease_sec))),
        },
    }


def release_request(member_id: str, sid: str, *, me: str, epoch: int, now: datetime) -> dict:
    """Clean hand-off on SIGTERM: the next task claims with kind "released" (handoffs + 1)."""
    return {
        "TableName": table(),
        "Key": job_item_key(member_id, sid),
        "UpdateExpression": "SET released = :true, lease_until = :now",
        "ConditionExpression": FENCING,
        "ExpressionAttributeNames": {"#state": "state"},
        "ExpressionAttributeValues": {**fencing_values(me, epoch, now), ":true": {"BOOL": True}},
    }


def publish_transaction(
    job: dict,
    *,
    me: str,
    epoch: int,
    now: datetime,
    result_item: dict,
    result_sha256: str,
    end_reason: Literal["complete", "partial"],
) -> list[dict]:
    """TransactItems of the single publish (design 3.4): the JOB becomes published only while
    this worker holds the lease and the deadline has not passed, the RESULT is put once, and the
    queue pointer goes. A JOB closed first (settle_job, judge_cancel) fails the condition."""
    member_id, sid = job["member"]["S"], job["sid"]["S"]
    if result_item["PK"]["S"] != f"M#{member_id}" or result_item["SK"]["S"] != (
        f"S#{sid}#JUDGE#RESULT"
    ):
        raise ValueError("the RESULT item must belong to the JOB's session")
    now_s = iso(now)
    items = [
        {
            "Update": {
                "TableName": table(),
                "Key": job_item_key(member_id, sid),
                "UpdateExpression": "SET #state = :published, ended_at = :now, "
                "end_reason = :reason, result_sha256 = :result",
                "ConditionExpression": FENCING + " AND deadline_at > :now",
                "ExpressionAttributeNames": {"#state": "state"},
                "ExpressionAttributeValues": {
                    **fencing_values(me, epoch, now),
                    ":published": s("published"),
                    ":reason": s(end_reason),
                    ":result": s(result_sha256),
                    ":now": s(now_s),
                },
            }
        },
        {
            "Put": {
                "TableName": table(),
                "Item": result_item,
                "ConditionExpression": "attribute_not_exists(SK)",
            }
        },
    ]
    if job.get("worker_expected", {}).get("BOOL", False):
        items.append(
            {
                "Delete": {
                    "TableName": table(),
                    "Key": queue_item_key(job["deadline_at"]["S"], sid),
                }
            }
        )
    return items


# --- worker side: CALL writes (D02, D05) ------------------------------------------------------


def _fenced_job_check(member_id: str, sid: str, me: str, epoch: int, now: datetime) -> dict:
    return {
        "ConditionCheck": {
            "TableName": table(),
            "Key": job_item_key(member_id, sid),
            "ConditionExpression": FENCING,
            "ExpressionAttributeNames": {"#state": "state"},
            "ExpressionAttributeValues": fencing_values(me, epoch, now),
        }
    }


CallRound = Literal["initial", "extra"]


def call_start_items(
    member_id: str,
    sid: str,
    unit_id: str,
    model_key: str,
    repeat_index: int,
    try_: int,
    round_: CallRound,
    *,
    me: str,
    epoch: int,
    now: datetime,
    attempt_id: str,
    independent_call_id: str,
    packet_sha256: str,
    reserved_usd: str,
    call_margin_sec: int = CALL_MARGIN_SEC,
    wire_sha256: str | None = None,
) -> list[dict]:
    """The CALL part of the paid-call start (design 2.2-1): a fencing check that also needs room
    for a whole call before the deadline, and the Put of CALL (status "started") once per
    (slot, try). The worker appends its CONTROL spend update and calls the model only if all of it
    commits. An extra-round call is always the slot's second and last try (D02). A B6 CALL also
    pins the SHA-256 of the exact wire it sends (`wire_sha256`); a V1 CALL has no such attribute."""
    if round_ not in CALL_ROUNDS:
        raise ValueError(f"unknown Judge call round {round_!r}")
    if round_ == "extra" and try_ != SLOT_MAX_TRIES:
        raise ValueError("an extra-round call is the slot's second try")
    item_key = call_item_key(member_id, sid, unit_id, model_key, repeat_index, try_)
    check = _fenced_job_check(member_id, sid, me, epoch, now)
    check["ConditionCheck"]["ConditionExpression"] += " AND deadline_at > :call_now"
    check["ConditionCheck"]["ExpressionAttributeValues"][":call_now"] = s(
        iso(now + timedelta(seconds=call_margin_sec))
    )
    return [
        check,
        {
            "Put": {
                "TableName": table(),
                "Item": {
                    **item_key,
                    "unit_id": s(unit_id),
                    "model_key": s(model_key),
                    "repeat_index": n(repeat_index),
                    "try": n(try_),
                    "round": s(round_),
                    "status": s("started"),
                    "attempt_epoch": n(epoch),
                    "attempt_id": s(attempt_id),
                    "independent_call_id": s(independent_call_id),
                    "packet_sha256": s(packet_sha256),
                    "reserved_usd": {"N": reserved_usd},
                    "started_at": s(iso(now)),
                    **({} if wire_sha256 is None else {"wire_sha256": s(wire_sha256)}),
                },
                "ConditionExpression": "attribute_not_exists(SK)",
            }
        },
    ]


# CALL attributes call_start_items owns: a finish or late write never changes them.
CALL_FIXED_FIELDS = frozenset(
    {
        "PK",
        "SK",
        "status",
        "finished_at",
        "round",
        "try",
        "attempt_epoch",
        "unit_id",
        "model_key",
        "repeat_index",
        "attempt_id",
        "independent_call_id",
        "packet_sha256",
        "wire_sha256",  # B6 CALLs only
        "reserved_usd",
        "started_at",
        "abandoned_by_epoch",  # call_unknown_billing_items
        "cost_reconciled_at",  # call_cost_reconcile_items
    }
)


def _checked_call_fields(member_id: str, sid: str, fields: dict[str, dict] | None) -> dict:
    """A copy of a caller's CALL `fields` after the two rules every CALL write keeps: no
    CALL_FIXED_FIELDS, and a blob reference is a `*_s3_key` under the session's
    call_blob_prefix (scripts.withdraw_member finds references by that name and deletes only
    under that prefix)."""
    extra = dict(fields or {})
    if CALL_FIXED_FIELDS & extra.keys():
        raise ValueError("fields cannot overwrite the CALL key, identity, status, round or try")
    own = call_blob_prefix(member_id, sid)
    for name, value in extra.items():
        if not name.endswith("_key"):
            continue
        ref = value.get("S", "")
        if (
            not name.endswith("_s3_key")
            or not ref.startswith(own)
            or ref == own
            or ".." in ref.split("/")
        ):
            raise ValueError(f"a CALL blob reference is a *_s3_key under {own}: {name}")
    return extra


def _call_end_update(
    member_id: str,
    sid: str,
    unit_id: str,
    model_key: str,
    repeat_index: int,
    try_: int,
    *,
    epoch: int,
    now: datetime,
    status: str,
    fields: dict[str, dict] | None,
    builder_fields: dict[str, dict] | None = None,
) -> dict:
    """Update of a started CALL of `epoch` to an end status. The condition keeps every end
    final: a validated CALL is never rewritten (so C never goes down). `builder_fields` are
    the calling builder's own markers (CALL_FIXED_FIELDS a caller's `fields` cannot set)."""
    extra = _checked_call_fields(member_id, sid, fields)
    extra.update(builder_fields or {})
    names = {"#status": "status"}
    values: dict[str, Any] = {
        ":status": s(status),
        ":finished": s(iso(now)),
        ":started": s("started"),
        ":epoch": n(epoch),
    }
    sets = ["#status = :status", "finished_at = :finished"]
    for i, (name, value) in enumerate(sorted(extra.items())):
        names[f"#f{i}"] = name
        values[f":f{i}"] = value
        sets.append(f"#f{i} = :f{i}")
    return {
        "TableName": table(),
        "Key": call_item_key(member_id, sid, unit_id, model_key, repeat_index, try_),
        "UpdateExpression": "SET " + ", ".join(sets),
        "ConditionExpression": "#status = :started AND attempt_epoch = :epoch",
        "ExpressionAttributeNames": names,
        "ExpressionAttributeValues": values,
    }


def call_finish_items(
    member_id: str,
    sid: str,
    unit_id: str,
    model_key: str,
    repeat_index: int,
    try_: int,
    *,
    me: str,
    epoch: int,
    now: datetime,
    status: str,
    fields: dict[str, dict] | None = None,
) -> list[dict]:
    """The fenced finish of a started call (design 2.2-2): status one of CALL_END_STATUSES plus
    finished_at and the typed `fields` (usage, cost, hashes, judgment, error). VALIDATED_STATUS
    needs the sealed `judgment`, and then the fencing on the JOB is an Update that adds the unit
    to JOB.validated_units (C of progress_percent) in the same transaction. If the JOB check
    fails the worker reads the JOB (classify_loss): a lost lease on a JOB still open gets
    call_late_request, a JOB closed or published gets call_cost_reconcile_items (usage only),
    a cancelled or withdrawn JOB gets nothing. None of them ever counts."""
    if status not in CALL_END_STATUSES:
        raise ValueError(f"not a finished Judge call status: {status!r}")
    if status == VALIDATED_STATUS and "S" not in (fields or {}).get("judgment", {}):
        raise ValueError("a validated call carries its sealed judgment")
    update = _call_end_update(
        member_id,
        sid,
        unit_id,
        model_key,
        repeat_index,
        try_,
        epoch=epoch,
        now=now,
        status=status,
        fields=fields,
    )
    job = _fenced_job_check(member_id, sid, me, epoch, now)
    if status == VALIDATED_STATUS:
        check = job["ConditionCheck"]
        check["UpdateExpression"] = "ADD validated_units :unit"
        check["ExpressionAttributeValues"][":unit"] = {"SS": [unit_id]}
        job = {"Update": check}
    return [job, {"Update": update}]


def call_late_request(
    member_id: str,
    sid: str,
    unit_id: str,
    model_key: str,
    repeat_index: int,
    try_: int,
    *,
    epoch: int,
    now: datetime,
    fields: dict[str, dict] | None = None,
) -> dict:
    """update_item kwargs: a call whose answer came after this worker lost the lease (another
    owner or epoch, the JOB still open) is recorded as LATE_STATUS (no fencing, it has no lease;
    the answer is never validated or published). Only a CALL still started by `epoch` can turn
    late, never an ended (validated) one. Lease loss only: after the JOB closed or was published
    the worker writes call_cost_reconcile_items instead (contract 2.29.0). The worker never sends
    this alone: call_late_items adds the JOB-open check (nothing after a cancel)."""
    return _call_end_update(
        member_id,
        sid,
        unit_id,
        model_key,
        repeat_index,
        try_,
        epoch=epoch,
        now=now,
        status=LATE_STATUS,
        fields=fields,
    )


def call_late_items(
    member_id: str,
    sid: str,
    unit_id: str,
    model_key: str,
    repeat_index: int,
    try_: int,
    *,
    epoch: int,
    now: datetime,
    fields: dict[str, dict] | None = None,
) -> list[dict]:
    """TransactItems the worker sends for a late call (#99 review P0): call_late_request plus a
    ConditionCheck that the JOB still exists and is open (queued or running). A JOB cancelled
    since the worker classified its loss (judge_cancel, which a withdrawal may follow) or closed
    or published meanwhile fails index 0 and nothing is written; the worker then reads the JOB
    again (cancelled or gone: nothing, closed or published: call_cost_reconcile_items)."""
    return [
        {
            "ConditionCheck": {
                "TableName": table(),
                "Key": job_item_key(member_id, sid),
                "ConditionExpression": "#state IN (:queued, :running)",
                "ExpressionAttributeNames": {"#state": "state"},
                "ExpressionAttributeValues": {":queued": s("queued"), ":running": s("running")},
            }
        },
        {
            "Update": call_late_request(
                member_id,
                sid,
                unit_id,
                model_key,
                repeat_index,
                try_,
                epoch=epoch,
                now=now,
                fields=fields,
            )
        },
    ]


SlotKey = tuple[str, str, int]  # (unit_id, model_key, repeat_index)


def extra_round_slots(calls: list[dict], unit_ids: list[str], epoch: int) -> list[SlotKey]:
    """D02: the slots to call once more, as round "extra", given every CALL item of the JOB, the
    plan's unit ids and the asking worker's lease epoch. The worker asks only after the initial
    round (first tries and their technical retries) has ended, and again after a takeover.

    A unit qualifies when each of its four slots has a CALL, no CALL of it is validated (either
    round) and none is still running. A CALL left "started" by an earlier epoch (its worker died
    or lost the lease) is abandoned and counts as ended. The unit's slots with exactly one try are
    returned, in unit/model/repeat order: an extra call is always the slot's try 2, so a slot that
    used its technical retry, or already had its extra call, is never called again, and an extra
    round a lost lease cut short is finished by the next owner."""
    by_slot: dict[SlotKey, list[dict]] = {}
    for item in calls:
        _, unit, model, repeat, _try = item["SK"]["S"].split("#")
        by_slot.setdefault((unit, model, int(repeat)), []).append(item)

    def running(item: dict) -> bool:
        return item["status"]["S"] == "started" and int(item["attempt_epoch"]["N"]) >= epoch

    chosen: list[SlotKey] = []
    for unit in unit_ids:
        slots = [(unit, m, r) for m in MODEL_KEYS for r in REPEATS]
        if any(slot not in by_slot for slot in slots):
            continue  # the initial round has not reached every slot
        items = [i for slot in slots for i in by_slot[slot]]
        if any(i["status"]["S"] == VALIDATED_STATUS or running(i) for i in items):
            continue
        chosen.extend(slot for slot in slots if len(by_slot[slot]) == 1)
    return chosen


# --- worker shell: reads (queue, CALL list) ----------------------------------------------------


def list_calls(member_id: str, sid: str, *, page_size: int | None = None) -> list[dict]:
    """Every CALL item of the JOB (ConsistentRead Query of the CALL# range, all pages), in SK
    order. The shell reads it after a claim (used tries, prior calls, session spend) and before
    fixing a unit's extra round (extra_round_slots). `page_size` only forces paging in tests."""
    db = get_client()
    kwargs: dict[str, Any] = {
        "TableName": table(),
        "KeyConditionExpression": "PK = :pk AND begins_with(SK, :call)",
        "ExpressionAttributeValues": {":pk": s(job_pk(member_id, sid)), ":call": s("CALL#")},
        "ConsistentRead": True,
    }
    if page_size is not None:
        kwargs["Limit"] = page_size
    calls: list[dict] = []
    while True:
        page = db.query(**kwargs)
        calls.extend(page.get("Items", []))
        if "LastEvaluatedKey" not in page:
            return calls
        kwargs["ExclusiveStartKey"] = page["LastEvaluatedKey"]


@dataclass(frozen=True)
class QueuePointer:
    """One JUDGEQ#study item: the JOB of (member, sid) with this deadline."""

    member: str
    sid: str
    deadline_at: str


def _pointer(item: dict) -> QueuePointer:
    return QueuePointer(item["member"]["S"], item["sid"]["S"], item["SK"]["S"].split("#", 1)[0])


def _queue_query(condition: str, bound: str, forward: bool, limit: int) -> list[QueuePointer]:
    if limit < 1:
        raise ValueError("a queue read needs a positive limit")
    page = get_client().query(
        TableName=table(),
        KeyConditionExpression=f"PK = :pk AND SK {condition} :bound",
        ExpressionAttributeValues={":pk": s(QUEUE_PK), ":bound": s(bound)},
        ScanIndexForward=forward,
        Limit=limit,
        ConsistentRead=True,
    )
    return [_pointer(item) for item in page.get("Items", [])]


def queue_candidates(
    now: datetime, limit: int, *, claim_margin_sec: int = CLAIM_MARGIN_SEC
) -> list[QueuePointer]:
    """Pointers the shell may try to claim: deadline at least claim_margin_sec away (SK >=
    iso(now + margin); SK is `<deadline_at>#<sid>`, fixed-width time first), earliest deadline
    first, at most `limit`. Which claim kind applies is read from the JOB itself (get_job)."""
    return _queue_query(">=", iso(now + timedelta(seconds=claim_margin_sec)), True, limit)


def queue_stale(now: datetime, limit: int) -> list[QueuePointer]:
    """Pointers whose deadline has passed (SK < iso(now)), oldest first, at most `limit`. The
    shell calls settle_job on each, which closes the JOB and deletes the pointer in one
    transaction (or finds it already ended)."""
    return _queue_query("<", iso(now), True, limit)


# --- worker shell: ATTEMPT, CONTROL and the worker's own closes ---------------------------------


def attempt_start_items(
    member_id: str,
    sid: str,
    *,
    me: str,
    epoch: int,
    now: datetime,
    claim_kind: ClaimKind,
    worker_git_sha: str,
    fields: dict[str, dict] | None = None,
) -> list[dict]:
    """TransactItems right after a claim: the fencing check of this lease and the Put of
    ATTEMPT#<epoch> (attribute_not_exists). Both in one transaction, so an ATTEMPT is never
    written for a lease the worker does not hold, and never recreates a withdrawn JW# partition
    (the JOB check fails once the JOB is gone)."""
    if claim_kind not in CLAIM_KINDS:
        raise ValueError(f"unknown claim kind {claim_kind!r}")
    extra = dict(fields or {})
    own = {"epoch", "lease_owner", "claim_kind", "started_at", "worker_git_sha", "outcome"}
    if own & extra.keys() or "ended_at" in extra or {"PK", "SK"} & extra.keys():
        raise ValueError("fields cannot overwrite the ATTEMPT key, owner, epoch or end")
    return [
        _fenced_job_check(member_id, sid, me, epoch, now),
        {
            "Put": {
                "TableName": table(),
                "Item": {
                    **attempt_item_key(member_id, sid, epoch),
                    **extra,
                    "epoch": n(epoch),
                    "lease_owner": s(me),
                    "claim_kind": s(claim_kind),
                    "started_at": s(iso(now)),
                    "worker_git_sha": s(worker_git_sha),
                },
                "ConditionExpression": "attribute_not_exists(SK)",
            }
        },
    ]


def attempt_end_request(
    member_id: str,
    sid: str,
    epoch: int,
    *,
    now: datetime,
    outcome: str,
    fields: dict[str, dict] | None = None,
) -> dict:
    """update_item kwargs: how the lease of `epoch` ended (one of ATTEMPT_OUTCOMES) and when.
    No fencing (after a publish or a lost lease there is none), but only an existing ATTEMPT
    that has no end yet: a withdrawn partition is never recreated and an end is written once."""
    if outcome not in ATTEMPT_OUTCOMES:
        raise ValueError(f"unknown ATTEMPT outcome {outcome!r}")
    extra = dict(fields or {})
    if {"PK", "SK", "epoch", "lease_owner", "claim_kind", "started_at", "outcome", "ended_at"} & (
        extra.keys()
    ):
        raise ValueError("fields cannot overwrite the ATTEMPT key, owner, epoch or end")
    names: dict[str, str] = {}
    values: dict[str, Any] = {":outcome": s(outcome), ":ended": s(iso(now))}
    sets = ["outcome = :outcome", "ended_at = :ended"]
    for i, (name, value) in enumerate(sorted(extra.items())):
        names[f"#f{i}"] = name
        values[f":f{i}"] = value
        sets.append(f"#f{i} = :f{i}")
    request: dict[str, Any] = {
        "TableName": table(),
        "Key": attempt_item_key(member_id, sid, epoch),
        "UpdateExpression": "SET " + ", ".join(sets),
        "ConditionExpression": "attribute_exists(SK) AND attribute_not_exists(ended_at)",
        "ExpressionAttributeValues": values,
    }
    if names:
        request["ExpressionAttributeNames"] = names
    return request


def control_day(now: datetime) -> str:
    """The UTC day (yyyymmdd) whose CONTROL spend a reservation made at `now` adds to."""
    return now.astimezone(UTC).strftime("%Y%m%d")


def control_reserved_field(day: str) -> str:
    if not re.fullmatch(r"\d{8}", day):
        raise ValueError("a CONTROL day is a UTC yyyymmdd")
    return f"reserved_usd_{day}"


def usd(value: str | Decimal, *, positive: bool = False) -> Decimal:
    """A USD amount as an exact Decimal (a decimal string, never a float): finite, at least 0,
    and above 0 when `positive`."""
    if isinstance(value, float) or isinstance(value, bool):
        raise ValueError("USD amounts are decimal strings, never floats")
    try:
        amount = Decimal(value)
    except (InvalidOperation, TypeError) as exc:
        raise ValueError(f"not a USD amount: {value!r}") from exc
    if not amount.is_finite() or amount < 0 or (positive and amount == 0):
        raise ValueError(f"not a USD amount: {value!r}")
    return amount


def control_reserve_item(day: str, r: str | Decimal, cap: str | Decimal) -> dict:
    """TransactItem the worker appends to call_start_items: ADD the call's reservation `r` to
    CONTROL reserved_usd_<day>, atomically with the CALL Put, only while the switch is not
    paused and reserved_usd_<day> <= cap - r (equal passes). `cap` is min(the worker's daily
    cap, CONTROL daily_cap_usd as the worker read it); the condition also fails if the lead
    lowered daily_cap_usd below `cap` since that read, so the worker reads CONTROL again. A
    failed condition means paused or over the day's cap: the worker answers paused or
    budget(daily) after reading CONTROL. The CONTROL item is created by the first ADD."""
    field = control_reserved_field(day)
    amount, limit_cap = usd(r, positive=True), usd(cap)
    limit = limit_cap - amount
    spent = "attribute_not_exists(#day) OR #day <= :limit" if limit >= 0 else "#day <= :limit"
    return {
        "Update": {
            "TableName": table(),
            "Key": control_item_key(),
            "UpdateExpression": "ADD #day :r",
            "ConditionExpression": (
                "(attribute_not_exists(paused) OR paused = :false) AND "
                "(attribute_not_exists(daily_cap_usd) OR daily_cap_usd >= :cap) AND "
                f"({spent})"
            ),
            "ExpressionAttributeNames": {"#day": field},
            "ExpressionAttributeValues": {
                ":r": {"N": str(amount)},
                ":cap": {"N": str(limit_cap)},
                ":limit": {"N": str(limit)},
                ":false": {"BOOL": False},
            },
        }
    }


def close_job_items(
    job: dict,
    *,
    me: str,
    epoch: int,
    now: datetime,
    end_reason: Literal["no_success", "job_failed"],
) -> list[dict]:
    """TransactItems of the worker's free close (design section 6): the JOB becomes
    closed(no_success | job_failed) only while this worker holds the lease, and the queue
    pointer goes. No RESULT. Like publish_transaction, a JOB ended first fails the condition."""
    if end_reason not in WORKER_CLOSE_REASONS:
        raise ValueError(f"not a worker close reason: {end_reason!r}")
    member_id, sid = job["member"]["S"], job["sid"]["S"]
    items: list[dict] = [
        {
            "Update": {
                "TableName": table(),
                "Key": job_item_key(member_id, sid),
                "UpdateExpression": "SET #state = :closed, end_reason = :reason, ended_at = :now",
                "ConditionExpression": FENCING,
                "ExpressionAttributeNames": {"#state": "state"},
                "ExpressionAttributeValues": {
                    **fencing_values(me, epoch, now),
                    ":closed": s("closed"),
                    ":reason": s(end_reason),
                },
            }
        }
    ]
    if job.get("worker_expected", {}).get("BOOL", False):
        items.append(
            {"Delete": {"TableName": table(), "Key": queue_item_key(job["deadline_at"]["S"], sid)}}
        )
    return items


def cancel_job_items(job: dict, *, now: datetime) -> list[dict]:
    """TransactItems of scripts.judge_cancel: an open JOB (queued or running, any lease)
    becomes closed(cancelled) and its pointer goes. The worker's next fenced write fails and
    classify_loss reads `cancelled`. A JOB that ended or is gone fails the condition."""
    member_id, sid = job["member"]["S"], job["sid"]["S"]
    items: list[dict] = [
        {
            "Update": {
                "TableName": table(),
                "Key": job_item_key(member_id, sid),
                "UpdateExpression": "SET #state = :closed, end_reason = :reason, ended_at = :now",
                "ConditionExpression": "#state IN (:queued, :running)",
                "ExpressionAttributeNames": {"#state": "state"},
                "ExpressionAttributeValues": {
                    ":closed": s("closed"),
                    ":reason": s("cancelled"),
                    ":now": s(iso(now)),
                    ":queued": s("queued"),
                    ":running": s("running"),
                },
            }
        }
    ]
    if job.get("worker_expected", {}).get("BOOL", False):
        items.append(
            {"Delete": {"TableName": table(), "Key": queue_item_key(job["deadline_at"]["S"], sid)}}
        )
    return items


# --- worker shell: CALLs another lease left, and calls that end after the JOB --------------------


def call_unknown_billing_items(
    member_id: str,
    sid: str,
    unit_id: str,
    model_key: str,
    repeat_index: int,
    try_: int,
    *,
    me: str,
    epoch: int,
    old_epoch: int,
    now: datetime,
    fields: dict[str, dict] | None = None,
) -> list[dict]:
    """TransactItems right after a claim, once per CALL an earlier lease left `started` (its
    worker died or lost the lease): under this lease's fencing, that CALL becomes
    unknown_billing (its reservation stays spent) with abandoned_by_epoch = this epoch. Only a
    CALL still started by `old_epoch` < `epoch` changes; a late write of the old worker or an
    end already written wins."""
    if not 1 <= old_epoch < epoch:
        raise ValueError("only a CALL of an earlier lease epoch is abandoned")
    update = _call_end_update(
        member_id,
        sid,
        unit_id,
        model_key,
        repeat_index,
        try_,
        epoch=old_epoch,
        now=now,
        status="unknown_billing",
        fields=fields,
        builder_fields={"abandoned_by_epoch": n(epoch)},
    )
    return [_fenced_job_check(member_id, sid, me, epoch, now), {"Update": update}]


def call_cost_reconcile_items(
    member_id: str,
    sid: str,
    unit_id: str,
    model_key: str,
    repeat_index: int,
    try_: int,
    *,
    epoch: int,
    now: datetime,
    fields: dict[str, dict],
) -> list[dict]:
    """TransactItems for a call that ended after its JOB was closed or published (#83 lead
    decision, 11/27; classify_loss deadline_closed / already_published): cost only. The CALL of
    `epoch` gets its usage and raw-answer reference (CALL_COST_FIELDS) and cost_reconciled_at,
    once. Its status stays, nothing is validated, and JOB validated_units, RESULT and EXPOSURE are
    never touched. Both items are conditional on existing (a ConditionCheck that the JOB is
    published or closed for a reason other than a cancel, and attribute_exists on the CALL), so
    a withdrawn session is never recreated and a cancelled JOB, which a withdrawal may follow,
    gets nothing. A lease that was lost (owner or epoch changed, JOB still open) uses
    call_late_request instead."""
    if not fields:
        raise ValueError("a cost reconcile writes at least one usage field")
    extra = _checked_call_fields(member_id, sid, fields)
    if extra.keys() - CALL_COST_FIELDS:
        raise ValueError("a cost reconcile writes only usage and the raw answer reference")
    names: dict[str, str] = {"#status": "status"}
    values: dict[str, Any] = {
        ":now": s(iso(now)),
        ":epoch": n(epoch),
        ":started": s("started"),
        ":unknown": s("unknown_billing"),
    }
    sets = ["cost_reconciled_at = :now"]
    for i, (name, value) in enumerate(sorted(extra.items())):
        names[f"#f{i}"] = name
        values[f":f{i}"] = value
        sets.append(f"#f{i} = :f{i}")
    return [
        {
            "ConditionCheck": {
                "TableName": table(),
                "Key": job_item_key(member_id, sid),
                "ConditionExpression": "#state = :published OR "
                "(#state = :closed AND NOT end_reason = :cancelled)",
                "ExpressionAttributeNames": {"#state": "state"},
                "ExpressionAttributeValues": {
                    ":published": s("published"),
                    ":closed": s("closed"),
                    ":cancelled": s("cancelled"),
                },
            }
        },
        {
            "Update": {
                "TableName": table(),
                "Key": call_item_key(member_id, sid, unit_id, model_key, repeat_index, try_),
                "UpdateExpression": "SET " + ", ".join(sets),
                "ConditionExpression": "attribute_exists(SK) AND attempt_epoch = :epoch AND "
                "#status IN (:started, :unknown) AND attribute_not_exists(cost_reconciled_at)",
                "ExpressionAttributeNames": names,
                "ExpressionAttributeValues": values,
            }
        },
    ]
