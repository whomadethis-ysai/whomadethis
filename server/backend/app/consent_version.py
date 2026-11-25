"""Consent version ids (contract 2.26.0): the `consent_version` of PUT /participant/consent and
the REQUIRED_CONSENT_VERSION setting (default "" = not enforced; read only when APP_ENV=study,
app/routes/sessions.py).

No dependencies and no syntax newer than the deploy runner's python3, so
scripts/render_taskdef.py can import it there (like app/study_variants.py).
"""

import re

# Same rule as the other version ids sent at session creation (app/routes/sessions.py
# VERSION_PATTERN): lowercase letters and digits in hyphen-separated groups, at most 64.
VERSION_PATTERN = r"^[a-z0-9]+(-[a-z0-9]+)*$"
VERSION_MAX = 64
_VERSION_RE = re.compile(VERSION_PATTERN)


def check_required_consent_version(value: object) -> str:
    """The value itself when it is "" (not enforced) or a version id. ValueError otherwise, so
    a typo stops the server at startup instead of refusing every participant's session."""
    if not isinstance(value, str):
        raise ValueError("REQUIRED_CONSENT_VERSION must be a string")
    if value and (len(value) > VERSION_MAX or not _VERSION_RE.match(value)):
        raise ValueError(
            "REQUIRED_CONSENT_VERSION must be empty or a version id "
            f"(lowercase letters and digits in hyphen-separated groups, at most 64), got {value!r}"
        )
    return value
