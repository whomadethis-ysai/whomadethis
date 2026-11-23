"""Cheap stand-in for SPEC stage C (server/docs/SPEC.md 10): one CONTRACT_VERSION everywhere
people read it, and chapter 7 ("공통 계약 (두 SPEC에 동일)") identical in both SPECs.

The SPECs were synced with the code up to contract 2.22.0 (lead approval, 2026-11-23), so these
checks now guard: a change to chapter 7 or the contract version must land in both SPECs."""

import re
from pathlib import Path

from app.config import CONTRACT_VERSION

ROOT = Path(__file__).resolve().parents[3]
SPECS = (ROOT / "server/docs/SPEC.md", ROOT / "editor/docs/SPEC.md")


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


def test_chapter_7_is_identical_in_both_specs():
    server, editor = (chapter_7(spec) for spec in SPECS)
    assert server == editor


def test_spec_contract_version_matches_code():
    for spec in SPECS:
        version = _one(r"계약 버전은 \*\*([^*]+)\*\*", chapter_7(spec), spec.name)
        assert version == CONTRACT_VERSION, spec
