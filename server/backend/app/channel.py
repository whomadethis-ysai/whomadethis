"""Which deployed site a request comes from (SPEC 5.2 "채널").

Preview builds of a variant (git branch `preview/<variant>/<version>`) are served at
/p/<variant>/<version>/ on the same site as the main build (/v/<variant>/). Both call the same
API, so the page's address (Referer; the site sends it in full for same-origin requests,
`Referrer-Policy: same-origin`) tells them apart. A session remembers the channel it was
created in, and pages of another channel cannot open it: two different builds of the SDK must
not write into one session's records. This is a guard against mistakes, not a security
boundary (page code can change its own Referer).
"""

import re
from contextvars import ContextVar
from urllib.parse import urlsplit

MAIN = "main"
VARIANT_PART = r"(?:_template|[a-z][a-z0-9]*(?:-[a-z0-9]+)+)"
VERSION_PART = r"[a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])?"
_PREVIEW_PATH = re.compile(rf"^/p/(?P<variant>{VARIANT_PART})/(?P<version>{VERSION_PART})(?:/|$)")
_CHANNEL = re.compile(rf"^preview:(?P<variant>{VARIANT_PART})/(?P<version>{VERSION_PART})$")

_request_channel: ContextVar[str | None] = ContextVar("request_channel", default=None)


def from_referer(referer: str | None) -> str:
    """`preview:<variant>/<version>` for a page under /p/<variant>/<version>/, else `main`."""
    if not referer:
        return MAIN
    m = _PREVIEW_PATH.match(urlsplit(referer).path)
    return f"preview:{m['variant']}/{m['version']}" if m else MAIN


def preview_of(channel: str) -> tuple[str, str] | None:
    """(variant, version) of a preview channel, None for `main`."""
    m = _CHANNEL.match(channel)
    return (m["variant"], m["version"]) if m else None


def set_request_channel(channel: str | None):
    return _request_channel.set(channel)


def reset_request_channel(token) -> None:
    _request_channel.reset(token)


def request_channel() -> str | None:
    """This request's channel; None outside a request (scripts), where nothing is checked."""
    return _request_channel.get()


def session_channel(meta: dict) -> str:
    """Sessions made before channels existed belong to `main`."""
    return meta.get("channel", {}).get("S", MAIN)
