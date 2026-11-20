"""Shared shape of the four-dimension rubric answers (adoption-v1, chapter-contribution-v1).

Only types and validation live here. Each protocol model keeps its own rubric_version, its
own identity fields and its own field order (the order of the API response), and the SDK
keeps each protocol's wording (adoption.ts, chapter-review.ts). Stored records are the
canonical JSON of model_dump(), so nothing here may add a defaulted field: that would change
existing rows and break idempotent retries (tests/test_rubric.py pins the bytes).
"""

from typing import Annotated, Literal, get_args

from pydantic import AfterValidator, BaseModel, ConfigDict, Field

RATING_VALUES = ("1", "2", "3", "4", "5", "uncertain", "not_applicable")
RatingValue = Literal[*RATING_VALUES]
FOUR_LEVEL_DIMENSIONS = ("content", "structure", "expression", "word")
assert get_args(RatingValue) == RATING_VALUES


class FourLevelRatings(BaseModel):
    model_config = ConfigDict(extra="forbid")
    content: RatingValue
    structure: RatingValue
    expression: RatingValue
    word: RatingValue


assert tuple(FourLevelRatings.model_fields) == FOUR_LEVEL_DIMENSIONS


def _nonblank_stripped(value: str) -> str:
    if not value.strip():
        raise ValueError("reason must be nonblank")
    return value.strip()


# How much of it feels like the writer's own: 1-5, a real int (no "3", True or 3.0).
Ownership = Annotated[int, Field(ge=1, le=5, strict=True)]
# 1-2000 characters as sent, nonblank, stored stripped.
Reason = Annotated[str, Field(min_length=1, max_length=2000), AfterValidator(_nonblank_stripped)]
