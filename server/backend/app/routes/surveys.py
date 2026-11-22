"""PRE survey, metrics reveal and POST survey (SPEC 5.12, 5.13, 7.8)."""

import json
from typing import Literal

from fastapi import APIRouter, Depends
from pydantic import BaseModel, ConfigDict, Field

from app import blobs
from app.buttons import is_review_req
from app.deps import current_member, load_session_meta
from app.errors import ApiError
from app.judge_disclosure import exposure_required
from app.metrics import compute_metrics
from app.protocols import seed_of
from app.reveal import require_results_open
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

# Optional items (contract 2.15.0, rubric-copyright): the writer's guess of copyright
# registration and felt ownership ("이 글은 내 글이다", 1-5). Stored only when sent, so the
# survey JSON of every other variant stays as it was.
RegistrationGuess = Literal["full", "partial", "none"]
OPTIONAL_ITEMS = ("registration_guess", "ownership")
# POST only (contract 2.15.0, rubric-copyright): how different the participant's text and
# the AI solo draft feel ("두 글이 얼마나 다르다고 느끼나요?", 1 거의 같다 - 5 완전히 다르다).
# self_quadrant (contract 2.16.0, rubric-copyright): the cell of the four-cell grid the
# participant picks for their own text (ownership x guide range). The same strings as the
# SDK's OwnershipCell; the server never computes the cell itself (that needs the SDK replay).
SelfQuadrant = Literal["aligned_high", "over_attribution", "under_attribution", "aligned_low"]
POST_ONLY_ITEMS = ("solo_difference", "self_quadrant")


class PreSurvey(BaseModel):
    model_config = ConfigDict(extra="forbid")

    self_pct: int = Field(ge=0, le=100, strict=True)
    reason: str = Field(min_length=1, max_length=1000)
    author_claim: Literal["yes", "no", "unsure"] | None = None
    registration_guess: RegistrationGuess | None = None
    ownership: int | None = Field(default=None, ge=1, le=5, strict=True)


class PostSurvey(BaseModel):
    model_config = ConfigDict(extra="forbid")

    changed: bool
    author_claim: Literal["yes", "no", "unsure"] | None = None
    new_pct: int = Field(ge=0, le=100, strict=True)
    reason: str = Field(max_length=1000)
    liked: str = Field(max_length=1000)
    disliked: str = Field(max_length=1000)
    results_shown_at: str | None = Field(default=None, max_length=64)
    post_opened_at: str | None = Field(default=None, max_length=64)
    registration_guess: RegistrationGuess | None = None
    ownership: int | None = Field(default=None, ge=1, le=5, strict=True)
    solo_difference: int | None = Field(default=None, ge=1, le=5, strict=True)
    self_quadrant: SelfQuadrant | None = None


def _drop_unsent(payload: dict) -> dict:
    for name in OPTIONAL_ITEMS + POST_ONLY_ITEMS:
        if payload.get(name) is None:
            payload.pop(name, None)
    return payload


def _author_claim_v2(meta: dict, claim: str | None) -> bool:
    """A distinct, versioned claim item; no implicit claim for older surveys."""
    seed = seed_of(meta)
    enabled = bool(seed and seed.get("protocol") == "keyword-chapter-v2")
    if enabled != (claim is not None):
        raise ApiError(400, "invalid_request", "author_claim required only for Chapter v2")
    return enabled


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
    v2 = _author_claim_v2(meta, body.author_claim)
    payload = _drop_unsent(body.model_dump())
    if not v2:
        payload.pop("author_claim", None)
    item = {
        **key(member_id, survey_sk(sid, "PRE")),
        "survey": s(json.dumps(payload, ensure_ascii=False)),
        "self_pct": {"N": str(body.self_pct)},
        "created_at": s(now_iso()),
    }
    _transition(member_id, sid, "submitted", "pre_done", "pre_submitted_at", item)
    return {"status": "pre_done"}


def build_metrics(member_id: str, sid: str, meta: dict) -> dict:
    doc = blobs.get_json(meta["final_doc_s3_key"]["S"])
    events = committed_events(member_id, sid, 0, int(meta["last_seq"]["N"]))
    # Review-button requests (after PRE) are not part of writing: left out, so the metrics do
    # not depend on whether a solo draft was asked before the first GET /metrics.
    reqs = [
        i
        for i in query_prefix(member_id, f"S#{sid}#AI#")
        if i["SK"]["S"].endswith("#REQ") and not is_review_req(i)
    ]
    return compute_metrics(doc, events, [r["status"]["S"] for r in reqs])


@router.get("/sessions/{sid}/metrics")
def get_metrics(sid: str, member_id: str = Depends(current_member)):
    meta = load_session_meta(member_id, sid)
    status = _require_status(meta, "pre_done", "revealed", "post_done")
    require_results_open(member_id, sid, meta)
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
    exposure_required(member_id, sid, meta)
    v2 = _author_claim_v2(meta, body.author_claim)
    pre = get_item(member_id, survey_sk(sid, "PRE"))
    self_pct = int(pre["self_pct"]["N"]) if pre else None
    data = _drop_unsent(body.model_dump())
    if v2:
        original = json.loads(pre["survey"]["S"]).get("author_claim") if pre else None
        data["author_claim_changed_computed"] = original != body.author_claim
    else:
        data.pop("author_claim", None)
    data["changed_computed"] = self_pct is not None and body.new_pct != self_pct
    # Like changed_computed, but only when both PRE and POST have the item.
    pre_items = json.loads(pre["survey"]["S"]) if pre else {}
    for name in OPTIONAL_ITEMS:
        if name in data and pre_items.get(name) is not None:
            data[f"{name}_changed_computed"] = data[name] != pre_items[name]
    item = {
        **key(member_id, survey_sk(sid, "POST")),
        "survey": s(json.dumps(data, ensure_ascii=False)),
        "created_at": s(now_iso()),
    }
    _transition(member_id, sid, "revealed", "post_done", "post_submitted_at", item)
    return {"status": "post_done"}


@router.get("/sessions/{sid}/survey/post")
def get_survey_post(sid: str, member_id: str = Depends(current_member)):
    """The stored POST survey (contract 2.16.0), for the done screen after a refresh.

    Only once POST is saved (post_done); read-only, never writes META."""
    meta = load_session_meta(member_id, sid)
    _require_status(meta, "post_done")
    item = get_item(member_id, survey_sk(sid, "POST"))
    if item is None:
        raise ApiError(404, "not_found", "survey not found")
    return json.loads(item["survey"]["S"])
