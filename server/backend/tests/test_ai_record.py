"""AiRecord projection (GET /sessions/{sid}/ai), pinned by the fixture the SDK audit also reads."""

import json
from pathlib import Path

import pytest

from app.hashing import json_sha256
from app.routes.ai import ai_record
from app.store import get_client, item_json, table
from tests.helpers import Session

FIXTURE = json.loads((Path(__file__).parent / "fixtures" / "ai_record_cases.json").read_text())
CASES = FIXTURE["cases"]


def _with_sid(value, sid):
    return json.loads(json.dumps(value).replace("S#SID#", f"S#{sid}#"))


@pytest.mark.parametrize("case", CASES, ids=[c["name"] for c in CASES])
def test_ai_record_matches_fixture(case):
    assert ai_record(case["item"]) == case["expected"]
    assert item_json(case["item"]) == case["export_row"]
    expected = case["expected"]
    assert json_sha256({**expected, "model_id": expected["model_id"]}) == case["v1_source_sha256"]
    suggestion = expected["suggestion"] or {}
    v2 = {
        "suggestion_id": expected["suggestion_id"],
        "base_seq": expected["base_seq"],
        "context": expected["context"],
        "model_id": expected["model_id"],
        "proposed_sha256": suggestion.get("proposed_sha256"),
        "candidate_sha256s": [c["sha256"] for c in suggestion.get("candidates", [])],
    }
    assert json_sha256(v2) == case["v2_source_sha256"]


def test_list_ai_response_is_byte_identical(client):
    sess = Session.create(client)
    member_pk = None
    for case in CASES:
        item = _with_sid(case["item"], sess.sid)
        member_pk = item["PK"]
        get_client().put_item(TableName=table(), Item=item)
    assert member_pk == {"S": "M#member1"}
    response = client.get(f"{sess.url}/ai")
    assert response.status_code == 200
    by_id = {c["expected"]["suggestion_id"]: c["expected"] for c in CASES}
    expected = {"requests": [by_id[i] for i in FIXTURE["list_order"]]}
    assert response.content == json.dumps(
        expected, ensure_ascii=False, separators=(",", ":")
    ).encode("utf-8")


def test_selection_without_text_is_not_silently_empty():
    odd = FIXTURE["selection_without_text"]["export_row"]
    item = {k: {"N": str(v)} if isinstance(v, int) else {"S": v} for k, v in odd.items()}
    with pytest.raises(KeyError):
        ai_record(item)
