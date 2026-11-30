"""One paid call (draft section 3 C, D): the invoke format check, the start transaction (fenced
CALL Put + the day's CONTROL reservation) and converse on a worker thread, and the default hook
for an answer that arrives after `stop` while the lease is still held (#83 decision 11/27).

A started CALL is the only permission to call the model: a start that did not commit (or whose
ambiguous outcome a CALL read does not confirm) never reaches converse.
"""

from __future__ import annotations

import hashlib
import re
import threading
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field
from decimal import ROUND_FLOOR, Decimal
from typing import Any, Protocol

from app import judge_job
from app.judge_job import (
    CALL_ROUNDS,
    METHOD,
    METHOD_B6,
    MODEL_KEYS,
    REPEATS,
    SLOT_MAX_TRIES,
    call_item_key,
    call_start_items,
    control_day,
    control_reserve_item,
    usd,
)
from app.store import n, s
from judge_worker import ddb, obs
from judge_worker.clock import Clock
from judge_worker.config import MODEL_BY_KEY
from judge_worker.transport import Answer, Transport

DIGEST = re.compile(r"^[0-9a-f]{64}$")
ATTEMPT_ID = re.compile(r"^[A-Za-z0-9_.-]{1,160}:[12]$")
# reserve_usd as the Runner writes it (12 decimal places at most, no exponent), so DynamoDB N
# always accepts it in the start transaction.
RESERVE_USD = re.compile(r"^(0|[1-9][0-9]{0,5})(\.[0-9]{1,12})?$")
SlotKey = tuple[str, str, int]
# SHA-256 of the system text an invoke must carry, per JOB method: the V1 slice of
# JUDGE_PROMPT_V1.md and the whole frozen P-noexample file (publish_judge.approved_pair, the same
# pair the publication is checked against).
SYSTEM_SHA256 = {
    METHOD: "6580e43f563832257c3fade3d4accc2f21e978352ddcf563d8b298ee02ebe246",
    METHOD_B6: "f07f7bdc02adf30bb16aaf4943463dd8190a27349af123acd8fa499aa1ff07b7",
}
# The Runner's reservation allowance on top of the request bytes (reserveJudgeRequest: one
# token per UTF-8 byte of the request body, plus 256).
RESERVE_ENVELOPE_TOKENS = 256
PICO = Decimal("0.000000000001")


class ProtocolViolation(Exception):
    """The Runner broke ipc-v1 (format, size, unknown op, model vs slot). code is logged."""

    def __init__(self, code: str):
        super().__init__(code)
        self.code = code


@dataclass
class Invocation:
    id: int
    slot: SlotKey
    try_: int
    round: str
    attempt_id: str
    independent_call_id: str
    packet_sha256: str
    request: dict
    reserve: Decimal
    received_mono: float
    wire_sha256: str | None = None  # B6 only: SHA-256 of the exact user message sent
    state: str = "new"  # new | held | refused | starting | started
    call_started: bool = False  # the fenced CALL Put committed
    conversed: bool = False
    answer: Answer | None = None
    replied: bool = False
    recorded: bool = False
    finished: bool = False  # the CALL left `started` (finish, unknown_billing, late, reconcile)
    raw_key: str | None = None
    extra: dict = field(default_factory=dict)

    @property
    def in_flight(self) -> bool:
        """Started (or starting) and the model has not answered yet. A CALL this lease already
        ended (abandoned as unknown_billing) is not waited for: its late answer only adds usage."""
        return self.state == "starting" or (
            self.call_started and not self.conversed and not self.finished
        )

    @property
    def awaiting_answer(self) -> bool:
        """The model may still answer (finished or not): its usage is worth a cost-only write."""
        return self.state == "starting" or (self.call_started and not self.conversed)

    @property
    def call_key(self) -> tuple[str, str, int, int]:
        return (*self.slot, self.try_)


def _int(value: Any) -> bool:
    return isinstance(value, int) and not isinstance(value, bool)


def _text(blocks: Any) -> str | None:
    """The text of the first block of a Converse system/content list, or None."""
    if not isinstance(blocks, list) or not blocks or not isinstance(blocks[0], dict):
        return None
    text = blocks[0].get("text")
    return text if isinstance(text, str) else None


def sha256_text(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8", "surrogatepass")).hexdigest()


def reserve_floor(system: str, wire: str, max_tokens: int, card: dict) -> Decimal:
    """The least a B6 call may reserve: one input token per UTF-8 byte of the system text and the
    exact wire plus the Runner's 256, and max_tokens of output, at the start's price card,
    rounded down to 12 places. The Runner reserves from the whole request body, never less."""
    tokens_in = (
        len(system.encode("utf-8", "surrogatepass"))
        + len(wire.encode("utf-8", "surrogatepass"))
        + RESERVE_ENVELOPE_TOKENS
    )
    usd_ = (
        tokens_in * Decimal(card["input_usd_per_million"])
        + max_tokens * Decimal(card["output_usd_per_million"])
    ) / Decimal(1_000_000)
    return usd_.quantize(PICO, rounding=ROUND_FLOOR)


def parse_invoke(
    message: dict,
    seen: dict[int, Invocation],
    now_mono: float,
    *,
    method: str = METHOD,
    prices: list[dict] | None = None,
    pins: dict[str, str] | None = None,
) -> Invocation:
    """Draft 3C step 2: a new id, a known slot, modelId/region equal to MODELS[slot.model_key],
    the JOB method's approved system text, an extra round only as try 2, and a positive decimal
    reserve_usd. A B6 invoke also keeps its unit's wire (`pins`, unit -> wire SHA-256, seeded from
    the lease's CALLs: another wire for the same unit is wire_drift) and reserves at least
    reserve_floor at the start's price card for the slot's model."""
    if method not in SYSTEM_SHA256:
        raise ProtocolViolation("unknown_method")
    ident = message.get("id")
    if not _int(ident) or ident in seen:
        raise ProtocolViolation("invoke_id")
    slot = message.get("slot")
    if not isinstance(slot, dict) or set(slot) != {"unit_id", "model_key", "repeat_index"}:
        raise ProtocolViolation("invoke_slot")
    unit, model_key, repeat = slot["unit_id"], slot["model_key"], slot["repeat_index"]
    if (
        not isinstance(unit, str)
        or not unit
        or "#" in unit
        or model_key not in MODEL_KEYS
        or repeat not in REPEATS
        or not _int(repeat)
    ):
        raise ProtocolViolation("invoke_slot")
    request = message.get("request")
    body = request.get("body") if isinstance(request, dict) else None
    if (
        not isinstance(body, dict)
        or (body.get("modelId"), request.get("region")) != (MODEL_BY_KEY[model_key])
    ):
        raise ProtocolViolation("model_mismatch")
    try_, round_ = message.get("try"), message.get("round")
    if not _int(try_) or not 1 <= try_ <= SLOT_MAX_TRIES or round_ not in CALL_ROUNDS:
        raise ProtocolViolation("invoke_try")
    if round_ == "extra" and try_ != SLOT_MAX_TRIES:
        raise ProtocolViolation("invoke_try")
    attempt_id, call_id = message.get("attempt_id"), message.get("independent_call_id")
    if (
        not isinstance(attempt_id, str)
        or not ATTEMPT_ID.match(attempt_id)
        or attempt_id != f"{call_id}:{try_}"
        or not DIGEST.match(str(message.get("packet_sha256")))
    ):
        raise ProtocolViolation("invoke_ids")
    reserve = message.get("reserve_usd")
    if not isinstance(reserve, str) or not RESERVE_USD.match(reserve):
        raise ProtocolViolation("reserve_usd")
    try:
        amount = usd(reserve, positive=True)
    except ValueError:
        raise ProtocolViolation("reserve_usd") from None
    system = _text(body.get("system"))
    if system is None or sha256_text(system) != SYSTEM_SHA256[method]:
        raise ProtocolViolation("prompt_mismatch")
    wire_sha256 = None
    if method == METHOD_B6:
        messages = body.get("messages")
        first = messages[0] if isinstance(messages, list) and messages else None
        wire = _text(first.get("content")) if isinstance(first, dict) else None
        if wire is None:
            raise ProtocolViolation("wire_drift")
        wire_sha256 = sha256_text(wire)
        if pins is not None and pins.get(unit, wire_sha256) != wire_sha256:
            raise ProtocolViolation("wire_drift")
        config = body.get("inferenceConfig")
        max_tokens = config.get("maxTokens") if isinstance(config, dict) else None
        model_id, region = MODEL_BY_KEY[model_key]
        card = next(
            (c for c in prices or () if (c.get("model_id"), c.get("region")) == (model_id, region)),
            None,
        )
        if not _int(max_tokens) or max_tokens <= 0 or card is None:
            raise ProtocolViolation("reserve_usd")
        if amount < reserve_floor(system, wire, max_tokens, card):
            raise ProtocolViolation("reserve_usd")
        if pins is not None:
            pins.setdefault(unit, wire_sha256)
    return Invocation(
        id=ident,
        slot=(unit, model_key, repeat),
        try_=try_,
        round=round_,
        attempt_id=attempt_id,
        independent_call_id=call_id,
        packet_sha256=message["packet_sha256"],
        request=request,
        reserve=amount,
        received_mono=now_mono,
        wire_sha256=wire_sha256,
    )


# --- the worker-thread task --------------------------------------------------------------------


@dataclass(frozen=True)
class Began:
    inv: Invocation
    outcome: ddb.Outcome

    @property
    def ok(self) -> bool:
        return isinstance(self.outcome, ddb.Ok)


@dataclass(frozen=True)
class Conversed:
    inv: Invocation
    answer: Answer | None  # None: the transport refused the model (a Runner bug)
    skipped: bool = False  # the lease was ending when the start committed: no model call


@dataclass(frozen=True)
class StartError:
    """begin() raised (a non-retryable DynamoDB error): whether the CALL landed is unknown."""

    inv: Invocation
    error: str


@dataclass
class CallContext:
    member: str
    sid: str
    me: str
    epoch: int
    clock: Clock
    jw_lock: threading.Lock
    transport: Transport
    # Set under jw_lock when the lease starts to end (before a publish or close, an abandon):
    # a start not yet in the table is refused without writing and a start that committed does
    # not call the model, so the session can settle every CALL of this epoch first.
    closing: bool = False


class CallTask:
    def __init__(self, ctx: CallContext, inv: Invocation, cap: Decimal):
        self.ctx, self.inv, self.cap = ctx, inv, cap

    def begin(self) -> Began:
        """call_start_items + control_reserve_item in one transaction, under the JW# lock. An
        ambiguous result is decided by reading the CALL (ours: same attempt and epoch)."""
        ctx, inv = self.ctx, self.inv
        unit, model, repeat = inv.slot
        with ctx.jw_lock:
            if ctx.closing:
                return Began(inv, ddb.Conflict())
            now = ctx.clock.wall()
            items = call_start_items(
                ctx.member,
                ctx.sid,
                unit,
                model,
                repeat,
                inv.try_,
                inv.round,  # type: ignore[arg-type]
                me=ctx.me,
                epoch=ctx.epoch,
                now=now,
                attempt_id=inv.attempt_id,
                independent_call_id=inv.independent_call_id,
                packet_sha256=inv.packet_sha256,
                reserved_usd=str(inv.reserve),
                wire_sha256=inv.wire_sha256,
            ) + [control_reserve_item(control_day(now), inv.reserve, self.cap)]
            outcome = ddb.transact(items, clock=ctx.clock)
            if isinstance(outcome, ddb.Ambiguous):
                item = ddb.get_call_item(
                    ctx.member,
                    ctx.sid,
                    call_item_key(ctx.member, ctx.sid, unit, model, repeat, inv.try_),
                )
                mine = (
                    item is not None
                    and item.get("attempt_id", {}).get("S") == inv.attempt_id
                    and item.get("attempt_epoch", {}).get("N") == str(ctx.epoch)
                )
                outcome = ddb.Ok() if mine else ddb.Conflict()
        return Began(inv, outcome)

    def converse(self) -> Conversed:
        try:
            return Conversed(self.inv, self.ctx.transport.converse(self.inv.request))
        except ValueError:
            return Conversed(self.inv, None)


class Executor(Protocol):
    def submit(self, task: CallTask, post: Callable[[Any], None]) -> None: ...

    def shutdown(self) -> None: ...


class ThreadExecutor:
    """Four converse threads (two per model by the Runner's own limit)."""

    def __init__(self, workers: int = 4):
        self.pool = ThreadPoolExecutor(max_workers=workers, thread_name_prefix="converse")

    def submit(self, task: CallTask, post: Callable[[Any], None]) -> None:
        def run() -> None:
            try:
                began = task.begin()
            except Exception as exc:  # noqa: BLE001 - the main thread decides from the CALL
                post(StartError(task.inv, type(exc).__name__))
                return
            post(began)
            if not began.ok:
                return
            if task.ctx.closing:
                post(Conversed(task.inv, None, skipped=True))
                return
            try:
                post(task.converse())
            except Exception as exc:  # noqa: BLE001 - never leave the call in flight
                obs.alarm("converse_exception", error=type(exc).__name__)
                post(Conversed(task.inv, None, skipped=True))

        self.pool.submit(run)

    def shutdown(self) -> None:
        self.pool.shutdown(wait=False, cancel_futures=True)


# --- fields of a finish ------------------------------------------------------------------------


def raw_key(member: str, sid: str, attempt_id: str) -> str:
    """Where a call's raw answer is kept (once, blobs.put_json_new): under call_blob_prefix."""
    return judge_job.call_blob_prefix(member, sid) + "raw/" + attempt_id.replace(":", "-") + ".json"


def usage_fields(answer: Answer | None, raw: str | None) -> dict[str, dict]:
    """CALL usage attributes (a subset of CALL_COST_FIELDS) from a converse answer."""
    fields: dict[str, dict] = {}
    if answer is not None:
        tokens_in, tokens_out = answer.usage()
        if tokens_in is not None:
            fields["input_tokens"] = n(tokens_in)
        if tokens_out is not None:
            fields["output_tokens"] = n(tokens_out)
        if request_id := answer.request_id():
            fields["bedrock_request_id"] = s(request_id)
    if raw:
        fields["raw_response_s3_key"] = s(raw)
    return fields


# --- after stop (draft 3D, #83 decision 11/27) ---------------------------------------------------


@dataclass
class HookCtx:
    """What on_reply_after_stop sees: the lease, the call, its answer and two actions bound to the
    session (keep the raw answer once; finish the CALL under this lease's fencing)."""

    lease: Any
    inv: Invocation
    answer: Answer | None
    lease_held: bool
    store_raw: Callable[[], str | None]
    finish: Callable[[str, dict], Any]


def on_reply_after_stop(ctx: HookCtx) -> Any:
    """Default: under a valid lease, an answer that came after `stop` (or after the 72 s reply
    limit) is not discarded. The raw answer is kept and the CALL ends as unknown_billing with
    after_stop=true and its usage. The model is never called again for that slot: the session
    refuses every later invoke of it (Session.consumed, this lease and the next, which reads
    after_stop from the CALL). validated_units (progress C) does not change, and the slot is
    published as missing. Reusing the kept answer (V1 validation and a sealed call_record) needs
    a recovery step in the Runner that ipc-v1 does not have yet; replace this function (and
    CALL_END_STATUSES) when the Runner gets it."""
    raw = ctx.store_raw()
    fields = {**usage_fields(ctx.answer, raw), "after_stop": {"BOOL": True}}
    return ctx.finish("unknown_billing", fields)
