"""One JSON line per event. The session id is the only participant reference: no member id
(CloudWatch logs outlive a withdrawal), no text, request or answer (server/AGENTS.md)."""

from __future__ import annotations

import json
import os
import sys
import threading
from collections.abc import Callable
from datetime import UTC, datetime
from pathlib import Path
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


# The container health check (taskdef.judge-worker.template.json) reads this file's mtime: each
# worker task is judged on its own heartbeat, so with several workers ECS replaces only the one
# that stopped beating (the log alarm sums every worker's lines). Outside JUDGE_WORK_ROOT, which
# is emptied at boot. #104: more than one worker for a study session.
HEARTBEAT_FILE = Path("/tmp/judge-heartbeat")


class Heartbeat:
    """worker_heartbeat(git_sha) at most every `every` seconds of the injected monotonic clock,
    and the heartbeat file's mtime touched on every beat when `file` is given."""

    def __init__(
        self,
        git_sha: str,
        mono: Callable[[], float],
        every: float = 60.0,
        file: Path | None = None,
    ):
        self.git_sha, self.mono, self.every, self.file = git_sha, mono, every, file
        self.last: float | None = None

    def tick(self) -> bool:
        now = self.mono()
        if self.last is not None and now - self.last < self.every:
            return False
        self.last = now
        log("worker_heartbeat", git_sha=self.git_sha)
        if self.file is not None:
            try:
                self.file.touch()
                os.utime(self.file)
            except OSError as e:
                # The health check then fails and ECS replaces this task: say why first.
                alarm("heartbeat_file", error=type(e).__name__)
        return True
