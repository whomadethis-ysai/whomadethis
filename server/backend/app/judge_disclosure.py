"""Participant-level disclosure assignment and immutable exposure receipts."""

import json
import secrets
from typing import Literal

from fastapi import APIRouter, Depends
from pydantic import BaseModel, ConfigDict, Field

from app.config import get_settings
from app.deps import current_member, load_session_meta
from app.errors import ApiError
from app.hashing import json_sha256
from app.reveal import require_results_open
from app.routes.chapters import chapter_state
from app.store import get_client, get_item, key, metrics_sk, now_iso, opt_s, s, table

router = APIRouter()
VERSION = "chapter-judge-disclosure-v1"
ORDINAL_DISCLOSURE_VERSION = "chapter-judge-disclosure-v2"
ORDINAL_UI_VERSION = "junhyun-review-replay-judge-ordinal-v1"
SLOT_DISCLOSURE_VERSION = "chapter-judge-disclosure-v3"
SLOT_UI_VERSION = "junhyun-review-replay-judge-ordinal-v2"
ORDINAL_PRESENTATIONS = {ORDINAL_UI_VERSION: "ordinal-v1", SLOT_UI_VERSION: "ordinal-v2"}
DISCLOSURE_VERSIONS = {
    ORDINAL_UI_VERSION: ORDINAL_DISCLOSURE_VERSION,
    SLOT_UI_VERSION: SLOT_DISCLOSURE_VERSION,
}
MODEL_SLOT = {"nova": 0, "deepseek": 2}


def disclosure_meta(member_id: str, channel: str, ui_version: str | None = None) -> dict:
    version = DISCLOSURE_VERSIONS.get(ui_version, VERSION)
    scope = f"{version}#{get_settings().app_env}#{channel}"
    sk = f"JUDGE-ASSIGNMENT#{scope}"
    record = get_item(member_id, sk)
    if not record:
        candidate = {**key(member_id, sk), "arm": s(secrets.choice(("A", "B"))), "at": s(now_iso())}
        db = get_client()
        try:
            db.put_item(
                TableName=table(), Item=candidate, ConditionExpression="attribute_not_exists(SK)"
            )
        except db.exceptions.ConditionalCheckFailedException:
            record = get_item(member_id, sk)
        else:
            record = candidate
    if not record:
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


def exposure_required(member_id: str, sid: str, meta: dict) -> None:
    if opt_s(meta, "judge_arm") and not get_item(member_id, exposure_sk(sid)):
        raise ApiError(409, "judge_exposure_required", "confirm the assigned results before POST")


def _anonymous_order(slot: dict) -> tuple:
    judgment = slot["judgment"]
    ratings = judgment["ratings"] if judgment else {}
    return (
        slot["status"],
        *(ratings.get(axis, "") for axis in ("content", "structure", "expression", "word")),
    )


def participant_results(member_id: str, sid: str, meta: dict) -> dict:
    arm = opt_s(meta, "judge_arm")
    if arm is None:
        return {"arm": None}
    if meta["status"]["S"] not in ("revealed", "post_done"):
        raise ApiError(409, "review_required", "Judge results require the existing results reveal")
    if arm not in ("A", "B"):
        raise ApiError(409, "judge_result_invalid", "unknown disclosure arm")
    require_results_open(member_id, sid, meta)
    state = chapter_state(member_id, sid, meta)
    metrics = get_item(member_id, metrics_sk(sid))
    if not metrics:
        raise ApiError(409, "review_required", "facts are unavailable")
    ui_version = opt_s(meta, "results_ui_version")
    facts = {
        "metrics": json.loads(metrics["metrics"]["S"]),
        "manifest_sha256": state["manifest_sha256"],
        "evidence_sha256": state["evidence_sha256"],
        "results_ui_version": ui_version,
    }
    presentation = ORDINAL_PRESENTATIONS.get(ui_version)
    if presentation:
        facts["chapter_responses"] = sorted(state["responses"], key=lambda row: row["chapter_id"])
    facts_hash = json_sha256(facts)
    if arm == "A":
        # Never read or serialize the Judge artifact on the A path.
        shown = {"arm": arm, "status": "facts_only"}
    else:
        item = get_item(member_id, result_sk(sid))
        if not item:
            return {"arm": arm, "status": "unavailable"}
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
        if artifact["mode"] != "bedrock" and not get_settings().is_local:
            return {"arm": arm, "status": "unavailable"}
        if presentation:
            # Ordinal v1 keeps the exact order used in existing exposure digests.
            order = (
                _anonymous_order
                if presentation == "ordinal-v1"
                else lambda slot: MODEL_SLOT[slot["model_key"]] + slot["repeat_index"]
            )
            shown = {
                "arm": "B",
                "status": "available",
                "presentation": presentation,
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
                            for slot in sorted(chapter["calls"], key=order)
                        ],
                    }
                    for chapter in artifact["chapters"]
                ],
            }
        else:
            shown = {
                "arm": arm,
                "status": "available",
                "mode": artifact["mode"],
                "chapters": [
                    {
                        "chapter_id": chapter["chapter_id"],
                        "calls": [
                            {key: slot[key] for key in ("model_key", "repeat_index", "status")}
                            | {
                                "judgment": {
                                    key: slot["judgment"][key] for key in ("ratings", "rationale")
                                }
                                if slot["judgment"]
                                else None
                            }
                            for slot in chapter["calls"]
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
    status: Literal["facts_only", "available"]


@router.post("/sessions/{sid}/judge-exposure")
def confirm_judge_exposure(body: ExposureAck, sid: str, member_id: str = Depends(current_member)):
    meta = load_session_meta(member_id, sid)
    shown = participant_results(member_id, sid, meta)
    if shown.get("display_sha256") != body.display_sha256 or shown.get("status") != body.status:
        raise ApiError(
            409, "judge_result_invalid", "acknowledgement does not match displayed results"
        )
    sk = exposure_sk(sid)
    old = get_item(member_id, sk)
    if old:
        if opt_s(old, "display_sha256") != body.display_sha256:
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
    return {"confirmed_at": get_item(member_id, sk)["confirmed_at"]["S"]}
