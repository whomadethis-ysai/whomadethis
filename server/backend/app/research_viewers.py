"""Who may read the shared research dashboard snapshot: RESEARCH_VIEWERS, a JSON list of
member ids (default [] = nobody). See app/routes/research.py.

No dependencies and no syntax newer than the deploy runner's python3, so
scripts/render_taskdef.py can import it there (like app/model_catalog.py).
"""

import json


def check_viewers(value: object) -> list[str]:
    """The value itself when it is a list of member ids: non-empty strings without
    surrounding whitespace (a padded id would never match a member). ValueError otherwise."""
    if not isinstance(value, list):
        raise ValueError("RESEARCH_VIEWERS must be a JSON list of member ids")
    for item in value:
        if not isinstance(item, str) or not item or item != item.strip():
            raise ValueError(
                "RESEARCH_VIEWERS items must be non-empty strings without surrounding "
                f"whitespace, got {item!r}"
            )
    return value


def parse_viewers(raw: str) -> list[str]:
    """RESEARCH_VIEWERS as written in the environment -> the list. ValueError when it is not
    JSON or not a list of member ids."""
    try:
        value = json.loads(raw)
    except ValueError as e:
        raise ValueError(f"RESEARCH_VIEWERS must be a JSON list of member ids: {e}") from e
    return check_viewers(value)
