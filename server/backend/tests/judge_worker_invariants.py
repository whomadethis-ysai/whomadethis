"""The invariant checker of the Judge worker integration tests (shell design draft section 9
item 8), run at the end of every integration test against DynamoDB Local and the local blobs:

  1. at most one CALL per (slot, try), and every attempt_id once
  2. one model call per CALL: the converse log ((model_key, packet_sha256) of every call made,
     from every process) equals the CALLs as a multiset
  3. a finished JOB keeps no `started` CALL. Exempt: a CALL with cost_reconciled_at (its JOB was
     closed or published under a running lease, so the cost-only write keeps the status), a
     cancelled JOB (nothing is written after the cancel, draft 4), and the crash path when the
     caller says so
  4. JOB validated_units = the units of the succeeded CALLs
  5. a RESULT exists only for a published JOB; its run_id is the JOB's and the JOB's
     result_sha256 is the SHA-256 of the stored projection bytes (build_result_item)
  6. CONTROL reserved_usd_<day> = the sum of the CALL reserved_usd
  7. a withdrawn session (no JOB) has no JW# item and no blob under blobs/judge/<m>/<sid>/
"""

from __future__ import annotations

import hashlib
from collections import Counter
from collections.abc import Iterable
from datetime import datetime
from decimal import Decimal

from app import blobs
from app.judge_job import (
    VALIDATED_STATUS,
    call_blob_prefix,
    control_day,
    control_item_key,
    get_job,
    job_pk,
    list_calls,
)
from app.store import get_client, s, table


def jw_items(member: str, sid: str) -> list[dict]:
    """Every item of the JW#<member>#<sid> partition (ConsistentRead, all pages)."""
    kwargs = {
        "TableName": table(),
        "KeyConditionExpression": "PK = :pk",
        "ExpressionAttributeValues": {":pk": s(job_pk(member, sid))},
        "ConsistentRead": True,
    }
    items: list[dict] = []
    while True:
        page = get_client().query(**kwargs)
        items.extend(page.get("Items", []))
        if "LastEvaluatedKey" not in page:
            return items
        kwargs["ExclusiveStartKey"] = page["LastEvaluatedKey"]


def judge_blobs(member: str, sid: str) -> list[str]:
    return list(blobs.list_keys((call_blob_prefix(member, sid),)))


def result_item(member: str, sid: str) -> dict | None:
    return (
        get_client()
        .get_item(
            TableName=table(),
            Key={"PK": s(f"M#{member}"), "SK": s(f"S#{sid}#JUDGE#RESULT")},
            ConsistentRead=True,
        )
        .get("Item")
    )


def check_invariants(
    member: str,
    sid: str,
    *,
    conversed: Iterable[tuple[str, str]] | None = None,
    converse_count: int | None = None,
    crash_path: bool = False,
    day: datetime | None = None,
) -> dict:
    """Assert the invariants above. `conversed` (exact multiset) or `converse_count` (at most
    one per CALL, for doubles whose answer may never come) names the model calls made. Returns
    a short summary for the test's own checks."""
    job = get_job(member, sid)
    calls = list_calls(member, sid)
    if job is None:
        assert jw_items(member, sid) == [], "a withdrawn session keeps JW# items"
        assert judge_blobs(member, sid) == [], "a withdrawn session keeps raw-answer blobs"
        assert result_item(member, sid) is None
        return {"job": None, "calls": 0}

    # 1. one CALL per (slot, try); attempt IDs once
    keys = [c["SK"]["S"] for c in calls]
    assert len(keys) == len(set(keys))
    attempts = [c["attempt_id"]["S"] for c in calls]
    assert len(attempts) == len(set(attempts)), "an attempt_id appears in two CALLs"

    # 2. one model call per CALL
    from_calls = Counter((c["SK"]["S"].split("#")[2], c["packet_sha256"]["S"]) for c in calls)
    if conversed is not None:
        made = Counter(conversed)
        assert made == from_calls, f"converse {sum(made.values())} vs CALL {len(calls)}"
    if converse_count is not None:
        assert converse_count <= len(calls)

    # 3. a finished JOB keeps no started CALL (cost-reconciled ones and the crash path exempt)
    state = job["state"]["S"]
    cancelled = job.get("end_reason", {}).get("S") == "cancelled"
    if state in ("published", "closed") and not crash_path and not cancelled:
        started = [
            c["SK"]["S"]
            for c in calls
            if c["status"]["S"] == "started" and "cost_reconciled_at" not in c
        ]
        assert started == [], f"finished JOB with started CALLs: {started}"

    # 4. validated_units = succeeded units
    validated = set(job.get("validated_units", {}).get("SS", []))
    succeeded = {c["unit_id"]["S"] for c in calls if c["status"]["S"] == VALIDATED_STATUS}
    assert validated == succeeded

    # 5. RESULT only when published, built by build_result_item
    result = result_item(member, sid)
    assert (result is not None) == (state == "published")
    if result is not None:
        assert result["run_id"]["S"] == job["run_id"]["S"]
        stored = result["projection"]["S"].encode()
        assert hashlib.sha256(stored).hexdigest() == job["result_sha256"]["S"]

    # 6. CONTROL reservations = CALL reservations (one UTC day per test)
    if day is not None:
        control = (
            get_client()
            .get_item(TableName=table(), Key=control_item_key(), ConsistentRead=True)
            .get("Item", {})
        )
        reserved_day = Decimal(control.get(f"reserved_usd_{control_day(day)}", {}).get("N", "0"))
        reserved = sum((Decimal(c["reserved_usd"]["N"]) for c in calls), Decimal(0))
        assert reserved_day == reserved, f"CONTROL {reserved_day} vs CALL {reserved}"

    return {
        "job": state,
        "end_reason": job.get("end_reason", {}).get("S"),
        "calls": len(calls),
        "statuses": Counter(c["status"]["S"] for c in calls),
    }
