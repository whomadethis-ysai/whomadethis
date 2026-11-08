"""Hashes from the shared contract (SPEC 7.1)."""

import hashlib
from typing import Any

import rfc8785


def jcs_bytes(value: Any) -> bytes:
    return rfc8785.dumps(value)


def json_sha256(value: Any) -> str:
    return hashlib.sha256(jcs_bytes(value)).hexdigest()


def str_sha256(value: str) -> str:
    return hashlib.sha256(value.encode("utf-8")).hexdigest()


def event_content_sha256(event: dict) -> str:
    keys = ("event_id", "session_id", "seq", "ts", "type", "payload")
    return json_sha256({k: event[k] for k in keys})


INITIAL_DOC = {"type": "doc", "content": [{"type": "paragraph"}]}
