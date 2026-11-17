"""Bearer token -> member_id (SPEC 5.1)."""

import hashlib
import json
import threading
import time
from functools import lru_cache

from fastapi import Request

from app.config import get_settings
from app.errors import ApiError

# Local-only test tokens (never valid outside APP_ENV=local).
DEV_TOKENS = {
    "dev-member1": "member1",
    "dev-member2": "member2",
    "dev-member3": "member3",
    "dev-member4": "member4",
    "dev-lead": "lead",
}


def token_hash(token: str) -> str:
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


SSM_TTL_SEC = 300
_ssm_lock = threading.Lock()
_ssm_cache: tuple[float, dict[str, str]] | None = None


@lru_cache
def _static_map() -> dict[str, str] | None:
    s = get_settings()
    if s.tokens_local_json:
        return dict(json.loads(s.tokens_local_json))
    if s.is_local:
        return {token_hash(t): m for t, m in DEV_TOKENS.items()}
    return None


def _parse_ssm(value: str) -> dict[str, str]:
    data = json.loads(value)
    if not isinstance(data, dict) or not all(
        isinstance(k, str) and isinstance(v, str) for k, v in data.items()
    ):
        raise ValueError("token map must be a JSON object of strings")
    return data


def _ssm_map() -> dict[str, str]:
    """SSM SecureString {"<sha256>": "<member_id>"}, cached 5 minutes (SPEC 5.1).

    A read failure is a 503, never an empty map: the server must not quietly reject
    every member because SSM blinked.
    """
    global _ssm_cache
    now = time.monotonic()
    with _ssm_lock:
        if _ssm_cache and now - _ssm_cache[0] < SSM_TTL_SEC:
            return _ssm_cache[1]
        name = get_settings().tokens_param_name
        if not name:
            raise ApiError(503, "retry_later", "token store is not configured")
        from app.aws import client

        try:
            value = client("ssm").get_parameter(Name=name, WithDecryption=True)["Parameter"][
                "Value"
            ]
            mapping = _parse_ssm(value)
        except Exception as e:
            raise ApiError(503, "retry_later", "token store is unavailable") from e
        _ssm_cache = (now, mapping)
        return mapping


def token_map() -> dict[str, str]:
    static = _static_map()
    return static if static is not None else _ssm_map()


def clear_token_cache() -> None:
    global _ssm_cache
    _static_map.cache_clear()
    with _ssm_lock:
        _ssm_cache = None


def current_member(request: Request) -> str:
    header = request.headers.get("authorization", "")
    scheme, _, token = header.partition(" ")
    if scheme.lower() != "bearer" or not token.strip():
        raise ApiError(401, "unauthorized", "missing bearer token")
    member = token_map().get(token_hash(token.strip()))
    if member is None:
        raise ApiError(401, "unauthorized", "invalid token")
    return member
