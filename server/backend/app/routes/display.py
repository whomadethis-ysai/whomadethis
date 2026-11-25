"""Server-recorded display of the results and POST screens (SPEC 5.16, contract 2.27.0).

POST /sessions/{sid}/display records, with the server's clock, when the participant first saw a
screen of the reveal flow, and for the results screen the values it actually showed:

  results_shown     the results screen (status revealed or post_done); may carry `summary`, the
                    shown values as a JSON object of at most 8 KB in canonical JSON (RFC 8785)
  post_opened       the POST self-assessment screen (revealed or post_done)
  comparison_shown  the PRE/POST comparison after POST (post_done)

The request may also name the client build that rendered the screen (build_git_sha,
variant_tree_sha256, sdk_tree_sha256): a screen reopened after a redeploy is drawn by another
build than the one that created the session (META client_build_git_sha).

One item per session and kind (S#<sid>#DISPLAY#<kind>), first write wins: a repeat (another tab,
a reload, a later visit, the screen after a retry) returns the first record with its first
`shown_at` and never overwrites it. A repeat that sends another summary or results_ui_version
gets `differs: true`. The item only grows: it counts repeats, appends each repeat's server time
and build (`repeats`, the first REPEATS_KEPT), keeps the hashes of all differing summaries and the
content of the first DIFFERING_SUMMARIES_KEPT of them, so analysis can see what was shown later.
Nothing else of the session (META, surveys, metrics) is touched.
"""

import hashlib
import json
from typing import Literal

from fastapi import APIRouter, Depends
from pydantic import BaseModel, ConfigDict, Field
from rfc8785 import CanonicalizationError

from app.config import get_settings
from app.deps import current_member, load_session_meta
from app.errors import ApiError
from app.hashing import jcs_bytes
from app.routes.sessions import GIT_SHA_PATTERN, SHA256_PATTERN, VERSION_PATTERN
from app.store import display_sk, get_client, get_item, item_json, key, n, now_iso, opt_s, s, table

router = APIRouter()

DisplayKind = Literal["results_shown", "post_opened", "comparison_shown"]
SUMMARY_MAX_BYTES = 8 * 1024
ALLOWED_STATUSES: dict[str, tuple[str, ...]] = {
    "results_shown": ("revealed", "post_done"),
    "post_opened": ("revealed", "post_done"),
    "comparison_shown": ("post_done",),
}
# The client build that rendered the screen, stored as sent (absent: an older or dev client).
BUILD_FIELDS = ("build_git_sha", "variant_tree_sha256", "sdk_tree_sha256")
# Bounds of the append-only repeat bookkeeping (the counters keep counting past them).
REPEATS_KEPT = 50
DIFFERING_SUMMARIES_KEPT = 3


class DisplayRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    kind: DisplayKind
    results_ui_version: str = Field(max_length=64, pattern=VERSION_PATTERN)
    # results_shown only: the values the screen showed. The server hashes the canonical JSON; a
    # client that sends its own summary_sha256 must match it.
    summary: dict | None = None
    summary_sha256: str | None = Field(default=None, pattern=SHA256_PATTERN)
    # Same formats as POST /sessions (build_git_sha, variant_tree_sha256, sdk_tree_sha256).
    build_git_sha: str | None = Field(default=None, pattern=GIT_SHA_PATTERN)
    variant_tree_sha256: str | None = Field(default=None, pattern=SHA256_PATTERN)
    sdk_tree_sha256: str | None = Field(default=None, min_length=1, max_length=100)


def _rule(rule: str, message: str, **details) -> ApiError:
    return ApiError(400, "invalid_request", message, {"rule": rule, **details})


def _summary(body: DisplayRequest) -> tuple[str | None, str | None]:
    """(canonical summary JSON, its sha256), or (None, None) without a summary."""
    if body.summary is None:
        if body.summary_sha256 is not None:
            raise _rule("summary_sha256_without_summary", "summary_sha256 needs a summary")
        return None, None
    if body.kind != "results_shown":
        raise _rule("summary_not_allowed", "only results_shown carries a summary", kind=body.kind)
    try:
        data = jcs_bytes(body.summary)
    except CanonicalizationError as e:
        raise _rule("summary_not_canonical", "summary is not canonical JSON") from e
    if len(data) > SUMMARY_MAX_BYTES:
        raise _rule(
            "summary_too_large",
            "summary is larger than 8 KB in canonical JSON",
            max_bytes=SUMMARY_MAX_BYTES,
            bytes=len(data),
        )
    digest = hashlib.sha256(data).hexdigest()
    if body.summary_sha256 is not None and body.summary_sha256 != digest:
        raise _rule(
            "summary_sha256_mismatch",
            "summary_sha256 is not the sha256 of the canonical summary",
            summary_sha256=digest,
        )
    return data.decode("utf-8"), digest


def _build(body: DisplayRequest) -> dict:
    return {f: s(v) for f in BUILD_FIELDS if (v := getattr(body, f)) is not None}


def display_record(item: dict) -> dict:
    """The first-write fields of a DISPLAY item, as the API returns them (summary and
    summary_sha256 are null when the first record had no summary)."""
    return {
        "kind": item["kind"]["S"],
        "shown_at": item["shown_at"]["S"],
        "results_ui_version": item["results_ui_version"]["S"],
        "summary": json.loads(item["summary"]["S"]) if "summary" in item else None,
        "summary_sha256": opt_s(item, "summary_sha256"),
    }


def export_record(item: dict) -> dict:
    """display_record plus the first record's builds and the repeat bookkeeping (export
    display.json). Build fields are null when not sent; `repeats` holds the first REPEATS_KEPT
    repeats in order (repeat_count may be larger); `differing_summaries` the content of the
    first DIFFERING_SUMMARIES_KEPT differing summaries, while differing_summary_sha256s lists
    the hash of every one (sha256 of the canonical JSON, recomputable from the content)."""
    record = display_record(item)
    record["server_git_sha"] = opt_s(item, "server_git_sha")
    for f in BUILD_FIELDS:
        record[f] = opt_s(item, f)
    record["repeat_count"] = int(item.get("repeat_count", {"N": "0"})["N"])
    record["repeats"] = [item_json(r["M"]) for r in item.get("repeats", {}).get("L", [])]
    record["differs_count"] = int(item.get("differs_count", {"N": "0"})["N"])
    record["differing_summary_sha256s"] = sorted(
        item.get("differing_summary_sha256s", {}).get("SS", [])
    )
    record["differing_summaries"] = [
        {**item_json(d["M"]), "summary": json.loads(d["M"]["summary"]["S"])}
        for d in item.get("differing_summaries", {}).get("L", [])
    ]
    record["differing_results_ui_versions"] = sorted(
        item.get("differing_results_ui_versions", {}).get("SS", [])
    )
    return record


def _keep_differing_summary(member_id: str, sid: str, kind: str, summary: str, digest: str, at):
    """Append the content of a differing summary unless its hash is already listed or
    DIFFERING_SUMMARIES_KEPT are kept (the hash is listed either way by _note_repeat)."""
    db = get_client()
    entry = {"M": {"at": s(at), "summary_sha256": s(digest), "summary": s(summary)}}
    try:
        db.update_item(
            TableName=table(),
            Key=key(member_id, display_sk(sid, kind)),
            UpdateExpression=(
                "SET differing_summaries = list_append(if_not_exists(differing_summaries, :empty),"
                " :entry) ADD differing_summary_sha256s :hs"
            ),
            ConditionExpression=(
                "attribute_exists(SK) AND NOT contains(differing_summary_sha256s, :h) AND"
                " (attribute_not_exists(differing_summaries)"
                " OR size(differing_summaries) < :cap)"
            ),
            ExpressionAttributeValues={
                ":empty": {"L": []},
                ":entry": {"L": [entry]},
                ":hs": {"SS": [digest]},
                ":h": s(digest),
                ":cap": n(DIFFERING_SUMMARIES_KEPT),
            },
        )
    except db.exceptions.ConditionalCheckFailedException:
        pass


def _note_repeat(
    member_id: str,
    sid: str,
    body: DisplayRequest,
    stored: dict,
    summary: str | None,
    digest: str | None,
) -> bool:
    """Add the repeat to the stored item without changing its first-write fields. Returns
    whether the repeat differs from the first record (summary or results_ui_version)."""
    now = now_iso()
    summary_differs = opt_s(stored, "summary_sha256") != digest
    version_differs = stored["results_ui_version"]["S"] != body.results_ui_version
    differs = summary_differs or version_differs
    if summary_differs and summary is not None and digest is not None:
        _keep_differing_summary(member_id, sid, body.kind, summary, digest, now)
    entry = {
        "at": s(now),
        "results_ui_version": s(body.results_ui_version),
        "differs": {"BOOL": differs},
        **({"summary_sha256": s(digest)} if digest is not None else {}),
        **_build(body),
    }
    adds = ["repeat_count :one"]
    values: dict = {":one": n(1)}
    sets = []
    if len(stored.get("repeats", {}).get("L", [])) < REPEATS_KEPT:
        sets.append("repeats = list_append(if_not_exists(repeats, :empty), :entry)")
        values[":empty"] = {"L": []}
        values[":entry"] = {"L": [{"M": entry}]}
    if differs:
        adds.append("differs_count :one")
    if summary_differs and digest is not None:
        adds.append("differing_summary_sha256s :h")
        values[":h"] = {"SS": [digest]}
    if version_differs:
        adds.append("differing_results_ui_versions :v")
        values[":v"] = {"SS": [body.results_ui_version]}
    update = f"ADD {', '.join(adds)}"
    if sets:
        update = f"SET {', '.join(sets)} {update}"
    get_client().update_item(
        TableName=table(),
        Key=key(member_id, display_sk(sid, body.kind)),
        UpdateExpression=update,
        ConditionExpression="attribute_exists(SK)",
        ExpressionAttributeValues=values,
    )
    return differs


@router.post("/sessions/{sid}/display")
def record_display(sid: str, body: DisplayRequest, member_id: str = Depends(current_member)):
    summary, digest = _summary(body)
    meta = load_session_meta(member_id, sid)
    status = meta["status"]["S"]
    if status not in ALLOWED_STATUSES[body.kind]:
        raise ApiError(
            409,
            "conflict",
            f"not allowed in status {status}",
            {"status": status, "kind": body.kind},
        )
    item = {
        **key(member_id, display_sk(sid, body.kind)),
        "kind": s(body.kind),
        "shown_at": s(now_iso()),
        "results_ui_version": s(body.results_ui_version),
        "server_git_sha": s(get_settings().server_git_sha),
        **_build(body),
    }
    if summary is not None and digest is not None:
        item["summary"] = s(summary)
        item["summary_sha256"] = s(digest)
    db = get_client()
    try:
        db.put_item(TableName=table(), Item=item, ConditionExpression="attribute_not_exists(SK)")
        return {**display_record(item), "repeat": False, "differs": False}
    except db.exceptions.ConditionalCheckFailedException:
        pass
    stored = get_item(member_id, display_sk(sid, body.kind))
    if stored is None:  # pragma: no cover - present a moment ago; items are never deleted
        raise ApiError(503, "retry_later", "display record unavailable")
    differs = _note_repeat(member_id, sid, body, stored, summary, digest)
    return {**display_record(stored), "repeat": True, "differs": differs}
