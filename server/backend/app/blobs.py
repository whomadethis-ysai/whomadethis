"""Blob store (SPEC 6.2): the S3 data bucket when DATA_BUCKET is set, otherwise files under
DATA_LOCAL_DIR. Keys are the same in both."""

import json
import os
from collections.abc import Iterator
from pathlib import Path
from typing import Any

from app.config import get_settings
from app.hashing import jcs_bytes


def root() -> Path:
    return Path(get_settings().data_local_dir)


def _bucket() -> str | None:
    return get_settings().data_bucket or None


def _s3():
    from app.aws import client

    return client("s3")


def snapshot_key(member_id: str, sid: str, seq: int, doc_sha256: str) -> str:
    return f"snapshots/{member_id}/{sid}/{seq}-{doc_sha256[:12]}.json"


def event_payload_key(member_id: str, sid: str, seq: int, payload_sha256: str) -> str:
    # Under blobs/ like the AI texts, so the task role's blobs/* grant covers it (SPEC 6.2).
    # Older local records keep their stored events/... key, which reads still follow.
    return f"blobs/events/{member_id}/{sid}/{seq}-{payload_sha256[:12]}.json"


def put_json(blob_key: str, value: Any) -> int:
    """Write canonical JSON; same key always gets the same content. Returns size."""
    data = jcs_bytes(value)
    if bucket := _bucket():
        _s3().put_object(Bucket=bucket, Key=blob_key, Body=data, ContentType="application/json")
        return len(data)
    path = root() / blob_key
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(data)
    return len(data)


def put_json_new(blob_key: str, value: Any) -> bool:
    """Write canonical JSON only if nothing is stored under the key yet (S3 `IfNoneMatch='*'`,
    locally an exclusive create). True when this call wrote it, False when the key already
    existed (the stored bytes are left as they were; the caller compares them if it cares).
    For write-once records such as the Judge worker's raw answers (contract 2.29.0)."""
    data = jcs_bytes(value)
    if bucket := _bucket():
        s3 = _s3()
        try:
            s3.put_object(
                Bucket=bucket,
                Key=blob_key,
                Body=data,
                ContentType="application/json",
                IfNoneMatch="*",
            )
        except s3.exceptions.ClientError as e:
            if e.response.get("Error", {}).get("Code") in ("PreconditionFailed", "412"):
                return False
            raise
        return True
    path = root() / blob_key
    path.parent.mkdir(parents=True, exist_ok=True)
    try:
        with path.open("xb") as f:
            f.write(data)
    except FileExistsError:
        return False
    return True


def get_json(blob_key: str) -> Any:
    if bucket := _bucket():
        return json.loads(_s3().get_object(Bucket=bucket, Key=blob_key)["Body"].read())
    return json.loads((root() / blob_key).read_bytes())


class BlobNotFound(Exception):
    """read_bytes: no such blob. `reason` is the storage error code (metadata only)."""

    def __init__(self, reason: str):
        super().__init__(reason)
        self.reason = reason


class BlobTooLarge(Exception):
    """read_bytes: the blob is over the caller's cap and was not loaded. `size` is its size
    in bytes when the store reported one, else None."""

    def __init__(self, size: int | None):
        super().__init__(f"{size} bytes")
        self.size = size


# Without s3:ListBucket (the task role has none) a missing key reads as AccessDenied.
_MISSING_CODES = ("NoSuchKey", "404", "NotFound", "AccessDenied", "403")


def read_bytes(blob_key: str, max_bytes: int) -> bytes:
    """The stored bytes as they are (no parsing), at most max_bytes of them.

    Raises BlobNotFound when the blob is missing (S3: NoSuchKey, or AccessDenied for the
    reason above) and BlobTooLarge when it is over max_bytes: the size is checked before the
    body is read, and the read itself stops one byte past the cap, so an oversized blob is
    never loaded. Any other storage error (botocore's, OSError) is left to the caller.
    Read only."""
    if bucket := _bucket():
        s3 = _s3()
        try:
            obj = s3.get_object(Bucket=bucket, Key=blob_key)
        except s3.exceptions.ClientError as e:
            code = e.response.get("Error", {}).get("Code", "")
            if code in _MISSING_CODES:
                raise BlobNotFound(code) from e
            raise
        body = obj["Body"]
        try:
            size = obj.get("ContentLength")
            if size is not None and size > max_bytes:
                raise BlobTooLarge(size)
            data = body.read(max_bytes + 1)
        finally:
            body.close()
        if len(data) > max_bytes:
            raise BlobTooLarge(None)
        return data
    path = root() / blob_key
    try:
        with path.open("rb") as f:
            size = os.fstat(f.fileno()).st_size
            if size > max_bytes:
                raise BlobTooLarge(size)
            data = f.read(max_bytes + 1)
    except (FileNotFoundError, IsADirectoryError, NotADirectoryError) as e:
        raise BlobNotFound(type(e).__name__) from e
    if len(data) > max_bytes:
        raise BlobTooLarge(None)
    return data


def location() -> str:
    """Where blobs live, for reports: `s3://<bucket>` or `local <dir>`."""
    if bucket := _bucket():
        return f"s3://{bucket}"
    return f"local {root()}"


def list_keys(prefixes: tuple[str, ...]) -> Iterator[str]:
    """Every *.json blob key under the given prefixes, in the store DATA_BUCKET selects.
    S3 needs s3:ListBucket (the lead's credentials; the task role has none). Read only."""
    if bucket := _bucket():
        pages = _s3().get_paginator("list_objects_v2")
        for prefix in prefixes:
            for page in pages.paginate(Bucket=bucket, Prefix=prefix):
                for obj in page.get("Contents", []):
                    if obj["Key"].endswith(".json"):
                        yield obj["Key"]
        return
    base = root()
    for prefix in prefixes:
        folder = base / prefix
        if folder.is_dir():
            for path in sorted(folder.rglob("*.json")):
                yield path.relative_to(base).as_posix()


def exists(blob_key: str) -> bool:
    if bucket := _bucket():
        s3 = _s3()
        try:
            s3.head_object(Bucket=bucket, Key=blob_key)
        except s3.exceptions.ClientError as e:
            if e.response.get("Error", {}).get("Code") in ("404", "NoSuchKey", "NotFound"):
                return False
            raise
        return True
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
