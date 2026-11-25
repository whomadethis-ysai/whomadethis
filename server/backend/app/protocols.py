"""Review protocols as one table: what each keyword protocol allows and how it is reviewed.

Everything is decided from stored META (`review_enabled`, `keyword_seed.protocol`,
`submit_min_chars`/`submit_max_chars`), so old sessions keep the rules they were made with.
The SDK has the same table (editor/packages/editor-sdk/src/protocols.ts); both are checked
against editor/packages/editor-sdk/test/fixtures/protocols.json.
"""

import json
from collections.abc import Callable
from dataclasses import dataclass
from typing import Literal

from app.errors import ApiError

# Submittable length when the session stored no policy (SPEC 7.1). Legacy sessions and
# every variant without an opt-in keep it.
SUBMIT_CHARS = (120, 200)

ReviewKind = Literal["adoption", "chapter"]
ReviewMode = Literal["none", "baseline-v1", "keyword"]


@dataclass(frozen=True)
class SubmitPolicy:
    """One allowed `submit_min_chars`/`submit_max_chars` pair at creation.

    None means the field is not sent and not stored (SUBMIT_CHARS applies).
    `variants` None = any variant.
    """

    min_chars: int | None
    max_chars: int | None
    variants: frozenset[str] | None = None

    def allows(self, variant: str, min_chars: int | None, max_chars: int | None) -> bool:
        return (
            self.min_chars == min_chars
            and self.max_chars == max_chars
            and (self.variants is None or variant in self.variants)
        )


LEGACY_SUBMIT = SubmitPolicy(None, None)
# The copyright-rubric variants: one list for every place that special-cases them (the SDK has the
# same list, COPYRIGHT_VARIANTS in editor/packages/editor-sdk/src/protocols.ts).
# seungwoo-rubric-copyright was the preview of rubric-copyright results v9 (its sessions stay data).
COPYRIGHT_VARIANTS = frozenset({"rubric-copyright", "seungwoo-rubric-copyright"})
# Sessions without a keyword seed: the 120–200 default (nothing stored), or the copyright
# variants' longer 120–700 text (stored, so earlier rubric-copyright sessions keep 120–200).
NO_SEED_SUBMIT = (LEGACY_SUBMIT, SubmitPolicy(120, 700, COPYRIGHT_VARIANTS))


def validate_chapter_document(doc: dict) -> None:
    """Reject unsupported structure before submission becomes immutable."""
    if (
        not isinstance(doc, dict)
        or doc.get("type") != "doc"
        or not isinstance(doc.get("content"), list)
    ):
        raise ApiError(400, "invalid_request", "Chapter requires a paragraph document")
    for paragraph in doc["content"]:
        if not isinstance(paragraph, dict) or paragraph.get("type") != "paragraph":
            raise ApiError(400, "invalid_request", "Chapter requires paragraph objects")
        content = paragraph.get("content", [])
        if not isinstance(content, list):
            raise ApiError(400, "invalid_request", "paragraph content must be a list")
        for node in content:
            if (
                not isinstance(node, dict)
                or node.get("type") != "text"
                or not isinstance(node.get("text"), str)
            ):
                raise ApiError(
                    400,
                    "invalid_request",
                    "Chapter requires text nodes without inline atoms/hard breaks",
                )


@dataclass(frozen=True)
class Protocol:
    id: str
    review_kind: ReviewKind  # which review runs after PRE, before results
    selection_policy: str | None  # adoption target selection (adoption protocols only)
    submit_policies: tuple[SubmitPolicy, ...]  # allowed at creation
    document_check: Callable[[dict], None] | None = None  # runs on submit, before the length
    creatable: bool = True


JR = frozenset({"junhyun-review"})
_TABLE = (
    Protocol("keyword-adoption-v1", "adoption", "accepted-even-v1", (LEGACY_SUBMIT,)),
    Protocol(
        "keyword-adoption-v2",
        "adoption",
        "accepted-episode-v2",
        (LEGACY_SUBMIT, SubmitPolicy(180, None, JR)),
    ),
    Protocol(
        "keyword-chapter-v1",
        "chapter",
        None,
        (SubmitPolicy(400, 700, JR),),
        validate_chapter_document,
    ),
    Protocol(
        "keyword-chapter-v2",
        "chapter",
        None,
        (SubmitPolicy(400, 700, JR),),
        validate_chapter_document,
    ),
)
# Order matters: it is the OpenAPI enum and the validation message of KeywordSeed.protocol.
PROTOCOLS: dict[str, Protocol] = {p.id: p for p in _TABLE}
ProtocolId = Literal[*PROTOCOLS]  # type: ignore[valid-type]


def seed_of(meta: dict) -> dict | None:
    return json.loads(meta["keyword_seed"]["S"]) if "keyword_seed" in meta else None


def protocol_of(meta: dict) -> Protocol | None:
    """The stored session's protocol; None without a seed. An unknown id is never normal."""
    seed = seed_of(meta)
    if seed is None:
        return None
    protocol = PROTOCOLS.get(seed.get("protocol"))
    if protocol is None:
        raise ApiError(500, "unknown_protocol", "session has an unknown keyword protocol")
    return protocol


def review_mode(meta: dict) -> ReviewMode:
    """none: no review. baseline-v1: human baseline, review after reveal. keyword: a seed."""
    if not meta.get("review_enabled", {}).get("BOOL"):
        return "none"
    return "keyword" if "keyword_seed" in meta else "baseline-v1"


def baseline_missing(meta: dict) -> bool:
    """AI and submit wait until the human baseline is frozen (baseline-v1 only)."""
    return review_mode(meta) == "baseline-v1" and "baseline_seq" not in meta


def submit_range(meta: dict) -> tuple[int, int]:
    """Stored fields first; a missing field means the legacy 120/200 bound."""
    low, high = SUBMIT_CHARS
    if "submit_min_chars" in meta:
        low = int(meta["submit_min_chars"]["N"])
    if "submit_max_chars" in meta:
        high = int(meta["submit_max_chars"]["N"])
    return low, high


def doc_char_count(doc: dict) -> int:
    """Characters in the document's text nodes (code points, spaces included; paragraph
    breaks are not characters). The one count for the submit length check and the review
    prompt variable {{text_chars}}; the SDK counts the same (doc.textContent code points)."""
    if doc.get("type") == "text":
        return len(doc.get("text", ""))
    return sum(
        doc_char_count(child) for child in doc.get("content") or [] if isinstance(child, dict)
    )


def doc_text(doc: dict) -> str:
    """The document's plain text: top-level blocks joined by "\n", hard breaks as "\n". Used
    only as the form probe's input (app/form_probe.py); lengths use doc_char_count."""

    def inline(node: dict) -> str:
        if node.get("type") == "text":
            return node.get("text", "")
        if node.get("type") in ("hardBreak", "hard_break"):
            return "\n"
        return "".join(inline(c) for c in node.get("content") or [] if isinstance(c, dict))

    return "\n".join(inline(c) for c in doc.get("content") or [] if isinstance(c, dict))


def check_create(
    variant: str,
    review_enabled: bool,
    protocol_id: str | None,
    min_chars: int | None,
    max_chars: int | None,
) -> None:
    """Session creation rules; every refusal is `400 invalid_request`."""
    if protocol_id is not None and not review_enabled:
        raise ApiError(400, "invalid_request", "keyword seed requires review_enabled")
    protocol = PROTOCOLS[protocol_id] if protocol_id is not None else None
    if protocol is not None and not protocol.creatable:
        raise ApiError(400, "invalid_request", f"{protocol_id} sessions can no longer be created")
    policies = protocol.submit_policies if protocol else NO_SEED_SUBMIT
    if not any(p.allows(variant, min_chars, max_chars) for p in policies):
        raise ApiError(
            400,
            "invalid_request",
            f"submit_min_chars={min_chars}, submit_max_chars={max_chars} is not allowed for "
            f"{protocol_id or 'a session without a keyword seed'} in variant {variant}",
        )
