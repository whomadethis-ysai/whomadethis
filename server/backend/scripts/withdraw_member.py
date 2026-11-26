"""Withdraw a participant: delete their records from the table and the blob store.

Usage:
  uv run python -m scripts.withdraw_member --member <id>                       # report only
  uv run python -m scripts.withdraw_member --member <id> --session <sid> ...   # some sessions
  uv run python -m scripts.withdraw_member --member <id> --apply [--yes]       # delete
  uv run python -m scripts.withdraw_member --member <id> --scan-check [--max-cost USD]
      [--accept-cost]

The consent text tells participants to give the lead their participation code to have their
records deleted. This finds everything of that member and, with --apply, deletes it.

What belongs to a member (found by key, no Scan):
  - table items PK M#<member>: every session item S#<sid>#... (META, EV, AI REQ/RES,
    AIACTIVE, SNAP, SURVEY, METRICS, REVIEW, ADOPTION, CHAPTER#MANIFEST, CHAPTERREVIEW,
    JUDGE#RESULT/EXPOSURE, anything else under S#<sid>#) and the member-level items
    (CHAPTER-ASSIGNMENT#..., JUDGE-ASSIGNMENT#..., and CONSENT#/ONBOARDING# from contract
    2.26.0 when they exist). An unknown kind under the member's PK is deleted too and named
    in the report.
  - table items PK RATE#<member> (AI rate counters; whole-member withdrawal only).
  - the automatic Judge's items of each session (contract 2.28.0, app/judge_job.py): PK
    JW#<member>#<sid> (JOB, ATTEMPT#..., CALL#...; one Query per session, the sessions found
    under M#<member> plus, for the whole member, those named by earlier tombstones and by the
    member's queue pointers) and the queue pointers PK JUDGEQ#study SK <deadline_at>#<sid> whose
    `member` is this member (one Query of that small partition). A key a JW# item refers to must
    be under that session's blobs/judge/<member>/<sid>/ (judge_job.call_blob_prefix); any other
    one stops --apply. The CONTROL item JUDGECTL#study (pause switch, daily spend) is never
    deleted.
  - blobs under snapshots/<member>/, blobs/events/<member>/, blobs/ai/<member>/,
    events/<member>/ (older local payload key) and verification/<member>/ (per session:
    <root><member>/<sid>/ of those and the one file verification/<member>/<sid>.json), and
    blobs/judge/<member>/ (the Judge worker's raw answers).
    With DATA_BUCKET (versioned) every object version and delete marker under those keys is
    listed and deleted, not only the current object.
  - keys an item refers to (s3_key, *_s3_key, *_doc_key such as META baseline_doc_key). In
    today's layout they are all under the prefixes above. A referenced key elsewhere stops
    --apply: one under another member's (or, with --session, another session's) prefix, or
    one that is not a plain relative key (.., odd characters), is never deleted; any other
    key ("outside") is deleted only with --delete-outside-refs.
  - a referenced key with no object version found also stops --apply (a wrong DATA_BUCKET
    would otherwise delete the items and leave the text in the real bucket), unless
    --allow-missing-blobs or an earlier run of this member did not finish (its blobs may
    already be gone). With a real table (DDB_ENDPOINT_URL empty) DATA_BUCKET is required.
  - a session still `writing` stops --apply until the lead has removed the participant's
    token from the SSM token map (the server caches it 5 minutes) and passes --token-revoked.
  - a Judge JOB a worker may be working on stops --apply until the lead has stopped the worker
    (pause it with the CONTROL item JUDGECTL#study, or scale the service to 0) and passes
    --judge-stopped: a JOB `running` with a lease that has not expired, or an open JOB (queued,
    released, lease expired) for a worker (worker_expected) before its deadline, which a worker
    may still claim. A running worker would otherwise write its CALL items and raw-answer blobs
    after they were deleted.
  Left alone: CHAPTER-BLOCK#... CURSOR (the shared allocation cursor: a position and role
  order, nothing of the member) and research/dashboard/snapshot.json (aggregate only; the lead
  regenerates it from a fresh export).

--session limits the withdrawal to those sessions: member-level items and rate counters stay.

Order (re-running after a failure continues, because every run finds what is left by key):
  1. a tombstone item PK WITHDRAWAL#<member> SK RUN#<time> (status started, no text; its
     session_ids and judge_session_ids let a re-run find a session whose M# items or queue
     pointer an earlier run already deleted),
  2. referenced blobs outside the member prefixes (none in today's layout; only with
     --delete-outside-refs),
  3. the sessions' META items, so export / usage_report / reconcile stop seeing a
     half-deleted session as a session,
  4. the Judge queue pointers, so no worker picks the JOB up again,
  5. blob objects (all versions) under the member or session prefixes,
  6. the Judge items (CALL and ATTEMPT, the JOB last),
  7. the remaining items (session items, then member-level items, then rate counters),
  8. the tombstone gets the counts, status complete or incomplete, and what remains.

--scan-check (report only) also scans PK/SK of the whole table for any other item whose key
names the member (cost estimate and --max-cost like usage_report; --accept-cost there is
usage_report's --yes, and --yes here only skips the typed confirmation of --apply). A JW#
partition not found by key (no M#, tombstone or pointer names its session) is listed with its
sid; --session <sid> deletes it.
"""

import argparse
import contextlib
import re
import sys
import time
from collections import Counter
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from app import blobs
from app.config import get_settings
from app.judge_job import (
    CALL_BLOB_ROOT,
    CONTROL_PK,
    JOB_SK,
    OPEN_STATES,
    QUEUE_PK,
    call_blob_prefix,
    job_pk,
)
from app.store import canonical_json, get_client, now_iso, pk, table

TOOL_VERSION = "withdraw-member-v3"
TEAM_ID = re.compile(r"^(lead|member[0-9]+)$")
ID_PATTERN = re.compile(r"^[A-Za-z0-9_-]{1,64}$")
SID_PATTERN = re.compile(r"^[A-Za-z0-9-]{1,64}$")
TOMBSTONE_PREFIX = "WITHDRAWAL#"
BLOB_ROOTS = ("snapshots/", "blobs/events/", "blobs/ai/", "events/", CALL_BLOB_ROOT)
KNOWN_ROOTS = (*BLOB_ROOTS, "verification/")
SAFE_KEY = re.compile(r"^[A-Za-z0-9._-]+(/[A-Za-z0-9._-]+)*$")
BATCH = 25
S3_DELETE_BATCH = 1000


# ---------------------------------------------------------------- discovery


def query_pk(pk_value: str) -> list[dict]:
    client = get_client()
    items: list[dict] = []
    kwargs: dict[str, Any] = {
        "TableName": table(),
        "KeyConditionExpression": "PK = :pk",
        "ExpressionAttributeValues": {":pk": {"S": pk_value}},
        "ConsistentRead": True,
    }
    while True:
        resp = client.query(**kwargs)
        items.extend(resp.get("Items", []))
        if "LastEvaluatedKey" not in resp:
            return items
        kwargs["ExclusiveStartKey"] = resp["LastEvaluatedKey"]


def item_kind(sk: str) -> str:
    """Report label of an item, from its SK only."""
    parts = sk.split("#")
    if parts[0] == "S" and len(parts) >= 3:
        if parts[2] == "AI" and len(parts) >= 5:
            return f"AI#{parts[4]}"
        if parts[2] in ("JUDGE", "CHAPTER") and len(parts) >= 4:
            return f"{parts[2]}#{parts[3]}"
        return parts[2]
    return parts[0]


def judge_kind(item: dict) -> str:
    """Report label of a Judge item: JW#JOB, JW#ATTEMPT, JW#CALL, or JUDGEQ (queue pointer)."""
    if item["PK"]["S"] == QUEUE_PK:
        return "JUDGEQ"
    return "JW#" + item["SK"]["S"].split("#")[0]


def blob_refs(item: dict) -> set[str]:
    return {
        v["S"]
        for name, v in item.items()
        if (name == "s3_key" or name.endswith(("_s3_key", "_doc_key"))) and "S" in v
    }


def safe_key(blob_key: str) -> bool:
    """A plain relative key: no leading /, no empty, . or .. segment, plain characters."""
    return bool(SAFE_KEY.fullmatch(blob_key)) and not any(
        part in (".", "..") for part in blob_key.split("/")
    )


def _local_path(blob_key: str) -> Path:
    """The local file of a key, refusing anything that resolves outside the blob root."""
    base = blobs.root().resolve()
    path = (base / blob_key).resolve()
    if not safe_key(blob_key) or not path.is_relative_to(base) or path == base:
        raise ValueError(f"blob key outside the blob root: {blob_key!r}")
    return path


def approx_size(item: dict) -> int:
    """Rough item size for the report (names + values as JSON), never printed per item."""
    return sum(len(name) + len(canonical_json(v).encode()) for name, v in item.items())


@dataclass
class BlobVersion:
    key: str
    version_id: str | None  # None: local file or an unversioned object
    size: int
    delete_marker: bool = False


@dataclass
class Plan:
    member: str
    sessions: list[str] | None  # None: the whole member
    items: list[dict] = field(default_factory=list)
    rate_items: list[dict] = field(default_factory=list)
    session_ids: list[str] = field(default_factory=list)
    prefixes: list[str] = field(default_factory=list)
    exact_keys: list[str] = field(default_factory=list)  # referenced or verification/<m>/<sid>
    outside_refs: list[str] = field(default_factory=list)  # referenced, not a known prefix
    blocked_refs: list[str] = field(default_factory=list)  # another owner's prefix, or unsafe
    missing_refs: list[str] = field(default_factory=list)  # referenced, no object version
    blob_versions: list[BlobVersion] = field(default_factory=list)
    tombstones: list[dict] = field(default_factory=list)
    judge_items: list[dict] = field(default_factory=list)  # PK JW#<member>#<sid>
    judge_queue: list[dict] = field(default_factory=list)  # PK JUDGEQ#study, this member's
    # Every session whose JW# partition was queried (M#, earlier tombstones, queue pointers).
    # The tombstone keeps them, so a re-run finds a pointer-only session after its pointer went.
    judge_session_ids: list[str] = field(default_factory=list)

    @property
    def whole_member(self) -> bool:
        return self.sessions is None

    def metas(self) -> list[dict]:
        return [
            i
            for i in self.items
            if i["SK"]["S"].startswith("S#") and item_kind(i["SK"]["S"]) == "META"
        ]

    def writing(self) -> list[str]:
        return sorted(
            i["SK"]["S"].split("#")[1]
            for i in self.metas()
            if i.get("status", {}).get("S") == "writing"
        )

    def judge_active(self, now: str) -> list[str]:
        """Sessions whose JOB a worker may hold or take now: running with a lease that has not
        expired (even past the deadline: a late answer is still written), or still open
        (queued, released or with an expired lease) for a worker before its deadline, which
        judge_job.claim_request lets a worker claim."""
        active = set()
        for job in self.judge_items:
            if job["SK"]["S"] != JOB_SK:
                continue
            state = job.get("state", {}).get("S")
            lease = job.get("lease_until", {}).get("S", "")
            claimable = (
                state in OPEN_STATES
                and job.get("worker_expected", {}).get("BOOL", False)
                and job.get("deadline_at", {}).get("S", "") > now
            )
            if (state == "running" and lease > now) or claimable:
                active.add(job["PK"]["S"].rsplit("#", 1)[1])
        return sorted(active)

    def empty(self) -> bool:
        return not (
            self.items
            or self.rate_items
            or self.blob_versions
            or self.judge_items
            or self.judge_queue
        )

    def unfinished_runs(self) -> int:
        return sum(1 for t in self.tombstones if t.get("status", {}).get("S") != "complete")


def _prefixes(member: str, sessions: list[str] | None) -> tuple[list[str], list[str]]:
    if sessions is None:
        return [f"{r}{member}/" for r in BLOB_ROOTS] + [f"verification/{member}/"], []
    prefixes = [f"{r}{member}/{sid}/" for sid in sessions for r in BLOB_ROOTS]
    return prefixes, [f"verification/{member}/{sid}.json" for sid in sessions]


def list_versions(prefix: str, exact: bool = False) -> list[BlobVersion]:
    """Every version and delete marker under prefix (exact: of that one key)."""
    if bucket := blobs._bucket():
        out: list[BlobVersion] = []
        pages = blobs._s3().get_paginator("list_object_versions")
        for page in pages.paginate(Bucket=bucket, Prefix=prefix):
            for v in page.get("Versions", []):
                if not exact or v["Key"] == prefix:
                    out.append(BlobVersion(v["Key"], v.get("VersionId"), int(v.get("Size", 0))))
            for m in page.get("DeleteMarkers", []):
                if not exact or m["Key"] == prefix:
                    out.append(BlobVersion(m["Key"], m.get("VersionId"), 0, delete_marker=True))
        return out
    base = blobs.root().resolve()
    path = _local_path(prefix.rstrip("/"))
    if exact:
        return [BlobVersion(prefix, None, path.stat().st_size)] if path.is_file() else []
    if not path.is_dir():
        return []
    return [
        BlobVersion(p.relative_to(base).as_posix(), None, p.stat().st_size)
        for p in sorted(path.rglob("*"))
        if p.is_file()
    ]


def discover_judge(
    member: str, sids: set[str], whole_member: bool
) -> tuple[list[dict], list[dict], list[str]]:
    """The queue pointers of the member (one Query of the small JUDGEQ#study partition: SK
    <deadline_at>#<sid>, and the pointer names its member and sid) and the JW#<member>#<sid>
    items (a Query per session). Without --session the sessions the member's pointers name are
    looked up too. Never the CONTROL item (another PK). Returns (items, pointers, the sessions
    queried)."""
    queue = []
    for q in query_pk(QUEUE_PK):
        sid = q["SK"]["S"].rsplit("#", 1)[-1]
        if q.get("member", {}).get("S") != member or q.get("sid", {}).get("S", sid) != sid:
            continue
        if whole_member and SID_PATTERN.fullmatch(sid):
            sids = sids | {sid}
        if sid in sids:
            queue.append(q)
    items: list[dict] = []
    for sid in sorted(sids):
        items.extend(query_pk(job_pk(member, sid)))
    return items, queue, sorted(sids)


def discover(member: str, sessions: list[str] | None) -> Plan:
    plan = Plan(member, sessions)
    plan.tombstones = query_pk(f"{TOMBSTONE_PREFIX}{member}")
    items = query_pk(pk(member))
    if sessions is not None:
        wanted = tuple(f"S#{sid}#" for sid in sessions)
        items = [i for i in items if i["SK"]["S"].startswith(wanted)]
    else:
        plan.rate_items = query_pk(f"RATE#{member}")
    plan.items = items
    found = {i["SK"]["S"].split("#")[1] for i in items if i["SK"]["S"].startswith("S#")}
    plan.session_ids = sorted(found | set(sessions or ()))
    # An earlier run may have deleted a session's M# items before its JW# items (it stopped in
    # between): the sessions its tombstone names are looked up too.
    judge_sids = set(plan.session_ids)
    if sessions is None:
        for t in plan.tombstones:
            for attr in ("session_ids", "judge_session_ids"):
                judge_sids |= {v["S"] for v in t.get(attr, {}).get("L", [])}
    judge_sids = {sid for sid in judge_sids if SID_PATTERN.fullmatch(sid)}
    plan.judge_items, plan.judge_queue, plan.judge_session_ids = discover_judge(
        member, judge_sids, sessions is None
    )
    plan.prefixes, exact = _prefixes(member, sessions)
    refs: set[str] = set()
    for item in items:
        refs |= blob_refs(item)
    ours: set[str] = set()
    for item in plan.judge_items:
        # Only the blob prefix of that JW# item's own session; never "outside".
        own = call_blob_prefix(member, item["PK"]["S"].rsplit("#", 1)[1])
        for ref in blob_refs(item):
            if safe_key(ref) and ref.startswith(own) and ref != own:
                ours.add(ref)
            else:
                plan.blocked_refs.append(ref)
    for ref in refs:
        if not safe_key(ref):
            plan.blocked_refs.append(ref)
        elif ref.startswith(tuple(plan.prefixes)) or ref in exact:
            ours.add(ref)
        elif ref.startswith(KNOWN_ROOTS):
            plan.blocked_refs.append(ref)  # another member's or another session's blob
        else:
            plan.outside_refs.append(ref)
            ours.add(ref)
    plan.blocked_refs.sort()
    plan.outside_refs.sort()
    plan.exact_keys = sorted(set(exact) | set(plan.outside_refs))
    seen: set[tuple[str, str | None]] = set()
    for prefix in plan.prefixes:
        for v in list_versions(prefix):
            seen.add((v.key, v.version_id))
            plan.blob_versions.append(v)
    for blob_key in plan.exact_keys:
        for v in list_versions(blob_key, exact=True):
            if (v.key, v.version_id) not in seen:
                seen.add((v.key, v.version_id))
                plan.blob_versions.append(v)
    found = {v.key for v in plan.blob_versions if not v.delete_marker}
    plan.missing_refs = sorted(ours - found)
    plan.blocked_refs = sorted(set(plan.blocked_refs))
    return plan


# ---------------------------------------------------------------- report


def summary(plan: Plan) -> dict:
    kinds = Counter(item_kind(i["SK"]["S"]) for i in plan.items)
    if plan.rate_items:
        kinds["RATE"] = len(plan.rate_items)
    judge = Counter(judge_kind(i) for i in plan.judge_items + plan.judge_queue)
    kinds.update(judge)
    versions = [v for v in plan.blob_versions if not v.delete_marker]
    every = plan.items + plan.rate_items + plan.judge_items + plan.judge_queue
    return {
        "items": dict(sorted(kinds.items())),
        "item_count": len(every),
        "item_bytes_approx": sum(approx_size(i) for i in every),
        "judge": {
            "jobs": judge["JW#JOB"],
            "attempts": judge["JW#ATTEMPT"],
            "calls": judge["JW#CALL"],
            "queue_pointers": judge["JUDGEQ"],
            "blob_versions": sum(1 for v in versions if v.key.startswith(CALL_BLOB_ROOT)),
        },
        "blob_keys": len({v.key for v in plan.blob_versions}),
        "blob_versions": len(versions),
        "blob_delete_markers": len(plan.blob_versions) - len(versions),
        "blob_bytes": sum(v.size for v in versions),
        "outside_refs": len(plan.outside_refs),
        "blocked_refs": len(plan.blocked_refs),
        "missing_refs": len(plan.missing_refs),
    }


def _blob_root(blob_key: str) -> str:
    """snapshots/, blobs/ai/, blobs/events/, events/, verification/ (report grouping)."""
    parts = blob_key.split("/")
    return "/".join(parts[:2] if parts[0] == "blobs" else parts[:1]) + "/"


def _kb(n: int) -> str:
    return f"{n / 1024:,.1f} KB"


def print_report(plan: Plan, title: str = "삭제 대상") -> dict:
    s = summary(plan)
    scope = "참가자 전체" if plan.whole_member else f"세션 {len(plan.sessions or [])}개만"
    print(f"{title}: {plan.member} ({scope})")
    print(f"테이블: {table()}  blob 저장소: {blobs.location()}")
    print(f"세션 {len(plan.session_ids)}개")
    for sid in plan.session_ids:
        print(f"  {sid}")
    print(f"DynamoDB 항목: {s['item_count']}개 (약 {_kb(s['item_bytes_approx'])})")
    for kind, count in s["items"].items():
        print(f"  {kind}: {count}")
    print(
        f"blob: 키 {s['blob_keys']}개, 버전 {s['blob_versions']}개, "
        f"삭제 마커 {s['blob_delete_markers']}개, {_kb(s['blob_bytes'])}"
    )
    by_root = Counter(_blob_root(v.key) for v in plan.blob_versions)
    for root, count in sorted(by_root.items()):
        print(f"  {root}: {count}")
    if plan.outside_refs:
        print(
            f"회원 접두사 밖의 참조 blob: {len(plan.outside_refs)}개 "
            "(--delete-outside-refs가 있을 때만 함께 지움)"
        )
    if plan.blocked_refs:
        print(
            f"지우지 않는 참조 blob: {len(plan.blocked_refs)}개 "
            "(다른 참가자·다른 세션의 접두사이거나 키 형식이 이상함)"
        )
    if plan.missing_refs:
        print(f"참조는 있는데 찾지 못한 blob: {len(plan.missing_refs)}개")
    j = s["judge"]
    if any(j.values()):
        print(
            f"Judge 자동 실행: JOB {j['jobs']}개, ATTEMPT {j['attempts']}개, "
            f"CALL {j['calls']}개, 큐 포인터 {j['queue_pointers']}개, "
            f"원본 응답 blob 버전 {j['blob_versions']}개"
        )
    if plan.tombstones:
        print(f"이전 탈퇴 기록: {len(plan.tombstones)}건")
        for t in sorted(plan.tombstones, key=lambda t: t["SK"]["S"]):
            print(f"  {t['SK']['S'][4:]} {t.get('status', {}).get('S', '?')}")
    return s


REMINDERS = (
    "남은 할 일(팀장):",
    "  - 팀장 PC의 export 폴더와 재현 검증 결과에서 이 세션 폴더를 지우거나 "
    "export를 새로 받습니다.",
    "  - 연구 대시보드 공유 스냅샷(research/dashboard/snapshot.json)은 집계만 담지만, "
    "새 export로 다시 만들어 올립니다.",
    "  - 오프라인 Judge 실행기의 입력·출력 파일(publish_judge에 넘긴 participant-import.json 등, "
    "참가자 글이 들어 있음)에서 이 참가자의 세션을 지웁니다.",
    "  - 토큰을 아직 빼지 않았다면 SSM 토큰 맵에서 이 참가자의 해시를 뺍니다.",
    "  - DynamoDB 특정 시점 복구(PITR) 백업에는 삭제한 항목이 보존 기간 동안 남습니다.",
)


# ---------------------------------------------------------------- delete


def _key_of(item: dict) -> dict:
    return {"PK": item["PK"], "SK": item["SK"]}


def delete_items(items: list[dict]) -> int:
    if any(it["PK"]["S"] == CONTROL_PK for it in items):
        raise RuntimeError("refusing to delete the Judge CONTROL item")
    client = get_client()
    deleted = 0
    for i in range(0, len(items), BATCH):
        requests = [{"DeleteRequest": {"Key": _key_of(it)}} for it in items[i : i + BATCH]]
        pending = {table(): requests}
        for attempt in range(8):
            resp = client.batch_write_item(RequestItems=pending)
            pending = resp.get("UnprocessedItems") or {}
            if not pending:
                break
            time.sleep(min(0.05 * 2**attempt, 2))
        if pending:
            raise RuntimeError("DynamoDB left deletes unprocessed; run again to continue")
        deleted += len(requests)
    return deleted


def delete_blobs(versions: list[BlobVersion]) -> int:
    if not versions:
        return 0
    if bucket := blobs._bucket():
        s3 = blobs._s3()
        deleted = 0
        for i in range(0, len(versions), S3_DELETE_BATCH):
            chunk = versions[i : i + S3_DELETE_BATCH]
            objects = []
            for v in chunk:
                obj = {"Key": v.key}
                if v.version_id is not None:
                    obj["VersionId"] = v.version_id
                objects.append(obj)
            resp = s3.delete_objects(Bucket=bucket, Delete={"Objects": objects, "Quiet": True})
            errors = resp.get("Errors", [])
            if errors:
                codes = sorted({e.get("Code", "?") for e in errors})
                raise RuntimeError(f"S3 refused {len(errors)} deletes ({', '.join(codes)})")
            deleted += len(chunk)
        return deleted
    base = blobs.root().resolve()
    for v in versions:
        path = _local_path(v.key)
        path.unlink(missing_ok=True)
        _prune_dirs(path.parent, base)
    return len(versions)


def _prune_dirs(folder: Path, base: Path) -> None:
    """Remove empty folders from folder up to (not including) base; both resolved."""
    while folder != base and folder.is_relative_to(base):
        try:
            folder.rmdir()
        except OSError:
            return
        folder = folder.parent


def put_tombstone(plan: Plan, started_at: str) -> dict:
    key = {"PK": {"S": f"{TOMBSTONE_PREFIX}{plan.member}"}, "SK": {"S": f"RUN#{started_at}"}}
    item = {
        **key,
        "member_id": {"S": plan.member},
        "scope": {"S": "member" if plan.whole_member else "sessions"},
        "session_ids": {"L": [{"S": sid} for sid in plan.session_ids]},
        "judge_session_ids": {"L": [{"S": sid} for sid in plan.judge_session_ids]},
        "status": {"S": "started"},
        "started_at": {"S": started_at},
        "tool_version": {"S": TOOL_VERSION},
        # Where it ran, as the tool saw it (APP_ENV is often left at its default "local").
        "table": {"S": table()},
        "blob_store": {"S": blobs.location()},
        "planned": {"S": canonical_json(summary(plan))},
    }
    get_client().put_item(TableName=table(), Item=item)
    return key


def finish_tombstone(key: dict, deleted: dict, remaining: dict, status: str) -> None:
    get_client().update_item(
        TableName=table(),
        Key=key,
        UpdateExpression="SET #st = :st, finished_at = :at, deleted = :d, remaining = :r",
        ExpressionAttributeNames={"#st": "status"},
        ExpressionAttributeValues={
            ":st": {"S": status},
            ":at": {"S": now_iso()},
            ":d": {"S": canonical_json(deleted)},
            ":r": {"S": canonical_json(remaining)},
        },
    )


def apply(plan: Plan) -> tuple[dict, Plan]:
    """Delete in the order of the module docstring. Returns (deleted counts, what is left)."""
    started_at = now_iso()
    tomb = put_tombstone(plan, started_at)
    deleted = {
        "items": 0,
        "blob_versions": 0,
        "judge_items": 0,
        "judge_queue_pointers": 0,
        "judge_blob_objects": 0,
    }
    error: Exception | None = None
    try:
        outside = set(plan.outside_refs)
        deleted["blob_versions"] += delete_blobs(
            [v for v in plan.blob_versions if v.key in outside]
        )
        metas = plan.metas()
        deleted["items"] += delete_items(metas)
        deleted["judge_queue_pointers"] = delete_items(plan.judge_queue)
        deleted["items"] += deleted["judge_queue_pointers"]
        rest_blobs = [v for v in plan.blob_versions if v.key not in outside]
        deleted["blob_versions"] += delete_blobs(rest_blobs)
        deleted["judge_blob_objects"] = sum(
            1 for v in rest_blobs if v.key.startswith(CALL_BLOB_ROOT)
        )
        # CALL and ATTEMPT first, each session's JOB last.
        jw = sorted(plan.judge_items, key=lambda i: (i["SK"]["S"] == JOB_SK, i["PK"]["S"]))
        deleted["judge_items"] = delete_items(jw)
        deleted["items"] += deleted["judge_items"]
        meta_keys = {i["SK"]["S"] for i in metas}
        rest = [i for i in plan.items if i["SK"]["S"] not in meta_keys]
        # Session items first, member-level items (consent, assignments) last.
        rest.sort(key=lambda i: (not i["SK"]["S"].startswith("S#"), i["SK"]["S"]))
        deleted["items"] += delete_items(rest)
        deleted["items"] += delete_items(plan.rate_items)
    except Exception as exc:
        error = exc
    try:
        left = discover(plan.member, plan.sessions)
    except Exception as recheck:
        # Neither the deletes nor the re-count can be trusted: mark the run unfinished and
        # surface the first failure (a re-run finds what is left by key).
        with contextlib.suppress(Exception):
            finish_tombstone(tomb, deleted, {"error": type(recheck).__name__}, "incomplete")
        if error is not None:
            raise error from recheck
        raise
    remaining = summary(left)
    done = error is None and remaining["item_count"] == 0 and remaining["blob_keys"] == 0
    finish_tombstone(tomb, deleted, remaining, "complete" if done else "incomplete")
    if error is not None:
        raise error
    return deleted, left


# ---------------------------------------------------------------- scan check


def scan_check(plan: Plan, max_cost: float, accept_cost: bool) -> int | None:
    """Other items whose PK or SK names the member as one #-separated part. Report only. A JW#
    partition counts as found only when discover queried it by key: an orphan one (no M#,
    tombstone or queue pointer names its session) is listed with its sid."""
    from scripts.usage_report import check_cost, describe

    check = check_cost(describe(), max_cost, accept_cost)
    for line in check.lines:
        print(line)
    if not check.ok:
        return None
    member = plan.member
    expected = {pk(member), f"RATE#{member}", f"{TOMBSTONE_PREFIX}{member}"}
    expected |= {i["PK"]["S"] for i in plan.judge_items}
    judge = job_pk(member, "")  # JW#<member>#
    orphans: set[str] = set()
    hits = 0
    paginator = get_client().get_paginator("scan")
    for page in paginator.paginate(TableName=table(), ProjectionExpression="PK, SK"):
        for it in page.get("Items", []):
            p, s = it["PK"]["S"], it["SK"]["S"]
            if p in expected:
                continue
            if member in p.split("#") or member in s.split("#"):
                hits += 1
                print(f"  {p} {s}")
                if p.startswith(judge):
                    orphans.add(p[len(judge) :])
    print(f"그 밖에 키에 이 참가자가 나오는 항목: {hits}개")
    for sid in sorted(orphans):
        print(
            f"주의: Judge 항목 {judge}{sid}를 키로 찾지 못했습니다. "
            f"--session {sid}로 다시 실행하면 지웁니다."
        )
    return hits


# ---------------------------------------------------------------- CLI


def check_ids(member: str, sessions: list[str] | None, allow_team: bool) -> str | None:
    if not ID_PATTERN.fullmatch(member):
        return f"참가자 ID 형식이 아닙니다: {member!r}"
    if TEAM_ID.fullmatch(member) and not allow_team:
        return (
            f"{member}는 팀 계정입니다. 참가자는 user1..userN입니다. "
            "팀 계정 기록을 지우려면 --allow-team을 붙이세요."
        )
    for sid in sessions or ():
        if not SID_PATTERN.fullmatch(sid):
            return f"세션 ID 형식이 아닙니다: {sid!r}"
    return None


def apply_blocker(plan: Plan, args: argparse.Namespace) -> str | None:
    """Why --apply must not run on this plan, or None."""
    if plan.blocked_refs:
        return (
            f"항목이 지우면 안 되는 blob을 참조합니다({len(plan.blocked_refs)}개: 다른 참가자·"
            "다른 세션의 접두사이거나 키 형식이 이상함). 그 항목을 직접 확인하세요."
        )
    if plan.outside_refs and not args.delete_outside_refs:
        return (
            f"회원 접두사 밖의 참조 blob이 {len(plan.outside_refs)}개 있습니다. 이 참가자의 것이 "
            "맞는지 확인한 뒤 --delete-outside-refs를 붙이세요."
        )
    if plan.missing_refs and not (args.allow_missing_blobs or plan.unfinished_runs()):
        return (
            f"항목이 참조하는 blob {len(plan.missing_refs)}개를 {blobs.location()}에서 찾지 "
            "못했습니다. DATA_BUCKET이 맞는지 확인하세요(이미 없는 것이 맞으면 "
            "--allow-missing-blobs)."
        )
    if (writing := plan.writing()) and not args.token_revoked:
        return (
            f"아직 쓰는 중인 세션이 {len(writing)}개 있습니다. SSM 토큰 맵에서 이 참가자의 "
            "해시를 빼고 5분(서버 캐시) 기다린 뒤 --token-revoked를 붙이세요."
        )
    if (active := plan.judge_active(now_iso())) and not args.judge_stopped:
        return (
            f"Judge 워커가 잡고 있거나 곧 잡을 수 있는 JOB이 {len(active)}개 있습니다(running이고 "
            "lease가 남았거나, 워커가 아직 잡을 수 있는 열린 JOB이고 deadline 전). "
            "돌아가는 워커는 지운 뒤에도 CALL 항목과 원본 응답 blob을 다시 쓸 수 "
            "있습니다. 워커를 멈추거나(JUDGECTL#study CONTROL로 일시 정지, 또는 "
            "서비스 0개) deadline이 지나기를 기다린 뒤 --judge-stopped를 붙이세요."
        )
    return None


def main(argv: list[str], input_fn=input) -> int:
    parser = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawTextHelpFormatter
    )
    parser.add_argument("--member", required=True, help="participant id (user1..userN)")
    parser.add_argument("--session", action="append", help="only this session (repeatable)")
    parser.add_argument("--apply", action="store_true", help="delete (default: report only)")
    parser.add_argument("--yes", action="store_true", help="skip the typed confirmation")
    parser.add_argument("--allow-team", action="store_true", help="allow lead / memberN ids")
    parser.add_argument("--token-revoked", action="store_true", help="token removed from SSM")
    parser.add_argument(
        "--judge-stopped", action="store_true", help="the Judge worker is stopped or paused"
    )
    parser.add_argument(
        "--delete-outside-refs", action="store_true", help="also delete outside referenced keys"
    )
    parser.add_argument(
        "--allow-missing-blobs", action="store_true", help="apply although refs are missing"
    )
    parser.add_argument("--scan-check", action="store_true", help="also scan keys (report only)")
    parser.add_argument("--max-cost", type=float, default=None, help="scan-check cost limit USD")
    parser.add_argument("--accept-cost", action="store_true", help="scan-check above the limit")
    args = parser.parse_args(argv)
    sessions = sorted(set(args.session)) if args.session else None
    if problem := check_ids(args.member, sessions, args.allow_team):
        print(f"멈춤: {problem}")
        return 2
    settings = get_settings()
    if not settings.ddb_endpoint_url and not settings.data_bucket:
        print(
            "멈춤: 실제 DynamoDB 테이블(DDB_ENDPOINT_URL 비어 있음)인데 DATA_BUCKET이 없습니다. "
            "blob을 로컬 폴더에서 찾게 되어 버킷의 글을 남깁니다. DATA_BUCKET을 지정하세요."
        )
        return 2

    plan = discover(args.member, sessions)
    print_report(plan)
    for sid in sorted(
        set(sessions or ())
        - {i["SK"]["S"].split("#")[1] for i in plan.items if i["SK"]["S"].startswith("S#")}
    ):
        print(f"주의: 세션 {sid}의 항목이 이 참가자 아래에 없습니다(이미 지웠거나 다른 참가자).")
    if writing := plan.writing():
        print(
            f"주의: 아직 쓰는 중인 세션 {len(writing)}개. "
            "토큰을 먼저 막지 않으면 새 기록이 생길 수 있습니다."
        )
    if active := plan.judge_active(now_iso()):
        print(
            f"주의: Judge 워커가 잡고 있거나 곧 잡을 수 있는 JOB {len(active)}개. "
            "워커를 먼저 멈추지 않으면 새 기록이 생길 수 있습니다."
        )

    if args.scan_check:
        from scripts.usage_report import DEFAULT_MAX_COST_USD

        max_cost = DEFAULT_MAX_COST_USD if args.max_cost is None else args.max_cost
        if scan_check(plan, max_cost, args.accept_cost) is None:
            return 1

    if not args.apply:
        print("보고만 했습니다. 지우려면 --apply를 붙이세요.")
        return 0
    if plan.empty():
        print("지울 것이 없습니다.")
        return 0
    if problem := apply_blocker(plan, args):
        print(f"멈춤: {problem} 아무것도 지우지 않았습니다.")
        return 2
    if not args.yes:
        typed = input_fn(f"정말 지우려면 참가자 ID({args.member})를 입력하세요: ").strip()
        if typed != args.member:
            print("멈춤: 입력이 참가자 ID와 다릅니다. 아무것도 지우지 않았습니다.")
            return 1
    try:
        deleted, left = apply(plan)
    except Exception as exc:
        print(f"중단: {type(exc).__name__}: {exc}")
        try:
            print_report(discover(args.member, sessions), title="남은 것")
        except Exception as recheck:
            print(f"남은 것을 확인하지 못했습니다: {type(recheck).__name__}")
        print("같은 명령을 다시 실행하면 남은 것부터 이어서 지웁니다.")
        return 1
    print(f"지움: 항목 {deleted['items']}개, blob 버전·삭제 마커 {deleted['blob_versions']}개")
    if deleted["judge_items"] or deleted["judge_queue_pointers"]:
        print(
            f"  그중 Judge 자동 실행: JW# 항목 {deleted['judge_items']}개, "
            f"큐 포인터 {deleted['judge_queue_pointers']}개, "
            f"원본 응답 blob 버전·삭제 마커 {deleted['judge_blob_objects']}개"
        )
    if not left.empty():
        print_report(left, title="남은 것")
        print("남은 것이 있습니다. 같은 명령을 다시 실행하세요.")
        return 1
    print(f"남은 것 없음. 탈퇴 기록: {TOMBSTONE_PREFIX}{args.member} (글 내용 없음)")
    for line in REMINDERS:
        print(line)
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
