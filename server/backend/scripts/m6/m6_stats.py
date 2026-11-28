"""M6 measurement summary from DynamoDB (read-only; counts, states, times, tokens, USD only).

Run from <repo>/server/backend so `app` and `scripts` import (judge-m6-run.sh does):
  PYTHONPATH=. DDB_TABLE=cowrite-study DDB_ENDPOINT_URL= \
    uv run python scripts/m6/m6_stats.py <out-dir>/state.json [prices.verified.json]

Reads per session: META is_test / results_ui_version, JOB, ATTEMPT rows, CALL rows, WAIT. Per
session and in total it also counts validated evaluations per Chapter unit (0-4), units with none,
each model's validated share, after_stop CALLs and the slots the projection shows as missing
(`coverage`, #99 re-review). It does not read RESULT or EXPOSURE: compare those separately. Never
reads or prints judgments, raw answers, rationale or the session text. Writes
<out-dir>/stats.json (numbers only) next to state.json.

  ... m6_stats.py --check-is-test <out-dir>/state.json
reads only META is_test of every created session (state.json created_sids) and exits 1 if one is
not true; judge-m6-run.sh runs it before --resume, so a session that would land in the
participant cohort stops the run before any paid call.

  ... m6_stats.py --check-queue [--local] [<out-dir>/state.json]
reads every JUDGEQ#study queue pointer and exits 1 if one is not a test session: META is_test is
not true (study), or with --local (a rehearsal, where APP_ENV=local sets no is_test) the session
is not one of this run's (state.json created_sids; none before the sessions are made). A resume
would let the worker take every pointer, so judge-m6-run.sh refuses instead of asking. Prints
counts only (no member id).
"""

import json
import statistics
import sys
from collections import Counter, defaultdict
from datetime import datetime
from decimal import Decimal
from pathlib import Path

from app.judge_job import (
    MODEL_KEYS,
    QUEUE_PK,
    REPEATS,
    VALIDATED_STATUS,
    get_job,
    job_pk,
    list_calls,
    wait_sk,
)
from app.store import get_client, get_item, meta_sk, opt_s, s, table

MODEL_IDS = {"nova": "global.amazon.nova-2-lite-v1:0", "deepseek": "deepseek.v3.2"}
MILLION = Decimal(1_000_000)


def ts(value: str | None) -> datetime | None:
    return datetime.fromisoformat(value.replace("Z", "+00:00")) if value else None


def seconds(a: str | None, b: str | None) -> float | None:
    start, end = ts(a), ts(b)
    return round((end - start).total_seconds(), 3) if start and end else None


def pct(values: list[float], q: float) -> float | None:
    if not values:
        return None
    ordered = sorted(values)
    # nearest-rank percentile (no interpolation): small samples stay honest
    rank = max(1, -(-len(ordered) * q // 100))
    return ordered[int(rank) - 1]


SLOTS_PER_UNIT = len(MODEL_KEYS) * len(REPEATS)


def error_codes(call: dict) -> list[str]:
    """Why a CALL is not validated, as codes only: call_record.validation.errors with the dimension
    prefix dropped ("content:missing_..." -> "missing_..."), else the provider error type, else
    the CALL status. Never the answer text (call_record keeps codes, not the raw reply)."""
    try:
        record = json.loads(call.get("call_record", {}).get("S") or "{}")
    except ValueError:
        return ["call_record_unreadable"]
    codes = sorted({e.split(":")[-1] for e in (record.get("validation") or {}).get("errors") or []})
    if codes:
        return codes
    kind = (record.get("error") or {}).get("type")
    return [kind] if isinstance(kind, str) and kind else [call["status"]["S"]]


def coverage(calls: list[dict], chapters: int | None, job_state: str | None) -> dict:
    """Validated evaluations per Chapter unit (#99 re-review): a slot (unit, model, repeat) counts
    when any of its CALLs is VALIDATED_STATUS, so a unit has 0-4. Units with no CALL at all count
    as 0 (the JOB's frozen `chapters` is N). From CALL status and key only, never the judgment.
    `missing_slots` is what the published projection shows as missing (published JOBs only)."""
    validated: set[tuple[str, str, str]] = set()
    seen_units: set[str] = set()
    tried: dict[str, set[tuple[str, str]]] = defaultdict(set)
    after_stop = 0
    errors: dict[str, Counter] = defaultdict(Counter)
    for call in calls:
        # SK = CALL#<unit>#<model>#<repeat>#<try> (app.judge_job.call_item_key)
        _, unit, model, repeat, _try = call["SK"]["S"].split("#")
        seen_units.add(unit)
        tried[model].add((unit, repeat))
        if call["status"]["S"] == VALIDATED_STATUS:
            validated.add((unit, model, repeat))
        if call.get("after_stop", {}).get("BOOL"):
            after_stop += 1
        if call["status"]["S"] != VALIDATED_STATUS:
            for code in error_codes(call):
                errors[model][code] += 1
    per_unit = Counter(unit for unit, _, _ in validated)
    units = max(chapters or 0, len(seen_units))
    dist = Counter(per_unit[u] for u in seen_units)
    dist[0] += units - len(seen_units)
    by_model = {}
    for model in MODEL_KEYS:
        ok = sum(1 for _, m, _ in validated if m == model)
        expected = units * len(REPEATS)
        by_model[model] = {
            "validated_slots": ok,
            "slots_tried": len(tried[model]),
            "slots_expected": expected,
            "rate": round(ok / expected, 3) if expected else None,
        }
    return {
        "units": units,
        "valid_per_unit": {str(k): dist.get(k, 0) for k in range(SLOTS_PER_UNIT + 1)},
        "zero_valid_units": dist.get(0, 0),
        "by_model": by_model,
        "after_stop_calls": after_stop,
        "error_codes_by_model": {m: dict(sorted(c.items())) for m, c in sorted(errors.items())},
        "missing_slots": units * SLOTS_PER_UNIT - len(validated)
        if job_state == "published"
        else None,
    }


def attempts(member: str, sid: str) -> list[dict]:
    return get_client().query(
        TableName=table(),
        KeyConditionExpression="PK = :pk AND begins_with(SK, :a)",
        ExpressionAttributeValues={":pk": s(job_pk(member, sid)), ":a": s("ATTEMPT#")},
        ConsistentRead=True,
    )["Items"]


def summarize(member: str, sid: str, prices: dict[str, dict]) -> dict:
    meta = get_item(member, meta_sk(sid)) or {}
    job = get_job(member, sid) or {}
    wait = get_item(member, wait_sk(sid)) or {}
    calls = list_calls(member, sid)
    tokens: dict[str, dict[str, int]] = defaultdict(lambda: {"input": 0, "output": 0, "missing": 0})
    cost = Decimal(0)
    unknown_cost_calls = 0
    latencies: list[float] = []
    by_model_latency: dict[str, list[float]] = defaultdict(list)
    for call in calls:
        model = call["model_key"]["S"]
        row = tokens[model]
        tin, tout = call.get("input_tokens", {}).get("N"), call.get("output_tokens", {}).get("N")
        if tin is None or tout is None:
            row["missing"] += 1
            unknown_cost_calls += 1
        else:
            row["input"] += int(tin)
            row["output"] += int(tout)
            price = prices.get(MODEL_IDS.get(model, ""))
            if price is None:
                unknown_cost_calls += 1
            else:
                cost += Decimal(tin) * Decimal(price["input_usd_per_million"]) / MILLION
                cost += Decimal(tout) * Decimal(price["output_usd_per_million"]) / MILLION
        took = seconds(opt_s(call, "started_at"), opt_s(call, "finished_at"))
        if took is not None:
            latencies.append(took)
            by_model_latency[model].append(took)
    deadline = opt_s(job, "deadline_at")
    rows = sorted(attempts(member, sid), key=lambda a: a["SK"]["S"])
    first_claim = opt_s(rows[0], "started_at") if rows else None
    return {
        "sid": sid,
        "is_test": meta.get("is_test", {}).get("BOOL", False),
        "results_ui_version": opt_s(meta, "results_ui_version"),
        "job_state": opt_s(job, "state"),
        "end_reason": opt_s(job, "end_reason"),
        "chapters": int(job["chapters"]["N"]) if "chapters" in job else None,
        "validated_units": len(job.get("validated_units", {}).get("SS", [])),
        "coverage": coverage(
            calls,
            int(job["chapters"]["N"]) if "chapters" in job else None,
            opt_s(job, "state"),
        ),
        "attempts": int(job.get("attempts", {"N": "0"})["N"]),
        "handoffs": int(job.get("handoffs", {"N": "0"})["N"]),
        "deadline_at": deadline,
        "job_ended_at": opt_s(job, "ended_at"),
        "first_claim_at": first_claim,
        "claim_to_end_sec": seconds(first_claim, opt_s(job, "ended_at")),
        "end_before_deadline_sec": seconds(opt_s(job, "ended_at"), deadline),
        "attempt_rows": [
            {
                "claim_kind": opt_s(a, "claim_kind"),
                "outcome": opt_s(a, "outcome"),
                "sec": seconds(opt_s(a, "started_at"), opt_s(a, "ended_at")),
            }
            for a in rows
        ],
        "wait": {
            "started_at": opt_s(wait, "wait_started_at"),
            "ended_at": opt_s(wait, "wait_ended_at"),
            "end_status": opt_s(wait, "end_status"),
            "close_reason": opt_s(wait, "close_reason"),
            "sec": seconds(opt_s(wait, "wait_started_at"), opt_s(wait, "wait_ended_at")),
        },
        "calls": len(calls),
        "calls_by_status": dict(sorted(Counter(c["status"]["S"] for c in calls).items())),
        "calls_by_round": dict(sorted(Counter(opt_s(c, "round") for c in calls).items())),
        "calls_by_try": dict(sorted(Counter(int(c["try"]["N"]) for c in calls).items())),
        "tokens_by_model": {k: dict(v) for k, v in sorted(tokens.items())},
        "cost_usd_from_tokens": str(cost.quantize(Decimal("0.000001"))),
        "calls_without_known_cost": unknown_cost_calls,
        "reserved_usd": str(sum((Decimal(c["reserved_usd"]["N"]) for c in calls), Decimal(0))),
        "call_sec": {
            "n": len(latencies),
            "p50": pct(latencies, 50),
            "p95": pct(latencies, 95),
            "max": max(latencies) if latencies else None,
            "by_model": {
                k: {"n": len(v), "p50": pct(v, 50), "p95": pct(v, 95), "max": max(v)}
                for k, v in sorted(by_model_latency.items())
            },
        },
        "_latencies": latencies,
    }


def check_is_test(state_path: Path) -> int:
    state = json.loads(state_path.read_text())
    member = state["member"]
    sids = state.get("created_sids") or [one["sid"] for one in state["sessions"]]
    missing = [
        sid
        for sid in sids
        if not ((get_item(member, meta_sk(sid)) or {}).get("is_test", {}).get("BOOL", False))
    ]
    for sid in missing:
        print(f"멈춤: 세션 {sid[:8]}의 META is_test가 true가 아닙니다.")
    print(f"is_test 확인: {len(sids) - len(missing)}/{len(sids)}개 true")
    return 1 if missing else 0


def queue_pointers() -> list[dict]:
    items: list[dict] = []
    kwargs: dict = {
        "TableName": table(),
        "KeyConditionExpression": "PK = :pk",
        "ExpressionAttributeValues": {":pk": s(QUEUE_PK)},
        "ConsistentRead": True,
    }
    while True:
        page = get_client().query(**kwargs)
        items.extend(page["Items"])
        if "LastEvaluatedKey" not in page:
            return items
        kwargs["ExclusiveStartKey"] = page["LastEvaluatedKey"]


def check_queue(argv: list[str]) -> int:
    local = "--local" in argv
    paths = [a for a in argv if a != "--local"]
    created: set[str] = set()
    if paths and Path(paths[0]).exists():
        created = set(json.loads(Path(paths[0]).read_text()).get("created_sids") or [])
    pointers = queue_pointers()
    foreign = 0
    for pointer in pointers:
        member, sid = pointer["member"]["S"], pointer["sid"]["S"]
        if local:
            ok = sid in created
        else:
            meta = get_item(member, meta_sk(sid)) or {}
            ok = meta.get("is_test", {}).get("BOOL", False) is True
        if not ok:
            foreign += 1
            print(f"멈춤: 큐 포인터 세션 {sid[:8]}이(가) 테스트 세션이 아닙니다.")
    kind = "이번 실행 밖" if local else "is_test 아님"
    print(f"큐 확인: 포인터 {len(pointers)}개, {kind} {foreign}개")
    return 1 if foreign else 0


def main(argv: list[str]) -> int:
    if argv and argv[0] == "--check-is-test":
        return check_is_test(Path(argv[1]))
    if argv and argv[0] == "--check-queue":
        return check_queue(argv[1:])
    state_path = Path(argv[0])
    state = json.loads(state_path.read_text())
    price_file = Path(argv[1]) if len(argv) > 1 else Path("judge_worker/prices.verified.json")
    prices = {row["model_id"]: row for row in json.loads(price_file.read_text())}
    member = state["member"]
    sessions = [summarize(member, one["sid"], prices) for one in state["sessions"]]
    every = [x for one in sessions for x in one.pop("_latencies")]
    waits = [x["wait"]["sec"] for x in sessions if x["wait"]["sec"] is not None]
    total_cost = sum((Decimal(x["cost_usd_from_tokens"]) for x in sessions), Decimal(0))
    out = {
        "member": member,
        "price_versions": sorted({row["version"] for row in prices.values()}),
        "sessions": sessions,
        "total": {
            "calls": sum(x["calls"] for x in sessions),
            "calls_by_status": dict(
                sum((Counter(x["calls_by_status"]) for x in sessions), Counter()).most_common()
            ),
            "cost_usd_from_tokens": str(total_cost.quantize(Decimal("0.000001"))),
            "reserved_usd": str(sum((Decimal(x["reserved_usd"]) for x in sessions), Decimal(0))),
            "valid_per_unit": {
                str(k): sum(x["coverage"]["valid_per_unit"][str(k)] for x in sessions)
                for k in range(SLOTS_PER_UNIT + 1)
            },
            "zero_valid_units": sum(x["coverage"]["zero_valid_units"] for x in sessions),
            "by_model": {
                m: {
                    k: sum(x["coverage"]["by_model"][m][k] for x in sessions)
                    for k in ("validated_slots", "slots_tried", "slots_expected")
                }
                for m in MODEL_KEYS
            },
            "after_stop_calls": sum(x["coverage"]["after_stop_calls"] for x in sessions),
            "error_codes_by_model": {
                m: dict(
                    sum(
                        (
                            Counter(x["coverage"]["error_codes_by_model"].get(m, {}))
                            for x in sessions
                        ),
                        Counter(),
                    )
                )
                for m in MODEL_KEYS
            },
            "missing_slots": sum(x["coverage"]["missing_slots"] or 0 for x in sessions),
            "wait_sec": waits,
            "wait_sec_max": max(waits) if waits else None,
            "call_sec": {
                "n": len(every),
                "p50": pct(every, 50),
                "p95": pct(every, 95),
                "max": max(every) if every else None,
                "mean": round(statistics.fmean(every), 3) if every else None,
            },
        },
    }
    stats_path = state_path.parent / "stats.json"
    stats_path.write_text(json.dumps(out, indent=2, ensure_ascii=False) + "\n")
    for one in sessions:
        print(
            f"세션 {one['sid'][:8]}  is_test={one['is_test']}  JOB={one['job_state']}/"
            f"{one['end_reason']}  진행 {one['validated_units']}/{one['chapters']}  "
            f"attempts={one['attempts']} handoffs={one['handoffs']}"
        )
        print(
            f"  대기 {one['wait']['sec']}초({one['wait']['end_status']})  잡기→끝 "
            f"{one['claim_to_end_sec']}초  deadline까지 남은 {one['end_before_deadline_sec']}초"
        )
        print(
            f"  CALL {one['calls']}개 {one['calls_by_status']}  round={one['calls_by_round']}  "
            f"try={one['calls_by_try']}"
        )
        cov = one["coverage"]
        rates = {m: v["rate"] for m, v in cov["by_model"].items()}
        print(
            f"  글뭉치 {cov['units']}개 유효 평가 수별 {cov['valid_per_unit']}  0건 "
            f"{cov['zero_valid_units']}개  모델별 확보율 {rates}  after_stop "
            f"{cov['after_stop_calls']}개  공개 missing {cov['missing_slots']}"
        )
        print(f"  무효 사유(모델별) {cov['error_codes_by_model']}")
        print(f"  토큰 {one['tokens_by_model']}")
        cs = one["call_sec"]
        print(
            f"  호출 시간 n={cs['n']} p50={cs['p50']} p95={cs['p95']} max={cs['max']}초  "
            f"비용(토큰×검증 요금) {one['cost_usd_from_tokens']} USD "
            f"(모름 {one['calls_without_known_cost']}개)"
            f"  예약 {one['reserved_usd']} USD"
        )
        if not one["is_test"]:
            print(
                "  주의: META is_test가 true가 아닙니다. "
                "탈퇴 도구로 지우기 전까지 연구 export에서 빼세요."
            )
    total = out["total"]
    print(
        f"합계  CALL {total['calls']}개 {total['calls_by_status']}  "
        f"비용 {total['cost_usd_from_tokens']} USD"
        f"  예약 {total['reserved_usd']} USD"
    )
    print(
        f"합계  유효 평가 수별 {total['valid_per_unit']}  "
        f"0건 글뭉치 {total['zero_valid_units']}개  "
        f"after_stop {total['after_stop_calls']}개  공개 missing {total['missing_slots']}"
    )
    print(f"합계  무효 사유(모델별) {total['error_codes_by_model']}")
    cs = total["call_sec"]
    print(
        f"합계  호출 시간 n={cs['n']} p50={cs['p50']} p95={cs['p95']} max={cs['max']}초  "
        f"대기(초) {total['wait_sec']} 최대 {total['wait_sec_max']}"
    )
    print(f"저장: {stats_path}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
