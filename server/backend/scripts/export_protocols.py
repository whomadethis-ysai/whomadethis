"""Per-protocol export files (SPEC 5.11): which extra files a session gets, by stored META.

`scripts/export.py` writes the common files, then runs every entry of PROTOCOL_EXPORTS whose
`applies(meta)` is true, in this order. Each entry writes exactly the files and bytes the
export wrote before the registry (tests/test_export.py compares against a frozen copy).
Two historical quirks are kept on purpose, because analyses and the audit read the file set:
a Chapter session also gets `adoption_reviews.json` ("[]"), and an unfrozen Chapter session
gets `chapter_manifest.json` with `null`.
"""

import json
from collections.abc import Callable
from dataclasses import dataclass

from app import blobs
from app.chapter_study import INDEPENDENT_JUDGE_UI_VERSION_V7
from app.protocols import PROTOCOLS
from app.store import item_json

Write = Callable[[str, str], None]
ByKind = dict[str, list[dict]]


def dump(value) -> str:
    return json.dumps(value, ensure_ascii=False, sort_keys=True)


def _seed(meta: dict) -> dict | None:
    return json.loads(meta["keyword_seed"]) if meta.get("keyword_seed") else None


@dataclass(frozen=True)
class ProtocolExport:
    name: str
    applies: Callable[[dict], bool]  # meta.json content (item_json of META)
    write: Callable[[str, dict, ByKind, Write], None]  # base, meta, by_kind, write


def _write_review(base: str, meta: dict, by_kind: ByKind, write: Write) -> None:
    baseline = blobs.get_json(meta["baseline_doc_key"]) if meta.get("baseline_doc_key") else None
    write(f"{base}/baseline.json", dump(baseline) + "\n")
    write(f"{base}/reviews.json", dump([item_json(i) for i in by_kind.get("REVIEW", [])]) + "\n")


def _write_keyword_seed(base: str, meta: dict, by_kind: ByKind, write: Write) -> None:
    write(f"{base}/seed.json", dump(_seed(meta)) + "\n")
    adoption = [item_json(i) for i in by_kind.get("ADOPTION", [])]
    write(f"{base}/adoption_reviews.json", dump(adoption) + "\n")


def is_chapter_meta(meta: dict) -> bool:
    """Chapter by the stored seed. An unknown protocol id gets no Chapter files (as before)."""
    seed = _seed(meta)
    protocol = PROTOCOLS.get(seed.get("protocol")) if seed else None
    return protocol is not None and protocol.review_kind == "chapter"


def _write_chapter(base: str, meta: dict, by_kind: ByKind, write: Write) -> None:
    items = by_kind.get("CHAPTER", [])
    manifest = item_json(items[0]) if items else None
    if manifest:
        for k in ("manifest", "coverage"):
            if k in manifest:
                manifest[k] = json.loads(manifest[k])
    write(f"{base}/chapter_manifest.json", dump(manifest) + "\n")
    ratings = [item_json(i) for i in by_kind.get("CHAPTERREVIEW", [])]
    write(f"{base}/chapter_reviews.json", dump(ratings) + "\n")


def _write_judge(base: str, meta: dict, by_kind: ByKind, write: Write) -> None:
    judge = {item["SK"]["S"].split("#")[3]: item_json(item) for item in by_kind.get("JUDGE", [])}
    write(f"{base}/judge_disclosure.json", dump(judge) + "\n")


# The worker's JW#<member>#<sid> items of the session (scripts/export.py puts them under this
# by_kind key; no SK kind contains "#"). Contract 2.28.0, -judge-ab-v7 only.
WORKER_ITEMS = "JW#"
# A CALL keeps hashes and the S3 key of the raw model answer, never the answer itself; should a
# body ever be stored on the item, the export still leaves it out.
WORKER_BODY_FIELDS = ("raw_response",)


def is_judge_wait_meta(meta: dict) -> bool:
    return meta.get("results_ui_version") == INDEPENDENT_JUDGE_UI_VERSION_V7 and bool(
        meta.get("judge_arm")
    )


def _write_judge_worker(base: str, meta: dict, by_kind: ByKind, write: Write) -> None:
    def row(item: dict) -> dict:
        return {k: v for k, v in item_json(item).items() if k not in WORKER_BODY_FIELDS}

    items = sorted(by_kind.get(WORKER_ITEMS, []), key=lambda i: i["SK"]["S"])
    job = [row(i) for i in items if i["SK"]["S"] == "JOB"]
    worker = {
        "job": job[0] if job else None,
        "attempts": [row(i) for i in items if i["SK"]["S"].startswith("ATTEMPT#")],
        "calls": [row(i) for i in items if i["SK"]["S"].startswith("CALL#")],
    }
    write(f"{base}/judge_worker.json", dump(worker) + "\n")


PROTOCOL_EXPORTS: list[ProtocolExport] = [
    ProtocolExport("review", lambda meta: bool(meta.get("review_enabled")), _write_review),
    # A seed exists only with review_enabled (sessions.py); the check keeps the old nesting.
    ProtocolExport(
        "keyword-seed",
        lambda meta: bool(meta.get("review_enabled")) and bool(meta.get("keyword_seed")),
        _write_keyword_seed,
    ),
    ProtocolExport("chapter", is_chapter_meta, _write_chapter),
    ProtocolExport("judge-disclosure", lambda meta: bool(meta.get("judge_arm")), _write_judge),
    # judge_worker.json (contract 2.28.0): the JOB, its leases and paid calls, -judge-ab-v7 only.
    # The same sessions' judge_disclosure.json also carries the participant's "WAIT" record.
    ProtocolExport("judge-worker", is_judge_wait_meta, _write_judge_worker),
]
