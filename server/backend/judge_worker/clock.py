"""The injectable clock (draft section 2, session.py). Wall time builds every condition
(app.store.iso), monotonic time drives the timers. `wait` is how the main thread blocks on its
inbox, so a test clock can run scheduled work instead of sleeping."""

from __future__ import annotations

import queue
import time
from datetime import UTC, datetime
from typing import Any, Protocol


class Clock(Protocol):
    def wall(self) -> datetime: ...

    def mono(self) -> float: ...

    def sleep(self, seconds: float) -> None: ...

    def wait(self, inbox: queue.Queue, timeout: float) -> Any | None:
        """The next inbox item, or None after `timeout` seconds."""
        ...


class SystemClock:
    def wall(self) -> datetime:
        return datetime.now(UTC)

    def mono(self) -> float:
        return time.monotonic()

    def sleep(self, seconds: float) -> None:
        if seconds > 0:
            time.sleep(seconds)

    def wait(self, inbox: queue.Queue, timeout: float) -> Any | None:
        try:
            return inbox.get(timeout=max(0.0, timeout))
        except queue.Empty:
            return None
