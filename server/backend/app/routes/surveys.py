"""PRE survey, metrics reveal and POST survey (SPEC 5.12, 5.13, 7.8)."""

import json

from fastapi import APIRouter, Depends
from pydantic import BaseModel, ConfigDict, Field

from app import blobs
from app.adoption import adoption_state
from app.deps import current_member, load_session_meta
from app.errors import ApiError
from app.metrics import compute_metrics
from app.protocols import protocol_of
from app.routes.chapters import chapter_state
from app.store import (
    committed_events,
    get_client,
    get_item,
    is_cancelled,
    key,
    meta_sk,
    metrics_sk,
    now_iso,
    query_prefix,
    s,
    survey_sk,
    table,
)

router = APIRouter()


class PreSurvey(BaseModel):
    model_config = ConfigDict(extra="forbid")

    self_pct: int = Field(ge=0, le=100, strict=True)
    reason: str = Field(min_length=1, max_length=1000)


class PostSurvey(BaseModel):
    model_config = ConfigDict(extra="forbid")

    changed: bool
    new_pct: int = Field(ge=0, le=100, strict=True)
    reason: str = Field(max_length=1000)
    liked: str = Field(max_length=1000)
    disliked: str = Field(max_length=1000)
    results_shown_at: str | None = Field(default=None, max_length=64)
    post_opened_at: str | None = Field(default=None, max_length=64)


def _require_status(meta: dict, *allowed: str) -> str:
    status = meta["status"]["S"]
    if status not in allowed:
        raise ApiError(409, "conflict", f"not allowed in status {status}", {"status": status})
    return status


def _transition(member_id: str, sid: str, old: str, new: str, stamp: str, extra: dict) -> None:
    """META old->new with a timestamp, plus a survey item put, in one transaction."""
    now = now_iso()
    try:
        get_client().transact_write_items(
            TransactItems=[
                {
                    "Update": {
                        "TableName": table(),
                        "Key": key(member_id, meta_sk(sid)),
                        "UpdateExpression": f"SET #st = :new, {stamp} = :now",
                        "ConditionExpression": "#st = :old",
                        "ExpressionAttributeNames": {"#st": "status"},
                        "ExpressionAttributeValues": {
                            ":new": s(new),
                            ":old": s(old),
                            ":now": s(now),
                        },
                    }
                },
                {"Put": {"TableName": table(), "Item": extra}},
            ]
        )
    except Exception as e:
        if is_cancelled(e):
            raise ApiError(409, "conflict", "session status changed") from e
        raise


@router.post("/sessions/{sid}/survey/pre")
def survey_pre(sid: str, body: PreSurvey, member_id: str = Depends(current_member)):
    meta = load_session_meta(member_id, sid)
    _require_status(meta, "submitted")
    item = {
        **key(member_id, survey_sk(sid, "PRE")),
        "survey": s(json.dumps(body.model_dump(), ensure_ascii=False)),
        "self_pct": {"N": str(body.self_pct)},
        "created_at": s(now_iso()),
    }
    _transition(member_id, sid, "submitted", "pre_done", "pre_submitted_at", item)
    return {"status": "pre_done"}


def build_metrics(member_id: str, sid: str, meta: dict) -> dict:
    doc = blobs.get_json(meta["final_doc_s3_key"]["S"])
    events = committed_events(member_id, sid, 0, int(meta["last_seq"]["N"]))
    reqs = [i for i in query_prefix(member_id, f"S#{sid}#AI#") if i["SK"]["S"].endswith("#REQ")]
    return compute_metrics(doc, events, [r["status"]["S"] for r in reqs])


@router.get("/sessions/{sid}/metrics")
def get_metrics(sid: str, member_id: str = Depends(current_member)):
    meta = load_session_meta(member_id, sid)
    status = _require_status(meta, "pre_done", "revealed", "post_done")
    kind = protocol.review_kind if (protocol := protocol_of(meta)) else None
    if kind == "chapter" and not chapter_state(member_id, sid, meta)["complete"]:
        raise ApiError(409, "review_required", "complete Chapter ratings before results")
    if kind == "adoption" and not adoption_state(member_id, sid, meta)["complete"]:
        raise ApiError(409, "review_required", "complete all selected event ratings before results")
    stored = get_item(member_id, metrics_sk(sid))
    if stored is None:
        metrics = build_metrics(member_id, sid, meta)
        try:
            get_client().put_item(
                TableName=table(),
                Item={
                    **key(member_id, metrics_sk(sid)),
                    "metrics": s(json.dumps(metrics, ensure_ascii=False)),
                    "created_at": s(now_iso()),
                },
                ConditionExpression="attribute_not_exists(SK)",
            )
        except get_client().exceptions.ConditionalCheckFailedException:
            pass  # computed concurrently; use the stored one below
        stored = get_item(member_id, metrics_sk(sid))
    if status == "pre_done":
        try:
            get_client().update_item(
                TableName=table(),
                Key=key(member_id, meta_sk(sid)),
                UpdateExpression="SET #st = :rev, metrics_first_served_at = :now",
                ConditionExpression="#st = :pre",
                ExpressionAttributeNames={"#st": "status"},
                ExpressionAttributeValues={
                    ":rev": s("revealed"),
                    ":pre": s("pre_done"),
                    ":now": s(now_iso()),
                },
            )
        except get_client().exceptions.ConditionalCheckFailedException:
            pass
    metrics = json.loads(stored["metrics"]["S"])
    metrics["verification"] = meta.get("replay_status", {}).get("S", "unverified")
    return metrics


@router.post("/sessions/{sid}/survey/post")
def survey_post(sid: str, body: PostSurvey, member_id: str = Depends(current_member)):
    meta = load_session_meta(member_id, sid)
    _require_status(meta, "revealed")
    pre = get_item(member_id, survey_sk(sid, "PRE"))
    self_pct = int(pre["self_pct"]["N"]) if pre else None
    data = body.model_dump()
    data["changed_computed"] = self_pct is not None and body.new_pct != self_pct
    item = {
        **key(member_id, survey_sk(sid, "POST")),
        "survey": s(json.dumps(data, ensure_ascii=False)),
        "created_at": s(now_iso()),
    }
    _transition(member_id, sid, "revealed", "post_done", "post_submitted_at", item)
    return {"status": "post_done"}
