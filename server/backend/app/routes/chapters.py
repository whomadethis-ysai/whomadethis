"""Opt-in Chapter review after blind PRE, before results reveal.

The server validates document spans and immutable participant responses, and a new manifest
must equal the server's own document-grounded-v1 segmentation (app/chapter_segment.py). It does
NOT certify the browser's event-to-chapter evidence mapping: an independent replay audit must
verify the declared evidence SHA-256 before any scientific use.
"""

import json
import re
from typing import Literal

from fastapi import APIRouter, Depends
from pydantic import BaseModel, ConfigDict, Field

from app import blobs
from app.buttons import is_review_req
from app.chapter_segment import POLICY, SegmentationError, chapter_manifest
from app.chapter_study import (
    stored_chapter_rubric,
)
from app.deps import current_member, load_session_meta
from app.errors import ApiError
from app.hashing import json_sha256, str_sha256
from app.judge_job import freeze_items
from app.protocols import protocol_of, validate_chapter_document
from app.routes.ai import close_expired
from app.rubric import FourLevelRatings, Ownership, RatingValue, Reason
from app.store import (
    cancel_codes,
    get_client,
    get_item,
    is_cancelled,
    is_conflict,
    iso,
    key,
    meta_sk,
    now_dt,
    now_iso,
    opt_s,
    query_prefix,
    s,
    table,
)

router = APIRouter()
RUBRIC = "chapter-contribution-v1"
_SHA = re.compile(r"^[a-f0-9]{64}$")


def is_chapter(meta: dict) -> bool:
    protocol = protocol_of(meta)
    return protocol is not None and protocol.review_kind == "chapter"


def manifest_sk(sid: str) -> str:
    return f"S#{sid}#CHAPTER#MANIFEST"


def rating_sk(sid: str, chapter_id: str) -> str:
    return f"S#{sid}#CHAPTERREVIEW#{chapter_id}"


class Span(BaseModel):
    model_config = ConfigDict(extra="forbid")
    paragraph_index: int = Field(ge=0, strict=True)
    start_cp: int = Field(ge=0, strict=True)
    end_cp: int = Field(gt=0, strict=True)
    from_pm: int = Field(ge=1, strict=True)
    to_pm: int = Field(gt=0, strict=True)


class ChapterUnit(BaseModel):
    model_config = ConfigDict(extra="forbid")
    chapter_id: str = Field(pattern=r"^C[0-9]{2}$")
    spans: list[Span] = Field(min_length=1)
    text: str = Field(min_length=1)
    text_sha256: str = Field(pattern=r"^[a-f0-9]{64}$")
    length_cp: int = Field(ge=1, strict=True)


class ChapterManifest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    schema_name: str = Field(alias="schema", pattern=r"^chapter-manifest-v1$")
    segmentation_policy: str = Field(pattern=r"^document-grounded-v1$")
    final_seq: int = Field(ge=0, strict=True)
    final_doc_sha256: str = Field(pattern=r"^[a-f0-9]{64}$")
    chapters: list[ChapterUnit] = Field(min_length=1, max_length=5)
    covered_cp: int = Field(gt=0, strict=True)


class Coverage(BaseModel):
    model_config = ConfigDict(extra="forbid")
    events_expected: int = Field(ge=0, strict=True)
    events_accounted: int = Field(ge=0, strict=True)
    ai_requests_expected: int = Field(ge=0, strict=True)
    ai_requests_accounted: int = Field(ge=0, strict=True)
    missing_ids: list[str] = Field(max_length=0)


class FreezeRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    manifest: ChapterManifest
    evidence_sha256: str = Field(pattern=r"^[a-f0-9]{64}$")
    coverage: Coverage
    evidence_schema: Literal["chapter-evidence-v1", "chapter-evidence-v2"] = "chapter-evidence-v1"


# Kept for existing imports; the shared rubric shape is app/rubric.py.
Rating = RatingValue
Ratings = FourLevelRatings


class ChapterRating(BaseModel):
    model_config = ConfigDict(extra="forbid")
    chapter_id: str = Field(pattern=r"^C[0-9]{2}$")
    manifest_sha256: str = Field(pattern=r"^[a-f0-9]{64}$")
    rubric_version: Literal["chapter-contribution-v1", "chapter-contribution-ownership-inverse-v2"]
    ratings: FourLevelRatings
    ownership: Ownership
    reason: Reason


def _require_chapter(meta: dict) -> None:
    if not is_chapter(meta):
        raise ApiError(409, "wrong_protocol", "not a Chapter review session")
    if meta["status"]["S"] not in {"pre_done", "revealed", "post_done"}:
        raise ApiError(409, "conflict", "complete blind PRE before Chapter review")


def _verify_manifest(manifest: ChapterManifest, doc: dict, meta: dict) -> None:
    validate_chapter_document(doc)
    if (
        manifest.final_seq != int(meta["final_seq"]["N"])
        or manifest.final_doc_sha256 != meta["final_doc_sha256"]["S"]
    ):
        raise ApiError(400, "invalid_manifest", "document identity or final sequence mismatch")
    if json_sha256(doc) != manifest.final_doc_sha256:
        raise ApiError(409, "doc_corrupt", "stored final document does not match its hash")
    paragraphs = doc.get("content") or []
    texts: list[str] = []
    starts: list[int] = []
    position = 0
    for paragraph in paragraphs:
        if paragraph.get("type") != "paragraph":
            raise ApiError(400, "invalid_manifest", "only paragraph documents are supported")
        pieces = paragraph.get("content") or []
        if any(p.get("type") != "text" for p in pieces):
            raise ApiError(400, "invalid_manifest", "inline atoms/hard breaks not yet supported")
        text = "".join(p.get("text", "") for p in pieces)
        texts.append(text)
        starts.append(position + 1)
        position += len(text.encode("utf-16-le")) // 2 + 2
    consumed: dict[int, int] = {i: 0 for i in range(len(texts))}
    total = 0
    last_pm_to = 0
    for idx, chapter in enumerate(manifest.chapters, 1):
        if chapter.chapter_id != f"C{idx:02d}":
            raise ApiError(400, "invalid_manifest", "chapter IDs must be sequential")
        excerpts = []
        length = 0
        for span in chapter.spans:
            p = span.paragraph_index
            if (
                p >= len(texts)
                or consumed[p] != span.start_cp
                or not (span.start_cp < span.end_cp <= len(texts[p]))
            ):
                raise ApiError(400, "invalid_manifest", "chapter gap/overlap or invalid span")
            actual_text = texts[p][span.start_cp : span.end_cp]
            from_pm = starts[p] + len(texts[p][: span.start_cp].encode("utf-16-le")) // 2
            to_pm = starts[p] + len(texts[p][: span.end_cp].encode("utf-16-le")) // 2
            if from_pm < last_pm_to:
                raise ApiError(400, "invalid_manifest", "chapter spans are not in document order")
            if (span.from_pm, span.to_pm) != (from_pm, to_pm):
                raise ApiError(400, "invalid_manifest", "ProseMirror coordinate mismatch")
            last_pm_to = to_pm
            consumed[p] = span.end_cp
            length += len(actual_text)
            excerpts.append(actual_text)
        if (
            chapter.text != "\n".join(excerpts)
            or chapter.length_cp != length
            or chapter.text_sha256 != str_sha256(chapter.text)
        ):
            raise ApiError(400, "invalid_manifest", "chapter text or hash mismatch")
        total += length
    if total != manifest.covered_cp or any(consumed[i] != len(t) for i, t in enumerate(texts)):
        raise ApiError(400, "invalid_manifest", "not all final text is covered")


def _require_canonical(manifest: ChapterManifest, doc: dict, meta: dict) -> None:
    """A new manifest must be exactly the server's document-grounded-v1 segmentation."""
    try:
        expected = chapter_manifest(doc, int(meta["final_seq"]["N"]))
    except SegmentationError as exc:
        raise ApiError(400, "invalid_manifest", "document cannot be segmented") from exc
    if manifest.model_dump(by_alias=True) != expected:
        raise ApiError(
            400, "invalid_manifest", "manifest is not the document-grounded-v1 segmentation"
        )


def _proposed_manifest(meta: dict) -> dict | None:
    """The manifest the server would accept now; only while PRE is done and nothing is frozen."""
    if meta["status"]["S"] != "pre_done":
        return None
    try:
        return chapter_manifest(
            blobs.get_json(meta["final_doc_s3_key"]["S"]), int(meta["final_seq"]["N"])
        )
    except SegmentationError:
        # A freeze of this document is rejected as well; nothing is proposed.
        return None


def chapter_state(member_id: str, sid: str, meta: dict, *, propose: bool = False) -> dict:
    _require_chapter(meta)
    item = get_item(member_id, manifest_sk(sid))
    responses = [
        json.loads(it["response"]["S"]) for it in query_prefix(member_id, f"S#{sid}#CHAPTERREVIEW#")
    ]
    rubric = stored_chapter_rubric(opt_s(meta, "results_ui_version"), opt_s(meta, "rubric_version"))
    if not item:
        return {
            "rubric_version": rubric,
            "manifest": None,
            "manifest_sha256": None,
            "evidence_sha256": None,
            "evidence_schema": None,
            "evidence_verified": False,
            "responses": responses,
            "complete": False,
            "revealed": meta["status"]["S"] != "pre_done",
            "proposed_manifest": _proposed_manifest(meta) if propose else None,
            "segmentation_server_checked": False,
        }
    manifest = json.loads(item["manifest"]["S"])
    ids = {ch["chapter_id"] for ch in manifest["chapters"]}
    complete = {
        r["chapter_id"]
        for r in responses
        if r.get("manifest_sha256") == item["manifest_sha256"]["S"]
    } == ids
    return {
        "rubric_version": rubric,
        "manifest": manifest,
        "manifest_sha256": item["manifest_sha256"]["S"],
        "evidence_sha256": item["evidence_sha256"]["S"],
        "evidence_schema": opt_s(item, "evidence_schema") or "chapter-evidence-v1",
        "evidence_verified": False,
        "responses": responses,
        "complete": complete,
        "revealed": meta["status"]["S"] != "pre_done",
        "proposed_manifest": None,
        # Legacy items (frozen before the server checked segmentation) have no attribute.
        "segmentation_server_checked": opt_s(item, "segmentation_checked") == POLICY,
    }


@router.get("/sessions/{sid}/chapters")
def get_chapters(sid: str, member_id: str = Depends(current_member)):
    return chapter_state(member_id, sid, load_session_meta(member_id, sid), propose=True)


@router.post("/sessions/{sid}/chapters")
def freeze_chapters(sid: str, body: FreezeRequest, member_id: str = Depends(current_member)):
    meta = load_session_meta(member_id, sid)
    _require_chapter(meta)
    if meta["status"]["S"] != "pre_done":
        raise ApiError(409, "conflict", "chapter manifest must be frozen before results")
    doc = blobs.get_json(meta["final_doc_s3_key"]["S"])
    _verify_manifest(body.manifest, doc, meta)
    # Only a new freeze is checked: a retry for an already frozen (possibly legacy) manifest
    # keeps comparing receipts below, so stored sessions are never re-validated here.
    if get_item(member_id, manifest_sk(sid)) is None:
        _require_canonical(body.manifest, doc, meta)
    events = int(meta["final_seq"]["N"])

    def ai_requests():
        # Review-button requests (after PRE) are not part of the writing record.
        return [
            i
            for i in query_prefix(member_id, f"S#{sid}#AI#")
            if i["SK"]["S"].endswith("#REQ") and not is_review_req(i)
        ]

    requests = ai_requests()
    now = now_iso()
    expired = [
        item
        for item in requests
        if opt_s(item, "status") == "processing"
        and (until := opt_s(item, "processing_until")) is not None
        and until <= now
    ]
    for item in expired:
        close_expired(
            member_id,
            sid,
            item["SK"]["S"].split("#")[3],
            int(item["attempt"]["N"]),
            item["processing_until"]["S"],
            "abandoned",
        )
    if expired:
        requests = ai_requests()
    if any(opt_s(item, "status") == "processing" for item in requests):
        raise ApiError(409, "ai_in_progress", "AI responses are still processing")
    reqs = len(requests)
    coverage = body.coverage
    if (
        coverage.events_expected != events
        or coverage.events_accounted != events
        or coverage.ai_requests_expected != reqs
        or coverage.ai_requests_accounted != reqs
    ):
        raise ApiError(
            400,
            "incomplete_coverage",
            "ledger did not account for all recorded events and AI requests",
        )
    manifest = body.manifest.model_dump(by_alias=True)
    digest = json_sha256(manifest)
    stored = {
        "manifest": manifest,
        "manifest_sha256": digest,
        "evidence_sha256": body.evidence_sha256,
        "coverage": coverage.model_dump(),
    }
    # Omit the new field for legacy receipts: existing v1 bytes remain comparable.
    if body.evidence_schema != "chapter-evidence-v1":
        stored["evidence_schema"] = body.evidence_schema
    payload = json.dumps(stored, ensure_ascii=False, sort_keys=True)
    old = get_item(member_id, manifest_sk(sid))
    if old:
        if old["receipt"]["S"] != payload:
            raise ApiError(409, "manifest_conflict", "chapter manifest is immutable")
        return chapter_state(member_id, sid, meta)
    frozen_at = now_dt()
    # -judge-ab-v7 consenters (contract 2.28.0): the Judge JOB (and its queue pointer) is
    # written in the same transaction, so it exists exactly when the manifest does. A retry of
    # an already frozen manifest returns above and never writes a second JOB.
    job_items = freeze_items(
        member_id,
        sid,
        meta,
        manifest_sha256=digest,
        evidence_sha256=body.evidence_sha256,
        chapters=len(manifest["chapters"]),
        frozen_at=frozen_at,
    )
    try:
        get_client().transact_write_items(
            TransactItems=[
                {
                    "ConditionCheck": {
                        "TableName": table(),
                        "Key": key(member_id, meta_sk(sid)),
                        "ConditionExpression": "#st = :p",
                        "ExpressionAttributeNames": {"#st": "status"},
                        "ExpressionAttributeValues": {":p": s("pre_done")},
                    }
                },
                {
                    "Put": {
                        "TableName": table(),
                        "Item": {
                            **key(member_id, manifest_sk(sid)),
                            "manifest": s(json.dumps(manifest, ensure_ascii=False, sort_keys=True)),
                            "manifest_sha256": s(digest),
                            "evidence_sha256": s(body.evidence_sha256),
                            **(
                                {"evidence_schema": s(body.evidence_schema)}
                                if body.evidence_schema != "chapter-evidence-v1"
                                else {}
                            ),
                            "coverage": s(json.dumps(coverage.model_dump(), sort_keys=True)),
                            "receipt": s(payload),
                            # Outside the receipt, so receipt comparison stays as before.
                            "segmentation_checked": s(POLICY),
                            "created_at": s(iso(frozen_at)),
                        },
                        "ConditionExpression": "attribute_not_exists(SK)",
                    }
                },
                *job_items,
            ]
        )
    except Exception as exc:
        codes = cancel_codes(exc)
        if not is_cancelled(exc) and not is_conflict(exc):
            raise
        old = get_item(member_id, manifest_sk(sid))
        if old is None and (is_conflict(exc) or "TransactionConflict" in codes):
            raise ApiError(503, "retry_later", "concurrent update, retry the same request") from exc
        if not old or old["receipt"]["S"] != payload:
            raise ApiError(
                409, "manifest_conflict", "manifest differs or session advanced"
            ) from exc
    return chapter_state(member_id, sid, meta)


@router.post("/sessions/{sid}/chapter-reviews")
def save_chapter_review(sid: str, body: ChapterRating, member_id: str = Depends(current_member)):
    meta = load_session_meta(member_id, sid)
    _require_chapter(meta)
    if meta["status"]["S"] != "pre_done":
        raise ApiError(409, "conflict", "review must precede results")
    manifest_item = get_item(member_id, manifest_sk(sid))
    if manifest_item is None or body.manifest_sha256 != manifest_item["manifest_sha256"]["S"]:
        raise ApiError(409, "manifest_missing", "freeze the matching Chapter Manifest first")
    manifest = json.loads(manifest_item["manifest"]["S"])
    if body.chapter_id not in {ch["chapter_id"] for ch in manifest["chapters"]}:
        raise ApiError(400, "invalid_chapter", "not a manifest Chapter")
    expected_rubric = stored_chapter_rubric(
        opt_s(meta, "results_ui_version"), opt_s(meta, "rubric_version")
    )
    if body.rubric_version != expected_rubric:
        raise ApiError(400, "invalid_request", "Chapter rubric does not match the session")
    value = body.model_dump()
    payload = json.dumps(value, ensure_ascii=False, sort_keys=True)
    sk = rating_sk(sid, body.chapter_id)
    old = get_item(member_id, sk)
    if old:
        if old["response"]["S"] != payload:
            raise ApiError(409, "review_conflict", "review is immutable")
        return {"ok": True, "response": value}
    try:
        get_client().transact_write_items(
            TransactItems=[
                {
                    "ConditionCheck": {
                        "TableName": table(),
                        "Key": key(member_id, meta_sk(sid)),
                        "ConditionExpression": "#st = :p",
                        "ExpressionAttributeNames": {"#st": "status"},
                        "ExpressionAttributeValues": {":p": s("pre_done")},
                    }
                },
                {
                    "Put": {
                        "TableName": table(),
                        "Item": {
                            **key(member_id, sk),
                            "response": s(payload),
                            "response_sha256": s(json_sha256(value)),
                            "created_at": s(now_iso()),
                        },
                        "ConditionExpression": "attribute_not_exists(SK)",
                    }
                },
            ]
        )
    except Exception as exc:
        codes = cancel_codes(exc)
        if not is_cancelled(exc) and not is_conflict(exc):
            raise
        old = get_item(member_id, sk)
        if old is None and (is_conflict(exc) or "TransactionConflict" in codes):
            raise ApiError(503, "retry_later", "concurrent update, retry the same request") from exc
        if not old or old["response"]["S"] != payload:
            raise ApiError(409, "review_conflict", "session advanced or response differs") from exc
    return {"ok": True, "response": value}
