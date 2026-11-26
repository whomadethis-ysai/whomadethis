"""PRE survey, metrics reveal and POST survey (SPEC 5.12, 5.13, 7.8)."""

import json
from typing import Literal, Self, get_args

from fastapi import APIRouter, Depends
from pydantic import BaseModel, ConfigDict, Field, model_validator

from app import blobs
from app.buttons import is_review_req
from app.chapter_study import INDEPENDENT_SURVEY_UI_VERSIONS, SERVER_COMPUTED_POST_UI_VERSIONS
from app.config import get_settings
from app.deps import current_member, load_session_meta
from app.errors import ApiError
from app.judge_disclosure import exposure_required
from app.judge_job import require_judge_ready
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
    opt_s,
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
# PRE and POST (contract 2.21.0; seungwoo-rubric-copyright, and rubric-copyright from results v9
# on; the server never checks the variant): the felt AI share ("AI의 기여도는
# 몇 %라고 생각하나요?", 0-100, asked apart from self_pct so it is not 100 - self_pct), the
# co-author item ("이 글을 발표할 때 AI를 공동 저자로 표기해야 한다", 1-5), and the reason as
# multiple choice (stable codes, at least one) with a short text for "other" (required iff
# "other" is ticked). With reason_tags the free-text `reason` may be empty (PRE too).
ReasonTag = Literal[
    "idea_topic",
    "wrote_most",
    "selected_arranged",
    "edited_ai",
    "directed_by_prompts",
    "ai_wrote_most",
    "other",
]
REASON_TAGS: tuple[str, ...] = get_args(ReasonTag)
REASON_ITEMS = ("ai_pct", "coauthor", "reason_tags", "reason_other")
REASON_OTHER_MAX = 200
# The characters trimmed from both ends of reason_other before the blank and length checks: an
# explicit set, the same in the SDK mock (types.ts trimReasonOther), because Python str.strip() and
# JS String.trim() disagree (U+FEFF is JS-only; U+001C-U+001F and U+0085 are Python-only). This is
# their union: JS WhiteSpace + LineTerminator plus Python's extra whitespace.
REASON_OTHER_TRIM = (
    "\t\n\v\f\r\x1c\x1d\x1e\x1f \x85\xa0\u1680"
    + "".join(chr(c) for c in range(0x2000, 0x200B))
    + "\u2028\u2029\u202f\u205f\u3000\ufeff"
)
# PRE -> POST change flags (<name>_changed_computed), only when both surveys have the item.
CHANGE_TRACKED = OPTIONAL_ITEMS + ("ai_pct", "coauthor")


def _check_reason_items(m: PreSurvey | PostSurvey) -> None:
    """reason_tags unique; reason_other iff "other" is ticked, 1-200 code points after trimming."""
    tags = m.reason_tags
    if tags is not None and len(set(tags)) != len(tags):
        raise ValueError("reason_tags must not repeat")
    if ("other" in (tags or [])) != (m.reason_other is not None):
        raise ValueError("reason_other is required with, and only with, reason_tags 'other'")
    if m.reason_other is not None:
        m.reason_other = m.reason_other.strip(REASON_OTHER_TRIM)
        if not m.reason_other:
            raise ValueError("reason_other must not be blank")
        if len(m.reason_other) > REASON_OTHER_MAX:
            raise ValueError(f"reason_other must be at most {REASON_OTHER_MAX} characters")


class PreSurvey(BaseModel):
    model_config = ConfigDict(extra="forbid")

    self_pct: int = Field(ge=0, le=100, strict=True)
    # 1-1000 characters; may be empty only with reason_tags (contract 2.21.0, checked below).
    reason: str = Field(max_length=1000)
    author_claim: Literal["yes", "no", "unsure"] | None = None
    registration_guess: RegistrationGuess | None = None
    ownership: int | None = Field(default=None, ge=1, le=5, strict=True)
    ai_pct: int | None = Field(default=None, ge=0, le=100, strict=True)
    coauthor: int | None = Field(default=None, ge=1, le=5, strict=True)
    reason_tags: list[ReasonTag] | None = Field(default=None, min_length=1, max_length=7)
    reason_other: str | None = None  # length checked after trimming (_check_reason_items)

    @model_validator(mode="after")
    def _reason(self) -> Self:
        _check_reason_items(self)
        if not self.reason and not self.reason_tags:
            raise ValueError("reason is required without reason_tags")
        return self


class PostSurvey(BaseModel):
    model_config = ConfigDict(extra="forbid")

    changed: bool | None = None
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
    ai_pct: int | None = Field(default=None, ge=0, le=100, strict=True)
    coauthor: int | None = Field(default=None, ge=1, le=5, strict=True)
    reason_tags: list[ReasonTag] | None = Field(default=None, min_length=1, max_length=7)
    reason_other: str | None = None  # length checked after trimming (_check_reason_items)

    @model_validator(mode="after")
    def _reason(self) -> Self:
        _check_reason_items(self)
        return self


def _drop_unsent(payload: dict) -> dict:
    for name in OPTIONAL_ITEMS + POST_ONLY_ITEMS + REASON_ITEMS:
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
    if opt_s(meta, "results_ui_version") in INDEPENDENT_SURVEY_UI_VERSIONS and (
        body.self_pct % 5 or not body.reason.strip()
    ):
        raise ApiError(
            400, "invalid_request", "a five-point increment and written reason are required"
        )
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
    # -judge-ab-v7 at pre_done: 409 judge_preparing until its JOB ends (contract 2.28.0).
    require_judge_ready(member_id, sid, meta)
    stored = get_item(member_id, metrics_sk(sid))
    if stored is None:
        metrics = build_metrics(member_id, sid, meta)
        try:
            get_client().put_item(
                TableName=table(),
                Item={
                    **key(member_id, metrics_sk(sid)),
                    "metrics": s(json.dumps(metrics, ensure_ascii=False)),
                    "server_git_sha": s(get_settings().server_git_sha),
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
    ui_version = opt_s(meta, "results_ui_version")
    if ui_version in INDEPENDENT_SURVEY_UI_VERSIONS:
        if "changed" in body.model_fields_set or body.new_pct % 5 or not body.reason.strip():
            raise ApiError(
                400, "invalid_request", "a five-point increment and written reason are required"
            )
    elif body.changed is None:
        raise ApiError(400, "invalid_request", "changed is required")
    exposure_required(member_id, sid, meta)
    v2 = _author_claim_v2(meta, body.author_claim)
    pre = get_item(member_id, survey_sk(sid, "PRE"))
    if ui_version in INDEPENDENT_SURVEY_UI_VERSIONS and pre is None:
        raise ApiError(409, "conflict", "the earlier assessment is missing")
    self_pct = int(pre["self_pct"]["N"]) if pre else None
    data = _drop_unsent(body.model_dump())
    if v2:
        original = json.loads(pre["survey"]["S"]).get("author_claim") if pre else None
        data["author_claim_changed_computed"] = original != body.author_claim
    else:
        data.pop("author_claim", None)
    data["changed_computed"] = self_pct is not None and body.new_pct != self_pct
    if ui_version in INDEPENDENT_SURVEY_UI_VERSIONS:
        data.pop("changed", None)
    elif ui_version in SERVER_COMPUTED_POST_UI_VERSIONS:
        data["changed"] = data["changed_computed"]
    # Like changed_computed, but only when both PRE and POST have the item.
    pre_items = json.loads(pre["survey"]["S"]) if pre else {}
    for name in CHANGE_TRACKED:
        if name in data and pre_items.get(name) is not None:
            data[f"{name}_changed_computed"] = data[name] != pre_items[name]
    item = {
        **key(member_id, survey_sk(sid, "POST")),
        "survey": s(json.dumps(data, ensure_ascii=False)),
        "created_at": s(now_iso()),
    }
    _transition(member_id, sid, "revealed", "post_done", "post_submitted_at", item)
    return {"status": "post_done"}


@router.get("/sessions/{sid}/survey/pre")
def get_survey_pre(sid: str, member_id: str = Depends(current_member)):
    """The stored PRE survey (contract 2.21.0), the caller's own session only.

    Once PRE is saved (pre_done, revealed, post_done); read-only, never writes META and does not
    open results. rubric-copyright (results v9 on, and the seungwoo-rubric-copyright preview) shows
    it on its results screen (AGENTS.md 7.5)."""
    meta = load_session_meta(member_id, sid)
    if opt_s(meta, "results_ui_version") in INDEPENDENT_SURVEY_UI_VERSIONS:
        _require_status(meta, "post_done")
    else:
        _require_status(meta, "pre_done", "revealed", "post_done")
    item = get_item(member_id, survey_sk(sid, "PRE"))
    if item is None:
        raise ApiError(404, "not_found", "survey not found")
    return json.loads(item["survey"]["S"])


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


def _survey_comparison(member_id: str, sid: str) -> dict:
    meta = load_session_meta(member_id, sid)
    if opt_s(meta, "results_ui_version") not in INDEPENDENT_SURVEY_UI_VERSIONS:
        raise ApiError(404, "not_found", "survey comparison is not available for this version")
    _require_status(meta, "post_done")
    pre_item = get_item(member_id, survey_sk(sid, "PRE"))
    post_item = get_item(member_id, survey_sk(sid, "POST"))
    if pre_item is None or post_item is None:
        raise ApiError(409, "conflict", "both assessments are required")
    pre = json.loads(pre_item["survey"]["S"])
    post = json.loads(post_item["survey"]["S"])
    return {
        "pre": {field: pre[field] for field in ("self_pct", "author_claim", "reason")},
        "post": {
            field: post[field]
            for field in ("new_pct", "author_claim", "reason", "changed_computed")
        },
        "difference_pp": post["new_pct"] - pre["self_pct"],
    }


@router.get("/sessions/{sid}/survey/comparison")
def get_survey_comparison(sid: str, member_id: str = Depends(current_member)):
    return _survey_comparison(member_id, sid)


@router.post("/sessions/{sid}/survey/comparison-view")
def mark_survey_comparison(sid: str, member_id: str = Depends(current_member)):
    _survey_comparison(member_id, sid)
    receipt = get_client().update_item(
        TableName=table(),
        Key=key(member_id, meta_sk(sid)),
        UpdateExpression="SET #viewed = if_not_exists(#viewed, :now)",
        ExpressionAttributeNames={"#viewed": "survey_comparison_first_viewed_at"},
        ExpressionAttributeValues={":now": s(now_iso())},
        ReturnValues="UPDATED_NEW",
    )
    return {"first_viewed_at": receipt["Attributes"]["survey_comparison_first_viewed_at"]["S"]}
