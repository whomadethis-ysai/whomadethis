"""A stand-in for judge_worker/bottom_up/adapter.py that fails on purpose (tests only).

The Node Runner starts it exactly like the adapter (`python -I -B <this file> build|validate`,
environment PATH only), so its settings sit next to it: a test copies this file into an empty
folder (install()) and writes there

  real   the path of the real adapter.py, which every call that does not fail runs (execv)
  mode   "<op>:<how>", e.g. "validate:exit1". <how> is one of
           exit1   exit 1 with empty stdout (an uncaught exception, an OOM kill seen as a status)
           kill    SIGKILL itself (a signal kill)
           sleep   sleep 600 s (the Runner's timeout kills it)
  once   if present, only the first matching call fails (O_EXCL marker `fired`); later ones run
         the real adapter

No participant text is read or written here.
"""

import os
import signal
import sys
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent


def install(folder: Path, real: Path, mode: str, *, once: bool = False) -> Path:
    """Copy this file into `folder` with its settings; returns the path to give the Runner."""
    folder.mkdir(parents=True, exist_ok=True)
    target = folder / "adapter.py"
    target.write_bytes(Path(__file__).read_bytes())
    (folder / "real").write_text(str(real))
    (folder / "mode").write_text(mode)
    if once:
        (folder / "once").write_text("")
    return target


def _should_fail(op: str) -> str | None:
    want, _, how = (HERE / "mode").read_text().strip().partition(":")
    if op != want:
        return None
    if (HERE / "once").exists():
        try:
            os.close(os.open(HERE / "fired", os.O_CREAT | os.O_EXCL | os.O_WRONLY))
        except FileExistsError:
            return None
    return how


def main() -> None:
    op = sys.argv[1] if len(sys.argv) == 2 else ""
    how = _should_fail(op)
    if how == "exit1":
        sys.stdin.buffer.read()
        raise SystemExit(1)
    if how == "kill":
        os.kill(os.getpid(), signal.SIGKILL)
    if how == "sleep":
        time.sleep(600)
        raise SystemExit(1)
    real = (HERE / "real").read_text().strip()
    os.execv(sys.executable, [sys.executable, "-I", "-B", real, op])


if __name__ == "__main__":
    main()
