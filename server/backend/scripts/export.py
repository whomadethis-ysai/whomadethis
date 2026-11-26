"""Export every session for analysis and replay verification (SPEC 5.11).

Usage:
  uv run python -m scripts.export --out <dir>

Writes <dir>/<member>/<sid>/{meta.json, events.jsonl, snapshots/<seq>.json, ai.jsonl,
surveys.json, metrics.json}, plus the files of every entry in
scripts/export_protocols.PROTOCOL_EXPORTS that applies to the session: review_enabled adds
baseline.json and reviews.json; a keyword seed adds seed.json and adoption_reviews.json;
Chapter sessions also have chapter_manifest.json and chapter_reviews.json (full stored
response items, including timestamps and hashes).
<dir>/manifest.json contains the sha256 of every exported file.

The table scan is paged, not one snapshot: a session's EV items sort before its META, so a
session can gain events and be submitted between the page with its events and the page with its
META. A session whose stored events are not exactly seq 1..last_seq is therefore read again
with one consistent query (EV and META are written in one transaction, sessions.py and
events.py). A gap that stays while META stays the same is real and is exported as it is (the
replay then fails it); a submitted session that keeps changing is left out and reported, so
verification never sees half a session.
"""

import argparse
import hashlib
import json
import sys
from pathlib import Path

from app import blobs
from app.store import (
    canonical_json,
    get_client,
    item_json,
    load_ai_item,
    load_event,
    query_prefix,
    table,
)
from scripts.export_protocols import PROTOCOL_EXPORTS, dump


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


def export(out: Path, skipped: list[str] | None = None) -> dict[str, str]:
    """Write the export; returns {relative path: sha256}. Sessions left out because they kept
    changing (module docstring) are printed and appended to `skipped` as "<member>/<sid>"."""
    sessions: dict[tuple[str, str], list[dict]] = {}
    for item in scan_all():
        pk, sk = item["PK"]["S"], item["SK"]["S"]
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
        by_kind = _by_kind(items)
        if not by_kind.get("META"):
            continue
        by_kind = _consistent(member, sid, by_kind)
        if by_kind is None:
            print(f"skipped {base}: the session changed during the export (export again)")
            if skipped is not None:
                skipped.append(base)
            continue
        meta = item_json(by_kind["META"][0])
        meta.update(member_id=member, session_id=sid)
        meta.setdefault("final_seq", None)
        meta.setdefault("final_doc_sha256", None)
        write(f"{base}/meta.json", dump(meta) + "\n")

        events = sorted(by_kind.get("EV", []), key=lambda i: int(i["seq"]["N"]))
        write(f"{base}/events.jsonl", "".join(canonical_json(load_event(i)) + "\n" for i in events))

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
