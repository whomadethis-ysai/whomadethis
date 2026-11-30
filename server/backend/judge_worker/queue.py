"""The queue cycle (draft section 3 A): read CONTROL; settle up to 5 pointers whose deadline
passed; unless paused, try up to 10 candidates (deadline at least CLAIM_MARGIN_SEC away, earliest
first) and run the first one claimed. A lease that ends released after a Runner crash or a shell
error is claimed again as 'released' (epoch + 1) while the deadline still allows a claim."""

from __future__ import annotations

from datetime import datetime, timedelta

from app.judge_job import (
    CLAIM_MARGIN_SEC,
    MAX_ATTEMPTS,
    METHOD,
    SUPPORTED_METHODS,
    JobConflict,
    QueuePointer,
    claim_request,
    get_job,
    queue_candidates,
    queue_stale,
    settle_job,
)
from app.store import iso
from judge_worker import ddb, obs
from judge_worker.config import WorkerConfig
from judge_worker.session import Deps, Lease, Session, SessionEnd, read_control

STALE_BATCH = 5
CANDIDATE_BATCH = 10
MAX_RECLAIMS = 2  # per JOB and process: a crash loop ends at job_failed or the claim margin


def job_method(job: dict) -> str:
    """The JOB's Judge method (every frozen JOB names one; V1 when the attribute is absent)."""
    return job.get("method", {}).get("S", METHOD)


def claim_kind(job: dict | None, now: datetime) -> str | None:
    """first (queued) / released (a clean hand-off) / expired (lease ran out, attempts left).
    A JOB whose method this worker does not support is never leased (claim-time allow-list):
    it closes at its deadline like any JOB no worker takes."""
    if job is None or not job.get("worker_expected", {}).get("BOOL", False):
        return None
    if job_method(job) not in SUPPORTED_METHODS:
        return None
    state = job["state"]["S"]
    if state == "queued":
        return "first"
    if state != "running":
        return None
    if job.get("released", {}).get("BOOL", False):
        return "released"
    if (
        job.get("lease_until", {}).get("S", "") < iso(now)
        and int(job.get("attempts", {}).get("N", "0")) < MAX_ATTEMPTS
    ):
        return "expired"
    return None


class Worker:
    def __init__(self, cfg: WorkerConfig, deps: Deps):
        self.cfg, self.deps = cfg, deps
        self.clock = deps.clock
        self.dirty = False  # a work folder was left behind: never claim again in this process
        self.shutdown = False
        self.unknown_methods: set[str] = set()  # job_keys already logged as unknown_method

    def _claim(self, member: str, sid: str, kind: str) -> Lease | None:
        out = ddb.update(
            claim_request(
                member,
                sid,
                kind,  # type: ignore[arg-type]
                me=self.cfg.me,
                now=self.clock.wall(),
                authorization_id=self.cfg.authorization_id,
            ),
            clock=self.clock,
        )
        if not isinstance(out, ddb.Ok) or not out.value:
            return None
        job = out.value
        return Lease(member, sid, int(job["lease_epoch"]["N"]), self.cfg.me, kind, job)

    def settle_stale(self) -> int:
        settled = 0
        for pointer in queue_stale(self.clock.wall(), STALE_BATCH):
            try:
                settle_job(pointer.member, pointer.sid, self.clock.wall())
                settled += 1
            except JobConflict:
                pass  # next cycle
        return settled

    def run_lease(self, lease: Lease) -> SessionEnd:
        end = Session(lease, self.cfg, self.deps).run()
        reclaims = 0
        while end.reclaim and not end.dirty and not self.shutdown and reclaims < MAX_RECLAIMS:
            reclaims += 1
            margin = self.clock.wall() + timedelta(seconds=CLAIM_MARGIN_SEC)
            if lease.job["deadline_at"]["S"] <= iso(margin):
                obs.log("reclaim_too_late", sid=lease.sid)
                break
            again = self._claim(lease.member, lease.sid, "released")
            if again is None:
                obs.log("reclaim_failed", sid=lease.sid)
                break
            lease = again
            self.deps.alive()
            end = Session(lease, self.cfg, self.deps).run()
        if end.dirty:
            self.dirty = True
        return end

    def cycle(self) -> bool:
        """One pass of the loop; True when a session ran."""
        control = read_control()
        self.settle_stale()
        if control.paused or self.cfg.paused_env or self.dirty or self.shutdown:
            return False
        pointers: list[QueuePointer] = queue_candidates(self.clock.wall(), CANDIDATE_BATCH)
        for pointer in pointers:
            job = get_job(pointer.member, pointer.sid)
            if job is not None and job_method(job) not in SUPPORTED_METHODS:
                job_key = job.get("job_key", {}).get("S", pointer.sid)
                if job_key not in self.unknown_methods:
                    self.unknown_methods.add(job_key)
                    obs.log("unknown_method", sid=pointer.sid)
            kind = claim_kind(job, self.clock.wall())
            if kind is None:
                continue
            lease = self._claim(pointer.member, pointer.sid, kind)
            if lease is None:
                continue
            obs.log("claimed", sid=lease.sid, epoch=lease.epoch, kind=kind)
            self.run_lease(lease)
            return True
        return False
