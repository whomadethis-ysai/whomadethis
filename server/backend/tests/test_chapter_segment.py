"""Server-side Chapter segmentation (app/chapter_segment.py) and the freeze check that uses it.

The parity cases are generated from the SDK's chapterManifest
(editor/packages/editor-sdk/test/gen-chapter-segmentation-cases.ts) and committed in both
fixture folders. The stored-bytes pins below were captured on the route before the check existed.
"""

import copy
import hashlib
import json
from pathlib import Path

import pytest

from app.chapter_segment import SegmentationError, chapter_manifest
from app.hashing import json_sha256, str_sha256
from app.routes.chapters import manifest_sk
from app.store import get_client, get_item, key, now_iso, s, table
from tests.test_chapter_review import chapter_buttons, chapter_setup, freeze_body  # noqa: F401

HERE = Path(__file__).parent
FIXTURE = HERE / "fixtures" / "chapter-segmentation-cases.json"
SDK_FIXTURE = (
    HERE.parents[2]
    / "editor"
    / "packages"
    / "editor-sdk"
    / "test"
    / "fixtures"
    / "chapter-segmentation-cases.json"
)
CASES = json.loads(FIXTURE.read_text(encoding="utf-8"))

# Captured on the route before the segmentation check (chapter_setup + freeze_body, v2).
PINNED_MANIFEST_ATTR_SHA = "fc39b385df7837c65f77bb75f6a2cc6e826859839a04f2f037965c9d6b81dbc0"
PINNED_RECEIPT_SHA = "e81a26d36e723b50516535fb9f48202db784055c1527333e6ac539749d9788bb"
PINNED_MANIFEST_SHA256 = "0ce340e0b69bc10b144ff58a6597347fb11c50e387f12ead880cbc72173c8a99"


@pytest.fixture(autouse=True)
def _buttons(chapter_buttons):  # noqa: F811
    pass


def _sha(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def test_fixture_has_the_parity_traps():
    names = {c["name"] for c in CASES}
    assert len(CASES) >= 15
    for trap in (
        "585cp-4.5-rounds-up-to-5-not-bankers",
        "325cp-2.5-rounds-up-to-3-not-bankers",
        "bom-after-period-splits-like-js",
        "info-separators-and-nel-do-not-split-like-js",
        "emoji-and-astral-utf16-offsets",
        "exact-dp-tie-keeps-first-split",
    ):
        assert trap in names
    by_name = {c["name"]: c for c in CASES}
    assert (
        len(by_name["585cp-4.5-rounds-up-to-5-not-bankers"]["expected_manifest"]["chapters"]) == 5
    )


def test_fixture_copies_are_identical():
    assert SDK_FIXTURE.read_bytes() == FIXTURE.read_bytes()


@pytest.mark.parametrize("case", CASES, ids=[c["name"] for c in CASES])
def test_python_port_matches_sdk(case):
    assert chapter_manifest(case["doc"], case["final_seq"]) == case["expected_manifest"]


def test_port_rejects_what_the_sdk_rejects():
    with pytest.raises(SegmentationError, match="empty"):
        chapter_manifest({"type": "doc", "content": [{"type": "paragraph"}]}, 0)
    with pytest.raises(SegmentationError, match="final_seq"):
        chapter_manifest(CASES[0]["doc"], -1)
    hard_break = {
        "type": "doc",
        "content": [
            {
                "type": "paragraph",
                "content": [{"type": "text", "text": "글"}, {"type": "hardBreak"}],
            }
        ],
    }
    with pytest.raises(SegmentationError, match="hardBreak"):
        chapter_manifest(hard_break, 0)


def shifted_manifest(manifest: dict) -> dict:
    """Structurally valid (passes _verify_manifest) but not the document-grounded-v1 split."""
    shifted = copy.deepcopy(manifest)
    first, second = shifted["chapters"][0], shifted["chapters"][1]
    a, b = first["spans"][0], second["spans"][0]
    a["end_cp"] -= 1
    a["to_pm"] -= 1
    b["start_cp"] -= 1
    b["from_pm"] -= 1
    moved = first["text"][-1]
    first["text"] = first["text"][:-1]
    second["text"] = moved + second["text"]
    for chapter in (first, second):
        chapter["text_sha256"] = str_sha256(chapter["text"])
        chapter["length_cp"] = len(chapter["text"])
    return shifted


def test_canonical_freeze_stores_the_same_bytes(client):
    sess, manifest = chapter_setup(client)
    response = client.post(f"{sess.url}/chapters", json=freeze_body(manifest))
    assert response.status_code == 200, response.text
    item = get_item("member1", manifest_sk(sess.sid))
    assert _sha(item["manifest"]["S"]) == PINNED_MANIFEST_ATTR_SHA
    assert _sha(item["receipt"]["S"]) == PINNED_RECEIPT_SHA
    assert item["manifest_sha256"]["S"] == PINNED_MANIFEST_SHA256
    assert response.json()["manifest_sha256"] == PINNED_MANIFEST_SHA256


def _store_legacy(sess, manifest: dict) -> dict:
    """Write a MANIFEST item the way the route did before the check (no segmentation_checked)."""
    body = freeze_body(manifest)
    stored = {
        "manifest": manifest,
        "manifest_sha256": json_sha256(manifest),
        "evidence_sha256": body["evidence_sha256"],
        "coverage": body["coverage"],
        "evidence_schema": body["evidence_schema"],
    }
    get_client().put_item(
        TableName=table(),
        Item={
            **key("member1", manifest_sk(sess.sid)),
            "manifest": s(json.dumps(manifest, ensure_ascii=False, sort_keys=True)),
            "manifest_sha256": s(json_sha256(manifest)),
            "evidence_sha256": s(body["evidence_sha256"]),
            "evidence_schema": s(body["evidence_schema"]),
            "coverage": s(json.dumps(body["coverage"], sort_keys=True)),
            "receipt": s(json.dumps(stored, ensure_ascii=False, sort_keys=True)),
            "created_at": s(now_iso()),
        },
    )
    return body


def test_legacy_frozen_manifest_is_never_revalidated_on_retry(client):
    sess, manifest = chapter_setup(client)
    legacy = shifted_manifest(manifest)
    body = _store_legacy(sess, legacy)
    before = get_item("member1", manifest_sk(sess.sid))
    retry = client.post(f"{sess.url}/chapters", json=body)
    assert retry.status_code == 200, retry.text
    assert retry.json()["manifest"] == legacy
    assert get_item("member1", manifest_sk(sess.sid)) == before
    # A different (even canonical) manifest is still a conflict, as before.
    other = client.post(f"{sess.url}/chapters", json=freeze_body(manifest))
    assert other.status_code == 409
    assert other.json()["error"]["code"] == "manifest_conflict"


def test_legacy_item_reports_not_server_checked(client):
    sess, manifest = chapter_setup(client)
    _store_legacy(sess, shifted_manifest(manifest))
    state = client.get(f"{sess.url}/chapters").json()
    assert state["segmentation_server_checked"] is False
    assert state["proposed_manifest"] is None


def test_shifted_boundary_is_rejected_and_nothing_is_stored(client):
    sess, manifest = chapter_setup(client)
    response = client.post(f"{sess.url}/chapters", json=freeze_body(shifted_manifest(manifest)))
    assert response.status_code == 400, response.text
    assert response.json()["error"]["code"] == "invalid_manifest"
    assert get_item("member1", manifest_sk(sess.sid)) is None


def test_get_proposes_the_manifest_until_frozen(client):
    sess, manifest = chapter_setup(client)
    before = client.get(f"{sess.url}/chapters").json()
    assert before["proposed_manifest"] == manifest
    assert before["segmentation_server_checked"] is False
    frozen = client.post(f"{sess.url}/chapters", json=freeze_body(manifest))
    assert frozen.status_code == 200
    assert frozen.json()["segmentation_server_checked"] is True
    after = client.get(f"{sess.url}/chapters").json()
    assert after["proposed_manifest"] is None
    assert after["segmentation_server_checked"] is True
    item = get_item("member1", manifest_sk(sess.sid))
    assert item["segmentation_checked"]["S"] == "document-grounded-v1"
    assert "segmentation_checked" not in json.loads(item["receipt"]["S"])


def test_reconcile_check_chapters_reports_without_writing(client, capsys):
    from scripts.reconcile import main

    good, manifest = chapter_setup(client)
    assert client.post(f"{good.url}/chapters", json=freeze_body(manifest)).status_code == 200
    legacy, legacy_manifest = chapter_setup(client)
    _store_legacy(legacy, shifted_manifest(legacy_manifest))
    before = get_item("member1", manifest_sk(legacy.sid))
    capsys.readouterr()
    assert main(["--check-chapters"]) == 1
    out = capsys.readouterr().out
    assert f"member1 {good.sid}: ok (server-checked)" in out
    assert f"member1 {legacy.sid}: mismatch (legacy)" in out
    # The test table is shared, so other tests' sessions may be listed too.
    assert "(nothing was changed)" in out
    assert get_item("member1", manifest_sk(legacy.sid)) == before
