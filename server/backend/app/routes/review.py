"""Opt-in human baseline and post-writing event review (issue #10).

Documents stay in the step log. Baseline freezes one committed seq; reviews refer to
real document-changing events and never alter their provenance or session flow.
"""

import json
from typing import Any, Literal

from fastapi import APIRouter, Depends
from pydantic import BaseModel, ConfigDict, Field, field_validator

from app import blobs
from app.adoption import AdoptionResponse, adoption_state
from app.deps import current_member, load_session_meta, require_lease, require_writing
from app.errors import ApiError
from app.hashing import json_sha256
from app.judge_disclosure import active_disclosure
from app.protocols import doc_char_count, protocol_of, review_mode, seed_of
from app.routes.sessions import _check_doc_hash, _snap_put, _uuid
from app.store import (
    committed_events,
    get_client,
    get_item,
    is_cancelled,
    key,
    meta_sk,
    n,
    now_iso,
    opt_s,
    query_prefix,
    s,
    table,
)

router = APIRouter()
# Events a change review may point at. label_mark is mark-only, not a text revision
# (same set as the SDK's TEXT_REVISION; both are checked against test/fixtures/event-types.json).
TEXT_REVISION = {"human_input", "undo", "redo", "paste_internal", "ai_accept", "outline_copy"}
# When GET /review opens, per review mode: a keyword review comes before results.
REVIEW_STATUSES = {
    "baseline-v1": {"revealed", "post_done"},
    "keyword": {"pre_done", "revealed", "post_done"},
}


def _adoption_protocol(meta: dict) -> bool:
    protocol = protocol_of(meta)
    return protocol is not None and protocol.review_kind == "adoption"


def enabled_meta(member_id: str, sid: str) -> dict:
    meta = load_session_meta(member_id, sid)
    if review_mode(meta) == "none":
        raise ApiError(409, "review_disabled", "session did not opt into draft review")
    return meta


def baseline_of(meta: dict) -> dict | None:
    if "baseline_seq" not in meta:
        return None
    return {
        "seq": int(meta["baseline_seq"]["N"]),
        "doc": blobs.get_json(meta["baseline_doc_key"]["S"]),
        "doc_sha256": meta["baseline_doc_sha256"]["S"],
        "intent": meta["baseline_intent"]["S"],
        "created_at": meta["baseline_created_at"]["S"],
    }


class BaselineRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    client_id: str
    seq: int = Field(ge=1, strict=True)
    doc: dict[str, Any]
    doc_sha256: str
    intent: str = Field(min_length=1, max_length=1000)

    _check = field_validator("client_id")(_uuid)

    @field_validator("intent")
    @classmethod
    def meaningful_intent(cls, value: str) -> str:
        if not value.strip():
            raise ValueError("intent is required")
        return value.strip()


def _human_document(doc: dict) -> bool:
    """Validate the small supported editor shape before traversing untrusted input."""
    if doc.get("type") != "doc" or not isinstance(doc.get("content"), list):
        return False
    for paragraph in doc["content"]:
        if not isinstance(paragraph, dict) or paragraph.get("type") != "paragraph":
            return False
        children = paragraph.get("content", [])
        if not isinstance(children, list):
            return False
        for child in children:
            if not isinstance(child, dict):
                return False
            if child.get("type") == "hardBreak":
                continue
            if child.get("type") != "text" or not isinstance(child.get("text"), str):
                return False
            marks = child.get("marks")
            if not isinstance(marks, list) or not marks:
                return False
            if any(not isinstance(m, dict) or m.get("type") != "prov" for m in marks):
                return False
            if len(marks) != 1 or not isinstance(marks[0].get("attrs"), dict):
                return False
            if marks[0]["attrs"].get("origin") != "human":
                return False
    return True


@router.get("/sessions/{sid}/baseline")
def get_baseline(sid: str, member_id: str = Depends(current_member)):
    meta = load_session_meta(member_id, sid)
    return {
        **({"seed": seed_of(meta)} if seed_of(meta) else {}),
        "enabled": review_mode(meta) != "none",
        "baseline": baseline_of(meta),
        **(
            {"judge_disclosure_active": True}
            if active_disclosure(meta) and opt_s(meta, "judge_arm") in ("A", "B")
            else {}
        ),
        **(
            {
                "role_guidance": {
                    "text": meta["role_guidance"]["S"],
                    "footer": meta["role_guidance_footer"]["S"],
                }
            }
            if "role_guidance" in meta
            else {}
        ),
    }


@router.post("/sessions/{sid}/baseline")
def freeze_baseline(sid: str, body: BaselineRequest, member_id: str = Depends(current_member)):
    meta = enabled_meta(member_id, sid)
    require_writing(meta)
    if review_mode(meta) != "baseline-v1":
        raise ApiError(409, "conflict", "keyword sessions do not freeze a human draft")
    now = now_iso()
    require_lease(meta, body.client_id, now)
    digest = _check_doc_hash(body.doc, body.doc_sha256)
    old = baseline_of(meta)
    if old:
        if old["seq"] == body.seq and old["doc_sha256"] == digest and old["intent"] == body.intent:
            return old
        raise ApiError(409, "baseline_frozen", "the human baseline is immutable")
    if int(meta["last_seq"]["N"]) != body.seq:
        raise ApiError(409, "unsynced_events", "baseline must be the latest committed seq")
    if not _human_document(body.doc) or not 1 <= doc_char_count(body.doc) <= 2000:
        raise ApiError(
            400, "invalid_request", "baseline must contain human text, at most 2000 chars"
        )
    if query_prefix(member_id, f"S#{sid}#AI#"):
        raise ApiError(409, "baseline_conflict", "AI was already requested")
    blob_key = blobs.snapshot_key(member_id, sid, body.seq, digest)
    size = blobs.put_json(blob_key, body.doc)
    try:
        get_client().transact_write_items(
            TransactItems=[
                {
                    "Update": {
                        "TableName": table(),
                        "Key": key(member_id, meta_sk(sid)),
                        "UpdateExpression": "SET baseline_seq=:q, baseline_doc_key=:k, "
                        "baseline_doc_sha256=:h, baseline_intent=:i, baseline_created_at=:now",
                        "ConditionExpression": "#st=:w AND last_seq=:q AND lease_client=:c "
                        "AND lease_until>:now AND attribute_not_exists(baseline_seq)",
                        "ExpressionAttributeNames": {"#st": "status"},
                        "ExpressionAttributeValues": {
                            ":q": n(body.seq),
                            ":k": s(blob_key),
                            ":h": s(digest),
                            ":i": s(body.intent),
                            ":now": s(now),
                            ":w": s("writing"),
                            ":c": s(body.client_id),
                        },
                    }
                },
                _snap_put(member_id, sid, body.seq, blob_key, digest, size),
            ]
        )
    except Exception as exc:
        if not is_cancelled(exc):
            raise
        # A lost response/concurrent identical retry is safe; otherwise make the conflict explicit.
        latest = baseline_of(enabled_meta(member_id, sid))
        if latest and all(
            latest[k] == v
            for k, v in {
                "seq": body.seq,
                "doc_sha256": digest,
                "intent": body.intent,
            }.items()
        ):
            return latest
        raise ApiError(409, "baseline_conflict", "baseline or document changed; reload") from exc
    return baseline_of(enabled_meta(member_id, sid))


class ChangeRatings(BaseModel):
    model_config = ConfigDict(extra="forbid")
    tone: Literal["0", "1", "2", "3", "uncertain", "not_applicable"]
    structure: Literal["0", "1", "2", "3", "uncertain", "not_applicable"]
    claim: Literal["0", "1", "2", "3", "uncertain", "not_applicable"]
    key_sentence: Literal["0", "1", "2", "3", "uncertain", "not_applicable"]
    expression: Literal["0", "1", "2", "3", "uncertain", "not_applicable"]
    intent: Literal["0", "1", "2", "3", "uncertain", "not_applicable"]


class ChangeAssessment(BaseModel):
    model_config = ConfigDict(extra="forbid")
    rubric_version: Literal["change-v1"]
    ratings: ChangeRatings


class ReviewResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")
    seq: int = Field(ge=1, strict=True)
    event_id: str
    comparison: Literal["previous", "baseline"]
    intent_alignment: Literal["closer", "same", "further", "new_intent", "uncertain"]
    authorship: Literal["more", "same", "less", "uncertain"]
    importance: int = Field(ge=0, le=3, strict=True)
    reason: str = Field(min_length=1, max_length=2000)
    change_assessment: ChangeAssessment | None = None

    _check = field_validator("event_id")(_uuid)

    @field_validator("reason")
    @classmethod
    def meaningful_reason(cls, value: str) -> str:
        if not value.strip():
            raise ValueError("reason is required")
        return value.strip()


@router.get("/sessions/{sid}/review")
def get_review(sid: str, member_id: str = Depends(current_member)):
    meta = enabled_meta(member_id, sid)
    if meta["status"]["S"] not in REVIEW_STATUSES[review_mode(meta)]:
        raise ApiError(409, "conflict", "complete PRE and open results before reviewing")
    responses = [
        json.loads(i["response"]["S"]) for i in query_prefix(member_id, f"S#{sid}#REVIEW#")
    ]
    return {
        "baseline": baseline_of(meta),
        "responses": responses,
        **({"adoption": adoption_state(member_id, sid, meta)} if _adoption_protocol(meta) else {}),
        "analysis_status": "not_connected",
        "final_seq": int(meta["final_seq"]["N"]),
        "final_doc_sha256": meta["final_doc_sha256"]["S"],
    }


@router.post("/sessions/{sid}/review")
def save_review(sid: str, body: ReviewResponse, member_id: str = Depends(current_member)):
    meta = enabled_meta(member_id, sid)
    if meta["status"]["S"] != "revealed":
        raise ApiError(409, "conflict", "review responses can only be saved before POST")
    if not int(meta.get("baseline_seq", {"N": "0"})["N"]) < body.seq <= int(meta["final_seq"]["N"]):
        raise ApiError(400, "invalid_request", "review seq is outside the revision history")
    events = committed_events(member_id, sid, body.seq - 1, body.seq)
    if (
        not events
        or events[0]["event_id"] != body.event_id
        or events[0]["type"] not in TEXT_REVISION
    ):
        raise ApiError(
            400, "invalid_request", "review must refer to a document edit in this session"
        )
    sk = f"S#{sid}#REVIEW#{body.seq:08d}#{body.comparison}"
    payload = json.dumps(body.model_dump(exclude_none=True), ensure_ascii=False, sort_keys=True)
    item = {
        **key(member_id, sk),
        "response": s(payload),
        "created_at": s(now_iso()),
        "response_sha256": s(json_sha256(body.model_dump(exclude_none=True))),
    }
    try:
        get_client().transact_write_items(
            TransactItems=[
                {
                    "ConditionCheck": {
                        "TableName": table(),
                        "Key": key(member_id, meta_sk(sid)),
                        "ConditionExpression": "#st=:r",
                        "ExpressionAttributeNames": {"#st": "status"},
                        "ExpressionAttributeValues": {":r": s("revealed")},
                    }
                },
                {
                    "Put": {
                        "TableName": table(),
                        "Item": item,
                        "ConditionExpression": "attribute_not_exists(SK)",
                    }
                },
            ]
        )
    except Exception as exc:
        if not is_cancelled(exc):
            raise
        old = get_item(member_id, sk)
        if old and old["response"]["S"] == payload:
            return {"ok": True, "response": json.loads(old["response"]["S"])}
        raise ApiError(
            409, "review_conflict", "response is already saved or session closed"
        ) from exc
    return {"ok": True, "response": body.model_dump(exclude_none=True)}


@router.post("/sessions/{sid}/adoption-review")
def save_adoption(sid: str, body: AdoptionResponse, member_id: str = Depends(current_member)):
    meta = enabled_meta(member_id, sid)
    if not _adoption_protocol(meta) or meta["status"]["S"] != "pre_done":
        raise ApiError(409, "conflict", "adoption ratings are saved before results only")
    state = adoption_state(member_id, sid, meta)
    if not any(
        t["seq"] == body.seq and t["event_id"] == body.event_id and t.get("end_seq") == body.end_seq
        for t in state["targets"]
    ):
        raise ApiError(400, "invalid_request", "response must match a selected event")
    sk = f"S#{sid}#ADOPTION#{body.seq:08d}"
    value = body.model_dump(exclude_none=True)
    payload = json.dumps(value, ensure_ascii=False, sort_keys=True)
    try:
        get_client().transact_write_items(
            TransactItems=[
                {
                    "ConditionCheck": {
                        "TableName": table(),
                        "Key": key(member_id, meta_sk(sid)),
                        "ConditionExpression": "#st=:p",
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
                            "created_at": s(now_iso()),
                            "response_sha256": s(json_sha256(value)),
                        },
                        "ConditionExpression": "attribute_not_exists(SK)",
                    }
                },
            ]
        )
    except Exception as exc:
        if not is_cancelled(exc):
            raise
        old = get_item(member_id, sk)
        if old and old["response"]["S"] == payload:
            return {"ok": True, "response": value}
        raise ApiError(409, "review_conflict", "response is immutable or session closed") from exc
    return {"ok": True, "response": value}
