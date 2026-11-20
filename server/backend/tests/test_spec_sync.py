"""Cheap stand-in for SPEC stage C (server/docs/SPEC.md 10): one CONTRACT_VERSION everywhere
people read it, and chapter 7 ("공통 계약 (두 SPEC에 동일)") identical in both SPECs.

The two SPEC checks are strict xfails: the SPECs have drifted (editor SPEC 7 lacks the
`403 reopen_disabled` and `409 channel_mismatch` rows, the reopen arrow and `reopens[].at`;
both still say contract 2.1.0) and editing a SPEC needs the lead's approval (AGENTS.md 3).
Once the SPECs are synced these tests pass, strict xfail turns that into a failure, and the
marker must be removed so the check guards from then on."""

import re
from pathlib import Path

import pytest

from app.config import CONTRACT_VERSION

ROOT = Path(__file__).resolve().parents[3]
SPECS = (ROOT / "server/docs/SPEC.md", ROOT / "editor/docs/SPEC.md")
SPEC_DRIFT = "SPEC sync pending lead approval (AGENTS.md 3): sync editor SPEC 7 and 7.0 version"


def _one(pattern: str, text: str, where: str) -> str:
    found = re.findall(pattern, text, flags=re.MULTILINE)
    assert len(found) == 1, f"{where}: expected one match of {pattern!r}, got {found}"
    return found[0]


def chapter_7(path: Path) -> str:
    text = path.read_text(encoding="utf-8")
    start, end = text.index("\n## 7. "), text.index("\n## 8. ")
    return text[start:end]


def test_contract_version_is_the_same_in_code_and_agents_md():
    sdk = (ROOT / "editor/packages/editor-sdk/src/api.ts").read_text(encoding="utf-8")
    agents = (ROOT / "AGENTS.md").read_text(encoding="utf-8")
    assert re.fullmatch(r"\d+\.\d+\.\d+", CONTRACT_VERSION)
    assert _one(r'^export const CONTRACT_VERSION = "([^"]+)";$', sdk, "api.ts") == CONTRACT_VERSION
    assert _one(r"계약 버전 (\S+)\(`CONTRACT_VERSION`\)", agents, "AGENTS.md") == CONTRACT_VERSION


def test_chapter_7_heading_bounds_exist_in_both_specs():
    for spec in SPECS:
        assert "## 7. 공통 계약 (두 SPEC에 동일)" in chapter_7(spec)


@pytest.mark.xfail(strict=True, reason=SPEC_DRIFT)
def test_chapter_7_is_identical_in_both_specs():
    server, editor = (chapter_7(spec) for spec in SPECS)
    assert server == editor


@pytest.mark.xfail(strict=True, reason=SPEC_DRIFT)
def test_spec_contract_version_matches_code():
    for spec in SPECS:
        version = _one(r"계약 버전은 \*\*([^*]+)\*\*", chapter_7(spec), spec.name)
        assert version == CONTRACT_VERSION, spec
