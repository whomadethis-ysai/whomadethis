"""Export every session for analysis and replay verification (SPEC 5.11).

Usage:
  uv run python -m scripts.export --out <dir>

Writes <dir>/<member>/<sid>/{meta.json, events.jsonl, snapshots/<seq>.json, ai.jsonl,
surveys.json, metrics.json}; Chapter sessions also have chapter_manifest.json and
chapter_reviews.json (full stored response items, including timestamps and hashes).
<dir>/manifest.json contains the sha256 of every exported file.
"""

import argparse
import hashlib
import json
import sys
from pathlib import Path

from app import blobs
from app.store import canonical_json, get_client, item_json, load_ai_item, load_event, table


def scan_all() -> list[dict]:
    items: list[dict] = []
    kwargs = {"TableName": table(), "ConsistentRead": True}
    while True:
        resp = get_client().scan(**kwargs)
        items.extend(resp.get("Items", []))
        if "LastEvaluatedKey" not in resp:
            return items
        kwargs["ExclusiveStartKey"] = resp["LastEvaluatedKey"]


def dump(value) -> str:
    return json.dumps(value, ensure_ascii=False, sort_keys=True)


def export(out: Path) -> dict[str, str]:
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
        by_kind: dict[str, list[dict]] = {}
        for item in items:
            kind = item["SK"]["S"].split("#")[2]
            by_kind.setdefault(kind, []).append(item)
        metas = by_kind.get("META")
        if not metas:
            continue
        meta = item_json(metas[0])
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

        if meta.get("review_enabled"):
            baseline = (
                blobs.get_json(meta["baseline_doc_key"]) if meta.get("baseline_doc_key") else None
            )
            write(f"{base}/baseline.json", dump(baseline) + "\n")
            reviews = [item_json(i) for i in by_kind.get("REVIEW", [])]
            write(f"{base}/reviews.json", dump(reviews) + "\n")
            if meta.get("keyword_seed"):
                write(f"{base}/seed.json", dump(json.loads(meta["keyword_seed"])) + "\n")
                write(
                    f"{base}/adoption_reviews.json",
                    dump([item_json(i) for i in by_kind.get("ADOPTION", [])]) + "\n",
                )

        seed = json.loads(meta["keyword_seed"]) if meta.get("keyword_seed") else None
        if seed and seed.get("protocol") in {"keyword-chapter-v1", "keyword-chapter-v2"}:
            chapter_manifest_items = by_kind.get("CHAPTER", [])
            chapter_manifest = (
                item_json(chapter_manifest_items[0]) if chapter_manifest_items else None
            )
            if chapter_manifest:
                for k in ("manifest", "coverage"):
                    if k in chapter_manifest:
                        chapter_manifest[k] = json.loads(chapter_manifest[k])
            write(f"{base}/chapter_manifest.json", dump(chapter_manifest) + "\n")
            chapter_ratings = [item_json(i) for i in by_kind.get("CHAPTERREVIEW", [])]
            write(f"{base}/chapter_reviews.json", dump(chapter_ratings) + "\n")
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
