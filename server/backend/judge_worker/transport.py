"""The paid call (draft sections 2, 4): scripts.judge_converse.converse in process, and the map
from its outcome to the ipc-v1 reply. Retrying is the Runner's choice; the shell only names the
failure:

  Throttling, ServiceQuotaExceeded (or HTTP 429)   transport_error / throttle
  ConnectTimeout, EndpointConnectionError           transport_error / timeout (never sent)
  ReadTimeout, a dropped connection, other botocore transport_error / unknown_billing
  HTTP 5xx                                          transport_error / 5xx
  any other 4xx                                     ok + the error response as receipt (no retry)

FakeTransport answers without any network and exists only with APP_ENV=local.
"""

from __future__ import annotations

import json
import threading
from collections.abc import Callable
from dataclasses import dataclass
from typing import Any, Protocol

import boto3
from botocore.exceptions import (
    BotoCoreError,
    ClientError,
    ConnectTimeoutError,
    EndpointConnectionError,
    ReadTimeoutError,
)

from app.config import get_settings
from scripts import judge_converse

THROTTLE_CODES = frozenset({"ThrottlingException", "ServiceQuotaExceededException"})
# A reply line must stay within the Runner's 1,000,000-byte frame (with room for the envelope).
MAX_RECEIPT_BYTES = 990_000


@dataclass(frozen=True)
class Answer:
    """One converse outcome: the ipc-v1 reply fields (without op/id) and, when the model
    answered (or refused with a 4xx body), the raw receipt the shell stores."""

    reply: dict
    receipt: dict | None = None

    @property
    def ok(self) -> bool:
        return self.reply.get("ok") is True

    def usage(self) -> tuple[int | None, int | None]:
        usage = (self.receipt or {}).get("usage") or {}
        tokens = [usage.get("inputTokens"), usage.get("outputTokens")]
        return tuple(t if isinstance(t, int) and not isinstance(t, bool) else None for t in tokens)  # type: ignore[return-value]

    def request_id(self) -> str | None:
        meta = (self.receipt or {}).get("ResponseMetadata") or {}
        value = meta.get("RequestId")
        return value if isinstance(value, str) and value else None


def failure(detail: str) -> Answer:
    return Answer({"ok": False, "reason": "transport_error", "detail": detail})


def _json_safe(value: Any) -> dict:
    return json.loads(json.dumps(value, ensure_ascii=False, default=str))


def answer_from_response(response: dict) -> Answer:
    receipt = _json_safe(response)
    if len(json.dumps(receipt, ensure_ascii=False).encode()) > MAX_RECEIPT_BYTES:
        return Answer(
            {"ok": False, "reason": "transport_error", "detail": "unknown_billing"}, receipt
        )
    return Answer({"ok": True, "receipt": receipt}, receipt)


def map_exception(exc: BaseException) -> Answer:
    """The reply for a converse that raised (the table in the module docstring)."""
    if isinstance(exc, ClientError):
        code = exc.response.get("Error", {}).get("Code", "")
        status = exc.response.get("ResponseMetadata", {}).get("HTTPStatusCode", 0)
        if code in THROTTLE_CODES or status == 429:
            return failure("throttle")
        if status >= 500:
            return failure("5xx")
        return answer_from_response(exc.response)
    if isinstance(exc, (ConnectTimeoutError, EndpointConnectionError)):
        return failure("timeout")
    if isinstance(exc, ReadTimeoutError):
        return failure("unknown_billing")
    if isinstance(exc, BotoCoreError):
        return failure("unknown_billing")
    return failure("unknown_billing")


class Transport(Protocol):
    def converse(self, request: dict) -> Answer: ...


class BedrockTransport:
    """The billable path: judge_converse.converse (allow-listed model and region, connect 5 s,
    read 60 s, one attempt). Clients are kept per region."""

    def __init__(self, client_factory: Callable[..., Any] = boto3.client):
        self._factory = client_factory
        self._clients: dict[tuple, Any] = {}
        self._lock = threading.Lock()

    def _client(self, service: str, **kwargs: Any) -> Any:
        key = (service, kwargs.get("region_name"))
        with self._lock:
            if key not in self._clients:
                self._clients[key] = self._factory(service, **kwargs)
            return self._clients[key]

    def converse(self, request: dict) -> Answer:
        try:
            return answer_from_response(judge_converse.converse(request, self._client))
        except ValueError:
            raise  # unapproved model: the invoke gate should have refused it
        except Exception as exc:  # noqa: BLE001 - every transport failure gets a reply
            return map_exception(exc)


class FakeTransport:
    """Local only. `script(request)` returns a converse response dict or raises what boto3
    would raise (mapped like the real one)."""

    def __init__(self, script: Callable[[dict], dict]):
        if get_settings().app_env != "local":
            raise RuntimeError("FakeTransport is local only (APP_ENV=local)")
        self.script = script
        self.calls: list[dict] = []

    def converse(self, request: dict) -> Answer:
        body = request["body"]
        if request["region"] != judge_converse.MODELS.get(body["modelId"]):
            raise ValueError("unapproved Judge model or region")
        self.calls.append(request)
        try:
            return answer_from_response(self.script(request))
        except Exception as exc:  # noqa: BLE001
            return map_exception(exc)


DIMENSIONS = ("content", "structure", "expression", "word")


def mock_converse(request: dict) -> dict:
    """The local rehearsal's answer (python -m judge_worker with JUDGE_TRANSPORT=fake): a
    well-formed rating of 3 that cites the packet's first citable evidence, like the #95
    harness. Synthetic; no model was asked."""
    packet = json.loads(request["body"]["messages"][0]["content"][0]["text"])
    citation = next(
        row for row in packet["evidence"] if row["level"] in ("direct", "candidate", "global")
    )
    text = json.dumps(
        {
            "ratings": dict.fromkeys(DIMENSIONS, "3"),
            "rationale": {
                axis: {
                    "evidence_id": citation["id"],
                    "quote": citation["text"][:20],
                    "explanation": "Synthetic local answer.",
                }
                for axis in DIMENSIONS
            },
        },
        ensure_ascii=False,
    )
    return {
        "output": {"message": {"role": "assistant", "content": [{"text": text}]}},
        "stopReason": "end_turn",
        "usage": {"inputTokens": 1200, "outputTokens": 120},
    }


def make_transport(kind: str) -> Transport:
    if kind == "bedrock":
        return BedrockTransport()
    return FakeTransport(mock_converse)
