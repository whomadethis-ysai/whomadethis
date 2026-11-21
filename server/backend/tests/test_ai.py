import uuid

import pytest

from app.config import get_settings
from app.errors import ApiError
from app.mock_ai import mock_suggestion
from app.routes import ai as ai_routes
from app.store import (
    ai_req_sk,
    ai_res_sk,
    aiactive_sk,
    get_client,
    get_item,
    key,
    meta_sk,
    table,
)
from tests.helpers import Session


def test_mock_revision_prefixes_first_word():
    assert mock_suggestion("revision", "오늘은 날씨가 좋다") == "[수정]오늘은 날씨가 좋다"
    assert mock_suggestion("revision", "  앞 공백") == "  [수정]앞 공백"


def test_mock_is_deterministic():
    assert mock_suggestion("sentence", "문장") == mock_suggestion("sentence", "문장")
    assert mock_suggestion("structure", "가. 나.") == "나. 가."


def test_mock_keeps_paragraph_breaks():
    two = "첫 문단이다.\n둘째 문단이다."
    assert mock_suggestion("structure", two) == "둘째 문단이다.\n첫 문단이다."
    assert mock_suggestion("revision", two) == "[수정]첫 문단이다.\n둘째 문단이다."


def test_buttons_hide_prompts(client, sess):
    buttons = client.get(f"{sess.url}/buttons").json()["buttons"]
    assert [b["id"] for b in buttons] == ["outline", "storyline", "expand", "logic", "vocab"]
    assert all(set(b) == {"id", "label", "stage", "input", "output"} for b in buttons)


def test_ai_returns_mock_suggestion(sess):
    resp = sess.ai()
    assert resp.status_code == 200
    data = resp.json()
    assert data["original"] == "오늘은 날씨가 좋다"
    assert data["proposed"] == "[수정]오늘은 날씨가 좋다"
    assert data["stage"] == "revision"
    req = get_item("member1", ai_req_sk(sess.sid, data["suggestion_id"]))
    assert req["status"]["S"] == "pending"
    assert req["proposed_sha256"]["S"] == data["proposed_sha256"]
    assert "오늘은 날씨가 좋다" in req["rendered_prompt"]["S"]


def test_same_request_id_returns_stored_result(sess):
    rid = str(uuid.uuid4())
    first = sess.ai(request_id=rid).json()
    second = sess.ai(request_id=rid, selection={"from": 1, "to": 3, "text": "다른"})
    assert second.json() == first


def test_unknown_button_is_rejected(sess):
    assert sess.ai(button_id="nope").status_code == 400


def test_selection_hash_must_match(sess):
    resp = sess.ai(selection_sha256="0" * 64)
    assert resp.status_code == 400


def test_base_seq_ahead_of_server_is_limited(client):
    a = Session.create(client)
    assert a.ai(base_seq=91).status_code == 400
    assert a.ai(base_seq=90).status_code == 200


def test_outline_uses_topic_and_is_final(sess):
    resp = sess.ai("outline", selection=None, selection_sha256=None)
    assert resp.status_code == 200
    data = resp.json()
    assert data["output"] == "panel"
    assert data["original"] == ""
    assert data["proposed"] == "[mock] 개요\n1. 주말 이야기 소개\n2. 경험\n3. 정리"
    # Panel does not hold the active slot: another request works at once.
    assert sess.ai().status_code == 200


def test_selection_buttons_need_a_selection(sess):
    assert sess.ai("expand", selection=None, selection_sha256=None).status_code == 400


def test_second_request_while_pending_is_busy(sess):
    first = sess.ai().json()
    resp = sess.ai()
    assert resp.status_code == 409
    body = resp.json()["error"]
    assert body["code"] == "ai_busy"
    assert body["details"]["active_suggestion_id"] == first["suggestion_id"]
    state = sess.client.get(sess.url).json()["active_suggestion"]
    assert state["suggestion_id"] == first["suggestion_id"]
    assert state["status"] == "pending"


def test_ai_needs_lease(sess):
    assert sess.ai(client_id=str(uuid.uuid4())).status_code == 409


def test_rate_limit(monkeypatch):
    from fastapi.testclient import TestClient

    from app.main import app

    client = TestClient(app, headers={"Authorization": "Bearer dev-member3"})
    monkeypatch.setattr(get_settings(), "ai_rate_per_min", 2)
    # Keep the requests in the same rate bucket even if the wall clock crosses a minute.
    now = ai_routes.now_dt()
    monkeypatch.setattr(ai_routes, "now_dt", lambda: now)
    for _ in range(2):
        s = Session.create(client)
        assert s.ai().status_code == 200
    s = Session.create(client)
    resp = s.ai()
    assert resp.status_code == 429
    assert resp.json()["error"]["code"] == "rate_limited"
    assert resp.json()["error"]["details"]["retry_after_sec"] >= 1


def _crash(sess, rid: str, attempt: int = 1) -> None:
    """Leave the REQ in processing past processing_until, as if the server died mid-call."""
    get_client().update_item(
        TableName=table(),
        Key=key("member1", ai_req_sk(sess.sid, rid)),
        UpdateExpression="SET #st = :p, processing_until = :u, attempt = :a "
        "REMOVE #resp, proposed_sha256, completed_at",
        ExpressionAttributeNames={"#st": "status", "#resp": "response"},
        ExpressionAttributeValues={
            ":p": {"S": "processing"},
            ":u": {"S": "2020-01-01T00:00:00.000Z"},
            ":a": {"N": str(attempt)},
        },
    )


def test_expired_attempt_1_is_taken_over(sess, monkeypatch):
    calls = []
    real = ai_routes.mock_suggestion
    monkeypatch.setattr(ai_routes, "mock_suggestion", lambda *a: calls.append(a) or real(*a))
    rid = str(uuid.uuid4())
    first = sess.ai(request_id=rid).json()
    _crash(sess, rid)
    resp = sess.ai(request_id=rid)
    assert resp.status_code == 200
    assert resp.json() == first
    assert len(calls) == 2
    req = get_item("member1", ai_req_sk(sess.sid, rid))
    assert req["status"]["S"] == "pending"
    assert req["attempt"]["N"] == "2"
    assert get_item("member1", ai_res_sk(sess.sid, rid, 2)) is not None
    assert get_item("member1", aiactive_sk(sess.sid))["suggestion_id"]["S"] == rid


def test_expired_attempt_2_fails(sess):
    rid = str(uuid.uuid4())
    sess.ai(request_id=rid)
    _crash(sess, rid, attempt=2)
    resp = sess.ai(request_id=rid)
    assert resp.status_code == 502
    assert resp.json()["error"]["code"] == "llm_error"
    req = get_item("member1", ai_req_sk(sess.sid, rid))
    assert req["status"]["S"] == "failed"
    assert req["error_code"]["S"] == "abandoned_processing"
    assert get_item("member1", aiactive_sk(sess.sid)) is None


def test_late_attempt_1_cannot_overwrite_attempt_2(sess):
    rid = str(uuid.uuid4())
    first = sess.ai(request_id=rid).json()
    _crash(sess, rid)
    until = get_item("member1", ai_req_sk(sess.sid, rid))["processing_until"]["S"]
    assert ai_routes._take_over("member1", sess.sid, rid, until) == 2
    late = dict(first, proposed="late")
    with pytest.raises(ApiError) as err:
        ai_routes.finalize("member1", sess.sid, rid, "replace", late, "late", 1)
    assert err.value.status == 409
    req = get_item("member1", ai_req_sk(sess.sid, rid))
    assert (req["status"]["S"], req["attempt"]["N"]) == ("processing", "2")
    assert get_item("member1", ai_res_sk(sess.sid, rid, 1))["raw"]["S"] == "late"
    assert ai_routes.finalize("member1", sess.sid, rid, "replace", first, "ok", 2) == first
    assert get_item("member1", ai_req_sk(sess.sid, rid))["status"]["S"] == "pending"


def test_expired_request_after_submit_is_abandoned(sess):
    rid = str(uuid.uuid4())
    sess.ai(request_id=rid)
    _crash(sess, rid)
    get_client().update_item(
        TableName=table(),
        Key=key("member1", meta_sk(sess.sid)),
        UpdateExpression="SET #st = :s",
        ExpressionAttributeNames={"#st": "status"},
        ExpressionAttributeValues={":s": {"S": "submitted"}},
    )
    assert sess.ai(request_id=rid).json()["error"]["code"] == "session_closed"
    assert get_item("member1", ai_req_sk(sess.sid, rid))["status"]["S"] == "abandoned"


def test_large_ai_text_goes_to_a_blob(tmp_path, monkeypatch):
    from app import blobs

    monkeypatch.setattr(blobs, "root", lambda: tmp_path)
    small = blobs.text_attr("member1", "sid", "rid", "req", "rendered_prompt", "짧은 글")
    assert small == {"rendered_prompt": {"S": "짧은 글"}}
    big_text = "가" * 30_000  # 90 KB in UTF-8
    big = blobs.text_attr("member1", "sid", "rid", "req", "rendered_prompt", big_text)
    assert "rendered_prompt" not in big
    stored = blobs.get_json(big["rendered_prompt_s3_key"]["S"])
    assert stored == {"rendered_prompt": big_text}
