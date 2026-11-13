import json
import uuid

import pytest

from app.adoption import select_targets
from scripts.export import export
from tests.helpers import Session, doc_of, prov, resolution, session_body

SEED = {
    "protocol": "keyword-adoption-v1",
    "question": "경험?",
    "keywords": ["바다", "변화"],
    "intent": "작은 변화",
}


def seeded(client):
    response = client.post(
        "/api/v1/sessions", json=session_body(review_enabled=True, keyword_seed=SEED)
    )
    assert response.status_code == 200, response.text
    s = Session(client, response.json()["session_id"], str(uuid.uuid4()))
    assert s.lease().status_code == 200
    return s


@pytest.mark.parametrize(
    "seed",
    [
        {**SEED, "keywords": []},
        {**SEED, "keywords": ["a", " a "]},
        {**SEED, "intent": " "},
        {**SEED, "protocol": "other"},
    ],
)
def test_seed_validation(client, seed):
    assert (
        client.post(
            "/api/v1/sessions", json=session_body(review_enabled=True, keyword_seed=seed)
        ).status_code
        == 400
    )


def test_targets_use_acceptances_not_scores():
    events = [
        {
            "seq": i,
            "event_id": str(i),
            "type": "ai_accept",
            "payload": {"steps": [{}], "chars": {"inserted": 1}},
        }
        for i in range(1, 12)
    ]
    assert [t["seq"] for t in select_targets(events)] == [1, 3, 6, 8, 11]
    assert (
        select_targets(
            [{**events[0], "type": "human_input"}, {**events[0], "payload": {"steps": []}}]
        )
        == []
    )


def test_gate_immutable_review_export_and_scope(client, anon, tmp_path):
    s = seeded(client)
    assert client.get(f"{s.url}/baseline").json()["seed"] == SEED
    # No baseline required. Use the replacement fixture for a valid resolution.
    ai = s.ai().json()
    assert "suggestion_id" in ai
    s.send(
        "ai_accept",
        resolution(
            "ai_accept", ai, steps=[{"stepType": "replace"}], chars={"inserted": 1, "deleted": 0}
        ),
    )
    assert s.submit(doc_of([("최종 글", prov())])).status_code == 200
    assert (
        client.post(f"{s.url}/survey/pre", json={"self_pct": 70, "reason": "의도"}).status_code
        == 200
    )
    state = client.get(f"{s.url}/review").json()["adoption"]
    assert not state["complete"]
    target = state["targets"][0]
    body = {
        "seq": target["seq"],
        "event_id": target["event_id"],
        "rubric_version": "adoption-v1",
        "ratings": {
            "content": "1",
            "structure": "5",
            "expression": "uncertain",
            "word": "not_applicable",
        },
        "ownership": 3,
        "reason": "내 뜻",
    }
    assert client.get(f"{s.url}/metrics").status_code == 409
    assert (
        client.post(f"{s.url}/adoption-review", json={**body, "event_id": "wrong"}).status_code
        == 400
    )
    for bad in [0, 6, True, 1.5]:
        assert (
            client.post(f"{s.url}/adoption-review", json={**body, "ownership": bad}).status_code
            == 400
        )
    assert (
        anon.get(f"{s.url}/review", headers={"Authorization": "Bearer dev-member2"}).status_code
        == 404
    )
    for _ in range(2):
        assert client.post(f"{s.url}/adoption-review", json=body).status_code == 200
    assert (
        client.post(f"{s.url}/adoption-review", json={**body, "reason": "다른 답"}).status_code
        == 409
    )
    assert client.get(f"{s.url}/review").json()["adoption"]["complete"]
    assert client.get(f"{s.url}/metrics").status_code == 200
    assert client.post(f"{s.url}/adoption-review", json=body).status_code == 409
    export(tmp_path)
    path = tmp_path / "member1" / s.sid
    assert json.loads((path / "seed.json").read_text()) == SEED
    records = json.loads((path / "adoption_reviews.json").read_text())
    assert json.loads(records[0]["response"]) == body


def test_no_ai_acceptance_has_no_invented_review(client):
    s = seeded(client)
    s.send()
    assert s.submit(doc_of([("내 글", prov())])).status_code == 200
    assert (
        client.post(f"{s.url}/survey/pre", json={"self_pct": 100, "reason": "직접"}).status_code
        == 200
    )
    state = client.get(f"{s.url}/review").json()["adoption"]
    assert state["targets"] == [] and state["complete"]
    assert client.get(f"{s.url}/metrics").status_code == 200


def test_episode_boundaries_include_edits_and_stop_at_next_request():
    events = [
        {
            "seq": i,
            "event_id": str(i),
            "type": "ai_accept",
            "payload": {"steps": [{}], "chars": {"inserted": 1}},
        }
        for i in [2, 8]
    ]
    targets = select_targets(events, [{"base_seq": 0}, {"base_seq": 5}, {"base_seq": 6}], 12)
    assert [t["end_seq"] for t in targets] == [5, 12]
    assert all("end_seq" not in t for t in select_targets(events))
    assert select_targets(events, [{"base_seq": 2}], 12)[0]["end_seq"] == 2


def test_episode_response_must_bind_to_server_endpoint(client):
    response = client.post(
        "/api/v1/sessions",
        json=session_body(
            review_enabled=True, keyword_seed={**SEED, "protocol": "keyword-adoption-v2"}
        ),
    )
    s = Session(client, response.json()["session_id"], str(uuid.uuid4()))
    assert s.lease().status_code == 200
    ai = s.ai().json()
    s.send(
        "ai_accept",
        resolution(
            "ai_accept", ai, steps=[{"stepType": "replace"}], chars={"inserted": 1, "deleted": 0}
        ),
    )
    s.send()
    assert s.submit(doc_of([("고친 글", prov())])).status_code == 200
    assert (
        client.post(f"{s.url}/survey/pre", json={"self_pct": 80, "reason": "수정"}).status_code
        == 200
    )
    state = client.get(f"{s.url}/review").json()["adoption"]
    assert state["selection_policy"] == "accepted-episode-v2"
    target = state["targets"][0]
    assert target["end_seq"] == s.last_seq > target["seq"]
    body = {
        "seq": target["seq"],
        "event_id": target["event_id"],
        "rubric_version": "adoption-v1",
        "ratings": {k: "2" for k in ["content", "structure", "expression", "word"]},
        "ownership": 4,
        "reason": "내가 고쳤다",
    }
    for extra in [{}, {"end_seq": target["seq"]}]:
        assert client.post(f"{s.url}/adoption-review", json={**body, **extra}).status_code == 400
    body["end_seq"] = target["end_seq"]
    assert client.post(f"{s.url}/adoption-review", json=body).status_code == 200
    assert client.get(f"{s.url}/review").json()["adoption"]["responses"] == [body]
