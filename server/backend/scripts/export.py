"""Export every session for analysis and replay verification (SPEC 5.11).

Usage:
  uv run python -m scripts.export --out <new-or-empty-dir>
  uv run python -m scripts.export --out <new-or-empty-dir> --session <member>/<sid>
  uv run python -m scripts.export --out <new-or-empty-dir> --members user11-user30

--members exports only those members' sessions, participant.json and Judge worker records: a
comma list of member ids and ranges "<prefix><n>-<prefix><m>" (e.g. "user11-user30,user35").
Everyone else (test accounts, rehearsal codes) is left out of the files, and manifest.json records
the list as "members" (sorted). Without it the export is byte for byte as before (no key).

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
<dir>/manifest.json contains the sha256 of every exported file ("files"), the event count of
every exported session ("sessions": {"<member>/<sid>": {"event_count"}}, the lines of its
events.jsonl), and where and when the export was made: "exported_at" (UTC, when the reads
started), "env" (cowrite-<env> table -> <env>, otherwise the table name), "table", and
"git_sha"/"git_dirty" of the exporting checkout (null when git is unavailable). Readers that only
use "files" are unaffected. `pnpm verify-sessions` (editor) refuses an export whose folder holds a
file or folder the manifest does not list, or whose session event counts differ.

--out must be new or empty (both paths): the export is written to a temporary folder beside it
and moved into place only when every read succeeded, so a folder never mixes two exports or
holds half of one.

The table scan is paged, not one snapshot: a session's EV items sort before its META, so a
session can gain events and be submitted between the page with its events and the page with its
META. A session whose stored events are not exactly seq 1..last_seq is therefore read again
with one consistent query (EV and META are written in one transaction, sessions.py and
events.py). A gap that stays while META stays the same is real and is exported as it is (the
replay then fails it); a submitted session that keeps changing is left out and reported, so
verification never sees half a session. The single-session path rejects any remaining gap
before writing a manifest, including a stable gap that a full research export would retain.
"""

import argparse
import hashlib
import json
import re
import subprocess
import sys
import tempfile
import uuid
from pathlib import Path

from app import blobs
from app.config import REPO_ROOT
from app.judge_job import job_pk
from app.routes.display import export_record
from app.routes.participant import consent_record, onboarding_record
from app.store import (
    canonical_json,
    get_client,
    item_json,
    load_ai_item,
    load_event,
    now_iso,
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


def _by_kind(items: list[dict]) -> dict[str, list[dict]]:
    by_kind: dict[str, list[dict]] = {}
    for item in items:
        by_kind.setdefault(item["SK"]["S"].split("#")[2], []).append(item)
    return by_kind


def _complete(by_kind: dict[str, list[dict]]) -> bool:
    """Stored events are exactly seq 1..META last_seq."""
    meta = by_kind["META"][0]
    last = int(meta["last_seq"]["N"]) if "last_seq" in meta else None
    seqs = sorted(int(i["seq"]["N"]) for i in by_kind.get("EV", []))
    return last is None or seqs == list(range(1, last + 1))


def _state(meta: dict) -> tuple:
    return tuple(
        meta.get(f, {}).get("S") or meta.get(f, {}).get("N")
        for f in ("status", "last_seq", "final_seq", "final_doc_sha256")
    )


def _consistent(member: str, sid: str, by_kind: dict[str, list[dict]], tries: int = 3):
    """by_kind, read again until events match META (see the module docstring). None: leave
    the session out."""
    previous = _state(by_kind["META"][0])
    for _ in range(tries):
        if _complete(by_kind):
            return by_kind
        fresh = _by_kind(query_prefix(member, f"S#{sid}#"))
        if not fresh.get("META"):
            return None
        state = _state(fresh["META"][0])
        if state == previous and not _complete(fresh):
            return fresh  # a real gap: META did not move while the events were read
        by_kind, previous = fresh, state
    if _complete(by_kind):
        return by_kind
    # Still moving. A writing session is not replayed (no final_doc_sha256): keep the last read.
    return by_kind if by_kind["META"][0]["status"]["S"] == "writing" else None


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


def _writer(out: Path, files: dict[str, str]) -> Write:
    def write(rel: str, text: str) -> None:
        path = out / rel
        path.parent.mkdir(parents=True, exist_ok=True)
        data = text.encode("utf-8")
        path.write_bytes(data)
        files[rel] = hashlib.sha256(data).hexdigest()

    return write


def _git(*args: str) -> str | None:
    try:
        done = subprocess.run(["git", *args], cwd=REPO_ROOT, capture_output=True, text=True)
    except OSError:
        return None
    return done.stdout.strip() if done.returncode == 0 else None


def export_origin(exported_at: str) -> dict:
    """Where and when an export was made (manifest.json, module docstring)."""
    name = table()
    sha = _git("rev-parse", "HEAD")
    status = None if sha is None else _git("status", "--porcelain", "--", "server/backend")
    return {
        "exported_at": exported_at,
        "env": name.removeprefix("cowrite-") if name.startswith("cowrite-") else name,
        "table": name,
        "git_sha": sha,
        "git_dirty": None if status is None else status != "",
    }


def _write_manifest(
    out: Path, files: dict[str, str], sessions: dict[str, dict], origin: dict
) -> None:
    manifest = {
        **origin,
        "files": dict(sorted(files.items())),
        "sessions": dict(sorted(sessions.items())),
    }
    (out / "manifest.json").write_text(dump(manifest) + "\n", encoding="utf-8")


def _check_destination(out: Path) -> Path:
    out = out.absolute()
    if out.is_symlink() or (out.exists() and (not out.is_dir() or any(out.iterdir()))):
        raise ValueError(f"export destination must be new or empty: {out}")
    return out


def _publish(out: Path, build) -> None:
    """Run build(staged folder) in a temporary folder beside `out`, then move it to `out`."""
    out.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix=".session-export-", dir=out.parent) as temp:
        staged = Path(temp) / "export"
        staged.mkdir(mode=0o700)
        build(staged)
        staged.rename(out)  # refuses to replace a destination that became nonempty


def _export_one(member: str, sid: str, by_kind: dict[str, list[dict]], write: Write) -> int:
    """Write one session folder; returns its event count (manifest "sessions")."""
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
    return len(events)


_RANGE = re.compile(r"([a-z]+)(\d+)-([a-z]+)(\d+)")
_MEMBER = re.compile(r"[a-z][a-z0-9]*")


def parse_members(spec: str) -> list[str]:
    """--members: "user11-user30,user35" -> sorted unique ids. ValueError on a bad item."""
    found: set[str] = set()
    for item in (part.strip() for part in spec.split(",")):
        if not item:
            raise ValueError(f"--members has an empty item: {spec!r}")
        ranged = _RANGE.fullmatch(item)
        if ranged:
            prefix, lo, prefix2, hi = ranged.groups()
            if prefix != prefix2 or int(lo) > int(hi):
                raise ValueError(f"--members range must be <p><n>-<p><m>, n <= m: {item!r}")
            found.update(f"{prefix}{i}" for i in range(int(lo), int(hi) + 1))
        elif _MEMBER.fullmatch(item):
            found.add(item)
        else:
            raise ValueError(f"--members item is not a member id or range: {item!r}")
    return sorted(found)


def export(
    out: Path, skipped: list[str] | None = None, members: list[str] | None = None
) -> dict[str, str]:
    """Write the export; returns {relative path: sha256}. Sessions left out because they kept
    changing (module docstring) are printed and appended to `skipped` as "<member>/<sid>".
    `members` (None = everyone) limits the export to those members and is recorded in the
    manifest as "members". `out` must be new or empty (ValueError otherwise); nothing is left
    there on an error."""
    out = _check_destination(out)
    origin = export_origin(now_iso())
    keep = None if members is None else set(members)
    if keep is not None:
        origin["members"] = sorted(keep)
    sessions: dict[tuple[str, str], list[dict]] = {}
    participants: dict[str, list[dict]] = {}
    worker: dict[tuple[str, str], list[dict]] = {}
    for item in scan_all():
        pk, sk = item["PK"]["S"], item["SK"]["S"]
        if pk.startswith("JW#"):  # JW#<member>#<sid> (app/judge_job.py); sids have no "#"
            member, sid = pk[3:].rsplit("#", 1)
            if keep is None or member in keep:
                worker.setdefault((member, sid), []).append(item)
            continue
        if pk.startswith("M#") and keep is not None and pk[2:] not in keep:
            continue
        if pk.startswith("M#") and sk.startswith(PARTICIPANT_PREFIXES):
            participants.setdefault(pk[2:], []).append(item)
        if not pk.startswith("M#") or not sk.startswith("S#"):
            continue
        sessions.setdefault((pk[2:], sk.split("#")[1]), []).append(item)

    files: dict[str, str] = {}

    def build(staged: Path) -> None:
        _export_all(staged, sessions, participants, worker, files, origin, skipped)

    _publish(out, build)
    return files


def _export_all(out, sessions, participants, worker, files, origin, skipped) -> None:
    write = _writer(out, files)
    counts: dict[str, dict] = {}
    for (member, sid), items in sorted(sessions.items()):
        base = f"{member}/{sid}"
        by_kind = _by_kind(items)
        if not by_kind.get("META"):
            continue
        by_kind = _consistent(member, sid, by_kind)
        if by_kind is None:
            print(f"skipped {base}: the session changed during the export (export again)")
            if skipped is not None:
                skipped.append(base)
            continue
        by_kind[WORKER_ITEMS] = worker.get((member, sid), [])
        counts[base] = {"event_count": _export_one(member, sid, by_kind, write)}

    for member, items in sorted(participants.items()):
        write(f"{member}/participant.json", dump(participant_file(member, items)) + "\n")

    _write_manifest(out, files, counts, origin)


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
    """Export one session partition slice, rejecting gaps that full research export reports.

    Publish the directory only after all reads succeed.
    """
    if re.fullmatch(r"[A-Za-z0-9_-]{1,128}", member) is None or str(uuid.UUID(sid)) != sid:
        raise ValueError("invalid member or session identifier")
    out = _check_destination(out)
    origin = export_origin(now_iso())

    by_kind = _by_kind(query_prefix(member, f"S#{sid}#"))
    if not by_kind.get("META"):
        raise ValueError("session META not found")
    by_kind = _consistent(member, sid, by_kind)
    if by_kind is None or not _complete(by_kind):
        raise ValueError("incomplete session events")
    meta = item_json(by_kind["META"][0])
    if "last_seq" not in meta and by_kind.get("EV"):
        raise ValueError("incomplete session events")
    if meta.get("final_seq") is not None and not any(
        int(i["seq"]["N"]) == int(meta["final_seq"]) for i in by_kind.get("SNAP", [])
    ):
        raise ValueError("final snapshot missing")
    _check_session_blobs(member, sid, by_kind)
    if is_judge_wait_meta(meta):
        by_kind[WORKER_ITEMS] = _worker_items(member, sid)

    files: dict[str, str] = {}

    def build(staged: Path) -> None:
        count = _export_one(member, sid, by_kind, _writer(staged, files))
        _write_manifest(staged, files, {f"{member}/{sid}": {"event_count": count}}, origin)

    _publish(out, build)
    return files


def main(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out", required=True, type=Path)
    parser.add_argument("--session", metavar="MEMBER/SID")
    parser.add_argument("--members", metavar="LIST", help="e.g. user11-user30 (see above)")
    args = parser.parse_args(argv)
    try:
        if args.session is not None and args.members is not None:
            raise ValueError("--session and --members cannot be used together")
        if args.session is None:
            members = None if args.members is None else parse_members(args.members)
            files = export(args.out, members=members)
        else:
            member, sid = args.session.split("/")
            files = export_session(args.out, member, sid)
    except ValueError as error:
        parser.error(str(error))
    print(f"exported {len(files)} files to {args.out}")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
