"""Consent version ids and the approved consent texts (contract 2.26.0): the `consent_version` of
PUT /participant/consent, the REQUIRED_CONSENT_VERSION setting (default "" = not enforced; read
only when APP_ENV=study, app/routes/sessions.py) and STUDY_TEST_MEMBERS (the study's test
accounts, which skip the consent and onboarding checks).

APPROVED_CONSENTS maps each approved consent version to the SHA-256 of the exact bytes of
contract/consent/<version>.txt (the one source of the text). In the study PUT /participant/consent
accepts only these versions with these hashes and the session gate only a record with that hash.
A file that still starts with DRAFT_MARKER (a placeholder, not the approved wording) has no entry,
so the study can never store or require it. When the approved wording lands, add its hash here and
in the SDK's src/consent.ts in the same commit: tests/test_consent_texts.py and the SDK's
test/consent.test.ts compare both tables with the files. An approved file is never edited once a
study record may exist (the first record of a version wins, PUT /participant/consent 409); new
wording gets a new version id (study-consent-v2).

No dependencies and no syntax newer than the deploy runner's python3, so
scripts/render_taskdef.py can import it there (like app/study_variants.py).
"""

import json
import re

# Same rule as the other version ids sent at session creation (app/routes/sessions.py
# VERSION_PATTERN): lowercase letters and digits in hyphen-separated groups, at most 64.
VERSION_PATTERN = r"^[a-z0-9]+(-[a-z0-9]+)*$"
VERSION_MAX = 64
_VERSION_RE = re.compile(VERSION_PATTERN)

# First line of a consent file that is still a placeholder; such a file is never approved.
DRAFT_MARKER = "초안 — 승인 전 문구"

# Version -> SHA-256 of the exact approved UTF-8 file bytes. Changes require a new version.
APPROVED_CONSENTS: dict[str, str] = {
    "study-consent-v1": "2ca9434575bb8ffb012167faa0d3df31a49e93f4eeac1027ab7897425cfa047b",
    # v2 (11/30): v6 is the study final with Judge disclosure off, so the machine-evaluation
    # wording of v1 is dropped (lead decision, issue #106).
    "study-consent-v2": "76e2eb8e14af505dce6770eda71178e7b7a41b190b1ca16461f24cf3edb0ec30",
    # v3 (11/30): v2 plus one sentence allowing post-study machine evaluation of submitted text
    # and writing records, so the Judge may run on study sessions after the study.
    "study-consent-v3": "fc05767e959c0ef98cdcd042ff3c0bc40bfb4e966576230fa523adae1a4f9592",
    # v4 (11/30): v3 with the time per writing and "more writings with the same code" (either
    # method, one at a time, contract 2.31.0; lead decision, issue #131).
    "study-consent-v4": "48172877c1ec723bcfecf980e1fdc5ab3a2bdc4fa83227f6fb957bb41cc09779",
}

# The study's test accounts by default (the lead and team members, not participants).
DEFAULT_STUDY_TEST_MEMBERS = ["lead", "member1", "member2", "member3", "member4"]
# Participant ids (user<n>, root AGENTS ch.2; user1-user10 are team rehearsal codes, participants
# start at user11): never a test account, so rehearsals take the participant flow.
_PARTICIPANT_ID_RE = re.compile(r"^user\d+$")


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


def check_study_consent_version(value: str) -> str:
    """In the study a non-empty REQUIRED_CONSENT_VERSION must also be approved (APPROVED_CONSENTS,
    never a placeholder file), so the gate never asks for a text no participant can agree to."""
    if value and value not in APPROVED_CONSENTS:
        raise ValueError(
            f"REQUIRED_CONSENT_VERSION {value!r} is not an approved consent version "
            f"(app/consent_version.py APPROVED_CONSENTS: {sorted(APPROVED_CONSENTS)})"
        )
    return value


def check_study_test_members(value: object) -> list[str]:
    """STUDY_TEST_MEMBERS: a list of distinct member ids (non-empty, no surrounding whitespace,
    never a participant id such as user3). ValueError otherwise, so a typo stops the server
    instead of gating a test account or exempting and marking a participant."""
    if not isinstance(value, list):
        raise ValueError("STUDY_TEST_MEMBERS must be a JSON list of member ids")
    for item in value:
        if not isinstance(item, str) or not item or item != item.strip():
            raise ValueError(
                "STUDY_TEST_MEMBERS items must be non-empty strings without surrounding "
                f"whitespace, got {item!r}"
            )
        if _PARTICIPANT_ID_RE.match(item):
            raise ValueError(
                f"STUDY_TEST_MEMBERS must not hold a participant id (user<n>), got {item!r}"
            )
    if len(set(value)) != len(value):
        raise ValueError("STUDY_TEST_MEMBERS must not repeat a member")
    return value


def parse_study_test_members(raw: str) -> list[str]:
    """STUDY_TEST_MEMBERS as written in the environment -> the list. ValueError when it is not
    JSON or not a list of member ids."""
    try:
        value = json.loads(raw)
    except ValueError as e:
        raise ValueError(f"STUDY_TEST_MEMBERS must be a JSON list of member ids: {e}") from e
    return check_study_test_members(value)
