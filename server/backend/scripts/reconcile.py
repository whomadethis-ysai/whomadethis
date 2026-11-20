"""Housekeeping and verification results (SPEC 5.11, 6.3). Local version.

Usage:
  uv run python -m scripts.reconcile                             # report only (writes nothing)
  uv run python -m scripts.reconcile --apply                     # also close expired AI requests
  uv run python -m scripts.reconcile --apply-verification <dir>  # record replay results
  uv run python -m scripts.reconcile --check-chapters            # Chapter segmentation report

Report: writing sessions older than 24 hours and local blob files (snapshots, offloaded event
payloads, large AI prompts and answers) no item refers to, and AI requests left in `processing`
past processing_until (SPEC 5.7). With --apply those requests are closed: abandoned if the
session is no longer writing, else failed(abandoned_processing), conditioned on the
attempt/processing_until read, so a concurrent API takeover wins.
Results: <dir>/*.json objects {session_id, member_id, status: verified|failed,
first_mismatch_seq, checked_snapshots} set META replay_status (failed also flags replay_failed).
Chapter check (report only, never writes): recompute app.chapter_segment for every frozen
Chapter manifest and print sessions whose stored manifest differs (exit code 1 if any). A
mismatch is reported and the record is left as stored.
"""

import argparse
import json
import sys
from datetime import timedelta
from pathlib import Path

from app import blobs
from app.chapter_segment import SegmentationError, chapter_manifest
from app.routes.ai import close_expired
from app.store import get_client, iso, key, meta_sk, now_dt, s, table
from scripts.export import scan_all


def report(apply: bool = False) -> int:
    cutoff = iso(now_dt() - timedelta(hours=24))
    referenced: set[str] = set()
    stale = []
    statuses: dict[tuple[str, str], str] = {}
    expired = []
    now = iso(now_dt())
    for item in scan_all():
        sk = item["SK"]["S"]
        if not item["PK"]["S"].startswith("M#"):
            continue
        member, sid = item["PK"]["S"][2:], sk.split("#")[1]
        # Every blob reference: s3_key (snapshots), payload_s3_key, final_doc_s3_key,
        # and <field>_s3_key of large AI text (blobs.text_attr).
        for attr, value in item.items():
            if attr == "s3_key" or attr.endswith("_s3_key"):
                referenced.add(value["S"])
        if sk.endswith("#META"):
            statuses[(member, sid)] = item["status"]["S"]
        if (
            sk.endswith("#REQ")
            and item["status"]["S"] == "processing"
            and item["processing_until"]["S"] <= now
        ):
            expired.append((member, sid, sk.split("#")[3], item))
        if sk.endswith("#META") and item["status"]["S"] == "writing":
            if item["created_at"]["S"] < cutoff:
                stale.append((item["PK"]["S"][2:], sk.split("#")[1]))
    print(f"expired processing AI requests: {len(expired)}")
    closed = 0
    for member, sid, req_id, req in expired:
        final = "failed" if statuses.get((member, sid)) == "writing" else "abandoned"
        if not apply:
            print(f"  {member} {sid} {req_id} (would become {final})")
            continue
        attempt, until = int(req["attempt"]["N"]), req["processing_until"]["S"]
        if close_expired(member, sid, req_id, attempt, until, final):
            closed += 1
            print(f"  {member} {sid} {req_id} -> {final}")
    if apply:
        print(f"  closed: {closed}")
    elif expired:
        print("  run with --apply to close them")
    print(f"writing sessions older than 24h: {len(stale)}")
    for member, sid in stale:
        print(f"  {member} {sid}")
    root = blobs.root()
    orphans = [
        str(p.relative_to(root))
        for p in sorted(root.rglob("*.json"))
        if str(p.relative_to(root)) not in referenced
    ]
    print(f"orphan local blob files: {len(orphans)}")
    for path in orphans:
        print(f"  {path}")
    return 0


def apply_verification(folder: Path) -> int:
    count = 0
    for path in sorted(folder.glob("*.json")):
        result = json.loads(path.read_text())
        # verify-sessions also writes protocol_audit; replay_checked keeps only the replay
        # result, as before. Audits are not recorded on the server yet.
        result.pop("protocol_audit", None)
        status = result["status"]
        if status not in ("verified", "failed"):
            print(f"skip {path.name}: status must be verified or failed")
            continue
        update = "SET replay_status = :st, replay_checked = :r"
        values = {":st": s(status), ":r": s(json.dumps(result, ensure_ascii=False))}
        if status == "failed":
            update += " ADD integrity_flags :f"
            values[":f"] = {"SS": ["replay_failed"]}
        try:
            get_client().update_item(
                TableName=table(),
                Key=key(result["member_id"], meta_sk(result["session_id"])),
                UpdateExpression=update,
                ConditionExpression="attribute_exists(SK)",
                ExpressionAttributeValues=values,
            )
        except get_client().exceptions.ConditionalCheckFailedException:
            print(f"skip {path.name}: session not found")
            continue
        count += 1
        print(f"{result['member_id']} {result['session_id']}: {status}")
    print(f"applied {count} result(s)")
    return 0


def check_chapters() -> int:
    """Report frozen Chapter manifests that differ from the server segmentation. Read only."""
    metas: dict[tuple[str, str], dict] = {}
    frozen: list[tuple[str, str, dict]] = []
    for item in scan_all():
        if not item["PK"]["S"].startswith("M#"):
            continue
        member, sk = item["PK"]["S"][2:], item["SK"]["S"]
        sid = sk.split("#")[1]
        if sk.endswith("#META"):
            metas[(member, sid)] = item
        elif sk.endswith("#CHAPTER#MANIFEST"):
            frozen.append((member, sid, item))
    problems = 0
    print(f"frozen Chapter manifests: {len(frozen)}")
    for member, sid, item in sorted(frozen, key=lambda f: (f[0], f[1])):
        checked = "server-checked" if "segmentation_checked" in item else "legacy"
        meta = metas.get((member, sid))
        try:
            if meta is None:
                raise SegmentationError("session META missing")
            doc = blobs.get_json(meta["final_doc_s3_key"]["S"])
            expected = chapter_manifest(doc, int(meta["final_seq"]["N"]))
        except Exception as exc:  # report every unreadable session, never stop or repair
            problems += 1
            print(f"  {member} {sid}: error ({checked}): {exc}")
            continue
        if json.loads(item["manifest"]["S"]) == expected:
            print(f"  {member} {sid}: ok ({checked})")
        else:
            problems += 1
            print(f"  {member} {sid}: mismatch ({checked})")
    print(f"mismatches or errors: {problems} (nothing was changed)")
    return 1 if problems else 0


def main(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--apply", action="store_true", help="close expired AI requests")
    parser.add_argument("--apply-verification", type=Path)
    parser.add_argument(
        "--check-chapters", action="store_true", help="report Chapter segmentation mismatches"
    )
    args = parser.parse_args(argv)
    if args.check_chapters:
        return check_chapters()
    if args.apply_verification:
        return apply_verification(args.apply_verification)
    return report(apply=args.apply)


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
