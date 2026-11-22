"""Event storage with ordering and integrity checks (SPEC 5.5).

The committed sequence (seq 1..last_seq) on the server is the source of truth.
- seq must continue from base_seq+1 without gaps; content_sha256 is recomputed.
- Re-sending an already stored batch (lost response) succeeds if hashes match.
- A different event at an already stored seq is rejected and flagged on the session.
- AI resolution events update the suggestion state in the same transaction (SPEC 5.7, 7.7).
"""

import hashlib
import json
import re
import uuid
from typing import Any

from fastapi import APIRouter, Depends
from pydantic import BaseModel, ConfigDict, Field, field_validator

from app import blobs
from app.answer_parts import split_answer_parts
from app.deps import current_member, load_session_meta, require_lease, require_writing
from app.errors import ApiError
from app.hashing import event_content_sha256, jcs_bytes
from app.store import (
    add_flag,
    ai_req_sk,
    aiactive_sk,
    canonical_json,
    event_sk,
    get_client,
    get_item,
    is_cancelled,
    key,
    meta_sk,
    n,
    now_iso,
    opt_s,
    query_range,
    s,
    table,
)

router = APIRouter()

MAX_BATCH = 90
MAX_TRANSACT_OPS = 100
MAX_TRANSACT_BYTES = 3_500_000  # estimated; DynamoDB's limit is 4 MB per transaction
INLINE_PAYLOAD = 64 * 1024  # larger payloads go to the blob store (SPEC 5.5 step 2)
MAX_CUSTOM_PAYLOAD = 8 * 1024
LEASE_SEC = 60

EVENT_TYPES = {
    "human_input",
    "undo",
    "redo",
    "paste_internal",
    "paste_blocked",
    "drop_blocked",
    "blur",
    "focus",
    "ai_accept",
    "ai_reject",
    "ai_stale",
    "ai_error",
    "ai_reopen",
    "outline_copy",
    "label_mark",
    "client_recovery",
}
DOC_CHANGING = {
    "human_input",
    "undo",
    "redo",
    "paste_internal",
    "ai_accept",
    "outline_copy",
    "label_mark",
}
RESOLVES = {"ai_accept": "accepted", "ai_reject": "rejected", "ai_stale": "stale"}
CUSTOM_TYPE = re.compile(r"^x_[a-z0-9_]{1,40}$")


def _is_uuid(value: str) -> bool:
    try:
        uuid.UUID(value)
    except ValueError:
        return False
    return True


def _has_float(value: Any) -> bool:
    if isinstance(value, float):
        return True
    if isinstance(value, dict):
        return any(_has_float(v) for v in value.values())
    if isinstance(value, list):
        return any(_has_float(v) for v in value)
    return False


class Event(BaseModel):
    model_config = ConfigDict(extra="forbid")

    event_id: str
    session_id: str
    seq: int = Field(ge=1)
    ts: str
    type: str
    payload: dict[str, Any]
    content_sha256: str

    @field_validator("event_id", "session_id")
    @classmethod
    def check_uuid(cls, v: str) -> str:
        if not _is_uuid(v):
            raise ValueError("must be a UUID")
        return v

    @field_validator("type")
    @classmethod
    def check_type(cls, v: str) -> str:
        if v not in EVENT_TYPES and not CUSTOM_TYPE.match(v):
            raise ValueError(f"unknown event type: {v}")
        return v

    @field_validator("payload")
    @classmethod
    def check_no_float(cls, v: dict[str, Any]) -> dict[str, Any]:
        # Integers, strings and booleans only, so hashes match in Python and JS (SPEC 7.1).
        if _has_float(v):
            raise ValueError("payload must not contain floating point numbers")
        return v


class EventBatch(BaseModel):
    model_config = ConfigDict(extra="forbid")

    client_id: str
    base_seq: int = Field(ge=0)
    events: list[Event] = Field(min_length=1, max_length=MAX_BATCH)


def _event_json(event: Event) -> str:
    return canonical_json(event.model_dump())


def _validate(sid: str, body: EventBatch) -> None:
    for i, event in enumerate(body.events):
        if event.session_id != sid:
            raise ApiError(400, "invalid_request", "event session_id does not match path")
        if event.seq != body.base_seq + 1 + i:
            raise ApiError(
                400,
                "invalid_request",
                "seq must continue from base_seq+1 without gaps",
                {"index": i, "seq": event.seq, "expected": body.base_seq + 1 + i},
            )
        actual = event_content_sha256(event.model_dump())
        if actual != event.content_sha256:
            raise ApiError(
                400,
                "invalid_request",
                "content_sha256 does not match the event",
                {"seq": event.seq, "expected": actual},
            )
        if event.type.startswith("x_") and len(jcs_bytes(event.payload)) > MAX_CUSTOM_PAYLOAD:
            raise ApiError(400, "invalid_request", "event payload is too large", {"seq": event.seq})


def _check_overlap(member_id: str, sid: str, events: list[Event], base_seq: int, last: int):
    """Compare events at seq base_seq+1..min(last, batch end) with what is stored."""
    overlap_end = min(last, base_seq + len(events))
    stored = {
        int(item["seq"]["N"]): item.get("content_sha256", {}).get("S")
        for item in query_range(member_id, event_sk(sid, base_seq + 1), event_sk(sid, overlap_end))
    }
    for event in events[: overlap_end - base_seq]:
        if stored.get(event.seq) != event.content_sha256:
            add_flag(member_id, sid, "seq_conflict")
            raise ApiError(
                409,
                "seq_conflict",
                "a different event is already stored at this seq",
                {"seq": event.seq},
            )


def _doc_changed_between(
    member_id: str, sid: str, after_seq: int, before_seq: int, write_base: int, batch: list[Event]
) -> bool:
    """True if a doc-changing event has after_seq < seq < before_seq."""
    if after_seq + 1 <= min(write_base, before_seq - 1):
        stored = query_range(
            member_id,
            event_sk(sid, after_seq + 1),
            event_sk(sid, min(write_base, before_seq - 1)),
        )
        if any(i["type"]["S"] in DOC_CHANGING for i in stored):
            return True
    return any(after_seq < e.seq < before_seq and e.type in DOC_CHANGING for e in batch)


def _is_int(value: Any) -> bool:
    return isinstance(value, int) and not isinstance(value, bool)


def _valid_part(payload: dict, req: dict) -> bool:
    """outline_copy of one part (sentence) of a panel answer (contract 2.15.0): the stored
    answer has `part_count` parts (`split_answer_parts`, the SDK's rule) and the inserted text
    is exactly the part at `part_index`."""
    index, count, text = payload.get("part_index"), payload.get("part_count"), payload.get("text")
    if not (_is_int(index) and _is_int(count) and 0 <= index < count):
        return False
    if not isinstance(text, str) or not text or "response" not in req:
        return False
    parts = split_answer_parts(json.loads(req["response"]["S"]).get("proposed", ""))
    return count == len(parts) and text == parts[index]


def _resolution_ops(
    member_id: str, sid: str, to_write: list[Event], write_base: int, now: str
) -> tuple[dict[int, list[dict]], dict[int, set[str]]]:
    """Per seq: transaction ops for valid resolutions, and integrity flags for the rest."""
    ops_by_seq: dict[int, list[dict]] = {}
    flags_by_seq: dict[int, set[str]] = {}
    ops: list[dict] = []
    flags: set[str] = set()
    seen: set[str] = set()
    active = get_item(member_id, aiactive_sk(sid))
    active_id = active["suggestion_id"]["S"] if active else None

    def release(sug_id: str) -> None:
        if sug_id == active_id:
            ops.append(
                {
                    "Delete": {
                        "TableName": table(),
                        "Key": key(member_id, aiactive_sk(sid)),
                        "ConditionExpression": "suggestion_id = :id",
                        "ExpressionAttributeValues": {":id": s(sug_id)},
                    }
                }
            )

    def set_status(sug_id: str, old: str, new: str, seq: int, extra: str = "") -> None:
        ops.append(
            {
                "Update": {
                    "TableName": table(),
                    "Key": key(member_id, ai_req_sk(sid, sug_id)),
                    "UpdateExpression": f"SET #st = :new, resolved_seq = :seq{extra}",
                    "ConditionExpression": "#st = :old",
                    "ExpressionAttributeNames": {"#st": "status"},
                    "ExpressionAttributeValues": {
                        ":new": s(new),
                        ":old": s(old),
                        ":seq": n(seq),
                    },
                }
            }
        )

    # Output "continue" (CoAuthor): a dismissed set can be reopened and still accepted, and the
    # text goes in at the cursor, so an accept is valid even if the document changed after the
    # request. Within one batch a suggestion may move several times (dismiss → reopen → accept);
    # DynamoDB allows one op per item per transaction, so it gets a single Update whose target
    # status is moved along (the condition stays on the stored status).
    reqs: dict[str, dict | None] = {}
    cur: dict[str, str] = {}
    cont_op: dict[str, dict] = {}
    released: set[str] = set()

    def load(sug_id: str) -> dict | None:
        if sug_id not in reqs:
            reqs[sug_id] = get_item(member_id, ai_req_sk(sid, sug_id)) if _is_uuid(sug_id) else None
        return reqs[sug_id]

    def resolve_continue(event: Event, sug_id: str, req: dict) -> None:
        p = event.payload
        stored = req["status"]["S"]
        status = cur.get(sug_id, stored)
        same_set = (
            p.get("base_seq") == int(req["base_seq"]["N"])
            and p.get("proposed_sha256") == opt_s(req, "proposed_sha256")
            and event.seq > int(req["base_seq"]["N"])
        )
        if event.type == "ai_reopen":
            if not (same_set and status == "dismissed"):
                flags.add("ai_conflict")
            return
        if event.type == "ai_accept":
            cands = (
                json.loads(req["response"]["S"]).get("candidates", []) if "response" in req else []
            )
            idx = p.get("candidate_index")
            valid = (
                same_set
                and status in ("pending", "dismissed")
                and isinstance(idx, int)
                and not isinstance(idx, bool)
                and 0 <= idx < len(cands)
                and p.get("candidate_sha256") == cands[idx]["sha256"]
            )
            new = "accepted"
        elif event.type == "ai_reject":
            valid = same_set and status in ("pending", "dismissed")
            new = "dismissed"
        else:  # ai_stale
            valid = same_set and status == "pending"
            new = "stale"
        if not valid:
            flags.add("ai_conflict")
            return
        if sug_id in cont_op:
            values = cont_op[sug_id]["Update"]["ExpressionAttributeValues"]
            values[":new"] = s(new)
            values[":seq"] = n(event.seq)
        else:
            set_status(sug_id, stored, new, event.seq)
            cont_op[sug_id] = ops[-1]
        cur[sug_id] = new
        if status == "pending" and sug_id not in released:
            released.add(sug_id)
            release(sug_id)

    for event in to_write:
        ops = ops_by_seq.setdefault(event.seq, [])
        flags = flags_by_seq.setdefault(event.seq, set())
        p = event.payload
        if event.type == "client_recovery":
            flags.add("client_recovery")
        if event.type == "label_mark":
            # The writer's own "AI-influenced" label (HaLLMark). It may name the AI request
            # it came from; a name that is not a request of this session is flagged.
            linked = p.get("suggestion_id")
            if linked is not None and load(str(linked)) is None:
                flags.add("label_conflict")
            continue
        if event.type == "outline_copy":
            # A panel card put into the text as AI text: it must name a panel answer of
            # this session, or the AI text points nowhere.
            req = load(str(p.get("suggestion_id", "")))
            if req is None or req["status"]["S"] != "panel":
                flags.add("ai_conflict")
            elif ("part_index" in p or "part_count" in p) and not _valid_part(p, req):
                flags.add("ai_conflict")
            continue
        if event.type in RESOLVES or event.type == "ai_reopen":
            sug_id = str(p.get("suggestion_id", ""))
            req = load(sug_id)
            if req is not None and opt_s(req, "output") == "continue":
                resolve_continue(event, sug_id, req)
                continue
            if event.type == "ai_reopen":
                flags.add("ai_conflict")
                continue
            valid = (
                req is not None
                and sug_id not in seen
                and req["status"]["S"] == "pending"
                and p.get("base_seq") == int(req["base_seq"]["N"])
                and p.get("proposed_sha256") == opt_s(req, "proposed_sha256")
                and event.seq > int(req["base_seq"]["N"])
            )
            # Only an accept must apply to the unchanged base document (SPEC 5.7 table).
            if valid and event.type == "ai_accept":
                valid = not _doc_changed_between(
                    member_id, sid, int(req["base_seq"]["N"]), event.seq, write_base, to_write
                )
            seen.add(sug_id)
            if not valid:
                flags.add("ai_conflict")
                continue
            set_status(sug_id, "pending", RESOLVES[event.type], event.seq)
            release(sug_id)
        elif event.type == "ai_error":
            sug_id = str(p.get("request_id", ""))
            req = get_item(member_id, ai_req_sk(sid, sug_id)) if _is_uuid(sug_id) else None
            if req is None or sug_id in seen:
                continue
            seen.add(sug_id)
            if req["status"]["S"] == "pending":
                set_status(sug_id, "pending", "client_error", event.seq)
                release(sug_id)
            elif req["status"]["S"] == "processing":
                set_status(
                    sug_id, "processing", "processing", event.seq, ", client_gave_up = :true"
                )
                ops[-1]["Update"]["ExpressionAttributeValues"][":true"] = {"BOOL": True}
    return ops_by_seq, flags_by_seq


def _extend_lease(member_id: str, sid: str, client_id: str, now: str) -> None:
    """Extend this client's lease (it holds it: require_lease passed just before)."""
    try:
        get_client().update_item(
            TableName=table(),
            Key=key(member_id, meta_sk(sid)),
            UpdateExpression="SET lease_until = :lu",
            ConditionExpression="lease_client = :c AND lease_until > :now",
            ExpressionAttributeValues={
                ":lu": s(now_iso(LEASE_SEC)),
                ":c": s(client_id),
                ":now": s(now),
            },
        )
    except get_client().exceptions.ConditionalCheckFailedException:
        raise ApiError(409, "lease_held", "another tab holds the lease") from None


def _op_size(op: dict) -> int:
    return len(json.dumps(op, ensure_ascii=False).encode("utf-8"))


def chunk_groups(
    groups: list[list[dict]],
    max_ops: int = MAX_TRANSACT_OPS - 1,
    max_bytes: int = MAX_TRANSACT_BYTES,
) -> list[list[list[dict]]]:
    """Split per-event op groups (in seq order) into transactions.

    Each chunk also gets one META update, so `max_ops` excludes it. A group (one event and
    the ops it causes) is never split across chunks.
    """
    chunks: list[list[list[dict]]] = []
    current: list[list[dict]] = []
    ops = size = 0
    for group in groups:
        g_ops = len(group)
        g_size = sum(_op_size(op) for op in group)
        if current and (ops + g_ops > max_ops or size + g_size > max_bytes):
            chunks.append(current)
            current, ops, size = [], 0, 0
        current.append(group)
        ops += g_ops
        size += g_size
    if current:
        chunks.append(current)
    return chunks


def _event_item(member_id: str, sid: str, event: Event, now: str) -> dict:
    item = {
        **key(member_id, event_sk(sid, event.seq)),
        "seq": n(event.seq),
        "type": s(event.type),
        "content_sha256": s(event.content_sha256),
        "received_at": s(now),
    }
    payload_bytes = jcs_bytes(event.payload)
    if len(payload_bytes) <= INLINE_PAYLOAD:
        item["event"] = s(_event_json(event))
        return item
    # Written before the transaction; the key depends on seq + content, so a retry rewrites
    # the same file. Files of a failed transaction are reported by reconcile.py.
    payload_sha = hashlib.sha256(payload_bytes).hexdigest()
    blob_key = blobs.event_payload_key(member_id, sid, event.seq, payload_sha)
    blobs.put_json(blob_key, event.payload)
    stub = event.model_dump()
    del stub["payload"]
    item["event"] = s(canonical_json(stub))
    item["payload_s3_key"] = s(blob_key)
    item["payload_sha256"] = s(payload_sha)
    return item


def _meta_update(
    member_id: str, sid: str, client_id: str, base: int, new_last: int, flags: set[str], now: str
) -> dict:
    update = "SET last_seq = :new, lease_until = :lu"
    values: dict[str, Any] = {
        ":new": n(new_last),
        ":base": n(base),
        ":writing": s("writing"),
        ":c": s(client_id),
        ":now": s(now),
        ":lu": s(now_iso(LEASE_SEC)),
    }
    if flags:
        update += " ADD integrity_flags :f"
        values[":f"] = {"SS": sorted(flags)}
    return {
        "Update": {
            "TableName": table(),
            "Key": key(member_id, meta_sk(sid)),
            "UpdateExpression": update,
            "ConditionExpression": "last_seq = :base AND #st = :writing "
            "AND lease_client = :c AND lease_until > :now",
            "ExpressionAttributeNames": {"#st": "status"},
            "ExpressionAttributeValues": values,
        }
    }


@router.post("/sessions/{sid}/events")
def post_events(sid: str, body: EventBatch, member_id: str = Depends(current_member)):
    _validate(sid, body)
    batch_last = body.base_seq + len(body.events)

    # Retries cover a concurrent writer moving state between our read and write, and a
    # later chunk failing after earlier chunks were committed.
    for _ in range(3):
        meta = load_session_meta(member_id, sid)
        require_writing(meta)
        last = int(meta["last_seq"]["N"])

        if last < body.base_seq:
            raise ApiError(
                409,
                "seq_gap",
                "events are missing before this batch",
                {"expected_base_seq": last},
            )

        to_write = body.events
        write_base = body.base_seq
        # The lease first: a tab without it (e.g. back from a long time offline after another
        # tab wrote) must get lease_held and start again from the server's document, not mark
        # the session with seq_conflict for events it may no longer send.
        now = now_iso()
        require_lease(meta, body.client_id, now)
        if last > body.base_seq:
            _check_overlap(member_id, sid, body.events, body.base_seq, last)
            if last >= batch_last:
                # Whole batch already stored (a re-send after a lost answer). Extend the lease
                # like a write does, so "accepted" always means "lease extended" for the SDK.
                _extend_lease(member_id, sid, body.client_id, now)
                return {"last_seq": last}
            to_write = body.events[last - body.base_seq :]
            write_base = last

        res_ops, res_flags = _resolution_ops(member_id, sid, to_write, write_base, now)

        groups = [
            [
                {
                    "Put": {
                        "TableName": table(),
                        "Item": _event_item(member_id, sid, event, now),
                        "ConditionExpression": "attribute_not_exists(SK)",
                    }
                },
                *res_ops.get(event.seq, []),
            ]
            for event in to_write
        ]
        chunk_base = write_base
        failed = False
        for chunk in chunk_groups(groups):
            seqs = [int(g[0]["Put"]["Item"]["seq"]["N"]) for g in chunk]
            flags = set().union(*(res_flags.get(q, set()) for q in seqs))
            chunk_last = chunk_base + len(chunk)
            items = [
                _meta_update(member_id, sid, body.client_id, chunk_base, chunk_last, flags, now),
                *(op for g in chunk for op in g),
            ]
            try:
                get_client().transact_write_items(TransactItems=items)
            except Exception as e:
                if is_cancelled(e):
                    failed = True
                    break  # re-read meta and decide again; earlier chunks stay committed
                raise
            chunk_base = chunk_last
        if not failed:
            return {"last_seq": chunk_base}

    raise ApiError(503, "retry_later", "concurrent update, retry the same request")
