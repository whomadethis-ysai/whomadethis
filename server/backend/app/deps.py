from app.auth import current_member
from app.errors import ApiError
from app.store import get_item, meta_sk

__all__ = ["current_member", "load_session_meta", "require_writing", "require_lease"]


def load_session_meta(member_id: str, sid: str) -> dict:
    meta = get_item(member_id, meta_sk(sid))
    if meta is None:
        raise ApiError(404, "not_found", "session not found")
    return meta


def require_writing(meta: dict) -> None:
    if meta["status"]["S"] != "writing":
        raise ApiError(409, "session_closed", "session is not accepting edits")


def require_lease(meta: dict, client_id: str, now_iso: str) -> None:
    holder = meta.get("lease_client", {}).get("S")
    until = meta.get("lease_until", {}).get("S", "")
    if holder != client_id or until <= now_iso:
        raise ApiError(409, "lease_held", "another tab holds the lease", {"lease_until": until})
