"""Export every session for analysis and replay verification (SPEC 5.11).

Usage:
  uv run python -m scripts.export --out <dir>
  uv run python -m scripts.export --out <new-or-empty-dir> --session <member>/<sid>

Writes <dir>/<member>/<sid>/{meta.json, events.jsonl, snapshots/<seq>.json, ai.jsonl,
surveys.json, metrics.json}, plus the files of every entry in
scripts/export_protocols.PROTOCOL_EXPORTS that applies to the session: review_enabled adds
baseline.json and reviews.json; a keyword seed adds seed.json and adoption_reviews.json;
Chapter sessions also have chapter_manifest.json and chapter_reviews.json (full stored
response items, including timestamps and hashes).
A member with consent or onboarding records (contract 2.26.0) also gets
<dir>/<member>/participant.json: {"member_id", "consent": [...], "onboarding": [...]}, the
records as GET /participant/consent shows them, oldest consent first. It sits beside the
session folders; readers that walk <member>/<sid>/ folders do not see it.
Every session also gets (contract 2.27.0) event_times.jsonl, one line {"seq", "received_at"} per
event in seq order with the server's receive time (null for an event stored without one), beside
events.jsonl, which stays byte for byte as before; and display.json, the server-recorded displays
of the results/POST screens keyed by kind ({} when none; app/routes/display.export_record).
A -judge-ab-v7 Judge session (contract 2.28.0) also gets judge_worker.json: {"job", "attempts",
"calls"} from its JW#<member>#<sid> partition (hashes and S3 keys, never a raw model answer), and
its judge_disclosure.json carries the participant's wait record under "WAIT".
<dir>/manifest.json contains the sha256 of every exported file.
"""

import argparse
import hashlib
import json
import re
import sys
import tempfile
import uuid
from pathlib import Path

from app import blobs
from app.judge_job import job_pk
from app.routes.display import export_record
from app.routes.participant import consent_record, onboarding_record
from app.store import (
    canonical_json,
    get_client,
    item_json,
    load_ai_item,
    load_event,
    opt_s,
    query_prefix,
    table,
)
from scripts.export_protocols import PROTOCOL_EXPORTS, WORKER_ITEMS, Write, dump, is_judge_wait_meta


def scan_all() -> list[dict]:
    items: list[dict] = []
    kwargs = {"TableName": table(), "ConsistentRead": True}
    while True:
        resp = get_client().scan(**kwargs)
        items.extend(resp.get("Items", []))
        if "LastEvaluatedKey" not in resp:
            return items
        kwargs["ExclusiveStartKey"] = resp["LastEvaluatedKey"]


PARTICIPANT_PREFIXES = ("CONSENT#", "ONBOARDING#")


def participant_file(member: str, items: list[dict]) -> dict:
    """<member>/participant.json: consents by agreed_at, onboarding records by version."""
    rows = sorted(items, key=lambda i: i["SK"]["S"])
    consents = [consent_record(i) for i in rows if i["SK"]["S"].startswith("CONSENT#")]
    return {
        "member_id": member,
        "consent": sorted(consents, key=lambda r: (r["agreed_at"], r["consent_version"])),
        "onboarding": [
            onboarding_record(i) for i in rows if i["SK"]["S"].startswith("ONBOARDING#")
        ],
    }


def _group_session(items: list[dict]) -> dict[str, list[dict]]:
    by_kind: dict[str, list[dict]] = {}
    for item in items:
        by_kind.setdefault(item["SK"]["S"].split("#")[2], []).append(item)
    return by_kind


def _writer(out: Path, files: dict[str, str]) -> Write:
    def write(rel: str, text: str) -> None:
        path = out / rel
        path.parent.mkdir(parents=True, exist_ok=True)
        data = text.encode("utf-8")
        path.write_bytes(data)
        files[rel] = hashlib.sha256(data).hexdigest()

    return write


def _write_manifest(out: Path, files: dict[str, str]) -> None:
    manifest = {"files": dict(sorted(files.items()))}
    (out / "manifest.json").write_text(dump(manifest) + "\n", encoding="utf-8")


def _export_one(member: str, sid: str, by_kind: dict[str, list[dict]], write: Write) -> None:
    base = f"{member}/{sid}"
    meta = item_json(by_kind["META"][0])
    meta.update(member_id=member, session_id=sid)
    meta.setdefault("final_seq", None)
    meta.setdefault("final_doc_sha256", None)
    write(f"{base}/meta.json", dump(meta) + "\n")

    events = sorted(by_kind.get("EV", []), key=lambda i: int(i["seq"]["N"]))
    write(f"{base}/events.jsonl", "".join(canonical_json(load_event(i)) + "\n" for i in events))
    times = ({"received_at": opt_s(i, "received_at"), "seq": int(i["seq"]["N"])} for i in events)
    write(f"{base}/event_times.jsonl", "".join(canonical_json(t) + "\n" for t in times))

    for snap in by_kind.get("SNAP", []):
        doc = blobs.get_json(snap["s3_key"]["S"])
        write(f"{base}/snapshots/{int(snap['seq']['N'])}.json", dump(doc) + "\n")

    ai_items = sorted(by_kind.get("AI", []), key=lambda i: i["SK"]["S"])
    write(f"{base}/ai.jsonl", "".join(dump(load_ai_item(i)) + "\n" for i in ai_items))

    surveys = {}
    for item in by_kind.get("SURVEY", []):
        surveys[item["SK"]["S"].split("#")[3].lower()] = json.loads(item["survey"]["S"])
    write(f"{base}/surveys.json", dump(surveys) + "\n")

    for entry in PROTOCOL_EXPORTS:
        if entry.applies(meta):
            entry.write(base, meta, by_kind, write)

    metrics_items = by_kind.get("METRICS")
    metrics = json.loads(metrics_items[0]["metrics"]["S"]) if metrics_items else None
    write(f"{base}/metrics.json", dump(metrics) + "\n")

    displays = {i["kind"]["S"]: export_record(i) for i in by_kind.get("DISPLAY", [])}
    write(f"{base}/display.json", dump(displays) + "\n")


def export(out: Path) -> dict[str, str]:
    sessions: dict[tuple[str, str], list[dict]] = {}
    participants: dict[str, list[dict]] = {}
    worker: dict[tuple[str, str], list[dict]] = {}
    for item in scan_all():
        pk, sk = item["PK"]["S"], item["SK"]["S"]
        if pk.startswith("JW#"):  # JW#<member>#<sid> (app/judge_job.py); sids have no "#"
            member, sid = pk[3:].rsplit("#", 1)
            worker.setdefault((member, sid), []).append(item)
            continue
        if pk.startswith("M#") and sk.startswith(PARTICIPANT_PREFIXES):
            participants.setdefault(pk[2:], []).append(item)
        if not pk.startswith("M#") or not sk.startswith("S#"):
            continue
        sessions.setdefault((pk[2:], sk.split("#")[1]), []).append(item)

    files: dict[str, str] = {}
    write = _writer(out, files)
    for (member, sid), items in sorted(sessions.items()):
        by_kind = _group_session(items)
        if by_kind.get("META"):
            by_kind[WORKER_ITEMS] = worker.get((member, sid), [])
            _export_one(member, sid, by_kind, write)

    for member, items in sorted(participants.items()):
        write(f"{member}/participant.json", dump(participant_file(member, items)) + "\n")

    _write_manifest(out, files)
    return files


def _worker_items(member: str, sid: str) -> list[dict]:
    kwargs = {
        "TableName": table(),
        "KeyConditionExpression": "PK = :pk",
        "ExpressionAttributeValues": {":pk": {"S": job_pk(member, sid)}},
        "ConsistentRead": True,
    }
    client = get_client()
    items = []
    while True:
        response = client.query(**kwargs)
        items.extend(response.get("Items", []))
        last = response.get("LastEvaluatedKey")
        if not last:
            return items
        kwargs["ExclusiveStartKey"] = last


def _check_session_blobs(member: str, sid: str, by_kind: dict[str, list[dict]]) -> None:
    def scoped(key: str, *roots: str) -> None:
        parts = key.split("/")
        if (
            "\\" in key
            or any(p in ("", ".", "..") for p in parts)
            or not any(key.startswith(f"{root}/{member}/{sid}/") for root in roots)
        ):
            raise ValueError("export references a blob outside the session")

    meta = by_kind["META"][0]
    if key := opt_s(meta, "baseline_doc_key"):
        scoped(key, "snapshots")
    for snap in by_kind.get("SNAP", []):
        scoped(snap["s3_key"]["S"], "snapshots")
    for event in by_kind.get("EV", []):
        if "payload_s3_key" in event:
            scoped(event["payload_s3_key"]["S"], "blobs/events", "events")
    for ai in by_kind.get("AI", []):
        for name, value in ai.items():
            if name.endswith("_s3_key"):
                scoped(value["S"], "blobs/ai")


def export_session(out: Path, member: str, sid: str) -> dict[str, str]:
    """Export only the session partition slice. Publish the directory after all reads succeed."""
    if re.fullmatch(r"[A-Za-z0-9_-]{1,128}", member) is None or str(uuid.UUID(sid)) != sid:
        raise ValueError("invalid member or session identifier")
    out = out.absolute()
    if out.is_symlink() or (out.exists() and (not out.is_dir() or any(out.iterdir()))):
        raise ValueError("single-session export destination must be new or empty")

    by_kind = _group_session(query_prefix(member, f"S#{sid}#"))
    if not by_kind.get("META"):
        raise ValueError("session META not found")
    meta = item_json(by_kind["META"][0])
    seqs = sorted(int(i["seq"]["N"]) for i in by_kind.get("EV", []))
    last = int(meta.get("last_seq", 0))
    if len(seqs) != last or any(i != seq for i, seq in enumerate(seqs, 1)):
        raise ValueError("incomplete session events")
    if meta.get("final_seq") is not None and not any(
        int(i["seq"]["N"]) == int(meta["final_seq"]) for i in by_kind.get("SNAP", [])
    ):
        raise ValueError("final snapshot missing")
    _check_session_blobs(member, sid, by_kind)
    if is_judge_wait_meta(meta):
        by_kind[WORKER_ITEMS] = _worker_items(member, sid)

    out.parent.mkdir(parents=True, exist_ok=True)
    files: dict[str, str] = {}
    with tempfile.TemporaryDirectory(prefix=".session-export-", dir=out.parent) as temp:
        staged = Path(temp) / "export"
        staged.mkdir(mode=0o700)
        _export_one(member, sid, by_kind, _writer(staged, files))
        _write_manifest(staged, files)
        staged.rename(out)  # refuses to replace a destination that became nonempty
    return files


def main(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out", required=True, type=Path)
    parser.add_argument("--session", metavar="MEMBER/SID")
    args = parser.parse_args(argv)
    if args.session is None:
        args.out.mkdir(parents=True, exist_ok=True)
        files = export(args.out)
    else:
        try:
            member, sid = args.session.split("/")
            files = export_session(args.out, member, sid)
        except ValueError as error:
            parser.error(str(error))
    print(f"exported {len(files)} files to {args.out}")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
