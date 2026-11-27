"""Sessions, lease, document recovery, snapshots and submit (SPEC 5.0, 5.3, 5.4, 5.6, 5.8, 5.10)."""

import json
import re
import time
import uuid
from typing import Any, Literal

from fastapi import APIRouter, Depends
from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from app import blobs, channel
from app.adoption import KeywordSeed
from app.buttons import buttons_sha256, load_variant_yaml, parse_buttons, public_buttons
from app.chapter_study import (
    AB_JUDGE_UI_VERSION,
    DEFAULTED_POST_UI_VERSION,
    INDEPENDENT_JUDGE_UI_VERSION,
    INDEPENDENT_JUDGE_UI_VERSION_V7,
    INVERSE_OWNERSHIP_RUBRIC,
    LEGACY_CHAPTER_RUBRIC,
    MAIN_JUDGE_UI_VERSION,
    MAIN_REPLAY_UI_VERSION,
    MAIN_REPLAY_UI_VERSIONS,
    PILOT_REPLAY_UI_VERSION,
    study_meta,
)
from app.config import BACKEND_VERSION, CONTRACT_VERSION, get_settings
from app.deps import current_member, load_session_meta, require_lease, require_writing
from app.errors import ApiError
from app.hashing import INITIAL_DOC, json_sha256, str_sha256
from app.judge_disclosure import DISCLOSURE_BY_UI, SLOT_UI_VERSION, disclosure_meta
from app.protocols import (
    baseline_missing,
    check_create,
    doc_char_count,
    protocol_of,
    submit_range,
)
from app.reveal import session_results_locked_by
from app.routes.participant import session_meta_fields
from app.store import (
    add_flag,
    ai_req_sk,
    aiactive_sk,
    cancel_codes,
    committed_events,
    flags_of,
    get_client,
    get_item,
    is_cancelled,
    is_conflict,
    key,
    meta_sk,
    n,
    now_iso,
    opt_s,
    query_prefix,
    s,
    snap_sk,
    table,
)

router = APIRouter()

LEASE_SEC = 60
LEASE_CONFLICT_TRIES = 3
LEASE_CONFLICT_WAIT_SEC = 0.05
MAX_FINAL_TEXT = 8 * 1024
# Submittable length (SPEC 7.1): characters of the document text, spaces included,
# paragraph breaks not counted. Same count as the SDK's `charCount`. The range is
# app.protocols.submit_range (stored per-session policy, else 120-200).
# <owner>-<idea>: lowercase letters/digits, at least one hyphen. The folder must also exist
# (editor/variants/<variant>/buttons.yaml), otherwise session creation fails with 422.
VARIANT_RE = re.compile(r"^[a-z][a-z0-9]*(-[a-z0-9]+)+$")
# Version ids sent at creation (results_ui_version, analysis_version, ...): lowercase
# letters and digits in hyphen-separated groups, at most 64 characters.
VERSION_PATTERN = r"^[a-z0-9]+(-[a-z0-9]+)*$"
TASK_TEXT_MAX = 500
GIT_SHA_PATTERN = r"^[0-9a-f]{40}$"
SHA256_PATTERN = r"^[0-9a-f]{64}$"


def _uuid(v: str) -> str:
    uuid.UUID(v)
    return v


class CreateSessionRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    review_enabled: bool = False
    keyword_seed: KeywordSeed | None = None
    # Explicit per-session experiment policy; an absent field preserves the old 120-200 contract.
    submit_min_chars: Literal[120, 180, 400] | None = None
    submit_max_chars: Literal[700] | None = None
    judge_disclosure_consent: bool = Field(default=False, strict=True)
    results_ui_version: str | None = Field(default=None, max_length=64, pattern=VERSION_PATTERN)
    # Study version ids and the shown task wording (contract 2.15.0, all optional). Stored in
    # META only when sent, so they reach the export's meta.json; never shown back.
    analysis_version: str | None = Field(default=None, max_length=64, pattern=VERSION_PATTERN)
    rubric_version: str | None = Field(default=None, max_length=64, pattern=VERSION_PATTERN)
    task_version: str | None = Field(default=None, max_length=64, pattern=VERSION_PATTERN)
    task_text: str | None = Field(default=None, max_length=TASK_TEXT_MAX)
    variant: str
    topic: str = Field(max_length=100)
    sdk_version: str = Field(max_length=100)
    sdk_tree_sha256: str = Field(max_length=100)
    schema_version: str | int = Field()
    # Client build info (contract 2.27.0, optional; older clients send neither): the git commit
    # the variant site was built from and the sha256 over the variant folder's tracked files.
    # Stored in META as client_build_git_sha / variant_tree_sha256 only when sent.
    build_git_sha: str | None = Field(default=None, pattern=GIT_SHA_PATTERN)
    variant_tree_sha256: str | None = Field(default=None, pattern=SHA256_PATTERN)

    @field_validator("topic")
    @classmethod
    def strip_topic(cls, v: str) -> str:
        v = v.strip()
        if not v:
            raise ValueError("topic is required")
        return v

    @field_validator("task_text")
    @classmethod
    def strip_task_text(cls, v: str | None) -> str | None:
        if v is None:
            return v
        v = v.strip()
        if not v:
            raise ValueError("task_text must not be blank")
        return v

    @model_validator(mode="after")
    def task_pair(self) -> CreateSessionRequest:
        if (self.task_text is None) != (self.task_version is None):
            raise ValueError("task_text and task_version go together")
        return self

    @field_validator("variant")
    @classmethod
    def check_variant(cls, v: str) -> str:
        if v == "_template":
            return v
        if not VARIANT_RE.match(v):
            raise ValueError("variant must be _template or <owner>-<idea>")
        return v


@router.get("/me")
def me(member_id: str = Depends(current_member)):
    return {"member_id": member_id}


# Environments where new Chapter v6 sessions start (contract 2.24.0; the study since 2.25.0).
CHAPTER_V6_ENVS = ("local", "pilot", "study")


def _judge_session_allowed(version: str | None, member_id: str | None = None) -> bool:
    settings = get_settings()
    site = channel.request_channel() or channel.MAIN
    if not settings.judge_disclosure_enabled:
        return False
    if version == INDEPENDENT_JUDGE_UI_VERSION_V7:
        # The automatic Judge wait (contract 2.28.0) runs only where a worker can exist: local
        # (mock worker) and the study once its worker queue is on (JUDGE_ENQUEUE_ENABLED), so a
        # study variant never makes every participant wait out the deadline with no worker.
        # While JUDGE_ENQUEUE_TEST_ONLY (default) only the study's test accounts (META is_test)
        # get it, so the M6 paid run never queues a participant session. The pilot keeps
        # -judge-ab-v6.
        return settings.app_env == "local" or (
            settings.app_env == "study"
            and settings.judge_enqueue_allowed(
                is_test=member_id is not None and settings.is_study_test_member(member_id)
            )
        )
    if version == INDEPENDENT_JUDGE_UI_VERSION:
        # The study takes the v6 A/B disclosure on JUDGE_DISCLOSURE_ENABLED alone (contract
        # 2.25.0); the ordinary pilot /v also needs JUDGE_STANDARD_PILOT_ENABLED.
        return settings.app_env in ("local", "study") or (
            settings.app_env == "pilot"
            and (channel.preview_of(site) is not None or settings.judge_standard_pilot_enabled)
        )
    return version == SLOT_UI_VERSION and (
        settings.app_env == "local"
        or (settings.app_env == "pilot" and channel.preview_of(site) is not None)
    )


@router.get("/sessions/judge-consent")
def judge_consent_status(_member: str = Depends(current_member)):
    return {
        "enabled": _judge_session_allowed(INDEPENDENT_JUDGE_UI_VERSION),
        "chapter_v6": get_settings().app_env in CHAPTER_V6_ENVS,
    }


@router.post("/sessions")
def create_session(body: CreateSessionRequest, member_id: str = Depends(current_member)):
    # The study runs only the variants the lead lists (STUDY_VARIANTS, contract 2.25.0), checked
    # after the request shape (CreateSessionRequest, 400) and before every other creation rule so
    # an unlisted variant never reaches its buttons or assignments.
    if not get_settings().study_variant_allowed(body.variant):
        raise ApiError(
            403,
            "variant_not_allowed",
            "this variant does not start sessions in this environment",
            {"variant": body.variant},
        )
    # The study's consent and onboarding gate (REQUIRED_CONSENT_VERSION, contract 2.26.0), right
    # after the variant list; STUDY_TEST_MEMBERS skip it and their sessions are marked is_test.
    # Every environment copies the consent the session starts under into META.
    consent = session_meta_fields(member_id, body.variant)
    if get_settings().is_study_test_member(member_id):
        consent["is_test"] = {"BOOL": True}
    protocol = body.keyword_seed.protocol if body.keyword_seed else None
    check_create(
        body.variant,
        body.review_enabled,
        protocol,
        body.submit_min_chars,
        body.submit_max_chars,
    )
    site = channel.request_channel() or channel.MAIN
    preview = channel.preview_of(site)
    if preview and preview[0] != body.variant:
        raise ApiError(
            400, "invalid_request", "a preview page can only start sessions of its own variant"
        )
    env = get_settings().app_env
    pilot_allowed = env == "local" or (env == "pilot" and preview is not None)
    modern_replay = body.results_ui_version in MAIN_REPLAY_UI_VERSIONS
    if body.results_ui_version in {
        MAIN_REPLAY_UI_VERSION,
        MAIN_JUDGE_UI_VERSION,
        DEFAULTED_POST_UI_VERSION,
        AB_JUDGE_UI_VERSION,
    }:
        raise ApiError(
            400,
            "invalid_request",
            "this Chapter UI is retired for new sessions",
            {"rule": "retired_chapter_ui"},
        )
    judge_version = DISCLOSURE_BY_UI.get(body.results_ui_version or "")
    if modern_replay and (
        env not in CHAPTER_V6_ENVS
        or body.variant != "junhyun-review"
        or protocol != "keyword-chapter-v2"
    ):
        raise ApiError(
            400,
            "invalid_request",
            "this Chapter UI requires junhyun-review with keyword-chapter-v2",
            {"rule": "chapter_ui_environment"},
        )
    if modern_replay != (body.rubric_version == INVERSE_OWNERSHIP_RUBRIC) or (
        protocol in ("keyword-chapter-v1", "keyword-chapter-v2")
        and body.rubric_version not in (None, LEGACY_CHAPTER_RUBRIC, INVERSE_OWNERSHIP_RUBRIC)
    ):
        raise ApiError(
            400,
            "invalid_request",
            "Chapter ownership rubric does not match the UI",
            {"rule": "chapter_rubric"},
        )
    if body.judge_disclosure_consent != bool(judge_version):
        raise ApiError(
            400,
            "invalid_request",
            "Judge consent requires the current Judge UI version",
            {"rule": "judge_consent"},
        )
    if body.judge_disclosure_consent and (
        body.variant != "junhyun-review"
        or body.keyword_seed is None
        or body.keyword_seed.protocol != "keyword-chapter-v2"
        or not _judge_session_allowed(body.results_ui_version, member_id)
    ):
        raise ApiError(
            400,
            "invalid_request",
            "Judge disclosure is disabled for this session",
            {"rule": "judge_disabled"},
        )
    replay_requested = body.results_ui_version == PILOT_REPLAY_UI_VERSION
    if replay_requested and not pilot_allowed:
        raise ApiError(400, "invalid_request", "Chapter Replay is only available in pilot Preview")
    if replay_requested and protocol != "keyword-chapter-v2":
        raise ApiError(400, "invalid_request", "Chapter Replay requires the Chapter v2 protocol")
    raw = load_variant_yaml(body.variant, preview[1] if preview else None)
    buttons = parse_buttons(raw)
    seed = body.keyword_seed.model_dump(exclude_none=True) if body.keyword_seed else None
    pilot_context = (
        pilot_allowed
        and seed is not None
        and (
            replay_requested
            or (modern_replay and preview is not None)
            or protocol == "keyword-chapter-v1"
            or (body.judge_disclosure_consent and body.results_ui_version == SLOT_UI_VERSION)
        )
        and any("pilot_prompt" in button for button in buttons)
    )
    if replay_requested and not pilot_context:
        raise ApiError(
            400, "invalid_request", "Chapter Replay requires the pilot button configuration"
        )
    study = {}
    if seed and seed["protocol"] == "keyword-chapter-v2":
        if body.results_ui_version is None:
            raise ApiError(400, "invalid_request", "results_ui_version is required for Chapter v2")
        study = study_meta(member_id, site, body.results_ui_version, pilot_context=pilot_context)
        seed.pop("study_role", None)  # Discard the legacy request hint before freezing the seed.
        seed["study_role"] = study["study_role"]["S"]
    if judge_version and body.judge_disclosure_consent:
        study.update(disclosure_meta(member_id, site, judge_version))
    # Chapter v2 keeps results_ui_version in its study META (above); any other session
    # stores the sent ids as they are.
    versions = {
        name: s(value)
        for name in ("results_ui_version", "analysis_version", "rubric_version", "task_version")
        if (value := getattr(body, name)) is not None and name not in study
    }
    if body.task_text is not None:
        versions["task_text"] = s(body.task_text)
        versions["task_text_sha256"] = s(str_sha256(body.task_text))
    if body.build_git_sha is not None:
        versions["client_build_git_sha"] = s(body.build_git_sha)
    if body.variant_tree_sha256 is not None:
        versions["variant_tree_sha256"] = s(body.variant_tree_sha256)
    sid = str(uuid.uuid4())
    b_sha = buttons_sha256(raw)
    doc_sha = json_sha256(INITIAL_DOC)
    blob_key = blobs.snapshot_key(member_id, sid, 0, doc_sha)
    size = blobs.put_json(blob_key, INITIAL_DOC)
    now = now_iso()
    get_client().transact_write_items(
        TransactItems=[
            {
                "Put": {
                    "TableName": table(),
                    "Item": {
                        **key(member_id, meta_sk(sid)),
                        "channel": s(site),
                        **study,
                        **({"pilot_button_prompts": {"BOOL": True}} if pilot_context else {}),
                        **versions,
                        **consent,
                        **({"review_enabled": {"BOOL": True}} if body.review_enabled else {}),
                        **(
                            {"submit_max_chars": n(body.submit_max_chars)}
                            if body.submit_max_chars is not None
                            else {}
                        ),
                        **(
                            {"submit_min_chars": n(body.submit_min_chars)}
                            if body.submit_min_chars is not None
                            else {}
                        ),
                        **(
                            {
                                "keyword_seed": s(
                                    json.dumps(
                                        seed,
                                        ensure_ascii=False,
                                    )
                                )
                            }
                            if seed
                            else {}
                        ),
                        "variant": s(body.variant),
                        "topic": s(body.topic),
                        "status": s("writing"),
                        "last_seq": n(0),
                        "buttons_yaml": s(raw.decode("utf-8")),
                        "buttons_sha256": s(b_sha),
                        "sdk_version": s(body.sdk_version),
                        "sdk_tree_sha256": s(body.sdk_tree_sha256),
                        "schema_version": s(str(body.schema_version)),
                        "contract_version": s(CONTRACT_VERSION),
                        "backend_version": s(BACKEND_VERSION),
                        "server_git_sha": s(get_settings().server_git_sha),
                        "replay_status": s("unverified"),
                        "created_at": s(now),
                    },
                    "ConditionExpression": "attribute_not_exists(SK)",
                }
            },
            {
                "Put": {
                    "TableName": table(),
                    "Item": {
                        **key(member_id, snap_sk(sid, 0)),
                        "seq": n(0),
                        "s3_key": s(blob_key),
                        "doc_sha256": s(doc_sha),
                        "size": n(size),
                        "sdk_version": s(body.sdk_version),
                    },
                }
            },
        ]
    )
    return {"session_id": sid, "status": "writing", "last_seq": 0, "buttons_sha256": b_sha}


def active_suggestion(member_id: str, sid: str) -> dict | None:
    active = get_item(member_id, aiactive_sk(sid))
    if active is None:
        return None
    sug_id = active["suggestion_id"]["S"]
    req = get_item(member_id, ai_req_sk(sid, sug_id))
    if req is None:
        return None
    return {
        "suggestion_id": sug_id,
        "status": req["status"]["S"],
        "button_id": req["button_id"]["S"],
        "base_seq": int(req["base_seq"]["N"]),
        "proposed_sha256": opt_s(req, "proposed_sha256"),
    }


@router.get("/sessions/{sid}")
def get_session(
    sid: str,
    include_results_ui_version: bool = False,
    member_id: str = Depends(current_member),
):
    meta = load_session_meta(member_id, sid)
    return {
        "session_id": sid,
        **(
            {"results_ui_version": meta["results_ui_version"]["S"]}
            if include_results_ui_version and "results_ui_version" in meta
            else {}
        ),
        "variant": meta["variant"]["S"],
        "channel": channel.session_channel(meta),
        "topic": meta["topic"]["S"],
        "status": meta["status"]["S"],
        **(
            {"submit_min_chars": int(meta["submit_min_chars"]["N"])}
            if "submit_min_chars" in meta
            else {}
        ),
        "last_seq": int(meta["last_seq"]["N"]),
        **({"final_seq": int(meta["final_seq"]["N"])} if "final_seq" in meta else {}),
        **(
            {"final_doc_sha256": meta["final_doc_sha256"]["S"]}
            if "final_doc_sha256" in meta
            else {}
        ),
        **(
            {"submit_max_chars": int(meta["submit_max_chars"]["N"])}
            if "submit_max_chars" in meta
            else {}
        ),
        "lease_client": opt_s(meta, "lease_client"),
        "lease_until": opt_s(meta, "lease_until"),
        "buttons_sha256": meta["buttons_sha256"]["S"],
        "active_suggestion": active_suggestion(member_id, sid),
        "replay_status": meta.get("replay_status", {}).get("S", "unverified"),
        "integrity_flags": flags_of(meta),
        "pre_submitted_at": opt_s(meta, "pre_submitted_at"),
        "metrics_first_served_at": opt_s(meta, "metrics_first_served_at"),
        "post_submitted_at": opt_s(meta, "post_submitted_at"),
        "reopen_count": int(meta.get("reopen_count", {"N": "0"})["N"]),
        "can_reopen": meta["status"]["S"] == "submitted" and get_settings().reopen_allowed,
        "results_locked_by": session_results_locked_by(member_id, sid, meta),
    }


@router.get("/sessions/{sid}/doc")
def get_doc(sid: str, from_start: bool = False, member_id: str = Depends(current_member)):
    """Latest snapshot + committed events after it. `?from_start=true` starts at the
    initial document (seq 0) so the response holds every event."""
    meta = load_session_meta(member_id, sid)
    last = int(meta["last_seq"]["N"])
    snaps = query_prefix(member_id, f"S#{sid}#SNAP#")
    if from_start:
        snaps = [i for i in snaps if int(i["seq"]["N"]) == 0] or snaps
    latest = (min if from_start else max)(snaps, key=lambda i: int(i["seq"]["N"]))
    snap_seq = int(latest["seq"]["N"])
    return {
        "snapshot_seq": snap_seq,
        "doc": blobs.get_json(latest["s3_key"]["S"]),
        "doc_sha256": latest["doc_sha256"]["S"],
        "events": committed_events(member_id, sid, snap_seq, last),
    }


@router.get("/sessions/{sid}/buttons")
def get_buttons(sid: str, member_id: str = Depends(current_member)):
    meta = load_session_meta(member_id, sid)
    buttons = parse_buttons(meta["buttons_yaml"]["S"].encode("utf-8"))
    return {"buttons": public_buttons(buttons)}


class LeaseRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    client_id: str

    _check = field_validator("client_id")(_uuid)


@router.post("/sessions/{sid}/lease")
def take_lease(sid: str, body: LeaseRequest, member_id: str = Depends(current_member)):
    meta = load_session_meta(member_id, sid)
    require_writing(meta)
    # The META item is also written by every event batch's transaction. A lease write that
    # lands during one is rejected (TransactionConflictException) and is tried again shortly:
    # those transactions take milliseconds, and the SET below is the same on every try.
    for attempt in range(LEASE_CONFLICT_TRIES):
        now = now_iso()
        until = now_iso(LEASE_SEC)
        try:
            get_client().update_item(
                TableName=table(),
                Key=key(member_id, meta_sk(sid)),
                UpdateExpression="SET lease_client = :c, lease_until = :u",
                ConditionExpression="#st = :w AND (attribute_not_exists(lease_until) "
                "OR lease_until <= :now OR lease_client = :c)",
                ExpressionAttributeNames={"#st": "status"},
                ExpressionAttributeValues={
                    ":c": s(body.client_id),
                    ":u": s(until),
                    ":now": s(now),
                    ":w": s("writing"),
                },
            )
        except get_client().exceptions.ConditionalCheckFailedException as e:
            meta = load_session_meta(member_id, sid)
            require_writing(meta)
            details = {"lease_until": opt_s(meta, "lease_until")}
            raise ApiError(409, "lease_held", "another tab holds the lease", details) from e
        except Exception as e:
            if not is_conflict(e):
                raise
            if attempt + 1 < LEASE_CONFLICT_TRIES:
                time.sleep(LEASE_CONFLICT_WAIT_SEC * (attempt + 1))
            continue
        return {"lease_until": until}
    raise ApiError(503, "retry_later", "concurrent update, retry the same request")


class SnapshotRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    client_id: str
    seq: int = Field(ge=0)
    doc: dict[str, Any]
    doc_sha256: str

    _check = field_validator("client_id")(_uuid)


def _check_doc_hash(doc: dict, sent: str) -> str:
    try:
        actual = json_sha256(doc)
    except Exception as e:  # floats or unsupported values
        raise ApiError(400, "invalid_request", f"doc cannot be canonicalized: {e}") from e
    if actual != sent:
        details = {"expected": actual}
        raise ApiError(400, "invalid_request", "doc_sha256 does not match doc", details)
    return actual


def _snap_put(member_id: str, sid: str, seq: int, blob_key: str, doc_sha: str, size: int) -> dict:
    return {
        "Put": {
            "TableName": table(),
            "Item": {
                **key(member_id, snap_sk(sid, seq)),
                "seq": n(seq),
                "s3_key": s(blob_key),
                "doc_sha256": s(doc_sha),
                "size": n(size),
            },
            "ConditionExpression": "attribute_not_exists(SK) OR doc_sha256 = :h",
            "ExpressionAttributeValues": {":h": s(doc_sha)},
        }
    }


@router.post("/sessions/{sid}/snapshots")
def post_snapshot(sid: str, body: SnapshotRequest, member_id: str = Depends(current_member)):
    doc_sha = _check_doc_hash(body.doc, body.doc_sha256)
    meta = load_session_meta(member_id, sid)
    require_writing(meta)
    require_lease(meta, body.client_id, now_iso())
    if body.seq > int(meta["last_seq"]["N"]):
        raise ApiError(400, "invalid_request", "seq is beyond last_seq")
    blob_key = blobs.snapshot_key(member_id, sid, body.seq, doc_sha)
    size = blobs.put_json(blob_key, body.doc)
    try:
        get_client().transact_write_items(
            TransactItems=[_snap_put(member_id, sid, body.seq, blob_key, doc_sha, size)]
        )
    except Exception as e:
        if not is_cancelled(e):
            raise
        add_flag(member_id, sid, "seq_conflict")
        raise ApiError(
            409, "seq_conflict", "a different snapshot is stored at this seq", {"seq": body.seq}
        ) from e
    return {"ok": True}


class SubmitRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    client_id: str
    final_seq: int = Field(ge=0)
    doc: dict[str, Any]
    doc_sha256: str
    text: str

    _check = field_validator("client_id")(_uuid)


@router.post("/sessions/{sid}/submit")
def submit(sid: str, body: SubmitRequest, member_id: str = Depends(current_member)):
    doc_sha = _check_doc_hash(body.doc, body.doc_sha256)
    if len(body.text.encode("utf-8")) > MAX_FINAL_TEXT:
        raise ApiError(400, "invalid_request", "text is larger than 8 KB")

    for _ in range(2):
        meta = load_session_meta(member_id, sid)
        status = meta["status"]["S"]
        if status != "writing":
            if opt_s(meta, "final_doc_sha256") == doc_sha:
                return {"status": "submitted"}  # retry of the same submit
            raise ApiError(409, "conflict", "session was already submitted")
        protocol = protocol_of(meta)
        if protocol and protocol.document_check:
            protocol.document_check(body.doc)
        chars = doc_char_count(body.doc)
        low, high = submit_range(meta)
        if not low <= chars <= high:
            raise ApiError(
                400,
                "invalid_request",
                f"document must be {low}-{high} characters to submit",
                {"chars": chars, "min": low, "max": high},
            )
        if baseline_missing(meta):
            raise ApiError(409, "baseline_required", "freeze the human draft before submitting")
        now = now_iso()
        require_lease(meta, body.client_id, now)
        last = int(meta["last_seq"]["N"])
        if last != body.final_seq:
            raise ApiError(409, "unsynced_events", "events are not all stored", {"last_seq": last})

        blob_key = blobs.snapshot_key(member_id, sid, body.final_seq, doc_sha)
        size = blobs.put_json(blob_key, body.doc)
        items: list[dict] = [
            {
                "Update": {
                    "TableName": table(),
                    "Key": key(member_id, meta_sk(sid)),
                    "UpdateExpression": "SET #st = :sub, final_seq = :fs, final_doc_s3_key = :k, "
                    "final_doc_sha256 = :h, final_text = :t, submitted_at = :now, "
                    "replay_status = :unv",
                    "ConditionExpression": "#st = :w AND last_seq = :fs AND lease_client = :c "
                    "AND lease_until > :now",
                    "ExpressionAttributeNames": {"#st": "status"},
                    "ExpressionAttributeValues": {
                        ":sub": s("submitted"),
                        ":w": s("writing"),
                        ":fs": n(body.final_seq),
                        ":k": s(blob_key),
                        ":h": s(doc_sha),
                        ":t": s(body.text),
                        ":now": s(now),
                        ":unv": s("unverified"),
                        ":c": s(body.client_id),
                    },
                }
            },
            _snap_put(member_id, sid, body.final_seq, blob_key, doc_sha, size),
        ]
        active = get_item(member_id, aiactive_sk(sid))
        if active is not None:
            sug_id = active["suggestion_id"]["S"]
            req = get_item(member_id, ai_req_sk(sid, sug_id))
            if req is not None and req["status"]["S"] == "pending":
                items += [
                    {
                        "Update": {
                            "TableName": table(),
                            "Key": key(member_id, ai_req_sk(sid, sug_id)),
                            "UpdateExpression": "SET #st = :ab, resolved_at = :now",
                            "ConditionExpression": "#st = :p",
                            "ExpressionAttributeNames": {"#st": "status"},
                            "ExpressionAttributeValues": {
                                ":ab": s("abandoned"),
                                ":p": s("pending"),
                                ":now": s(now),
                            },
                        }
                    },
                    {
                        "Delete": {
                            "TableName": table(),
                            "Key": key(member_id, aiactive_sk(sid)),
                            "ConditionExpression": "suggestion_id = :id",
                            "ExpressionAttributeValues": {":id": s(sug_id)},
                        }
                    },
                ]
        try:
            get_client().transact_write_items(TransactItems=items)
        except Exception as e:
            if not is_cancelled(e):
                raise
            codes = cancel_codes(e)
            if len(codes) > 1 and codes[1] == "ConditionalCheckFailed":
                add_flag(member_id, sid, "seq_conflict")
                raise ApiError(
                    409, "seq_conflict", "a different snapshot is stored at final_seq"
                ) from e
            continue  # meta or suggestion changed meanwhile: decide again
        return {"status": "submitted"}
    raise ApiError(503, "retry_later", "concurrent update, retry the same request")


class ReopenRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    # Which control the writer used: the screen's button or the browser's back.
    via: Literal["button", "browser"]


# Cleared on reopen and written again by the next submit. The old values stay in `reopens`.
_SUBMIT_FIELDS = ("final_seq", "final_doc_s3_key", "final_doc_sha256", "final_text", "submitted_at")


@router.post("/sessions/{sid}/reopen")
def reopen(sid: str, body: ReopenRequest, member_id: str = Depends(current_member)):
    """Self-assessment back to writing, before it is saved (SPEC 5.3): `submitted -> writing`.
    Events continue from the old final_seq; every reopen is kept in `reopens`."""
    if not get_settings().reopen_allowed:
        raise ApiError(403, "reopen_disabled", "going back to writing is off in this environment")
    meta = load_session_meta(member_id, sid)
    status = meta["status"]["S"]
    if status == "writing" and "reopen_count" in meta:
        return {"status": "writing"}  # retry of the same reopen
    if status != "submitted":
        raise ApiError(409, "conflict", "only a submitted session before PRE can go back")
    now = now_iso()
    record = {
        "M": {
            "at": s(now),
            "final_seq": meta["final_seq"],
            "final_doc_sha256": meta["final_doc_sha256"],
            "via": s(body.via),
        }
    }
    try:
        get_client().update_item(
            TableName=table(),
            Key=key(member_id, meta_sk(sid)),
            UpdateExpression="SET #st = :w, reopen_count = if_not_exists(reopen_count, :z) + :one, "
            "reopens = list_append(if_not_exists(reopens, :empty), :r) REMOVE "
            + ", ".join(_SUBMIT_FIELDS),
            ConditionExpression="#st = :sub AND final_doc_sha256 = :h",
            ExpressionAttributeNames={"#st": "status"},
            ExpressionAttributeValues={
                ":w": s("writing"),
                ":sub": s("submitted"),
                ":h": meta["final_doc_sha256"],
                ":z": n(0),
                ":one": n(1),
                ":empty": {"L": []},
                ":r": {"L": [record]},
            },
        )
    except get_client().exceptions.ConditionalCheckFailedException as e:
        raise ApiError(409, "conflict", "the session changed meanwhile") from e
    return {"status": "writing"}
