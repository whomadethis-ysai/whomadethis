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
import re
import socket
import uuid
from dataclasses import dataclass, field
from datetime import date
from decimal import Decimal
from pathlib import Path

from app import judge_job
from app.config import REPO_ROOT, get_settings
from scripts import judge_converse, publish_judge

TRANSPORTS = ("fake", "bedrock")
# The fake transport's mock answer (JUDGE_FAKE_ANSWER, local only): plain JSON or one ```json
# fence (transport.FAKE_ANSWERS).
FAKE_ANSWERS = ("plain", "fenced")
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


# Node validatePriceCards (editor-sdk src/offline/judge-cost.ts): a nonnegative decimal with at
# most 6 places, and a calendar date YYYY-MM-DD for configured_on, official_effective_date and
# verified_on (both sides check the same format).
PRICE_DECIMAL = re.compile(r"[0-9]+(?:\.[0-9]{1,6})?")
PRICE_DATE = re.compile(r"([0-9]{4})-([0-9]{2})-([0-9]{2})")
PRICE_STATUSES = ("provisional", "verified")


def _price_date(value: object) -> bool:
    match = PRICE_DATE.fullmatch(value) if isinstance(value, str) else None
    if match is None:
        return False
    try:
        date(*map(int, match.groups()))
    except ValueError:
        return False
    return True


def _check_price_card(card: object) -> str | None:
    """Why the Runner (validatePriceCards) would refuse this card, or None."""
    if not isinstance(card, dict):
        return "not an object"
    for name in ("input_usd_per_million", "output_usd_per_million"):
        value = card.get(name)
        if not isinstance(value, str) or not PRICE_DECIMAL.fullmatch(value):
            return f"{name} is not a nonnegative decimal string (at most 6 places)"
    for name in ("version", "model_id", "region", "source", "source_url"):
        if not isinstance(card.get(name), str) or not card[name]:
            return f"{name} is missing"
    if not _price_date(card.get("configured_on")):
        return "configured_on is not a YYYY-MM-DD date"
    if card.get("status") not in PRICE_STATUSES:
        return "status is provisional or verified"
    for name in ("official_effective_date", "verified_on"):
        if name not in card:
            return f"{name} is missing (null when not known)"
        value = card[name]
        if card["status"] == "verified" and value is None:
            return f"a verified card needs {name}"
        if value is not None and not _price_date(value):
            return f"{name} is not a YYYY-MM-DD date"
    return None


def check_prices(prices: object, *, verified: bool) -> None:
    """The price cards the Runner gets in `start`: every card passes the Runner's own check
    (validatePriceCards), one card per (model, region) and exactly one per Judge model (two in
    all), verified for the billable transport. What the Runner refuses fails `--check` here."""
    if not isinstance(prices, list):
        raise ConfigError("price cards are a JSON list")
    seen: set[tuple] = set()
    for card in prices:
        problem = _check_price_card(card)
        if problem is not None:
            raise ConfigError(f"invalid price card: {problem}")
        ident = (card["model_id"], card["region"])
        if ident in seen:
            raise ConfigError(f"more than one price card for {card['model_id']}")
        seen.add(ident)
    if len(prices) != len(MODEL_BY_KEY):
        raise ConfigError(f"need exactly {len(MODEL_BY_KEY)} price cards (one per Judge model)")
    for model_id, region in MODEL_BY_KEY.values():
        card = next((c for c in prices if (c["model_id"], c["region"]) == (model_id, region)), None)
        if card is None:
            raise ConfigError(f"need exactly one price card for {model_id}")
        if verified and card["status"] != "verified":
            raise ConfigError(f"need exactly one verified price card for {model_id}")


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
    per_model_concurrency: int = judge_job.PER_MODEL_CONCURRENCY
    fake_answer: str = "plain"
    extra: dict = field(default_factory=dict)

    @property
    def runner_mode(self) -> str:
        """The Node mode that goes with the transport: mock answers never claim a real model."""
        return "bedrock" if self.transport == "bedrock" else "mock"


def _usd_setting(
    env: dict[str, str], name: str, default: Decimal, ceiling: Decimal, *, positive: bool
) -> Decimal:
    """A decimal USD amount no higher than `ceiling` (default when the name is absent)."""
    try:
        value = judge_job.usd(env.get(name, str(default)), positive=positive)
    except ValueError:
        raise ConfigError(f"{name} is a decimal USD amount") from None
    if value > ceiling:
        raise ConfigError(f"{name} above {ceiling}")
    return value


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
    fake_answer = env.get("JUDGE_FAKE_ANSWER", "plain")
    if fake_answer not in FAKE_ANSWERS or (fake_answer != "plain" and transport != "fake"):
        raise ConfigError("JUDGE_FAKE_ANSWER is plain or fenced, with the fake transport only")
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
    cap = _usd_setting(
        env,
        "JUDGE_DAILY_CAP_USD",
        judge_job.DAILY_CAP_USD,
        judge_job.DAILY_CAP_MAX_USD,
        positive=False,
    )
    budget = _usd_setting(
        env,
        "JUDGE_SESSION_BUDGET_USD",
        judge_job.SESSION_BUDGET_USD,
        judge_job.SESSION_BUDGET_MAX_USD,
        positive=True,
    )
    lanes = env.get("JUDGE_PER_MODEL_CONCURRENCY", str(judge_job.PER_MODEL_CONCURRENCY))
    if not lanes.isdigit() or not 1 <= int(lanes) <= judge_job.PER_MODEL_CONCURRENCY_MAX:
        raise ConfigError(
            f"JUDGE_PER_MODEL_CONCURRENCY is an integer 1-{judge_job.PER_MODEL_CONCURRENCY_MAX}"
        )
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
        session_budget_usd=budget,
        per_model_concurrency=int(lanes),
        fake_answer=fake_answer,
    )
