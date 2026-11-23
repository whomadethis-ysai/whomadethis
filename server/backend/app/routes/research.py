"""Shared research dashboard snapshot (contract 2.23.0): read only.

The lead builds one aggregate-tier snapshot (schema research-dashboard-share-v1) on their own
computer and uploads it to the data bucket at SNAPSHOT_KEY. This route hands those bytes, as
stored, to the members listed in RESEARCH_VIEWERS (default [] = nobody). It never parses,
changes or writes anything; locally the same key is read under DATA_LOCAL_DIR.
"""

import logging

from botocore.exceptions import BotoCoreError, ClientError
from fastapi import APIRouter, Depends
from fastapi.responses import Response

from app import blobs
from app.config import get_settings
from app.deps import current_member
from app.errors import ApiError

log = logging.getLogger(__name__)

router = APIRouter()

SNAPSHOT_KEY = "research/dashboard/snapshot.json"
MAX_SNAPSHOT_BYTES = 8 * 1024 * 1024


@router.get("/research/dashboard")
def research_dashboard(member_id: str = Depends(current_member)) -> Response:
    if member_id not in get_settings().research_viewers:
        raise ApiError(403, "research_forbidden", "this member may not view the research dashboard")
    try:
        data = blobs.read_bytes(SNAPSHOT_KEY, MAX_SNAPSHOT_BYTES)
    except blobs.BlobNotFound as e:
        # Also what a missing s3:GetObject grant on research/dashboard/* looks like.
        log.warning("research dashboard snapshot not found: %s", e.reason)
        raise ApiError(404, "not_found", "no research dashboard snapshot yet") from e
    except blobs.BlobTooLarge as e:
        log.error(
            "research dashboard snapshot is over the %d byte cap (size: %s); not served",
            MAX_SNAPSHOT_BYTES,
            e.size if e.size is not None else "unknown",
        )
        raise ApiError(503, "retry_later", "research dashboard snapshot is too large") from e
    except (ClientError, BotoCoreError, OSError) as e:
        code = e.response.get("Error", {}).get("Code") if isinstance(e, ClientError) else None
        log.warning("research dashboard snapshot read failed: %s", code or type(e).__name__)
        raise ApiError(503, "retry_later", "research dashboard store is unavailable") from e
    # The stored bytes as they are, never parsed or re-serialised: viewers get exactly what
    # the lead built and uploaded.
    # no-store: an authorised answer must not stay in a browser or proxy cache.
    return Response(
        content=data, media_type="application/json", headers={"Cache-Control": "no-store"}
    )
