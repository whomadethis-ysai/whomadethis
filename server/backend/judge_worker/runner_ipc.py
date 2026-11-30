"""The Node child (#95, judge-worker-ipc-v1), ported from tests/test_judge_worker_ipc.py
_start/_drive without the test-only parts.

One spawn per lease (enforced: a second spawn raises). stdout is IPC only: a reader thread turns
each LF-terminated line into a RunnerMessage on the session inbox, after the frame checks (at most
1,000,000 bytes, UTF-8, a JSON object, op in invoke/record/result); the first violation kills the
child and is reported in RunnerExit. stderr keeps its first 4 KiB, from which only the fixed
`judge worker: <code>` diagnostic is read (never request or answer text). Every write goes
through one writer lock.
"""

from __future__ import annotations

import json
import os
import re
import subprocess
import sys
import threading
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Protocol

PROTOCOL = "judge-worker-ipc-v1"
MAX_MESSAGE_BYTES = 1_000_000
STDERR_BYTES = 4096
OPS = frozenset({"invoke", "record", "result"})
DIAGNOSTIC = re.compile(rb"^judge worker: ([a-z_]{1,40})\n")
# The vendored B0/B6 adapter the Runner spawns for a B6 JOB (`python -I -B adapter.py <op>`, the
# Node tools/bottom-up-adapter.ts): this shell's own interpreter, so the image's venv and PyYAML.
B6_ADAPTER = Path(__file__).resolve().parent / "bottom_up" / "adapter.py"


def runner_env() -> dict[str, str]:
    """The Node child's environment: the shell's, plus where the B6 adapter and its Python are."""
    return {**os.environ, "JUDGE_B6_PYTHON": sys.executable, "JUDGE_B6_ADAPTER": str(B6_ADAPTER)}


@dataclass(frozen=True)
class RunnerMessage:
    message: dict


@dataclass(frozen=True)
class RunnerExit:
    code: int | None
    diagnostic: str | None = None
    violation: str | None = None


class Runner(Protocol):
    def spawn(self, start: dict) -> None: ...

    def send(self, message: dict) -> None: ...

    def kill(self) -> None: ...

    def close(self) -> None: ...


def frame(message: dict) -> bytes:
    return (json.dumps(message, ensure_ascii=False) + "\n").encode()


class NodeRunner:
    def __init__(
        self,
        bundle: Path,
        post: Callable[[Any], None],
        *,
        argv: Sequence[str] | None = None,
    ):
        self.argv = list(argv) if argv is not None else ["node", str(bundle)]
        self.post = post
        self.child: subprocess.Popen | None = None
        self._spawned = False
        self._write = threading.Lock()
        self._stderr = bytearray()
        self._threads: list[threading.Thread] = []

    def spawn(self, start: dict) -> None:
        if self._spawned:
            raise RuntimeError("one Runner spawn per lease")
        self._spawned = True
        self.child = subprocess.Popen(
            self.argv,
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            env=runner_env(),
        )
        self._threads = [
            threading.Thread(target=self._read_stderr, daemon=True),
            threading.Thread(target=self._read_stdout, daemon=True),
        ]
        for thread in self._threads:
            thread.start()
        self.send(start)

    def send(self, message: dict) -> None:
        child = self.child
        if child is None or child.stdin is None:
            return
        data = frame(message)
        with self._write:
            try:
                child.stdin.write(data)
                child.stdin.flush()
            except BrokenPipeError, OSError, ValueError:
                pass  # the child is gone; its exit reaches the inbox from the reader

    def _read_stderr(self) -> None:
        assert self.child and self.child.stderr
        for chunk in iter(lambda: self.child.stderr.read(1024), b""):  # type: ignore[union-attr]
            room = STDERR_BYTES - len(self._stderr)
            if room > 0:
                self._stderr.extend(chunk[:room])

    def diagnostic(self) -> str | None:
        found = DIAGNOSTIC.match(bytes(self._stderr))
        return found.group(1).decode() if found else None

    def _read_stdout(self) -> None:
        assert self.child and self.child.stdout
        violation = None
        while True:
            line = self.child.stdout.readline(MAX_MESSAGE_BYTES + 2)
            if not line:
                break
            if not line.endswith(b"\n") or len(line) - 1 > MAX_MESSAGE_BYTES:
                violation = "message_size" if len(line) > MAX_MESSAGE_BYTES else "partial_line"
                break
            try:
                message = json.loads(line[:-1].decode("utf-8"))
            except UnicodeDecodeError, ValueError:
                violation = "invalid_json"
                break
            if not isinstance(message, dict) or message.get("op") not in OPS:
                violation = "unknown_op"
                break
            self.post(RunnerMessage(message))
        if violation:
            self.kill()
        code = self.child.wait()
        if self._threads:
            self._threads[0].join(timeout=2)
        self.post(RunnerExit(code, self.diagnostic(), violation))

    def kill(self) -> None:
        if self.child is not None and self.child.poll() is None:
            try:
                self.child.kill()
            except OSError:
                pass

    def close(self, timeout: float = 5.0) -> None:
        """After the result the child exits by itself; anything still running is killed."""
        if self.child is None:
            return
        try:
            self.child.wait(timeout=timeout)
        except subprocess.TimeoutExpired:
            self.kill()
            self.child.wait(timeout=timeout)
        for thread in self._threads:
            thread.join(timeout=timeout)
        for pipe in (self.child.stdin, self.child.stdout, self.child.stderr):
            try:
                if pipe:
                    pipe.close()
            except OSError:
                pass
