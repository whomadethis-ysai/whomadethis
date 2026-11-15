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

SYSTEM = "한국어로 답합니다. 결과 텍스트만 출력하고 설명, 따옴표, 머리말을 붙이지 않습니다."
SYSTEM_REPLACE = " 선택된 부분을 대체할 텍스트만 출력합니다."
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


@lru_cache
def _slots() -> threading.BoundedSemaphore:
    # Per task (one task, SPEC 4.10); FastAPI runs sync endpoints on a thread pool.
    return threading.BoundedSemaphore(max(1, get_settings().bedrock_max_concurrency))


def enabled() -> bool:
    s = get_settings()
    return bool(s.bedrock_model_id) and not s.is_local


def model_id() -> str:
    return get_settings().bedrock_model_id if enabled() else "mock"  # type: ignore[return-value]


def _classify(e: Exception) -> str:
    if type(e).__name__ in _TIMEOUT_ERRORS:
        return "timeout"
    code = getattr(e, "response", {}).get("Error", {}).get("Code", "")
    if code in _THROTTLE_CODES:
        return "throttled"
    if code == "ModelTimeoutException":
        return "timeout"
    return "model_error"


def complete(prompt: str, output: str, temperature: float, max_tokens: int) -> Reply:
    from app.aws import client

    s = get_settings()
    started = time.monotonic()

    def elapsed() -> int:
        return int((time.monotonic() - started) * 1000)

    # Waiting for a slot counts against the same deadline as the call itself.
    if not _slots().acquire(timeout=s.llm_timeout_sec):
        raise LlmError("throttled", elapsed())
    try:
        system = SYSTEM + (SYSTEM_REPLACE if output == "replace" else "")
        r = client("bedrock-runtime").converse(
            modelId=model_id(),
            system=[{"text": system}],
            messages=[{"role": "user", "content": [{"text": prompt}]}],
            inferenceConfig={"temperature": temperature, "maxTokens": max_tokens},
        )
    except Exception as e:
        raise LlmError(_classify(e), elapsed()) from e
    finally:
        _slots().release()
    blocks = r.get("output", {}).get("message", {}).get("content", [])
    text = "".join(b.get("text", "") for b in blocks)
    return Reply(text=text, latency_ms=elapsed(), stop_reason=r.get("stopReason", ""))


def complete_many(
    prompt: str, output: str, temperature: float, max_tokens: int, n: int
) -> list[Reply]:
    """n independent answers (output "continue" candidates), asked in parallel. All or
    nothing: if any call fails the request fails with that call's error."""
    if n == 1:
        return [complete(prompt, output, temperature, max_tokens)]
    with ThreadPoolExecutor(max_workers=n) as pool:
        futures = [pool.submit(complete, prompt, output, temperature, max_tokens) for _ in range(n)]
        return [f.result() for f in futures]
