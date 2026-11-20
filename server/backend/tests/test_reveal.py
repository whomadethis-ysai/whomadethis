"""The results reveal gate: one rule per review kind, and reading it never freezes targets.

The 409 codes/messages and the target timing below were captured from the code before
`app/reveal.py` existed (two inline checks in routes/surveys.py get_metrics).
"""

import json
import uuid

import pytest

from app.store import get_client, get_item, key, meta_sk, table
from tests.helpers import Session, doc_of, prov, resolution, session_body
from tests.test_chapter_review import chapter_setup, rating

JR = "junhyun-review"
ADOPTION_MSG = "complete all selected event ratings before results"
CHAPTER_MSG = "complete Chapter ratings before results"
COVERAGE = {
    "events_expected": 1,
    "events_accounted": 1,
    "ai_requests_expected": 0,
    "ai_requests_accounted": 0,
    "missing_ids": [],
}


@pytest.fixture(autouse=True)
def junhyun_buttons(buttons_dir):
    folder = buttons_dir / JR
    folder.mkdir(exist_ok=True)
    (folder / "buttons.yaml").write_bytes((buttons_dir / "_template" / "buttons.yaml").read_bytes())


def seed(protocol: str) -> dict:
    return {"protocol": protocol, "question": "경험?", "keywords": ["변화"], "intent": "작은 변화"}


def start(client, *, review=False, protocol=None) -> Session:
    body = session_body(variant=JR)
    if review:
        body["review_enabled"] = True
    if protocol:
        body["keyword_seed"] = seed(protocol)
    r = client.post("/api/v1/sessions", json=body)
    assert r.status_code == 200, r.text
    s = Session(client, r.json()["session_id"], str(uuid.uuid4()))
    assert s.lease().status_code == 200
    return s


def accept(s: Session) -> None:
    ai = s.ai().json()
    s.send(
        "ai_accept",
        resolution(
            "ai_accept", ai, steps=[{"stepType": "replace"}], chars={"inserted": 1, "deleted": 0}
        ),
    )


def to_pre_done(client, s: Session) -> None:
    assert s.submit(doc_of([("최종 글", prov())])).status_code == 200
    r = client.post(f"{s.url}/survey/pre", json={"self_pct": 50, "reason": "판단"})
    assert r.status_code == 200


def rate_all(client, s: Session) -> None:
    for t in client.get(f"{s.url}/review").json()["adoption"]["targets"]:
        body = {
            "seq": t["seq"],
            "event_id": t["event_id"],
            **({"end_seq": t["end_seq"]} if "end_seq" in t else {}),
            "rubric_version": "adoption-v1",
            "ratings": {k: "3" for k in ["content", "structure", "expression", "word"]},
            "ownership": 3,
            "reason": "평가",
        }
        assert client.post(f"{s.url}/adoption-review", json=body).status_code == 200


def baseline_session(client) -> Session:
    s = start(client, review=True)
    s.send()
    doc = doc_of([("인간 초안", prov())])
    from app.hashing import json_sha256

    r = client.post(
        f"{s.url}/baseline",
        json={
            "client_id": s.client_id,
            "seq": s.last_seq,
            "doc": doc,
            "doc_sha256": json_sha256(doc),
            "intent": "의도",
        },
    )
    assert r.status_code == 200, r.text
    s.send()
    return s


def stored(s: Session) -> dict:
    return get_item("member1", meta_sk(s.sid)) or {}


def chapter_frozen(client):
    sess, manifest = chapter_setup(client)
    r = client.post(
        f"{sess.url}/chapters",
        json={"manifest": manifest, "evidence_sha256": "a" * 64, "coverage": COVERAGE},
    )
    assert r.status_code == 200, r.text
    return sess, r.json()["manifest_sha256"]


# ---------------------------------------------------------------- pinned before the refactor


@pytest.mark.parametrize("protocol", ["keyword-adoption-v1", "keyword-adoption-v2"])
def test_adoption_gate_409_then_open(client, protocol):
    s = start(client, review=True, protocol=protocol)
    accept(s)
    to_pre_done(client, s)
    r = client.get(f"{s.url}/metrics")
    assert r.status_code == 409
    err = r.json()["error"]
    assert (err["code"], err["message"]) == ("review_required", ADOPTION_MSG)
    assert client.get(s.url).json()["status"] == "pre_done"
    rate_all(client, s)
    assert client.get(f"{s.url}/metrics").status_code == 200
    assert client.get(s.url).json()["status"] == "revealed"


def test_chapter_gate_409_then_open(client):
    sess, _ = chapter_setup(client)
    r = client.get(f"{sess.url}/metrics")  # no manifest yet
    err = r.json()["error"]
    assert (r.status_code, err["code"], err["message"]) == (409, "review_required", CHAPTER_MSG)
    sess, digest = chapter_frozen(client)
    for i in range(3):
        assert client.get(f"{sess.url}/metrics").status_code == 409
        saved = client.post(f"{sess.url}/chapter-reviews", json=rating(f"C{i + 1:02d}", digest))
        assert saved.status_code == 200
    assert client.get(f"{sess.url}/metrics").status_code == 200


def test_chapter_response_with_a_stale_manifest_keeps_results_locked(client):
    sess, digest = chapter_frozen(client)
    for i in range(3):
        cid = f"C{i + 1:02d}"
        get_client().put_item(
            TableName=table(),
            Item={
                **key("member1", f"S#{sess.sid}#CHAPTERREVIEW#{cid}"),
                "response": {"S": json.dumps(rating(cid, "b" * 64))},
            },
        )
    assert client.get(f"{sess.url}/chapters").json()["complete"] is False
    r = client.get(f"{sess.url}/metrics")
    assert (r.status_code, r.json()["error"]["message"]) == (409, CHAPTER_MSG)


def test_sessions_without_a_seed_have_no_gate(client):
    plain = start(client)
    plain.send()
    to_pre_done(client, plain)
    base = baseline_session(client)
    to_pre_done(client, base)
    assert client.get(f"{plain.url}/metrics").status_code == 200
    assert client.get(f"{base.url}/metrics").status_code == 200


def test_reading_the_session_never_freezes_adoption_targets(client):
    """A reopen must still select targets from the new final_seq (survey item 2 risk)."""
    s = start(client, review=True, protocol="keyword-adoption-v2")
    accept(s)
    assert s.submit(doc_of([("첫 글", prov())])).status_code == 200
    for _ in range(2):
        assert client.get(s.url).status_code == 200
    assert "adoption_targets" not in stored(s)
    assert client.post(f"{s.url}/reopen", json={"via": "button"}).status_code == 200
    assert s.lease().status_code == 200
    accept(s)
    to_pre_done(client, s)
    assert client.get(s.url).status_code == 200
    assert "adoption_targets" not in stored(s)
    targets = client.get(f"{s.url}/review").json()["adoption"]["targets"]
    assert len(targets) == 2
    assert targets[-1]["end_seq"] == s.last_seq
    assert "adoption_targets" in stored(s)


# ---------------------------------------------------------------- results_locked_by (2.11.0)


def locked(client, s: Session):
    return client.get(s.url).json()["results_locked_by"]


def test_metrics_409_names_the_lock(client):
    s = start(client, review=True, protocol="keyword-adoption-v1")
    accept(s)
    to_pre_done(client, s)
    assert client.get(f"{s.url}/metrics").json()["error"] == {
        "code": "review_required",
        "message": ADOPTION_MSG,
        "details": {"locked_by": ["adoption_review"]},
    }
    sess, _ = chapter_setup(client)
    assert client.get(f"{sess.url}/metrics").json()["error"] == {
        "code": "review_required",
        "message": CHAPTER_MSG,
        "details": {"locked_by": ["chapter_review"]},
    }


@pytest.mark.parametrize("protocol", ["keyword-adoption-v1", "keyword-adoption-v2"])
def test_results_locked_by_for_adoption(client, protocol):
    s = start(client, review=True, protocol=protocol)
    accept(s)
    assert locked(client, s) is None  # writing
    assert s.submit(doc_of([("최종 글", prov())])).status_code == 200
    assert locked(client, s) is None  # submitted
    assert (
        client.post(f"{s.url}/survey/pre", json={"self_pct": 50, "reason": "r"}).status_code == 200
    )
    assert locked(client, s) == ["adoption_review"]
    assert "adoption_targets" not in stored(s)
    rate_all(client, s)
    assert locked(client, s) == []
    assert client.get(f"{s.url}/metrics").status_code == 200
    assert locked(client, s) == []  # revealed


def test_results_locked_by_without_a_seed_or_ratings(client):
    plain = start(client)
    plain.send()
    to_pre_done(client, plain)
    base = baseline_session(client)
    to_pre_done(client, base)
    nothing = start(client, review=True, protocol="keyword-adoption-v2")
    nothing.send()
    to_pre_done(client, nothing)  # no acceptance: nothing to rate
    for s in (plain, base, nothing):
        assert locked(client, s) == []
    assert "adoption_targets" not in stored(nothing)


def test_results_locked_by_for_chapter(client):
    sess, _ = chapter_setup(client)
    assert locked(client, sess) == ["chapter_review"]  # no manifest yet
    sess, digest = chapter_frozen(client)
    for i in range(3):
        assert locked(client, sess) == ["chapter_review"]
        client.post(f"{sess.url}/chapter-reviews", json=rating(f"C{i + 1:02d}", digest))
    assert locked(client, sess) == []
    assert client.get(f"{sess.url}/metrics").status_code == 200
    assert locked(client, sess) == []


def test_stale_chapter_manifest_is_still_locked_on_the_session(client):
    sess, _ = chapter_frozen(client)
    for i in range(3):
        cid = f"C{i + 1:02d}"
        get_client().put_item(
            TableName=table(),
            Item={
                **key("member1", f"S#{sess.sid}#CHAPTERREVIEW#{cid}"),
                "response": {"S": json.dumps(rating(cid, "b" * 64))},
            },
        )
    assert locked(client, sess) == ["chapter_review"]


def test_results_locked_by_reads_stored_targets_first(client):
    """Once frozen (by GET review), the session field uses that copy, not a new selection."""
    s = start(client, review=True, protocol="keyword-adoption-v2")
    accept(s)
    to_pre_done(client, s)
    frozen = client.get(f"{s.url}/review").json()["adoption"]["targets"]
    get_client().update_item(
        TableName=table(),
        Key=key("member1", meta_sk(s.sid)),
        UpdateExpression="SET adoption_targets = :t",
        ExpressionAttributeValues={":t": {"S": json.dumps([])}},
    )
    assert frozen and locked(client, s) == []
