"""The Judge worker's switch and daily spend (CONTROL item JUDGECTL#study), and a status view.

Usage:
  uv run python -m scripts.judge_control --show                                 # CONTROL, queue
  uv run python -m scripts.judge_control --show --member <id> --session <sid>  # + JOB/ATTEMPT/CALL
  uv run python -m scripts.judge_control --pause                                # no new claims
  uv run python -m scripts.judge_control --resume
  uv run python -m scripts.judge_control --daily-cap 10.00                      # USD per UTC day

CONTROL (contract 2.29.0, app/judge_job.py): `paused` (BOOL), `daily_cap_usd` (N, the worker
uses min(its own cap, this)), `reserved_usd_<UTC yyyymmdd>` (N, added by every paid call's start
transaction, control_reserve_item; never refunded), `updated_at`. A paused worker claims nothing,
starts no paid call (the reservation's condition) and stops a running session at its next
CONTROL read. Settling expired JOBs goes on. This script never deletes CONTROL and never prints
model answers or participant text: the session view is counts, states and times only.

Withdrawal (SPEC 6.4): `scripts.judge_cancel` first, then this --show until the session line says
the JOB is ready for withdrawal (closed, lease expired, no call started recently), then
`scripts.withdraw_member --judge-stopped`.
"""

import argparse
import sys
from collections import Counter
from datetime import datetime, timedelta
from decimal import Decimal

from app.judge_job import (
    CALL_MARGIN_SEC,
    DAILY_CAP_USD,
    OPEN_STATES,
    QUEUE_PK,
    control_day,
    control_item_key,
    control_reserved_field,
    get_job,
    job_pk,
    list_calls,
    usd,
)
from app.store import get_client, iso, now_dt, opt_s, s, table


def read_control() -> dict | None:
    return (
        get_client()
        .get_item(TableName=table(), Key=control_item_key(), ConsistentRead=True)
        .get("Item")
    )


def set_paused(paused: bool, now: datetime) -> None:
    get_client().update_item(
        TableName=table(),
        Key=control_item_key(),
        UpdateExpression="SET paused = :p, updated_at = :now",
        ExpressionAttributeValues={":p": {"BOOL": paused}, ":now": s(iso(now))},
    )


def set_daily_cap(cap: Decimal, now: datetime) -> None:
    get_client().update_item(
        TableName=table(),
        Key=control_item_key(),
        UpdateExpression="SET daily_cap_usd = :cap, updated_at = :now",
        ExpressionAttributeValues={":cap": {"N": str(cap)}, ":now": s(iso(now))},
    )


def queue_counts(now: datetime) -> tuple[int, int]:
    """(open pointers, pointers past their deadline): two COUNT Queries of JUDGEQ#study."""
    db = get_client()

    def count(condition: str, values: dict) -> int:
        kwargs = {
            "TableName": table(),
            "KeyConditionExpression": condition,
            "ExpressionAttributeValues": values,
            "Select": "COUNT",
            "ConsistentRead": True,
        }
        total = 0
        while True:
            page = db.query(**kwargs)
            total += page["Count"]
            if "LastEvaluatedKey" not in page:
                return total
            kwargs["ExclusiveStartKey"] = page["LastEvaluatedKey"]

    pk = {":pk": s(QUEUE_PK)}
    return (
        count("PK = :pk", pk),
        count("PK = :pk AND SK < :now", {**pk, ":now": s(iso(now))}),
    )


def _attempts(member: str, sid: str) -> list[dict]:
    return get_client().query(
        TableName=table(),
        KeyConditionExpression="PK = :pk AND begins_with(SK, :a)",
        ExpressionAttributeValues={":pk": s(job_pk(member, sid)), ":a": s("ATTEMPT#")},
        ConsistentRead=True,
    )["Items"]


def session_summary(member: str, sid: str, now: datetime) -> dict | None:
    """Counts and states of one JOB (no text). None when there is no JOB."""
    job = get_job(member, sid)
    if job is None:
        return None
    calls = list_calls(member, sid)
    started = [c for c in calls if c["status"]["S"] == "started"]
    lease_until = opt_s(job, "lease_until")
    newest_start = max((c["started_at"]["S"] for c in started), default=None)
    quiet_since = iso(now - timedelta(seconds=CALL_MARGIN_SEC))
    lease_over = lease_until is None or lease_until < iso(now)
    return {
        "state": job["state"]["S"],
        "method": opt_s(job, "method"),
        "end_reason": opt_s(job, "end_reason"),
        "deadline_at": opt_s(job, "deadline_at"),
        "worker_expected": job.get("worker_expected", {}).get("BOOL", False),
        "lease_owner": opt_s(job, "lease_owner"),
        "lease_until": lease_until,
        "lease_epoch": int(job.get("lease_epoch", {"N": "0"})["N"]),
        "attempts": int(job.get("attempts", {"N": "0"})["N"]),
        "handoffs": int(job.get("handoffs", {"N": "0"})["N"]),
        "validated_units": len(job.get("validated_units", {}).get("SS", [])),
        "chapters": int(job["chapters"]["N"]) if "chapters" in job else None,
        "attempt_rows": [
            {
                "epoch": int(a["epoch"]["N"]) if "epoch" in a else a["SK"]["S"].split("#")[1],
                "claim_kind": opt_s(a, "claim_kind"),
                "outcome": opt_s(a, "outcome"),
                "started_at": opt_s(a, "started_at"),
                "ended_at": opt_s(a, "ended_at"),
            }
            for a in _attempts(member, sid)
        ],
        "calls": len(calls),
        "calls_by_status": dict(sorted(Counter(c["status"]["S"] for c in calls).items())),
        "started_by_epoch": dict(
            sorted(Counter(int(c["attempt_epoch"]["N"]) for c in started).items())
        ),
        "reserved_usd": str(sum((Decimal(c["reserved_usd"]["N"]) for c in calls), Decimal(0))),
        # Withdrawal check (SPEC 6.4): the JOB is no longer open, no worker holds its lease, and
        # no paid call started within the longest a call can run (a cancelled JOB keeps the
        # CALLs its worker left `started`; their answers are not written after the cancel).
        "ready_for_withdrawal": job["state"]["S"] not in OPEN_STATES
        and lease_over
        and (newest_start is None or newest_start < quiet_since),
    }


def print_control(now: datetime) -> None:
    control = read_control() or {}
    paused = control.get("paused", {}).get("BOOL", False)
    stored_cap = control.get("daily_cap_usd", {}).get("N")
    cap = min(DAILY_CAP_USD, Decimal(stored_cap)) if stored_cap else DAILY_CAP_USD
    today = Decimal(control.get(control_reserved_field(control_day(now)), {"N": "0"})["N"])
    updated = opt_s(control, "updated_at")
    print(f"CONTROL   paused={'yes' if paused else 'no'}  updated_at={updated}")
    print(
        f"일 상한    daily_cap_usd={stored_cap or '(없음)'}  워커 기본={DAILY_CAP_USD}  적용={cap}"
        "(워커 태스크 정의에 JUDGE_DAILY_CAP_USD가 있으면 기본 대신 그 값과 비교)"
    )
    print(f"오늘(UTC {control_day(now)}) 예약 {today} USD, 남은 {max(cap - today, Decimal(0))} USD")
    days = sorted(k for k in control if k.startswith("reserved_usd_"))[-7:]
    for name in days:
        print(f"  {name[len('reserved_usd_') :]}  {control[name]['N']} USD")
    open_pointers, stale = queue_counts(now)
    print(f"큐        포인터 {open_pointers}개 (deadline 지난 것 {stale}개)")


def print_session(member: str, sid: str, now: datetime) -> int:
    summary = session_summary(member, sid, now)
    if summary is None:
        print(f"JOB 없음: {sid} (v7 세션이 아니거나 이미 지움)")
        return 1
    sm = summary
    print(
        f"JOB       {sid}  state={sm['state']}  end_reason={sm['end_reason']}  "
        f"deadline={sm['deadline_at']}  worker_expected={sm['worker_expected']}"
    )
    print(f"방식      method={sm['method']}")
    print(
        f"lease     owner={sm['lease_owner']}  until={sm['lease_until']}  "
        f"epoch={sm['lease_epoch']}  attempts={sm['attempts']}  handoffs={sm['handoffs']}"
    )
    print(f"진행      validated_units={sm['validated_units']} / chapters={sm['chapters']}")
    for row in sm["attempt_rows"]:
        print(
            f"ATTEMPT   epoch={row['epoch']}  claim={row['claim_kind']}  "
            f"outcome={row['outcome']}  {row['started_at']} → {row['ended_at']}"
        )
    print(
        f"CALL      {sm['calls']}개  {sm['calls_by_status']}  "
        f"started(epoch별)={sm['started_by_epoch']}  예약 합 {sm['reserved_usd']} USD"
    )
    print(
        "탈퇴 준비  "
        + (
            "됨 (닫힘, lease 만료, 최근 시작한 호출 없음): withdraw_member --judge-stopped"
            if sm["ready_for_withdrawal"]
            else "아직 (JOB이 열려 있거나 lease가 남았거나 최근에 시작한 호출이 있음)"
        )
    )
    return 0


def main(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawTextHelpFormatter
    )
    action = parser.add_mutually_exclusive_group(required=True)
    action.add_argument("--show", action="store_true", help="print CONTROL and the queue")
    action.add_argument("--pause", action="store_true", help="stop new claims and paid calls")
    action.add_argument("--resume", action="store_true", help="undo --pause")
    action.add_argument("--daily-cap", help="USD per UTC day (decimal string)")
    parser.add_argument("--member", help="with --show: the JOB of this participant ...")
    parser.add_argument("--session", help="... and this session")
    args = parser.parse_args(argv)
    now = now_dt()
    if (args.member is None) != (args.session is None) or (args.member and not args.show):
        print("멈춤: --member와 --session은 --show와 함께 둘 다 줍니다.")
        return 2
    if args.pause or args.resume:
        set_paused(args.pause, now)
        print("일시 정지했습니다." if args.pause else "다시 켰습니다.")
    elif args.daily_cap is not None:
        try:
            cap = usd(args.daily_cap)
        except ValueError:
            print(f"멈춤: 금액 형식이 아닙니다: {args.daily_cap!r}")
            return 2
        set_daily_cap(cap, now)
        print(
            f"일 상한을 {cap} USD로 정했습니다(워커는 자기 설정값(JUDGE_DAILY_CAP_USD, "
            f"기본 {DAILY_CAP_USD})과 둘 중 작은 값을 씀)."
        )
    print_control(now)
    if args.member:
        return print_session(args.member, args.session, now)
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
