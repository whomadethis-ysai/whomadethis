"""One JSON line per event. The session id is the only participant reference: no member id
(CloudWatch logs outlive a withdrawal), no text, request or answer (server/AGENTS.md)."""

from __future__ import annotations

import json
import sys
import threading
from collections.abc import Callable
from datetime import UTC, datetime
from typing import Any

# Keys that would carry a participant id or content; dropped, never written.
FORBIDDEN = frozenset(
    {"member", "member_id", "text", "body", "request", "receipt", "judgment", "projection"}
)
_lock = threading.Lock()
_sink: Callable[[str], None] = lambda line: print(line, file=sys.stdout, flush=True)  # noqa: E731


def set_sink(sink: Callable[[str], None]) -> Callable[[str], None]:
    """Replace the line sink (tests); returns the previous one."""
    global _sink
    previous, _sink = _sink, sink
    return previous


def log(event: str, **fields: Any) -> dict:
    record: dict[str, Any] = {"ts": datetime.now(UTC).isoformat(timespec="milliseconds")}
    record["event"] = event
    dropped = sorted(k for k in fields if k in FORBIDDEN)
    record.update({k: v for k, v in fields.items() if k not in FORBIDDEN})
    if dropped:
        record["dropped_fields"] = dropped
    line = json.dumps(record, ensure_ascii=False, default=str, sort_keys=False)
    with _lock:
        _sink(line)
    return record


def alarm(kind: str, **fields: Any) -> dict:
    """An event the CloudWatch metric filter turns into an alarm (draft section 8)."""
    return log("alarm", kind=kind, **fields)


class Heartbeat:
    """worker_heartbeat(git_sha) at most every `every` seconds of the injected monotonic clock."""

    def __init__(self, git_sha: str, mono: Callable[[], float], every: float = 60.0):
        self.git_sha, self.mono, self.every = git_sha, mono, every
        self.last: float | None = None

    def tick(self) -> bool:
        now = self.mono()
        if self.last is not None and now - self.last < self.every:
            return False
        self.last = now
        log("worker_heartbeat", git_sha=self.git_sha)
        return True
