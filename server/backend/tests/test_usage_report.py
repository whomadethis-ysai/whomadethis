"""usage_report: read-only usage tables and the scan cost guard."""

import json
from datetime import datetime

import pytest
from fastapi.testclient import TestClient

from app.main import app
from scripts import usage_report as ur
from scripts.usage_report import KST, check_cost, estimate_scan, records, select, summarize
from tests.helpers import Session

NOW = datetime(2026, 11, 16, 12, 0, tzinfo=KST)

# ---------------------------------------------------------------- cost guard


def test_estimate_is_half_a_unit_per_4kb_rounded_up():
    assert estimate_scan(0) == (0, 0)
    assert estimate_scan(4096)[0] == 0.5
    assert estimate_scan(4097)[0] == 1.0
    rru, usd = estimate_scan(1024**3)  # 1 GiB
    assert rru == 131072
    assert usd == pytest.approx(131072 * ur.RRU_USD_PER_MILLION / 1_000_000)


def _desc(size: int, billing: str | None = "PAY_PER_REQUEST") -> dict:
    out = {"TableSizeBytes": size}
    if billing:
        out["BillingModeSummary"] = {"BillingMode": billing}
    return out


def test_small_on_demand_table_runs_and_prints_one_estimate_line():
    check = check_cost(_desc(361_343), 0.05, yes=False)
    assert check.ok
    assert len(check.lines) == 1
    assert "RRU" in check.lines[0] and "$" in check.lines[0]


def test_above_max_cost_stops_unless_yes():
    big = _desc(1024**3)  # 1 GiB: about $0.0178 per scan
    stopped = check_cost(big, 0.01, yes=False)
    assert not stopped.ok
    assert "--yes" in stopped.lines[-1]
    assert check_cost(big, 0.01, yes=True).ok
    assert check_cost(big, 0.05, yes=False).ok


@pytest.mark.parametrize("billing", ["PROVISIONED", None])
def test_provisioned_table_needs_yes(billing):
    stopped = check_cost(_desc(1000, billing), 0.05, yes=False)
    assert not stopped.ok
    assert stopped.estimate["billing_mode"] == "PROVISIONED"
    assert any("읽기 용량" in line for line in stopped.lines)
    assert check_cost(_desc(1000, billing), 0.05, yes=True).ok


def test_main_refuses_before_scanning(monkeypatch, capsys):
    monkeypatch.setattr(ur, "describe", lambda: _desc(1024**3))

    def no_scan():
        raise AssertionError("scanned despite the cost guard")

    monkeypatch.setattr(ur, "scan_items", no_scan)
    assert ur.main(["--max-cost", "0.001"]) == 2
    assert "멈춤" in capsys.readouterr().err

    monkeypatch.setattr(ur, "describe", lambda: _desc(1000, "PROVISIONED"))
    assert ur.main([]) == 2


# ---------------------------------------------------------------- aggregation (pure)


def _meta(member, sid, variant, status, created, topic="주제"):
    return {
        "PK": {"S": f"M#{member}"},
        "SK": {"S": f"S#{sid}#META"},
        "variant": {"S": variant},
        "status": {"S": status},
        "created_at": {"S": created},
        "topic": {"S": topic},
    }


def _req(member, sid, rid, status):
    return {
        "PK": {"S": f"M#{member}"},
        "SK": {"S": f"S#{sid}#AI#{rid}#REQ"},
        "status": {"S": status},
    }


def _res(member, sid, rid, ms, model="global.amazon.nova", error=None):
    item = {
        "PK": {"S": f"M#{member}"},
        "SK": {"S": f"S#{sid}#AI#{rid}#RES#1"},
        "latency_ms": {"N": str(ms)},
        "model_id": {"S": model},
    }
    if error:
        item["error_code"] = {"S": error}
    return item


ITEMS = [
    _meta("member1", "a", "v1", "post_done", "2026-11-16T01:00:00.000Z"),
    _req("member1", "a", "r1", "accepted"),
    _res("member1", "a", "r1", 1000),
    _req("member1", "a", "r2", "failed"),
    _res("member1", "a", "r2", 25000, error="timeout"),  # errors are not response times
    _req("member1", "a", "r3", "rejected"),
    _res("member1", "a", "r3", 3000),
    _meta("member1", "b", "v2", "pre_done", "2026-11-10T01:00:00.000Z"),
    _req("member1", "b", "r4", "accepted"),
    _res("member1", "b", "r4", 0, model="mock"),  # mock is not a response time
    _meta("member2", "c", "v1", "writing", "2026-11-15T16:00:00.000Z"),  # 11-16 01:00 KST
    _meta("member2", "e", "v2", "revealed", "2026-11-16T02:00:00.000Z"),  # PRE done, POST not yet
    _req("member2", "e", "r6", "client_error"),  # counts as a failure, like app/metrics.py
    _meta("lead", "d", "v1", "post_done", "2026-11-16T00:00:00.000Z", topic="[smoke] 확인"),
    _req("lead", "d", "r5", "accepted"),
    {"PK": {"S": "RATE#member1"}, "SK": {"S": "DAY#20261116"}},
    {"PK": {"S": "M#member1"}, "SK": {"S": "S#a#AIACTIVE"}},
]


def _table(rows):
    return {name: vals for name, vals in rows}


def test_tables_by_member_and_variant_leave_smoke_out():
    sessions, smoke = select(records(ITEMS), None, NOW, include_smoke=False)
    assert smoke == 1
    by_member = _table(summarize(sessions, "member"))
    # sessions, submitted, PRE, POST, AI requests, accepted, failed, latency median
    assert by_member["member1"] == [2, 2, 2, 1, 4, 2, 1, 2000]
    assert by_member["member2"] == [2, 1, 1, 0, 1, 0, 1, None]
    assert "lead" not in by_member
    assert by_member["합계"][:7] == [4, 3, 3, 1, 5, 2, 2]
    by_variant = _table(summarize(sessions, "variant"))
    assert by_variant["v1"] == [2, 1, 1, 1, 3, 1, 1, 2000]
    assert by_variant["v2"] == [2, 2, 2, 0, 2, 1, 1, None]


def test_include_smoke_keeps_it():
    sessions, smoke = select(records(ITEMS), None, NOW, include_smoke=True)
    assert smoke == 0
    assert _table(summarize(sessions, "member"))["lead"][:6] == [1, 1, 1, 1, 1, 1]


def test_days_counts_kst_calendar_days():
    today, _ = select(records(ITEMS), 1, NOW, include_smoke=False)
    assert sorted(s.sid for s in today) == ["a", "c", "e"]  # c is 11-16 01:00 KST, 11-15 in UTC
    week, smoke = select(records(ITEMS), 7, NOW, include_smoke=False)
    assert sorted(s.sid for s in week) == ["a", "b", "c", "e"]
    assert smoke == 1
    by_day = _table(summarize(week, "day"))
    assert by_day["2026-11-16"][0] == 3 and by_day["2026-11-10"][0] == 1


# ---------------------------------------------------------------- against DynamoDB Local


def test_scan_reads_only_projected_attributes_and_counts_real_sessions(capsys):
    client = TestClient(app, headers={"Authorization": "Bearer dev-member2"})
    real = Session.create(client)
    real.send()
    assert real.ai().status_code == 200
    smoke = Session.create(client, topic="[smoke] 배포 확인")

    items = ur.scan_items()
    assert all(set(i) <= set(ur.PROJECTED) for i in items)  # no text, prompts or payloads
    mine = {real.sid, smoke.sid}
    rows = [r for r in records(items) if r.sid in mine]
    sessions, smoke_count = select(rows, 1, datetime.now(KST), include_smoke=False)
    assert [s.sid for s in sessions] == [real.sid]
    assert smoke_count == 1
    assert _table(summarize(sessions, "member"))["member2"][:5] == [1, 0, 0, 0, 1]
    assert _table(summarize(sessions, "variant"))["_template"][0] == 1

    # The command end to end: estimate on stderr, JSON on stdout.
    assert ur.main(["--json", "--by", "day", "--days", "1"]) == 0
    out = capsys.readouterr()
    assert "RRU" in out.err
    data = json.loads(out.out)
    assert data["scan_estimate"]["billing_mode"] == "PAY_PER_REQUEST"
    assert data["smoke_excluded"] >= 1
    assert {"by_member", "by_variant", "by_day"} <= set(data)
    assert data["by_member"][-1]["name"] == "합계"
    assert set(data["by_member"][0]) == {"name", *ur.JSON_KEYS}


def test_text_output_has_korean_headers(capsys):
    assert ur.main(["--days", "1"]) == 0
    out = capsys.readouterr().out
    assert out.startswith("테이블 ")
    assert "팀원별" in out and "변형별" in out and "날짜별" not in out
    assert "smoke 세션" in out
    assert datetime.now(KST).date().isoformat() in out


def test_channels_have_their_own_table_and_filter():
    items = [
        *ITEMS,
        {**_meta("member3", "p1", "v1", "writing", "2026-11-16T03:00:00.000Z"),
         "channel": {"S": "preview:v1/try"}},
    ]  # fmt: skip
    sessions, _ = select(records(items), None, NOW, include_smoke=False)
    by_channel = _table(summarize(sessions, "channel"))
    assert by_channel["main"][0] == 4  # no channel attribute = main
    assert by_channel["preview:v1/try"][0] == 1
    assert ur.in_channel("preview:v1/try", "preview")
    assert ur.in_channel("preview:v1/try", "preview:v1/try")
    assert not ur.in_channel("main", "preview")
    assert not ur.in_channel("preview:v1/try", "main")
