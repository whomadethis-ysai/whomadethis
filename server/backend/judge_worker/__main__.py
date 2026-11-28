"""python -m judge_worker [--once | --check]

Checks the settings (judge_worker.config), removes what an earlier process left under the work
root (/tmp/judge), warns when this clock and DynamoDB's Date header differ by more than 2 s, and
runs the queue loop every 5 s. The process heartbeat (worker_heartbeat, at most once a minute)
beats in that loop and on every session tick, so a long lease keeps it going. SIGTERM stops new
claims at once and moves the running session's stop to min(D-22, SIGTERM + 90 s) (decision 6).
--once runs a single cycle (rehearsal, tests). --check only checks the settings (including the
verified price file) and exits 0 or 2 without any AWS call: the lead's deploy script runs it in
the built image with the rendered task definition's environment before registering it.
"""

from __future__ import annotations

import argparse
import shutil
import signal
import sys
import threading
from email.utils import parsedate_to_datetime
from pathlib import Path

from app.judge_job import MODEL_KEYS
from app.store import get_client
from judge_worker import config as worker_config
from judge_worker import obs
from judge_worker.calls import ThreadExecutor
from judge_worker.clock import Clock, SystemClock
from judge_worker.queue import Worker
from judge_worker.runner_ipc import NodeRunner
from judge_worker.session import Deps
from judge_worker.transport import make_transport

CYCLE_SEC = 5.0
CLOCK_SKEW_SEC = 2.0


def clean_work_root(root: Path) -> bool:
    """Remove every leftover export (participant text) under the work root. False if any stays:
    the worker then refuses to claim."""
    if not root.exists():
        root.mkdir(parents=True, exist_ok=True)
        return True
    for child in root.iterdir():
        if child.is_dir() and not child.is_symlink():
            shutil.rmtree(child, ignore_errors=True)
        else:
            child.unlink(missing_ok=True)
    left = any(root.iterdir())
    if left:
        obs.alarm("work_root_left")
    return not left


def check_clock(clock: Clock) -> float | None:
    """Seconds between this clock and DynamoDB's Date header (warning above 2 s)."""
    try:
        meta = get_client().list_tables(Limit=1)["ResponseMetadata"]
        server = parsedate_to_datetime(meta["HTTPHeaders"]["date"])
    except Exception:  # noqa: BLE001 - only a warning
        return None
    skew = abs((clock.wall() - server).total_seconds())
    if skew > CLOCK_SKEW_SEC:
        obs.log("clock_skew", seconds=round(skew, 3))
    return skew


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--once", action="store_true", help="run one queue cycle and exit")
    mode.add_argument(
        "--check", action="store_true", help="check the settings only (no AWS call) and exit"
    )
    args = parser.parse_args(argv)
    try:
        cfg = worker_config.load()
    except (worker_config.ConfigError, ValueError, OSError) as exc:
        print(f"judge worker: refused to start: {exc}", file=sys.stderr)
        return 2
    if args.check:
        obs.log(
            "config_ok",
            app_env=cfg.app_env,
            transport=cfg.transport,
            paused_env=cfg.paused_env,
            git_sha=cfg.git_sha,
        )
        return 0
    clock = SystemClock()
    sigterm: dict[str, float] = {}
    wake = threading.Event()

    def on_sigterm(_signum, _frame):
        sigterm.setdefault("at", clock.mono())
        worker.shutdown = True
        wake.set()

    heartbeat = obs.Heartbeat(cfg.git_sha, clock.mono, file=obs.HEARTBEAT_FILE)
    deps = Deps(
        clock=clock,
        transport=make_transport(cfg.transport),
        runner_factory=lambda post: NodeRunner(cfg.bundle, post),
        executor_factory=lambda: ThreadExecutor(len(MODEL_KEYS) * cfg.per_model_concurrency),
        exporter=_export_session,
        sigterm=lambda: sigterm.get("at"),
        alive=heartbeat.tick,
    )
    worker = Worker(cfg, deps)
    worker.dirty = not clean_work_root(cfg.work_root)
    signal.signal(signal.SIGTERM, on_sigterm)
    check_clock(clock)
    obs.log("worker_start", transport=cfg.transport, git_sha=cfg.git_sha)
    while not worker.shutdown:
        heartbeat.tick()
        ran = worker.cycle()
        if args.once:
            break
        if not ran:
            wake.wait(CYCLE_SEC)
    obs.log("worker_stop")
    return 0


def _export_session(out: Path, member: str, sid: str):
    from scripts.export import export_session

    return export_session(out, member, sid)


if __name__ == "__main__":
    raise SystemExit(main())
