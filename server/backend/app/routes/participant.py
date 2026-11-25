"""Participant consent and onboarding (SPEC 5.15, contract 2.26.0).

Member-level records, not tied to a session:
  CONSENT#<consent_version>     one per member and version: the text hash and server agreed_at.
                                Only agreement is recorded; a decline is never sent or stored.
  ONBOARDING#<consent_version>  the writing method the participant chose after consenting and
                                the order the two methods were shown in. First write wins.

POST /sessions copies the consent and onboarding fields into the new session META, and in the
study refuses to start without the consent named by REQUIRED_CONSENT_VERSION
(app/routes/sessions.py).
"""

from fastapi import APIRouter, Depends, Query
from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from app.config import get_settings
from app.consent_version import VERSION_MAX, VERSION_PATTERN
from app.deps import current_member
from app.errors import ApiError
from app.store import (
    consent_sk,
    get_client,
    get_item,
    key,
    now_iso,
    onboarding_sk,
    opt_s,
    query_prefix,
    s,
    table,
)

router = APIRouter()

# The two writing methods a study participant chooses between (contract 2.26.0):
# rubric-copyright = conversational, junhyun-review = continuation.
METHOD_VARIANTS = ("rubric-copyright", "junhyun-review")
CLIENT_TIME_MAX = 64
# Client times are ISO 8601 date-times with seconds and an offset (JS toISOString() matches), so
# these member-level fields cannot carry free text. Same rule as editor-sdk mock CLIENT_TIME_RE.
_DATE = r"[0-9]{4}-[0-9]{2}-[0-9]{2}"
_TIME = r"[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]{1,6})?"
CLIENT_TIME_PATTERN = rf"^{_DATE}T{_TIME}(Z|[+-][0-9]{{2}}:[0-9]{{2}})$"


class ConsentRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    consent_version: str = Field(max_length=VERSION_MAX, pattern=VERSION_PATTERN)
    consent_text_sha256: str = Field(pattern=r"^[0-9a-f]{64}$")
    agreed: bool = Field(strict=True)

    @field_validator("agreed")
    @classmethod
    def must_agree(cls, v: bool) -> bool:
        if v is not True:
            raise ValueError("agreed must be true; a decline is not recorded")
        return v


class OnboardingRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    consent_version: str = Field(max_length=VERSION_MAX, pattern=VERSION_PATTERN)
    display_order: list[str] = Field(min_length=2, max_length=2)
    chosen_variant: str
    # Client times (when the choice was shown / made), stored as sent; never compared.
    shown_at: str | None = Field(
        default=None, max_length=CLIENT_TIME_MAX, pattern=CLIENT_TIME_PATTERN
    )
    chosen_at: str | None = Field(
        default=None, max_length=CLIENT_TIME_MAX, pattern=CLIENT_TIME_PATTERN
    )

    @model_validator(mode="after")
    def methods(self) -> OnboardingRequest:
        if sorted(self.display_order) != sorted(METHOD_VARIANTS):
            raise ValueError(
                f"display_order must be {list(METHOD_VARIANTS)} in some order (each once)"
            )
        if self.chosen_variant not in self.display_order:
            raise ValueError("chosen_variant must be one of display_order")
        return self


def consent_record(item: dict) -> dict:
    return {
        "consent_version": item["consent_version"]["S"],
        "consent_text_sha256": item["consent_text_sha256"]["S"],
        "agreed_at": item["agreed_at"]["S"],
    }


def onboarding_record(item: dict) -> dict:
    return {
        "consent_version": item["consent_version"]["S"],
        "display_order": [v["S"] for v in item["display_order"]["L"]],
        "chosen_variant": item["chosen_variant"]["S"],
        "shown_at": opt_s(item, "shown_at"),
        "chosen_at": opt_s(item, "chosen_at"),
        "received_at": item["received_at"]["S"],
    }


def latest_consent(member_id: str) -> dict | None:
    """The member's most recently agreed consent item (any version), or None."""
    items = query_prefix(member_id, consent_sk(""))
    return max(items, key=lambda i: (i["agreed_at"]["S"], i["SK"]["S"]), default=None)


def session_meta_fields(member_id: str, required_version: str) -> dict | None:
    """META attributes linking a new session to the consent (and onboarding) it started under.

    With a required version, that version's consent only: None when the member has not agreed
    to it (the caller refuses the session). Without one, the latest consent if any, and {} when
    the member has none (nothing to copy)."""
    consent = (
        get_item(member_id, consent_sk(required_version))
        if required_version
        else latest_consent(member_id)
    )
    if consent is None:
        return None if required_version else {}
    version = consent["consent_version"]["S"]
    fields = {"consent_version": s(version), "consent_agreed_at": consent["agreed_at"]}
    onboarding = get_item(member_id, onboarding_sk(version))
    if onboarding is not None:
        fields["onboarding_chosen_variant"] = onboarding["chosen_variant"]
        fields["onboarding_display_order"] = onboarding["display_order"]
    return fields


def _put_once(item: dict) -> dict:
    """Write the item unless its key exists, then return what is stored (ours or the first)."""
    db = get_client()
    try:
        db.put_item(TableName=table(), Item=item, ConditionExpression="attribute_not_exists(SK)")
    except db.exceptions.ConditionalCheckFailedException:
        pass
    pk, sk = item["PK"]["S"], item["SK"]["S"]
    saved = get_item(pk[2:], sk)
    if saved is None:  # pragma: no cover - written or present a moment ago
        raise ApiError(503, "retry_later", "participant record unavailable")
    return saved


@router.get("/participant/consent")
def get_participant_consent(
    consent_version: str | None = Query(
        default=None, max_length=VERSION_MAX, pattern=VERSION_PATTERN
    ),
    member_id: str = Depends(current_member),
):
    consent = (
        get_item(member_id, consent_sk(consent_version))
        if consent_version
        else latest_consent(member_id)
    )
    if consent is None:
        return {"consent": None, "onboarding": None}
    onboarding = get_item(member_id, onboarding_sk(consent["consent_version"]["S"]))
    return {
        "consent": consent_record(consent),
        "onboarding": onboarding_record(onboarding) if onboarding else None,
    }


@router.put("/participant/consent")
def put_participant_consent(body: ConsentRequest, member_id: str = Depends(current_member)):
    saved = _put_once(
        {
            **key(member_id, consent_sk(body.consent_version)),
            "consent_version": s(body.consent_version),
            "consent_text_sha256": s(body.consent_text_sha256),
            "agreed_at": s(now_iso()),
        }
    )
    if saved["consent_text_sha256"]["S"] != body.consent_text_sha256:
        raise ApiError(
            409,
            "conflict",
            "this consent version was agreed with a different text",
            {"consent_version": body.consent_version},
        )
    return consent_record(saved)


@router.put("/participant/onboarding")
def put_participant_onboarding(body: OnboardingRequest, member_id: str = Depends(current_member)):
    settings = get_settings()
    if settings.app_env == "study":
        # The study offers only methods it runs (STUDY_VARIANTS, like POST /sessions).
        for variant in body.display_order:
            if variant not in settings.study_variants:
                raise ApiError(
                    403,
                    "variant_not_allowed",
                    "this variant does not start sessions in this environment",
                    {"variant": variant},
                )
    if get_item(member_id, consent_sk(body.consent_version)) is None:
        raise ApiError(
            409,
            "consent_required",
            "agree to this consent version first",
            {"consent_version": body.consent_version},
        )
    saved = _put_once(
        {
            **key(member_id, onboarding_sk(body.consent_version)),
            "consent_version": s(body.consent_version),
            "display_order": {"L": [s(v) for v in body.display_order]},
            "chosen_variant": s(body.chosen_variant),
            **({"shown_at": s(body.shown_at)} if body.shown_at is not None else {}),
            **({"chosen_at": s(body.chosen_at)} if body.chosen_at is not None else {}),
            "received_at": s(now_iso()),
        }
    )
    stored = onboarding_record(saved)
    if (stored["display_order"], stored["chosen_variant"]) != (
        body.display_order,
        body.chosen_variant,
    ):
        # Analysis keeps the first choice; a different one is refused, not overwritten.
        raise ApiError(
            409,
            "conflict",
            "a different writing method was already chosen for this consent version",
            {
                "display_order": stored["display_order"],
                "chosen_variant": stored["chosen_variant"],
            },
        )
    return stored
