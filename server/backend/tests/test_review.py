import json
import uuid

import pytest

from app.hashing import json_sha256
from scripts.export import export
from tests.helpers import Session, doc_of, make_event, prov, session_body


def review_session(client):
    created = client.post("/api/v1/sessions", json=session_body(review_enabled=True)).json()
    sess = Session(client, created["session_id"], str(uuid.uuid4()))
    assert sess.lease().status_code == 200
    sess.send(payload={"steps": [], "chars": {"inserted": 3, "deleted": 0}})
    return sess


def baseline_body(sess):
    doc = doc_of([("인간 초안", prov())])
    return {
        "client_id": sess.client_id,
        "seq": sess.last_seq,
        "doc": doc,
        "doc_sha256": json_sha256(doc),
        "intent": "내 주장을 유지",
    }


def reveal(sess):
    doc = doc_of([("최종 글", prov())])
    assert sess.submit(doc).status_code == 200
    assert (
        sess.client.post(
            f"{sess.url}/survey/pre", json={"self_pct": 80, "reason": "직접 썼다"}
        ).status_code
        == 200
    )
    assert sess.client.get(f"{sess.url}/metrics").status_code == 200


def response_body(seq, event_id, **extra):
    return {
        "seq": seq,
        "event_id": event_id,
        "comparison": "previous",
        "intent_alignment": "closer",
        "authorship": "more",
        "importance": 2,
        "reason": "표현이 의도에 가까워졌다",
        **extra,
    }


def test_opt_in_and_server_draft_gate(client, sess):
    assert sess.client.get(f"{sess.url}/baseline").json() == {"enabled": False, "baseline": None}
    sess.send()
    assert sess.client.post(f"{sess.url}/baseline", json=baseline_body(sess)).status_code == 409
    s = review_session(client)
    assert s.ai().json()["error"]["code"] == "baseline_required"
    assert s.submit(doc_of([("글", prov())])).json()["error"]["code"] == "baseline_required"
    assert client.get(f"{s.url}/review").status_code == 409


def test_baseline_immutable_idempotent_and_scoped(client, anon):
    s = review_session(client)
    body = baseline_body(s)
    first = client.post(f"{s.url}/baseline", json=body)
    assert first.status_code == 200, first.text
    assert client.post(f"{s.url}/baseline", json=body).json() == first.json()
    assert client.get(f"{s.url}/baseline").json()["baseline"] == first.json()
    assert client.post(f"{s.url}/baseline", json={**body, "intent": "다른 의도"}).status_code == 409
    assert anon.get(f"{s.url}/baseline").status_code == 401
    assert (
        anon.get(f"{s.url}/baseline", headers={"Authorization": "Bearer dev-member2"}).status_code
        == 404
    )
    assert s.ai().status_code == 200


@pytest.mark.parametrize("bad", ["hash", "seq", "lease", "intent", "ai", "malformed"])
def test_baseline_rejects_invalid_inputs(client, bad):
    s = review_session(client)
    body = baseline_body(s)
    if bad == "hash":
        body["doc_sha256"] = "wrong"
    elif bad == "seq":
        body["seq"] += 1
    elif bad == "lease":
        body["client_id"] = str(uuid.uuid4())
    elif bad == "intent":
        body["intent"] = "   "
    elif bad == "malformed":
        body["doc"] = {"type": "doc", "content": [None]}
        body["doc_sha256"] = json_sha256(body["doc"])
    else:
        body["doc"] = doc_of([("AI 원문", prov("ai"))])
        body["doc_sha256"] = json_sha256(body["doc"])
    assert client.post(f"{s.url}/baseline", json=body).status_code in {400, 409, 422}
    assert client.get(f"{s.url}/baseline").json()["baseline"] is None


def test_review_real_event_only_after_reveal_immutable_export_and_post_freeze(
    client, anon, tmp_path
):
    s = review_session(client)
    assert client.post(f"{s.url}/baseline", json=baseline_body(s)).status_code == 200
    ev = make_event(s.sid, 2, payload={"steps": [], "chars": {"inserted": 1, "deleted": 0}})
    assert s.post_events(1, [ev]).status_code == 200
    s.last_seq = 2
    body = response_body(2, ev["event_id"])
    assert client.post(f"{s.url}/review", json=body).status_code == 409
    assert client.get(f"{s.url}/review").status_code == 409
    reveal(s)
    assert (
        client.post(f"{s.url}/review", json={**body, "event_id": str(uuid.uuid4())}).status_code
        == 400
    )
    assert client.post(f"{s.url}/review", json={**body, "seq": 1}).status_code == 400
    assert client.post(f"{s.url}/review", json={**body, "importance": 1.5}).status_code == 400
    assert client.post(f"{s.url}/review", json={**body, "reason": "  "}).status_code == 400
    assert client.post(f"{s.url}/review", json=body).status_code == 200
    assert client.post(f"{s.url}/review", json=body).status_code == 200
    assert client.post(f"{s.url}/review", json={**body, "reason": "수정"}).status_code == 409
    assert client.get(f"{s.url}/review").json()["responses"] == [body]
    assert (
        anon.get(f"{s.url}/review", headers={"Authorization": "Bearer dev-member2"}).status_code
        == 404
    )
    manifest = export(tmp_path)
    base = tmp_path / "member1" / s.sid
    assert json.loads((base / "baseline.json").read_text())["type"] == "doc"
    assert len(json.loads((base / "reviews.json").read_text())) == 1
    assert f"member1/{s.sid}/reviews.json" in manifest
    assert (
        client.post(
            f"{s.url}/survey/post",
            json={"changed": False, "new_pct": 80, "reason": "", "liked": "", "disliked": ""},
        ).status_code
        == 200
    )
    assert client.post(f"{s.url}/review", json=body).status_code == 409
    assert client.get(f"{s.url}/review").status_code == 200


def assessment():
    return {
        "rubric_version": "change-v1",
        "ratings": {
            "tone": "0",
            "structure": "1",
            "claim": "2",
            "key_sentence": "3",
            "expression": "uncertain",
            "intent": "not_applicable",
        },
    }


def test_shared_assessment_validation_persistence_and_legacy(client, tmp_path):
    s = review_session(client)
    assert client.post(f"{s.url}/baseline", json=baseline_body(s)).status_code == 200
    ev = make_event(s.sid, 2, payload={"steps": [], "chars": {"inserted": 1, "deleted": 0}})
    assert s.post_events(1, [ev]).status_code == 200
    s.last_seq = 2
    reveal(s)
    body = response_body(2, ev["event_id"], change_assessment=assessment())
    for invalid in [
        {**assessment(), "rubric_version": "unknown"},
        {**assessment(), "ratings": {"tone": "0"}},
        {**assessment(), "ratings": {**assessment()["ratings"], "extra": "0"}},
        *[
            {**assessment(), "ratings": {**assessment()["ratings"], "tone": v}}
            for v in [0, True, 1.5, "4", None]
        ],
    ]:
        assert (
            client.post(f"{s.url}/review", json={**body, "change_assessment": invalid}).status_code
            == 400
        )
    assert client.post(f"{s.url}/review", json=body).json()["response"] == body
    assert client.post(f"{s.url}/review", json=body).status_code == 200
    changed = {
        **body,
        "change_assessment": {**assessment(), "ratings": {**assessment()["ratings"], "tone": "3"}},
    }
    assert client.post(f"{s.url}/review", json=changed).status_code == 409
    assert client.get(f"{s.url}/review").json()["responses"] == [body]
    export(tmp_path)
    records = json.loads((tmp_path / "member1" / s.sid / "reviews.json").read_text())
    assert json.loads(records[0]["response"]) == body
