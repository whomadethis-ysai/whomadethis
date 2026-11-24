"""Which variants may start sessions in the study: STUDY_VARIANTS, a JSON list of variant names
(default [] = none). Read only when APP_ENV=study (app/routes/sessions.py, contract 2.25.0).

No dependencies and no syntax newer than the deploy runner's python3, so
scripts/render_taskdef.py can import it there (like app/research_viewers.py).
"""

import json
import re

# Same as the variant rule of POST /sessions (app/routes/sessions.py VARIANT_RE, SPEC 7.1).
VARIANT_NAME = re.compile(r"^(?:_template|[a-z][a-z0-9]*(-[a-z0-9]+)+)$")


def check_study_variants(value: object) -> list[str]:
    """The value itself when it is a list of distinct variant names. ValueError otherwise, so a
    typo stops the server at startup instead of silently refusing every participant."""
    if not isinstance(value, list):
        raise ValueError("STUDY_VARIANTS must be a JSON list of variant names")
    for item in value:
        if not isinstance(item, str) or not VARIANT_NAME.match(item):
            raise ValueError(f"STUDY_VARIANTS items must be variant names, got {item!r}")
    if len(set(value)) != len(value):
        raise ValueError("STUDY_VARIANTS must not repeat a variant")
    return value


def parse_study_variants(raw: str) -> list[str]:
    """STUDY_VARIANTS as written in the environment -> the list. ValueError when it is not JSON
    or not a list of variant names."""
    try:
        value = json.loads(raw)
    except ValueError as e:
        raise ValueError(f"STUDY_VARIANTS must be a JSON list of variant names: {e}") from e
    return check_study_variants(value)
