"""The approved consent texts (contract 2.26.0): app/consent_version.py APPROVED_CONSENTS must
hold, for every approved file contract/consent/<version>.txt and nothing else, the SHA-256 of the
file's exact bytes. A file that still starts with DRAFT_MARKER (the placeholder) must have no entry,
so the study never stores or requires it. The SDK checks its copy of the table against the same
files (editor/packages/editor-sdk/test/consent.test.ts)."""

import hashlib
import re

import pytest

from app.config import REPO_ROOT
from app.consent_version import (
    APPROVED_CONSENTS,
    DRAFT_MARKER,
    VERSION_MAX,
    VERSION_PATTERN,
    check_study_consent_version,
)

CONSENT_DIR = REPO_ROOT / "contract" / "consent"
UPDATE = "server app/consent_version.py and SDK src/consent.ts"


def _files() -> dict:
    files = {p.stem: p for p in sorted(CONSENT_DIR.glob("*.txt"))}
    assert files, "contract/consent/ has no consent text"
    return files


def test_table_matches_the_approved_consent_files():
    files = _files()
    assert set(APPROVED_CONSENTS) <= set(files), "APPROVED_CONSENTS names a missing file"
    for version, path in files.items():
        data = path.read_bytes()
        digest = hashlib.sha256(data).hexdigest()
        if data.decode("utf-8").startswith(DRAFT_MARKER):
            # A placeholder is never approved: the study refuses it everywhere.
            assert version not in APPROVED_CONSENTS, (
                f"{path.name} is still a draft ({DRAFT_MARKER}): remove it from APPROVED_CONSENTS"
            )
            with pytest.raises(ValueError, match="not an approved consent version"):
                check_study_consent_version(version)
            continue
        assert data.endswith(b"\n") and not data.endswith(b"\n\n"), path.name
        assert APPROVED_CONSENTS.get(version) == digest, (
            f"{path.name} is approved wording: set APPROVED_CONSENTS[{version!r}] = {digest!r} "
            f"({UPDATE}). Never edit an approved file a study record may name; ship new "
            "wording as a new version id"
        )


def test_versions_are_version_ids_and_texts_are_plain_utf8_with_lf():
    # The hash is over the raw bytes (.gitattributes keeps them LF on every checkout).
    for version, path in _files().items():
        assert len(version) <= VERSION_MAX and re.match(VERSION_PATTERN, version), version
        data = path.read_bytes()
        data.decode("utf-8")
        assert not data.startswith(b"\xef\xbb\xbf"), f"{path.name} starts with a BOM"
        assert b"\r" not in data, f"{path.name} has CR line endings"
