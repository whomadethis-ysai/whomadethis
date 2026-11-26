"""Participant-level disclosure assignment and immutable exposure receipts."""

import json
import secrets
from typing import Literal

from fastapi import APIRouter, Depends
from pydantic import BaseModel, ConfigDict, Field

from app.chapter_study import (
    AB_JUDGE_UI_VERSION,
    BAR_DOTS_JUDGE_UI_VERSIONS,
    INDEPENDENT_JUDGE_UI_VERSION,
    INDEPENDENT_JUDGE_UI_VERSION_V7,
    MAIN_JUDGE_UI_VERSION,
)
from app.config import get_settings
from app.deps import current_member, load_session_meta
from app.errors import ApiError
from app.hashing import json_sha256
from app.reveal import require_results_open
from app.routes.chapters import chapter_state
from app.store import get_client, get_item, key, metrics_sk, now_iso, opt_s, s, table

router = APIRouter()
SLOT_DISCLOSURE_VERSION = "chapter-judge-disclosure-v3"
SLOT_UI_VERSION = "junhyun-review-replay-judge-ordinal-v2"
SINGLE_ARM_DISCLOSURE_VERSION = "chapter-judge-disclosure-b-only-v1"
AB_DISCLOSURE_VERSION = "chapter-judge-disclosure-ab-v4"
DISCLOSURE_BY_UI = {
    SLOT_UI_VERSION: SLOT_DISCLOSURE_VERSION,
    MAIN_JUDGE_UI_VERSION: SINGLE_ARM_DISCLOSURE_VERSION,
    AB_JUDGE_UI_VERSION: AB_DISCLOSURE_VERSION,
    INDEPENDENT_JUDGE_UI_VERSION: AB_DISCLOSURE_VERSION,
    # v7 keeps the v6 assignment key: a participant is in the same arm under v6 and v7.
    INDEPENDENT_JUDGE_UI_VERSION_V7: AB_DISCLOSURE_VERSION,
}
MODEL_SLOT = {"nova": 0, "deepseek": 2}


def disclosure_meta(member_id: str, channel: str, version: str = SLOT_DISCLOSURE_VERSION) -> dict:
    scope = f"{version}#{get_settings().app_env}#{channel}"
    sk = f"JUDGE-ASSIGNMENT#{scope}"
    record = get_item(member_id, sk)
    if not record:
        arm = "B" if version == SINGLE_ARM_DISCLOSURE_VERSION else secrets.choice(("A", "B"))
        candidate = {**key(member_id, sk), "arm": s(arm), "at": s(now_iso())}
        db = get_client()
        try:
            db.put_item(
                TableName=table(), Item=candidate, ConditionExpression="attribute_not_exists(SK)"
            )
        except db.exceptions.ConditionalCheckFailedException:
            record = get_item(member_id, sk)
        else:
            record = candidate
    if not record or (version == SINGLE_ARM_DISCLOSURE_VERSION and opt_s(record, "arm") != "B"):
        raise ApiError(503, "retry_later", "disclosure assignment unavailable")
    return {
        "judge_disclosure_version": s(version),
        "judge_disclosure_scope": s(scope),
        "judge_consent_at": s(now_iso()),
        "judge_assigned_at": record["at"],
        "judge_arm": record["arm"],
    }


def result_sk(sid: str) -> str:
    return f"S#{sid}#JUDGE#RESULT"


def exposure_sk(sid: str) -> str:
    return f"S#{sid}#JUDGE#EXPOSURE"


def active_disclosure(meta: dict) -> bool:
    ui = opt_s(meta, "results_ui_version")
    version = DISCLOSURE_BY_UI.get(ui or "")
    return bool(
        version
        and opt_s(meta, "judge_disclosure_version") == version
        and opt_s(meta, "judge_consent_at")
    )


def exposure_required(member_id: str, sid: str, meta: dict) -> None:
    if (
        active_disclosure(meta)
        and opt_s(meta, "judge_arm")
        and not get_item(member_id, exposure_sk(sid))
    ):
        raise ApiError(409, "judge_exposure_required", "confirm the assigned results before POST")


def participant_results(
    member_id: str, sid: str, meta: dict, *, acknowledge_unavailable: bool = False
) -> dict:
    arm = opt_s(meta, "judge_arm")
    if arm is None or not active_disclosure(meta):
        return {"arm": None}
    if meta["status"]["S"] not in ("revealed", "post_done"):
        raise ApiError(409, "review_required", "Judge results require the existing results reveal")
    if arm not in ("A", "B") or (
        opt_s(meta, "results_ui_version") == MAIN_JUDGE_UI_VERSION and arm != "B"
    ):
        raise ApiError(409, "judge_result_invalid", "unknown disclosure arm")
    require_results_open(member_id, sid, meta)
    state = chapter_state(member_id, sid, meta)
    metrics = get_item(member_id, metrics_sk(sid))
    if not metrics:
        raise ApiError(409, "review_required", "facts are unavailable")
    ui_version = opt_s(meta, "results_ui_version")
    facts_hash = json_sha256(
        {
            "metrics": json.loads(metrics["metrics"]["S"]),
            "manifest_sha256": state["manifest_sha256"],
            "evidence_sha256": state["evidence_sha256"],
            "results_ui_version": ui_version,
            "chapter_responses": sorted(state["responses"], key=lambda row: row["chapter_id"]),
        }
    )
    shown = {"arm": arm, "status": "facts_only" if arm == "A" else "unavailable"}
    # A never reads the artifact. An acknowledged unavailable B view stays frozen
    # even if a result is published later.
    if (
        arm == "B"
        and not acknowledge_unavailable
        and opt_s(get_item(member_id, exposure_sk(sid)) or {}, "status") != "unavailable"
    ):
        item = get_item(member_id, result_sk(sid))
        if item:
            artifact = json.loads(item["projection"]["S"])
            if (
                artifact["manifest_sha256"] != state["manifest_sha256"]
                or artifact["evidence_sha256"] != state["evidence_sha256"]
                or artifact["final_doc_sha256"] != opt_s(meta, "final_doc_sha256")
                or json_sha256(artifact) != item["projection_sha256"]["S"]
            ):
                raise ApiError(
                    409, "judge_result_invalid", "Judge result does not match the frozen evidence"
                )
            if artifact["mode"] == "bedrock" or get_settings().is_local:
                shown = {
                    "arm": "B",
                    "status": "available",
                    "presentation": "bar-dots-v1"
                    if ui_version in BAR_DOTS_JUDGE_UI_VERSIONS
                    else "ordinal-v2",
                    "is_demo": artifact["mode"] == "mock",
                    "chapters": [
                        {
                            "chapter_id": chapter["chapter_id"],
                            "calls": [
                                {
                                    "status": slot["status"],
                                    "ratings": slot["judgment"]["ratings"]
                                    if slot["judgment"]
                                    else None,
                                }
                                for slot in sorted(
                                    chapter["calls"],
                                    key=lambda slot: (
                                        MODEL_SLOT[slot["model_key"]],
                                        slot["repeat_index"],
                                    ),
                                )
                            ],
                        }
                        for chapter in artifact["chapters"]
                    ],
                }
    return {**shown, "display_sha256": json_sha256({**shown, "facts_sha256": facts_hash})}


@router.get("/sessions/{sid}/judge-results")
def get_judge_results(sid: str, member_id: str = Depends(current_member)):
    return participant_results(member_id, sid, load_session_meta(member_id, sid))


class ExposureAck(BaseModel):
    model_config = ConfigDict(extra="forbid")
    display_sha256: str = Field(pattern=r"^[0-9a-f]{64}$")
    status: Literal["facts_only", "available", "unavailable"]


@router.post("/sessions/{sid}/judge-exposure")
def confirm_judge_exposure(body: ExposureAck, sid: str, member_id: str = Depends(current_member)):
    meta = load_session_meta(member_id, sid)
    # Results may be published between rendering the unavailable view and clicking POST.
    # The digest still binds the acknowledgement to the exact facts and unavailable view.
    shown = participant_results(
        member_id, sid, meta, acknowledge_unavailable=body.status == "unavailable"
    )
    if shown.get("display_sha256") != body.display_sha256 or shown.get("status") != body.status:
        raise ApiError(
            409, "judge_result_invalid", "acknowledgement does not match displayed results"
        )
    sk = exposure_sk(sid)
    old = get_item(member_id, sk)
    if old:
        if (
            opt_s(old, "display_sha256") != body.display_sha256
            or opt_s(old, "status") != body.status
        ):
            raise ApiError(
                409, "judge_result_invalid", "exposure already recorded for another display"
            )
        return {"confirmed_at": old["confirmed_at"]["S"]}
    if meta["status"]["S"] != "revealed":
        raise ApiError(409, "conflict", "exposure must be confirmed before POST")
    db = get_client()
    try:
        db.put_item(
            TableName=table(),
            Item={
                **key(member_id, sk),
                "display_sha256": s(body.display_sha256),
                "status": s(body.status),
                "confirmed_at": s(now_iso()),
                "arm": s(shown["arm"]),
            },
            ConditionExpression="attribute_not_exists(SK)",
        )
    except db.exceptions.ConditionalCheckFailedException:
        pass
    saved = get_item(member_id, sk)
    if (
        not saved
        or opt_s(saved, "display_sha256") != body.display_sha256
        or opt_s(saved, "status") != body.status
    ):
        raise ApiError(409, "judge_result_invalid", "exposure already recorded for another display")
    return {"confirmed_at": saved["confirmed_at"]["S"]}


class PreparationRequest(BaseModel):
    """POST /judge-preparation takes an empty object."""

    model_config = ConfigDict(extra="forbid")


@router.post("/sessions/{sid}/judge-preparation")
def judge_preparation(body: PreparationRequest, sid: str, member_id: str = Depends(current_member)):
    """The automatic Judge wait of -judge-ab-v7 (contract 2.28.0). Owner only. Answers
    {"status": "waiting", "deadline_at", "progress_percent"} while the JOB runs and
    {"status": "done"} after; the arm, the scores, the outcome and the close reason never reach
    the participant (same bytes for A and B in the same JOB and CALL state).
    Open once the Chapter reviews unlock the results gate; revealed/post_done are always done."""
    from app.judge_job import is_wait_session, participant_answer, record_wait, settle_for_api
    from app.reveal import results_locked_by

    meta = load_session_meta(member_id, sid)
    if not is_wait_session(meta):
        raise ApiError(409, "wrong_protocol", "not an automatic Judge wait session")
    status = meta["status"]["S"]
    if status in ("revealed", "post_done"):
        return {"status": "done"}
    # v7 is always a Chapter session: before PRE the Chapter reviews cannot have unlocked it.
    locks = (
        results_locked_by(member_id, sid, meta, persist=False)
        if status == "pre_done"
        else ["chapter_review"]
    )
    if locks:
        raise ApiError(
            409, "review_required", "complete Chapter ratings before results", {"locked_by": locks}
        )
    view = settle_for_api(member_id, sid)
    record_wait(member_id, sid, view)
    return participant_answer(member_id, sid, view)
