"""The results reveal gate as one rule: which review still locks the results.

`get_metrics` enforces it (409 review_required, details.locked_by); GET /sessions/{sid}
reports the same list as `results_locked_by`. Sessions without a keyword seed (plain and
baseline-v1, whose review comes after the reveal) are never locked. The SDK mirror is
`resultsLockedBy` in editor/packages/editor-sdk/src/mock.ts.
"""

from app.adoption import adoption_complete
from app.errors import ApiError
from app.protocols import ReviewKind, protocol_of
from app.routes.chapters import chapter_state

LOCK_OF: dict[ReviewKind, str] = {"adoption": "adoption_review", "chapter": "chapter_review"}
# The 409 message get_metrics has always sent for each lock.
LOCK_MESSAGE = {
    "adoption_review": "complete all selected event ratings before results",
    "chapter_review": "complete Chapter ratings before results",
}


def results_locked_by(member_id: str, sid: str, meta: dict, *, persist: bool) -> list[str]:
    """Locks still in place. persist=False never writes META (adoption targets stay unfrozen)."""
    protocol = protocol_of(meta)
    if protocol is None:
        return []
    if protocol.review_kind == "chapter":
        done = chapter_state(member_id, sid, meta)["complete"]
    else:
        done = adoption_complete(member_id, sid, meta, persist=persist)
    return [] if done else [LOCK_OF[protocol.review_kind]]


def require_results_open(member_id: str, sid: str, meta: dict) -> None:
    locks = results_locked_by(member_id, sid, meta, persist=True)
    if locks:
        raise ApiError(409, "review_required", LOCK_MESSAGE[locks[0]], {"locked_by": locks})


def session_results_locked_by(member_id: str, sid: str, meta: dict) -> list[str] | None:
    """GET /sessions/{sid}: computed only at pre_done (never writes). [] once revealed, because
    the reveal only happens after the gate passed. None while writing or submitted."""
    status = meta["status"]["S"]
    if status == "pre_done":
        return results_locked_by(member_id, sid, meta, persist=False)
    return [] if status in ("revealed", "post_done") else None
