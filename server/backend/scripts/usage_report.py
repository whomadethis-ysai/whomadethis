"""Usage tables (sessions, surveys, AI requests) from the DynamoDB table. Read-only.

Usage:
  uv run python -m scripts.usage_report [--days N] [--by day] [--json] [--include-smoke]
                                        [--channel main|preview|preview:<variant>/<version>]
                                        [--max-cost USD] [--yes]

Before scanning it calls DescribeTable (free) and prints the estimated scan cost. Above
--max-cost (or on a PROVISIONED table, whose scan uses the live API's read capacity) it stops
unless --yes is given. Smoke sessions (topic "[smoke] ...") are left out unless
--include-smoke. Only ids, statuses, variants, times and latencies are read: the projection
never asks for writing text, prompts, AI responses or event payloads, and the topic is used
only for the smoke check and never printed.
"""

import argparse
import json
import math
import statistics
import sys
import unicodedata
from collections import Counter
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone

from app.channel import preview_of
from app.store import get_client, table

KST = timezone(timedelta(hours=9))
STATUS_ORDER = ["writing", "submitted", "pre_done", "revealed", "post_done"]

# On-demand read request units, ap-northeast-2: USD 0.1355 per million RRU.
# Source: AWS Price List API (pricing get-products, AmazonDynamoDB, usagetype
# APN2-ReadRequestUnits, effective 2026-11-01), checked 2026-11-16.
RRU_USD_PER_MILLION = 0.1355
DEFAULT_MAX_COST_USD = 0.05

# Only what the tables need. Attribute names go through placeholders (status is reserved).
PROJECTED = [
    "PK",
    "SK",
    "status",
    "variant",
    "channel",
    "created_at",
    "topic",
    "latency_ms",
    "model_id",
    "error_code",
]


# ---------------------------------------------------------------- cost guard (pure)


def estimate_scan(size_bytes: int) -> tuple[float, float]:
    """(read request units, USD) of one eventually consistent full scan:
    0.5 RRU per 4 KB read (per-page rounding ignored)."""
    rru = math.ceil(max(size_bytes, 0) / 4096) * 0.5
    return rru, rru * RRU_USD_PER_MILLION / 1_000_000


@dataclass
class CostCheck:
    ok: bool
    lines: list[str]  # always printed; the last one says why it stopped when not ok
    estimate: dict


def check_cost(description: dict, max_cost: float, yes: bool) -> CostCheck:
    """Decide from a DescribeTable `Table` dict whether the scan may run."""
    size = int(description.get("TableSizeBytes", 0))
    # Tables that were never on-demand may have no BillingModeSummary: that means provisioned.
    billing = description.get("BillingModeSummary", {}).get("BillingMode", "PROVISIONED")
    rru, usd = estimate_scan(size)
    estimate = {"billing_mode": billing, "size_bytes": size, "rru": rru, "usd": usd}
    if billing == "PROVISIONED":
        lines = [
            f"예상 스캔: 테이블 {size / 1024:,.0f} KB, 약 {rru:,.0f} RRU, 프로비저닝 모드라 "
            "요청당 비용은 없음 (크기는 약 6시간마다 갱신되어 늦을 수 있음)",
            "주의: 스캔이 테이블의 읽기 용량을 써서 실제 API 요청이 느려지거나 거절될 수 있습니다.",
        ]
        if not yes:
            lines.append("멈춤: 프로비저닝 모드 테이블은 --yes를 붙여야 스캔합니다.")
        return CostCheck(yes, lines, estimate)
    lines = [
        f"예상 스캔: 테이블 {size / 1024:,.0f} KB, 약 {rru:,.0f} RRU, 약 ${usd:.6f} "
        "(온디맨드, 크기는 약 6시간마다 갱신되어 늦을 수 있음)"
    ]
    if usd > max_cost and not yes:
        lines.append(
            f"멈춤: 예상 비용 ${usd:.6f}가 기준 ${max_cost:.6f}(--max-cost)를 넘습니다. "
            "그래도 실행하려면 --yes를 붙이세요."
        )
        return CostCheck(False, lines, estimate)
    return CostCheck(True, lines, estimate)


def describe() -> dict:
    return get_client().describe_table(TableName=table())["Table"]


# ---------------------------------------------------------------- records


def scan_items() -> list[dict]:
    """Eventually consistent scan (half the cost of a consistent one), projected attributes."""
    names = {f"#a{i}": a for i, a in enumerate(PROJECTED)}
    paginator = get_client().get_paginator("scan")
    items: list[dict] = []
    for page in paginator.paginate(
        TableName=table(),
        ProjectionExpression=", ".join(names),
        ExpressionAttributeNames=names,
    ):
        items.extend(page.get("Items", []))
    return items


def _v(item: dict, name: str):
    value = item.get(name)
    if value is None:
        return None
    return value.get("S", value.get("N"))


@dataclass
class SessionRow:
    member: str
    sid: str
    variant: str
    status: str
    channel: str
    created_at: datetime | None
    smoke: bool
    ai: Counter = field(default_factory=Counter)
    latencies: list[int] = field(default_factory=list)

    def reached(self, status: str) -> bool:
        if self.status not in STATUS_ORDER:
            return False
        return STATUS_ORDER.index(self.status) >= STATUS_ORDER.index(status)


def _parse_ts(ts: str | None) -> datetime | None:
    return datetime.fromisoformat(ts.replace("Z", "+00:00")) if ts else None


def records(items: list[dict]) -> list[SessionRow]:
    """Sessions with their AI request statuses and model latencies (mock and errors left out)."""
    metas: dict[tuple[str, str], dict] = {}
    reqs: list[tuple[tuple[str, str], dict]] = []
    res: list[tuple[tuple[str, str], dict]] = []
    for it in items:
        pk, sk = it["PK"]["S"], it["SK"]["S"]
        if not pk.startswith("M#") or not sk.startswith("S#"):
            continue
        parts = sk.split("#")
        if len(parts) < 3:
            continue
        sess = (pk[2:], parts[1])
        if parts[2] == "META":
            metas[sess] = it
        elif parts[2] == "AI" and len(parts) >= 5 and parts[4] == "REQ":
            reqs.append((sess, it))
        elif parts[2] == "AI" and len(parts) >= 5 and parts[4] == "RES":
            res.append((sess, it))

    rows = {
        sess: SessionRow(
            member=sess[0],
            sid=sess[1],
            variant=_v(m, "variant") or "?",
            status=_v(m, "status") or "?",
            channel=_v(m, "channel") or "main",  # sessions from before channels are main
            created_at=_parse_ts(_v(m, "created_at")),
            smoke=(_v(m, "topic") or "").startswith("[smoke]"),
        )
        for sess, m in metas.items()
    }
    for sess, it in reqs:
        if sess in rows:
            rows[sess].ai[_v(it, "status") or "?"] += 1
    for sess, it in res:
        model = _v(it, "model_id")
        if sess in rows and "error_code" not in it and model and model != "mock":
            if _v(it, "latency_ms") is not None:
                rows[sess].latencies.append(int(_v(it, "latency_ms")))
    return sorted(rows.values(), key=lambda r: r.created_at or datetime.min.replace(tzinfo=KST))


def select(
    sessions: list[SessionRow], days: int | None, now: datetime, include_smoke: bool
) -> tuple[list[SessionRow], int]:
    """Sessions in range, and how many smoke sessions in range were left out.
    --days N means created on or after KST midnight N-1 days before today (1 = today)."""
    if days is not None:
        start = datetime.combine(
            now.astimezone(KST).date() - timedelta(days=days - 1), datetime.min.time(), KST
        )
        sessions = [s for s in sessions if s.created_at and s.created_at >= start]
    if include_smoke:
        return sessions, 0
    kept = [s for s in sessions if not s.smoke]
    return kept, len(sessions) - len(kept)


# ---------------------------------------------------------------- tables

COLUMNS = ["세션", "제출", "PRE", "POST", "AI 요청", "AI 수락", "AI 실패", "AI 응답 중앙값(ms)"]
JSON_KEYS = [
    "sessions",
    "submitted",
    "pre_done",
    "post_done",
    "ai_requests",
    "ai_accepted",
    "ai_failed",
    "ai_latency_median_ms",
]


def _counts(group: list[SessionRow]) -> list:
    lat = [ms for s in group for ms in s.latencies]
    return [
        len(group),
        sum(s.reached("submitted") for s in group),
        sum(s.reached("pre_done") for s in group),
        sum(s.reached("post_done") for s in group),
        sum(sum(s.ai.values()) for s in group),
        sum(s.ai["accepted"] for s in group),
        sum(s.ai["failed"] + s.ai["client_error"] for s in group),  # same as app/metrics.py
        round(statistics.median(lat)) if lat else None,
    ]


def in_channel(channel: str, wanted: str) -> bool:
    """`preview` matches every preview build; anything else must match exactly."""
    return channel.startswith("preview:") if wanted == "preview" else channel == wanted


def summarize(sessions: list[SessionRow], by: str) -> list[tuple[str, list]]:
    """[(group name, counts)] sorted by name, plus a 합계 row."""

    def key_of(s: SessionRow) -> str:
        if by == "day":
            return s.created_at.astimezone(KST).date().isoformat() if s.created_at else "?"
        return getattr(s, by)

    groups: dict[str, list[SessionRow]] = {}
    for s in sessions:
        groups.setdefault(key_of(s), []).append(s)
    rows = [(name, _counts(groups[name])) for name in sorted(groups)]
    rows.append(("합계", _counts(sessions)))
    return rows


def _width(text: str) -> int:
    return sum(2 if unicodedata.east_asian_width(c) in "WF" else 1 for c in text)


def render(title: str, first: str, rows: list[tuple[str, list]]) -> str:
    header = [first, *COLUMNS]
    body = [[name, *("-" if v is None else str(v) for v in vals)] for name, vals in rows]
    widths = [max(_width(r[i]) for r in [header, *body]) for i in range(len(header))]

    def line(cells: list[str]) -> str:
        out = [cells[0] + " " * (widths[0] - _width(cells[0]))]
        out += [" " * (w - _width(c)) + c for c, w in zip(cells[1:], widths[1:], strict=True)]
        return "  ".join(out)

    sep = "  ".join("-" * w for w in widths)
    return "\n".join([title, line(header), sep, *(line(r) for r in body)])


def _kst(dt: datetime | None) -> str:
    return dt.astimezone(KST).strftime("%Y-%m-%d %H:%M") if dt else "-"


def report(sessions: list[SessionRow], smoke_excluded: int, by_day: bool) -> dict:
    times = [s.created_at for s in sessions if s.created_at]
    out = {
        "table": table(),
        "from_kst": _kst(min(times)) if times else None,
        "to_kst": _kst(max(times)) if times else None,
        "smoke_excluded": smoke_excluded,
        "by_member": summarize(sessions, "member"),
        "by_variant": summarize(sessions, "variant"),
        "by_channel": summarize(sessions, "channel"),
    }
    if by_day:
        out["by_day"] = summarize(sessions, "day")
    return out


def as_text(rep: dict) -> str:
    span = f"{rep['from_kst']} ~ {rep['to_kst']} (KST)" if rep["from_kst"] else "세션 없음"
    total = rep["by_member"][-1][1][0]
    parts = [
        f"테이블 {rep['table']} · 세션 {total}개 · {span}"
        f" · smoke 세션 {rep['smoke_excluded']}개 제외",
        "",
        render("팀원별", "팀원", rep["by_member"]),
        "",
        render("변형별", "변형", rep["by_variant"]),
        "",
        render("채널별 (main = /v/, preview:<변형>/<버전> = /p/)", "채널", rep["by_channel"]),
    ]
    if "by_day" in rep:
        parts += ["", render("날짜별 (KST)", "날짜", rep["by_day"])]
    parts += [
        "",
        "AI 요청: 결과와 상관없이 보낸 요청 전부(아직 답을 고르지 않은 것, 패널 답 포함). "
        "AI 실패: failed + client_error. 응답 중앙값은 mock·오류 응답 제외.",
    ]
    return "\n".join(parts)


def as_json(rep: dict, estimate: dict) -> str:
    def rows(table_rows):
        return [{"name": n, **dict(zip(JSON_KEYS, v, strict=True))} for n, v in table_rows]

    out = {k: v for k, v in rep.items() if not k.startswith("by_")}
    out["scan_estimate"] = estimate
    for k in ("by_member", "by_variant", "by_channel", "by_day"):
        if k in rep:
            out[k] = rows(rep[k])
    return json.dumps(out, ensure_ascii=False, indent=2)


# ---------------------------------------------------------------- main


def main(argv: list[str], now: datetime | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--days", type=int, help="KST calendar days including today (1 = today)")
    parser.add_argument("--by", choices=["day"], help="add a per-day table")
    parser.add_argument("--json", action="store_true", help="JSON instead of tables")
    parser.add_argument("--include-smoke", action="store_true")
    parser.add_argument(
        "--channel", help="only this channel: main, preview, or preview:<variant>/<version>"
    )
    parser.add_argument("--max-cost", type=float, default=DEFAULT_MAX_COST_USD, help="USD")
    parser.add_argument("--yes", action="store_true", help="scan even above --max-cost")
    args = parser.parse_args(argv)
    if args.days is not None and args.days < 1:
        parser.error("--days must be 1 or more")
    if args.channel and not (args.channel in ("main", "preview") or preview_of(args.channel)):
        parser.error("--channel must be main, preview or preview:<variant>/<version>")

    check = check_cost(describe(), args.max_cost, args.yes)
    # Estimate goes to stderr so --json stdout stays machine-readable.
    for line in check.lines:
        print(line, file=sys.stderr)
    if not check.ok:
        return 2

    rows = records(scan_items())
    if args.channel:  # before select, so the smoke count is for this channel too
        rows = [s for s in rows if in_channel(s.channel, args.channel)]
    sessions, smoke = select(rows, args.days, now or datetime.now(KST), args.include_smoke)
    rep = report(sessions, smoke, args.by == "day")
    print(as_json(rep, check.estimate) if args.json else as_text(rep))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
