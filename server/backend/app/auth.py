"""Bearer token -> member_id (SPEC 5.1)."""

import hashlib
import json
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


@lru_cache
def token_map() -> dict[str, str]:
    s = get_settings()
    if s.tokens_local_json:
        return dict(json.loads(s.tokens_local_json))
    if s.app_env == "local":
        return {token_hash(t): m for t, m in DEV_TOKENS.items()}
    return {}


def current_member(request: Request) -> str:
    header = request.headers.get("authorization", "")
    scheme, _, token = header.partition(" ")
    if scheme.lower() != "bearer" or not token.strip():
        raise ApiError(401, "unauthorized", "missing bearer token")
    member = token_map().get(token_hash(token.strip()))
    if member is None:
        raise ApiError(401, "unauthorized", "invalid token")
    return member
