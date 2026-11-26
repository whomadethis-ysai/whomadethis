"""Export every session for analysis and replay verification (SPEC 5.11).

Usage:
  uv run python -m scripts.export --out <dir>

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
import sys
from pathlib import Path

from app import blobs
from app.routes.display import export_record
from app.routes.participant import consent_record, onboarding_record
from app.store import (
    canonical_json,
    get_client,
    item_json,
    load_ai_item,
    load_event,
    opt_s,
    table,
)
from scripts.export_protocols import PROTOCOL_EXPORTS, WORKER_ITEMS, dump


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

    def write(rel: str, text: str) -> None:
        path = out / rel
        path.parent.mkdir(parents=True, exist_ok=True)
        data = text.encode("utf-8")
        path.write_bytes(data)
        files[rel] = hashlib.sha256(data).hexdigest()

    for (member, sid), items in sorted(sessions.items()):
        base = f"{member}/{sid}"
        by_kind: dict[str, list[dict]] = {}
        for item in items:
            kind = item["SK"]["S"].split("#")[2]
            by_kind.setdefault(kind, []).append(item)
        metas = by_kind.get("META")
        if not metas:
            continue
        by_kind[WORKER_ITEMS] = worker.get((member, sid), [])
        meta = item_json(metas[0])
        meta.update(member_id=member, session_id=sid)
        meta.setdefault("final_seq", None)
        meta.setdefault("final_doc_sha256", None)
        write(f"{base}/meta.json", dump(meta) + "\n")

        events = sorted(by_kind.get("EV", []), key=lambda i: int(i["seq"]["N"]))
        write(f"{base}/events.jsonl", "".join(canonical_json(load_event(i)) + "\n" for i in events))
        times = (
            {"received_at": opt_s(i, "received_at"), "seq": int(i["seq"]["N"])} for i in events
        )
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

    for member, items in sorted(participants.items()):
        write(f"{member}/participant.json", dump(participant_file(member, items)) + "\n")

    manifest = {"files": dict(sorted(files.items()))}
    (out / "manifest.json").write_text(dump(manifest) + "\n", encoding="utf-8")
    return files


def main(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out", required=True, type=Path)
    args = parser.parse_args(argv)
    args.out.mkdir(parents=True, exist_ok=True)
    files = export(args.out)
    print(f"exported {len(files)} files to {args.out}")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
