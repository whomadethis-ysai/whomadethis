"""Housekeeping and verification results (SPEC 5.11, 6.3). Local files or the S3 data bucket.

Usage:
  uv run python -m scripts.reconcile                             # report only (writes nothing)
  uv run python -m scripts.reconcile --apply                     # also close expired AI requests
  uv run python -m scripts.reconcile --apply-verification <dir>  # dry run: what would change
  uv run python -m scripts.reconcile --apply-verification <dir> --yes [--overwrite]
  uv run python -m scripts.reconcile --check-chapters            # Chapter segmentation report

Report: writing sessions older than 24 hours, blob files (snapshots, offloaded event payloads,
large AI prompts and answers) no item refers to, blobs an item refers to that are missing, and
AI requests left in `processing` past processing_until (SPEC 5.7). Blobs are read from the
store DATA_BUCKET selects (app.blobs), so with DATA_BUCKET set the bucket is listed, not the
local folder; that needs s3:ListBucket. The blob checks only list keys and never write.
verification/ is not a blob prefix and is never listed. With --apply expired AI requests are
closed: abandoned if the session is no longer writing, else failed(abandoned_processing),
conditioned on the attempt/processing_until read, so a concurrent API takeover wins.
Results: <dir>/*.json objects {session_id, member_id, status: verified|failed,
first_mismatch_seq, checked_snapshots, provenance} set META replay_status (failed also flags
replay_failed), dry run unless --yes, and only while the session still has the state the
result's provenance pins (see apply_verification). With --yes the exit code is 1 when a result
was left stale, not found or invalid (a conflict without --overwrite is policy and exits 0).
Chapter check (report only, never writes): recompute app.chapter_segment for every frozen
Chapter manifest and print sessions whose stored manifest differs (exit code 1 if any). A
mismatch is reported and the record is left as stored.
"""

import argparse
import hashlib
import json
import re
import sys
from datetime import timedelta
from pathlib import Path

from app import blobs
from app.buttons import REVIEW_STATUSES, is_review_req
from app.chapter_segment import SegmentationError, chapter_manifest
from app.routes.ai import close_expired
from app.store import get_client, get_item, iso, key, meta_sk, n, now_dt, s, table
from scripts.export import scan_all

# Key prefixes of blobs items refer to. events/ is the legacy payload prefix older local
# records still keep (app.blobs.event_payload_key).
BLOB_PREFIXES = ("snapshots/", "blobs/", "events/")


def report(apply: bool = False) -> int:
    cutoff = iso(now_dt() - timedelta(hours=24))
    referenced: set[str] = set()
    stale = []
    statuses: dict[tuple[str, str], str] = {}
    expired = []
    now = iso(now_dt())
    for item in scan_all():
        sk = item["SK"]["S"]
        # Every blob reference: s3_key (snapshots), payload_s3_key, final_doc_s3_key,
        # <field>_s3_key of large AI text (blobs.text_attr), and the Judge worker's CALL
        # raw_response_s3_key under JW#<member>#<sid> (blobs/judge/, contract 2.29.0).
        if item["PK"]["S"].startswith(("M#", "JW#")):
            for attr, value in item.items():
                if (attr == "s3_key" or attr.endswith("_s3_key")) and "S" in value:
                    referenced.add(value["S"])
        if not item["PK"]["S"].startswith("M#"):
            continue
        member, sid = item["PK"]["S"][2:], sk.split("#")[1]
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
        # Review-button requests stay open after PRE (pre_done, revealed).
        open_statuses = REVIEW_STATUSES if is_review_req(req) else ("writing",)
        final = "failed" if statuses.get((member, sid)) in open_statuses else "abandoned"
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
    report_blobs(referenced)
    return 0


def report_blobs(referenced: set[str]) -> None:
    """Orphans (stored, not referenced) and missing blobs (referenced, not stored). Read only:
    one listing of BLOB_PREFIXES, plus an exists() check for a reference outside them."""
    location = blobs.location()
    kind = "S3 blob objects" if location.startswith("s3://") else "local blob files"
    print(f"blob store: {location}")
    present = set(blobs.list_keys(BLOB_PREFIXES))
    orphans = sorted(present - referenced)
    print(f"orphan {kind}: {len(orphans)}")
    for blob_key in orphans:
        print(f"  {blob_key}")
    missing = [
        k
        for k in sorted(referenced - present)
        if k.startswith(BLOB_PREFIXES) or not blobs.exists(k)
    ]
    print(f"referenced blobs missing: {len(missing)}")
    for blob_key in missing:
        print(f"  {blob_key}")


# replay_status values a result may replace without --overwrite: the value the API sets at
# create and submit (sessions.py), or none at all.
WRITABLE_REPLAY = ("unverified",)
# Session fields a result's provenance pins: (meta.json key, DynamoDB type).
PINNED = (("status", "S"), ("final_seq", "N"), ("last_seq", "N"), ("final_doc_sha256", "S"))
OUTCOMES = ("write", "overwrite", "already_set", "conflict", "stale", "not_found", "invalid")
# Outcomes that leave a result unrecorded for a reason other than policy (conflict needs
# --overwrite by design): with --yes they make the exit code 1 (unrecorded()).
UNRECORDED = ("stale", "not_found", "invalid")
# Result fields of verify-sessions that stay out of replay_checked: the protocol audit, the
# AI record audit (check S9) and the typing-speed/test-session marks (check S11) are reported,
# not recorded; provenance goes to replay_provenance.
NOT_RECORDED = ("protocol_audit", "ai_audit", "input_audit", "provenance")
# The result format apply_verification reads (editor/scripts/export-dir.mts VERIFY_TOOL_VERSION).
VERIFIER_TOOL, VERIFIER_VERSION = "verify-sessions", 2
SHA256_HEX = re.compile(r"[0-9a-f]{64}")


def unrecorded(counts: dict[str, int]) -> int:
    """Results apply_verification could not record (stale, not found, invalid)."""
    return sum(counts[o] for o in UNRECORDED)


def _attr(item: dict, name: str, kind: str):
    if name not in item:
        return None
    return int(item[name]["N"]) if kind == "N" else item[name]["S"]


def _stale_fields(meta: dict, pinned: dict) -> list[str]:
    return [f for f, kind in PINNED if _attr(meta, f, kind) != pinned.get(f)]


def _read_result(path: Path) -> tuple[dict | None, str]:
    try:
        result = json.loads(path.read_text())
    except (OSError, ValueError) as exc:
        return None, f"unreadable ({exc})"
    if not isinstance(result, dict) or not result.get("member_id") or not result.get("session_id"):
        return None, "member_id and session_id are required"
    if result.get("status") not in ("verified", "failed"):
        return None, "status must be verified or failed"
    prov = result.get("provenance")
    if not isinstance(prov, dict) or not isinstance(prov.get("session"), dict):
        return None, "no provenance (run pnpm verify-sessions again)"
    if not SHA256_HEX.fullmatch(str(prov.get("export_manifest_sha256") or "")):
        return None, "provenance export_manifest_sha256 is not a sha256"
    session = prov["session"]
    if not isinstance(session.get("status"), str):
        return None, "provenance session.status is missing"
    if not SHA256_HEX.fullmatch(str(session.get("final_doc_sha256") or "")):
        return None, "provenance session.final_doc_sha256 is not a sha256"
    for field in ("final_seq", "last_seq"):
        value = session.get(field)
        if not isinstance(value, int) or isinstance(value, bool):
            return None, f"provenance session.{field} is not an integer"
    verifier = prov.get("verifier")
    if (
        not isinstance(verifier, dict)
        or verifier.get("tool") != VERIFIER_TOOL
        or verifier.get("version") != VERIFIER_VERSION
    ):
        return None, f"provenance verifier is not {VERIFIER_TOOL} version {VERIFIER_VERSION}"
    if "sdk_version" not in verifier or "git_sha" not in verifier:
        return None, "provenance verifier lacks sdk_version or git_sha"
    return result, ""


def apply_verification(
    folder: Path, *, yes: bool = False, overwrite: bool = False, export_dir: Path | None = None
) -> dict[str, int]:
    """Record verify-sessions results (<folder>/*.json) as META replay_status.

    Dry run unless `yes`. A result is written only while the session still has the state it
    was verified at (provenance.session: status, final_seq, last_seq, final_doc_sha256) and
    replay_status is unverified or missing, both as one DynamoDB condition, so a session that
    was reopened, resubmitted or recorded meanwhile is reported, never overwritten. A
    different verified/failed already stored is left unless `overwrite`. Every result must
    come from one export (same manifest anchor); `export_dir` also checks that anchor against
    <export_dir>/manifest.json. Returns counts per outcome and status ({"write": n, ...,
    "verified": n, "failed": n} over results that were or would be written); raises
    SystemExit(2) when the folder is not one export."""
    counts = {o: 0 for o in (*OUTCOMES, "verified", "failed")}
    results: list[dict] = []
    for path in sorted(folder.glob("*.json")):
        result, why = _read_result(path)
        if result is None:
            counts["invalid"] += 1
            print(f"skip {path.name}: {why}")
        else:
            results.append(result)
    anchors = {r["provenance"]["export_manifest_sha256"] for r in results}
    if len(anchors) > 1:
        print(f"refused: results come from {len(anchors)} different exports: {sorted(anchors)}")
        raise SystemExit(2)
    dirty = sorted({r["member_id"] + " " + r["session_id"] for r in results
                    if r["provenance"]["verifier"].get("git_dirty")})  # fmt: skip
    if dirty:
        print(
            f"warning: {len(dirty)} result(s) were checked with uncommitted editor changes "
            "(verifier.git_dirty); the recorded git_sha does not fully describe the verifier"
        )
    if anchors:
        anchor = next(iter(anchors))
        print(f"export manifest sha256: {anchor}")
        if export_dir is not None:
            actual = hashlib.sha256((export_dir / "manifest.json").read_bytes()).hexdigest()
            if actual != anchor:
                print(f"refused: {export_dir}/manifest.json is {actual}, not the results' anchor")
                raise SystemExit(2)
    client = get_client()
    for result in results:
        member, sid, status = result["member_id"], result["session_id"], result["status"]
        prov = result["provenance"]
        pinned = prov["session"]
        label = f"{member} {sid}"
        meta = get_item(member, meta_sk(sid))
        if meta is None:
            counts["not_found"] += 1
            print(f"{label}: session not found, skipped")
            continue
        stale = _stale_fields(meta, pinned)
        if stale:
            counts["stale"] += 1
            print(f"{label}: stale, skipped ({', '.join(stale)} changed since the export)")
            continue
        current = _attr(meta, "replay_status", "S")
        if current == status:
            counts["already_set"] += 1
            print(f"{label}: already {status}")
            continue
        outcome = "write"
        if current is not None and current not in WRITABLE_REPLAY:
            if not overwrite:
                counts["conflict"] += 1
                print(f"{label}: stored {current}, result {status}; skipped (--overwrite replaces)")
                continue
            outcome = "overwrite"
        change = f"{current or 'none'} -> {status}"
        if not yes:
            counts[outcome] += 1
            counts[status] += 1
            print(f"{label}: would {outcome} {change}")
            continue
        # replay_checked keeps its old shape: no protocol_audit, ai_audit or input_audit (not
        # recorded on the server yet), no provenance (stored next to it as replay_provenance).
        checked = {k: v for k, v in result.items() if k not in NOT_RECORDED}
        update = "SET replay_status = :st, replay_checked = :r, replay_provenance = :p"
        values = {
            ":st": s(status),
            ":r": s(json.dumps(checked, ensure_ascii=False)),
            ":p": s(json.dumps(prov, ensure_ascii=False, sort_keys=True)),
        }
        names = {}
        conds = []
        for i, (field, kind) in enumerate(PINNED):
            names[f"#p{i}"] = field
            if pinned.get(field) is None:
                conds.append(f"attribute_not_exists(#p{i})")
            else:
                conds.append(f"#p{i} = :p{i}")
                values[f":p{i}"] = n(pinned[field]) if kind == "N" else s(pinned[field])
        if current is None:
            conds.append("attribute_not_exists(replay_status)")
        else:
            conds.append("replay_status = :prev")
            values[":prev"] = s(current)
        if status == "failed":
            update += " ADD integrity_flags :f"
            values[":f"] = {"SS": ["replay_failed"]}
        try:
            client.update_item(
                TableName=table(),
                Key=key(member, meta_sk(sid)),
                UpdateExpression=update,
                ConditionExpression=" AND ".join(conds),
                ExpressionAttributeNames=names,
                ExpressionAttributeValues=values,
            )
        except client.exceptions.ConditionalCheckFailedException:
            counts["stale"] += 1
            print(f"{label}: stale, skipped (changed while applying)")
            continue
        counts[outcome] += 1
        counts[status] += 1
        note = ""
        if outcome == "overwrite" and current == "failed":
            note = " (integrity_flags keeps replay_failed)"
        print(f"{label}: {change}{note}")
    verb = "written" if yes else "would write"
    print(
        f"{verb}: {counts['write'] + counts['overwrite']} "
        f"(verified {counts['verified']}, failed {counts['failed']}, "
        f"overwrite {counts['overwrite']}); already set {counts['already_set']}, "
        f"stale {counts['stale']}, conflicting {counts['conflict']}, "
        f"not found {counts['not_found']}, invalid {counts['invalid']}"
    )
    if not yes:
        print("dry run: nothing was written. Add --yes to write.")
    return counts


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
    parser.add_argument(
        "--apply-verification",
        type=Path,
        metavar="DIR",
        help="record verify-sessions results (dry run unless --yes)",
    )
    parser.add_argument("--yes", action="store_true", help="with --apply-verification: write")
    parser.add_argument(
        "--overwrite",
        action="store_true",
        help="with --apply-verification: replace a different verified/failed already stored",
    )
    parser.add_argument(
        "--export",
        type=Path,
        metavar="DIR",
        help="with --apply-verification: check the results' anchor against DIR/manifest.json",
    )
    parser.add_argument(
        "--check-chapters", action="store_true", help="report Chapter segmentation mismatches"
    )
    args = parser.parse_args(argv)
    if args.check_chapters:
        return check_chapters()
    if args.apply_verification:
        counts = apply_verification(
            args.apply_verification, yes=args.yes, overwrite=args.overwrite, export_dir=args.export
        )
        # With --yes a result left unrecorded (stale, not found, invalid) is a failure.
        return 1 if args.yes and unrecorded(counts) else 0
    return report(apply=args.apply)


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
