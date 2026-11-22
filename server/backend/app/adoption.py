"""Opt-in keyword seed and ordinal adoption review; no model ratings are invented."""

import json
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from app.buttons import is_review_req
from app.protocols import ProtocolId, protocol_of, seed_of
from app.rubric import FourLevelRatings, Ownership, RatingValue, Reason
from app.store import committed_events, get_client, get_item, key, meta_sk, query_prefix, table

# Set once, after the session left "writing" (no REQ can be added then; see request_ai).
FROZEN_TARGETS = "adoption_targets"
# A REQ whose base_seq is past final_seq points at events that were never committed
# (e.g. a lost queue). It is not a boundary; the session is flagged instead (2장).
BEYOND_FINAL_FLAG = "adoption_request_beyond_final_seq"


class KeywordSeed(BaseModel):
    model_config = ConfigDict(extra="forbid")
    protocol: ProtocolId
    study_role: Literal["free", "ai_ideas_human_writes", "human_ideas_ai_writes"] | None = None
    question: str = Field(min_length=1, max_length=1000)
    keywords: list[str] = Field(min_length=1, max_length=8)
    intent: str = Field(min_length=1, max_length=1000)

    @field_validator("question", "intent")
    @classmethod
    def nonblank(cls, value: str) -> str:
        if not value.strip():
            raise ValueError("nonblank value required")
        return value.strip()

    @field_validator("keywords")
    @classmethod
    def keyword_values(cls, values: list[str]) -> list[str]:
        values = [v.strip() for v in values]
        if any(not v or len(v) > 100 for v in values) or len(set(values)) != len(values):
            raise ValueError("keywords must be distinct, nonblank, at most 100 characters")
        return values

    @model_validator(mode="after")
    def role_is_versioned(self) -> KeywordSeed:
        if self.protocol != "keyword-chapter-v2" and self.study_role is not None:
            raise ValueError("study_role is allowed only for keyword-chapter-v2")
        return self


# Kept for existing imports; the shared rubric shape is app/rubric.py.
Rating = RatingValue
AdoptionRatings = FourLevelRatings


class AdoptionResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")
    seq: int = Field(ge=1, strict=True)
    event_id: str
    rubric_version: Literal["adoption-v1"]
    ratings: FourLevelRatings
    ownership: Ownership
    end_seq: int | None = Field(default=None, ge=1, strict=True)
    reason: Reason


def select_targets(
    events: list[dict], requests: list[dict] | None = None, final_seq: int | None = None
) -> list[dict]:
    """Up to five text-inserting acceptances, evenly spaced, with first and last included."""
    accepted = [
        e
        for e in events
        if e["type"] == "ai_accept"
        and e["payload"].get("steps")
        and e["payload"].get("chars", {}).get("inserted", 0) > 0
    ]
    if len(accepted) > 5:
        accepted = [accepted[i * (len(accepted) - 1) // 4] for i in range(5)]
    targets = [
        {
            "seq": e["seq"],
            "event_id": e["event_id"],
            "suggestion_id": e["payload"].get("suggestion_id"),
        }
        for e in accepted
    ]

    if requests is not None:
        if final_seq is None:
            raise ValueError("episode selection requires final_seq")
        for target in targets:
            boundaries = [
                r["base_seq"] for r in requests if target["seq"] <= r["base_seq"] <= final_seq
            ]
            target["end_seq"] = min(boundaries, default=final_seq)
    return targets


def _selected_targets(member_id: str, sid: str, meta: dict) -> tuple[list[dict], bool]:
    """Targets from the stored events and REQs, in memory. True when a REQ is past final_seq."""
    final_seq = int(meta["final_seq"]["N"])
    episode = protocol_of(meta).selection_policy == "accepted-episode-v2"
    requests = (
        [
            {"base_seq": int(i["base_seq"]["N"])}
            for i in query_prefix(member_id, f"S#{sid}#AI#")
            if i["SK"]["S"].endswith("#REQ") and not is_review_req(i)
        ]
        if episode
        else None
    )
    targets = select_targets(committed_events(member_id, sid, 0, final_seq), requests, final_seq)
    return targets, bool(requests) and any(r["base_seq"] > final_seq for r in requests)


def _frozen_targets(member_id: str, sid: str, meta: dict) -> list[dict]:
    """Targets and boundaries are computed once and never move afterwards."""
    if FROZEN_TARGETS in meta:
        return json.loads(meta[FROZEN_TARGETS]["S"])
    targets, beyond = _selected_targets(member_id, sid, meta)
    client = get_client()
    try:
        client.update_item(
            TableName=table(),
            Key=key(member_id, meta_sk(sid)),
            UpdateExpression="SET #t = :t" + (" ADD integrity_flags :f" if beyond else ""),
            ConditionExpression="attribute_not_exists(#t) AND #st <> :w",
            ExpressionAttributeNames={"#t": FROZEN_TARGETS, "#st": "status"},
            ExpressionAttributeValues={
                ":t": {"S": json.dumps(targets, ensure_ascii=False, sort_keys=True)},
                ":w": {"S": "writing"},
                **({":f": {"SS": [BEYOND_FINAL_FLAG]}} if beyond else {}),
            },
        )
    except client.exceptions.ConditionalCheckFailedException:
        # Another request froze them first: use that copy so every reader agrees.
        item = get_item(member_id, meta_sk(sid)) or {}  # strongly consistent read
        if FROZEN_TARGETS in item:
            return json.loads(item[FROZEN_TARGETS]["S"])
        raise
    return targets


def _responses(member_id: str, sid: str) -> list[dict]:
    return [json.loads(i["response"]["S"]) for i in query_prefix(member_id, f"S#{sid}#ADOPTION#")]


def _all_rated(targets: list[dict], responses: list[dict]) -> bool:
    return all(
        any(
            r["seq"] == t["seq"]
            and r["event_id"] == t["event_id"]
            and r.get("end_seq") == t.get("end_seq")
            for r in responses
        )
        for t in targets
    )


def adoption_complete(member_id: str, sid: str, meta: dict, *, persist: bool) -> bool:
    """Every selected event is rated. persist=False never writes: without stored targets it
    selects them in memory, so reading the gate cannot freeze them earlier than before."""
    if persist or FROZEN_TARGETS in meta:
        targets = _frozen_targets(member_id, sid, meta)
    else:
        targets, _ = _selected_targets(member_id, sid, meta)
    return _all_rated(targets, _responses(member_id, sid))


def adoption_state(member_id: str, sid: str, meta: dict) -> dict:
    targets = _frozen_targets(member_id, sid, meta)
    responses = _responses(member_id, sid)
    complete = _all_rated(targets, responses)
    return {
        "seed": seed_of(meta),
        "targets": targets,
        "responses": responses,
        "complete": complete,
        "revealed": meta["status"]["S"] in {"revealed", "post_done"},
        "selection_policy": protocol_of(meta).selection_policy,
    }
