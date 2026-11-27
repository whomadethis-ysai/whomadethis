"""Worker settings from the environment, checked against app.judge_job before anything runs.

A value the shell and the server builders both use (lease, margins, budget) is defined once in
app.judge_job; an environment override that differs refuses the start instead of drifting.
The billable transport needs three things at once: JUDGE_AUTHORIZATION_ID,
COWRITE_JUDGE_BILLABLE_TRANSPORT=explicitly-approved and a verified price card for both models.
The fake transport is local only (APP_ENV=local).
"""

from __future__ import annotations

import json
import os
import socket
import uuid
from dataclasses import dataclass, field
from decimal import Decimal
from pathlib import Path

from app import judge_job
from app.config import REPO_ROOT, get_settings
from scripts import judge_converse, publish_judge

TRANSPORTS = ("fake", "bedrock")
BILLABLE_FLAG = "explicitly-approved"
# model_key -> (modelId, region): the one allow-list (scripts.judge_converse.MODELS) seen by key.
MODEL_BY_KEY: dict[str, tuple[str, str]] = dict(publish_judge.MODELS)
# The Runner's fixed inference settings (Node DEFAULT_SETTINGS; any other value is refused).
RUNNER_SETTINGS = {"temperature": 0, "max_tokens": 2048, "timeout_ms": 60_000}
# Local/mock runs only: the Runner's provisional example cards (never used for the paid mode).
MOCK_PRICES = [
    {
        "model_id": model_id,
        "region": region,
        "input_usd_per_million": price_in,
        "output_usd_per_million": price_out,
        "version": "worker-mock-v1",
        "source": "synthetic mock price; not an AWS price",
        "source_url": "https://example.invalid/",
        "configured_on": "2026-11-27",
        "official_effective_date": None,
        "verified_on": None,
        "status": "provisional",
    }
    for model_id, region, price_in, price_out in (
        ("global.amazon.nova-2-lite-v1:0", "ap-northeast-2", "0.30", "2.50"),
        ("deepseek.v3.2", "us-east-1", "0.62", "1.85"),
    )
]
# Constants an environment variable may restate but never change (name -> judge_job value).
PINNED = {
    "JUDGE_LEASE_SEC": judge_job.LEASE_SEC,
    "JUDGE_MAX_ATTEMPTS": judge_job.MAX_ATTEMPTS,
    "JUDGE_CALL_MARGIN_SEC": judge_job.CALL_MARGIN_SEC,
    "JUDGE_CLAIM_MARGIN_SEC": judge_job.CLAIM_MARGIN_SEC,
    "JUDGE_STOP_MARGIN_SEC": judge_job.STOP_MARGIN_SEC,
    "JUDGE_PUBLISH_MARGIN_SEC": judge_job.PUBLISH_MARGIN_SEC,
    "JUDGE_SLOT_MAX_TRIES": judge_job.SLOT_MAX_TRIES,
}


class ConfigError(ValueError):
    """The worker refuses to start (message names the setting, never a secret)."""


def check_models() -> None:
    """The allow-lists agree: every key's (modelId, region) is in judge_converse.MODELS and the
    keys are app.judge_job.MODEL_KEYS. Nothing else is ever invoked (draft 3, model rule)."""
    if set(MODEL_BY_KEY) != set(judge_job.MODEL_KEYS):
        raise ConfigError("Judge model keys differ from app.judge_job.MODEL_KEYS")
    pairs = {model_id: region for model_id, region in MODEL_BY_KEY.values()}
    if pairs != judge_converse.MODELS:
        raise ConfigError("Judge model allow-lists differ (publish_judge vs judge_converse)")


def _price_ok(card: dict, model_id: str, region: str, *, verified: bool) -> bool:
    return (
        card.get("model_id") == model_id
        and card.get("region") == region
        and (not verified or (card.get("status") == "verified" and bool(card.get("verified_on"))))
    )


def check_prices(prices: list[dict], *, verified: bool) -> None:
    for model_id, region in MODEL_BY_KEY.values():
        if sum(_price_ok(c, model_id, region, verified=verified) for c in prices) != 1:
            kind = "verified " if verified else ""
            raise ConfigError(f"need exactly one {kind}price card for {model_id}")


@dataclass
class WorkerConfig:
    app_env: str
    transport: str
    me: str
    authorization_id: str
    bundle: Path
    work_root: Path
    prices: list[dict]
    git_sha: str
    paused_env: bool = False
    daily_cap_usd: Decimal = judge_job.DAILY_CAP_USD
    session_budget_usd: Decimal = judge_job.SESSION_BUDGET_USD
    extra: dict = field(default_factory=dict)

    @property
    def runner_mode(self) -> str:
        """The Node mode that goes with the transport: mock answers never claim a real model."""
        return "bedrock" if self.transport == "bedrock" else "mock"


def load(env: dict[str, str] | None = None) -> WorkerConfig:
    """Read and check the worker settings (ConfigError refuses the start)."""
    env = dict(os.environ if env is None else env)
    settings = get_settings()
    check_models()
    for name, value in PINNED.items():
        if name in env and env[name] != str(value):
            raise ConfigError(f"{name} differs from app.judge_job ({value})")
    app_env = settings.app_env
    transport = env.get("JUDGE_TRANSPORT", "fake" if app_env == "local" else "bedrock")
    if transport not in TRANSPORTS:
        raise ConfigError("JUDGE_TRANSPORT is fake or bedrock")
    if transport == "fake" and app_env != "local":
        raise ConfigError("the fake transport is local only (APP_ENV=local)")
    if app_env not in ("local", "study"):
        raise ConfigError("the Judge worker runs only in local and study")
    if not settings.judge_disclosure_enabled:
        # validate_entry refuses every publication without it: each lease would end job_failed.
        raise ConfigError("JUDGE_DISCLOSURE_ENABLED must be true (publish_judge.validate_entry)")
    authorization_id = env.get("JUDGE_AUTHORIZATION_ID", "")
    if transport == "bedrock":
        if not authorization_id:
            raise ConfigError("JUDGE_AUTHORIZATION_ID is required for the billable transport")
        if env.get("COWRITE_JUDGE_BILLABLE_TRANSPORT") != BILLABLE_FLAG:
            raise ConfigError("COWRITE_JUDGE_BILLABLE_TRANSPORT is not explicitly-approved")
        path = env.get("JUDGE_PRICES_FILE")
        if not path:
            raise ConfigError("JUDGE_PRICES_FILE (verified price cards) is required")
        prices = json.loads(Path(path).read_text(encoding="utf-8"))
        check_prices(prices, verified=True)
    else:
        authorization_id = authorization_id or "local-fake"
        prices = MOCK_PRICES
        check_prices(prices, verified=False)
    cap = judge_job.usd(env.get("JUDGE_DAILY_CAP_USD", str(judge_job.DAILY_CAP_USD)))
    if cap > judge_job.DAILY_CAP_USD:
        raise ConfigError(f"JUDGE_DAILY_CAP_USD above {judge_job.DAILY_CAP_USD}")
    me = env.get("JUDGE_WORKER_ID") or f"{socket.gethostname()[:40]}-{uuid.uuid4().hex[:8]}"
    return WorkerConfig(
        app_env=app_env,
        transport=transport,
        me=me,
        authorization_id=authorization_id,
        bundle=Path(
            env.get("JUDGE_WORKER_BUNDLE", REPO_ROOT / "editor/dist/judge-worker-entry.mjs")
        ),
        work_root=Path(env.get("JUDGE_WORK_ROOT", "/tmp/judge")),
        prices=prices,
        git_sha=settings.git_sha,
        paused_env=env.get("JUDGE_WORKER_PAUSED", "") in ("1", "true"),
        daily_cap_usd=cap,
    )
