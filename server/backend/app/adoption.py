"""Opt-in keyword seed and ordinal adoption review; no model ratings are invented."""

import json
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator

from app.store import committed_events, query_prefix


class KeywordSeed(BaseModel):
    model_config = ConfigDict(extra="forbid")
    protocol: Literal["keyword-adoption-v1"]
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


Rating = Literal["1", "2", "3", "4", "5", "uncertain", "not_applicable"]


class AdoptionRatings(BaseModel):
    model_config = ConfigDict(extra="forbid")
    content: Rating
    structure: Rating
    expression: Rating
    word: Rating


class AdoptionResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")
    seq: int = Field(ge=1, strict=True)
    event_id: str
    rubric_version: Literal["adoption-v1"]
    ratings: AdoptionRatings
    ownership: int = Field(ge=1, le=5, strict=True)
    reason: str = Field(min_length=1, max_length=2000)

    @field_validator("reason")
    @classmethod
    def nonblank(cls, value: str) -> str:
        if not value.strip():
            raise ValueError("reason required")
        return value.strip()


def seed_of(meta: dict) -> dict | None:
    return json.loads(meta["keyword_seed"]["S"]) if "keyword_seed" in meta else None


def select_targets(events: list[dict]) -> list[dict]:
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
    return [
        {
            "seq": e["seq"],
            "event_id": e["event_id"],
            "suggestion_id": e["payload"].get("suggestion_id"),
        }
        for e in accepted
    ]


def adoption_state(member_id: str, sid: str, meta: dict) -> dict:
    targets = select_targets(committed_events(member_id, sid, 0, int(meta["final_seq"]["N"])))
    responses = [
        json.loads(i["response"]["S"]) for i in query_prefix(member_id, f"S#{sid}#ADOPTION#")
    ]
    complete = all(
        any(r["seq"] == t["seq"] and r["event_id"] == t["event_id"] for r in responses)
        for t in targets
    )
    return {
        "seed": seed_of(meta),
        "targets": targets,
        "responses": responses,
        "complete": complete,
        "revealed": meta["status"]["S"] in {"revealed", "post_done"},
        "selection_policy": "accepted-even-v1",
    }
