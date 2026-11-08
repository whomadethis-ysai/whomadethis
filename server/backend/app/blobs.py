"""Local stand-in for the S3 data bucket (SPEC 6.2): files under DATA_LOCAL_DIR."""

import json
from pathlib import Path
from typing import Any

from app.config import get_settings
from app.hashing import jcs_bytes


def root() -> Path:
    return Path(get_settings().data_local_dir)


def snapshot_key(member_id: str, sid: str, seq: int, doc_sha256: str) -> str:
    return f"snapshots/{member_id}/{sid}/{seq}-{doc_sha256[:12]}.json"


def event_payload_key(member_id: str, sid: str, seq: int, payload_sha256: str) -> str:
    return f"events/{member_id}/{sid}/{seq}-{payload_sha256[:12]}.json"


def put_json(blob_key: str, value: Any) -> int:
    """Write canonical JSON; same key always gets the same content. Returns size."""
    data = jcs_bytes(value)
    path = root() / blob_key
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(data)
    return len(data)


def get_json(blob_key: str) -> Any:
    return json.loads((root() / blob_key).read_bytes())


def exists(blob_key: str) -> bool:
    return (root() / blob_key).is_file()


AI_TEXT_LIMIT = 64 * 1024


def ai_text_key(member_id: str, sid: str, req_id: str, name: str) -> str:
    return f"blobs/ai/{member_id}/{sid}/{req_id}-{name}.json"


def text_attr(member_id: str, sid: str, req_id: str, name: str, field: str, text: str) -> dict:
    """DynamoDB attributes for an AI text field: inline when small, a local blob
    reference (+ sha256) when its UTF-8 size is over 64 KB (SPEC 5.7 step 7, 6.2)."""
    import hashlib

    data = text.encode("utf-8")
    if len(data) <= AI_TEXT_LIMIT:
        return {field: {"S": text}}
    blob_key = ai_text_key(member_id, sid, req_id, name)
    put_json(blob_key, {field: text})
    return {
        f"{field}_s3_key": {"S": blob_key},
        f"{field}_sha256": {"S": hashlib.sha256(data).hexdigest()},
    }
