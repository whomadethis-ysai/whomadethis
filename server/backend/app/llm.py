"""Bedrock Converse calls (SPEC 5.7 step 6, 10). Used only when BEDROCK_MODEL_ID is set in a
deployed environment; everywhere else the mock model answers (SPEC 5.9).

No retries here (the client allows one attempt): a failure is recorded on the request and the
writer presses the button again, which makes a new request_id.
"""

import threading
import time
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from functools import lru_cache

from app.config import get_settings
from app.model_catalog import BY_ID, REASONING_MIN_TOKENS, ModelSpec, default_of, parse_choices

SYSTEM = "한국어로 답합니다. 결과 텍스트만 출력하고 설명, 따옴표, 머리말을 붙이지 않습니다."
SYSTEM_REPLACE = " 선택된 부분을 대체할 텍스트만 출력합니다."
# Server-owned classifier calls (the form probe, app/form_probe.py) answer with JSON, so they
# get their own system prompt: SYSTEM forbids quotes, which a JSON answer needs.
CLASSIFY = "classify"
SYSTEM_CLASSIFY = (
    "주어진 자료를 분류합니다. 설명이나 머리말 없이 요청받은 JSON 객체 한 줄만 출력합니다."
)
DEFAULT_TEMPERATURE = 0.2
DEFAULT_MAX_TOKENS = 600

_TIMEOUT_ERRORS = ("ReadTimeoutError", "ConnectTimeoutError", "ConnectionClosedError")
_THROTTLE_CODES = (
    "ThrottlingException",
    "ServiceQuotaExceededException",
    "TooManyRequestsException",
)


class LlmError(Exception):
    def __init__(self, code: str, latency_ms: int):
        super().__init__(code)
        self.code = code  # timeout | throttled | model_error (SPEC 5.7 step 10)
        self.latency_ms = latency_ms


@dataclass(frozen=True)
class Reply:
    text: str
    latency_ms: int
    stop_reason: str
    # The model's text as returned (before the picked-model strip); None = same as text.
    # Stored as the RES `raw` so the AI original is never silently normalized (AGENTS 2).
    raw: str | None = None

    @property
    def original(self) -> str:
        return self.text if self.raw is None else self.raw


@lru_cache
def _slots() -> threading.BoundedSemaphore:
    # Per task (one task, SPEC 4.10); FastAPI runs sync endpoints on a thread pool.
    return threading.BoundedSemaphore(max(1, get_settings().bedrock_max_concurrency))


def enabled() -> bool:
    s = get_settings()
    return bool(s.bedrock_model_id) and not s.is_local


def model_id() -> str:
    return get_settings().bedrock_model_id if enabled() else "mock"  # type: ignore[return-value]


def default_region() -> str | None:
    """Region for BEDROCK_MODEL_ID calls: its catalog region when that differs from AWS_REGION
    (e.g. the study's deepseek.v3.2, on-demand in us-east-1), else None (= AWS_REGION, as before
    for the pilot's Seoul model and for ids outside the catalog)."""
    s = get_settings()
    spec = BY_ID.get(s.bedrock_model_id or "")
    return spec.region if spec is not None and spec.region != s.aws_region else None


def choices() -> tuple[ModelSpec, ...]:
    """Models a writer may pick (pilot-only model picker). Empty = off. Deployed: only with
    Bedrock on. Locally the list is served so the picker can be tried; the mock answers."""
    s = get_settings()
    if not s.is_local and not enabled():
        return ()
    return parse_choices(s.bedrock_model_choices)


def default_choice() -> ModelSpec | None:
    return default_of(choices(), get_settings().bedrock_model_id)


def sent_params(spec: ModelSpec, max_tokens: int) -> tuple[bool, int]:
    """(temperature sent?, maxTokens sent) for a call with a picked model."""
    sent = max(max_tokens, REASONING_MIN_TOKENS) if spec.reasoning else max_tokens
    return spec.temperature, sent


def system_prompt(output: str) -> str:
    """The system prompt for a call: CLASSIFY (server-owned classifier, JSON answer) or a
    button's output ("replace" adds SYSTEM_REPLACE)."""
    if output == CLASSIFY:
        return SYSTEM_CLASSIFY
    return SYSTEM + (SYSTEM_REPLACE if output == "replace" else "")


def _classify(e: Exception) -> str:
    if type(e).__name__ in _TIMEOUT_ERRORS:
        return "timeout"
    code = getattr(e, "response", {}).get("Error", {}).get("Code", "")
    if code in _THROTTLE_CODES:
        return "throttled"
    if code == "ModelTimeoutException":
        return "timeout"
    return "model_error"


def complete(
    prompt: str, output: str, temperature: float, max_tokens: int, spec: ModelSpec | None = None
) -> Reply:
    """spec: a picked model (its id, region and parameter rules). None = BEDROCK_MODEL_ID.
    output: the button's output, or CLASSIFY for a server-owned classifier call."""
    from app.aws import client

    s = get_settings()
    started = time.monotonic()

    def elapsed() -> int:
        return int((time.monotonic() - started) * 1000)

    # Waiting for a slot counts against the same deadline as the call itself.
    if not _slots().acquire(timeout=s.llm_timeout_sec):
        raise LlmError("throttled", elapsed())
    try:
        system = system_prompt(output)
        messages = [{"role": "user", "content": [{"text": prompt}]}]
        if spec is None:
            # The pilot's call stays exactly as before; only another catalog region is passed.
            region = default_region()
            runtime = client("bedrock-runtime", region) if region else client("bedrock-runtime")
            r = runtime.converse(
                modelId=model_id(),
                system=[{"text": system}],
                messages=messages,
                inferenceConfig={"temperature": temperature, "maxTokens": max_tokens},
            )
        else:
            send_temperature, send_max = sent_params(spec, max_tokens)
            config: dict = {"maxTokens": send_max}
            if send_temperature:
                config["temperature"] = temperature
            r = client("bedrock-runtime", spec.region).converse(
                modelId=spec.id,
                system=[{"text": system}],
                messages=messages,
                inferenceConfig=config,
            )
    except Exception as e:
        raise LlmError(_classify(e), elapsed()) from e
    finally:
        _slots().release()
    blocks = r.get("output", {}).get("message", {}).get("content", [])
    # Text blocks only (reasoning models add reasoningContent blocks).
    text = "".join(b.get("text", "") for b in blocks)
    stop_reason = r.get("stopReason", "")
    if spec is None:
        return Reply(text=text, latency_ms=elapsed(), stop_reason=stop_reason)
    if not text.strip() and stop_reason == "max_tokens":
        # A reasoning model spent the whole budget thinking: no answer, not an empty one.
        raise LlmError("model_error", elapsed())
    return Reply(text=text.strip(), latency_ms=elapsed(), stop_reason=stop_reason, raw=text)


def complete_many(
    prompt: str,
    output: str,
    temperature: float,
    max_tokens: int,
    n: int,
    spec: ModelSpec | None = None,
) -> list[Reply]:
    """n independent answers (output "continue" candidates), asked in parallel. All or
    nothing: if any call fails the request fails with that call's error."""
    args = (prompt, output, temperature, max_tokens) + ((spec,) if spec is not None else ())
    if n == 1:
        return [complete(*args)]
    with ThreadPoolExecutor(max_workers=n) as pool:
        futures = [pool.submit(complete, *args) for _ in range(n)]
        return [f.result() for f in futures]
