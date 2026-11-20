"""Shared rubric answer (app/rubric.py): stored adoption and Chapter records stay byte-identical.

The constants were captured on the code before rubric.py existed. A change here means
existing rows would no longer match a retried answer (idempotent retry compares the stored
string) or their response_sha256.
"""

import json
import uuid

import pytest

from app.adoption import AdoptionResponse
from app.hashing import json_sha256
from app.routes.chapters import ChapterRating, rating_sk
from app.store import get_item
from tests.helpers import Session, doc_of, prov, resolution, session_body
from tests.test_chapter_review import chapter_buttons, chapter_setup, freeze_body  # noqa: F401

DIMS = ["content", "structure", "expression", "word"]
ADOPTION = {
    "seq": 3,
    "event_id": "e-3",
    "rubric_version": "adoption-v1",
    "ratings": {"content": "1", "structure": "5", "expression": "uncertain", "word": "2"},
    "ownership": 4,
    "reason": "  내가 고친 문장  ",
}
CHAPTER = {
    "chapter_id": "C02",
    "manifest_sha256": "b" * 64,
    "rubric_version": "chapter-contribution-v1",
    "ratings": {"content": "3", "structure": "not_applicable", "expression": "4", "word": "1"},
    "ownership": 2,
    "reason": " 직접 쓴 부분 ",
}
GOLDEN = {
    "adoption": (
        '{"event_id": "e-3", "ownership": 4, "ratings": {"content": "1", "expression": '
        '"uncertain", "structure": "5", "word": "2"}, "reason": "내가 고친 문장", '
        '"rubric_version": "adoption-v1", "seq": 3}',
        "b0672b2667586780796b6ef07ad5c3fe5a78a3e3bd130d63a7e5afeb4c0b2e0b",
    ),
    "adoption_end_seq": (
        '{"end_seq": 7, "event_id": "e-3", "ownership": 4, "ratings": {"content": "1", '
        '"expression": "uncertain", "structure": "5", "word": "2"}, "reason": "내가 고친 문장", '
        '"rubric_version": "adoption-v1", "seq": 3}',
        "f82a4c9e0e16999f2172bca58ed256de00a3541e40c713daed597d411d515406",
    ),
    "chapter": (
        '{"chapter_id": "C02", "manifest_sha256": "' + "b" * 64 + '", "ownership": 2, '
        '"ratings": {"content": "3", "expression": "4", "structure": "not_applicable", '
        '"word": "1"}, "reason": "직접 쓴 부분", "rubric_version": "chapter-contribution-v1"}',
        "fd4653d0c8fa77e3c99673fd0980968b909cee607876c3e58a4993bb7cae7d31",
    ),
}


def stored(value: dict) -> tuple[str, str]:
    """What the routes write: canonical JSON string and response_sha256."""
    return json.dumps(value, ensure_ascii=False, sort_keys=True), json_sha256(value)


@pytest.mark.parametrize(
    "case,model,body,dump",
    [
        ("adoption", AdoptionResponse, ADOPTION, {"exclude_none": True}),
        ("adoption_end_seq", AdoptionResponse, {**ADOPTION, "end_seq": 7}, {"exclude_none": True}),
        ("chapter", ChapterRating, CHAPTER, {}),
    ],
)
def test_model_dump_is_byte_identical(case, model, body, dump):
    assert stored(model.model_validate(body).model_dump(**dump)) == GOLDEN[case]


def _adoption_session(client, protocol):
    seed = {"protocol": protocol, "question": "경험?", "keywords": ["바다"], "intent": "변화"}
    created = client.post(
        "/api/v1/sessions", json=session_body(review_enabled=True, keyword_seed=seed)
    )
    assert created.status_code == 200, created.text
    s = Session(client, created.json()["session_id"], str(uuid.uuid4()))
    assert s.lease().status_code == 200
    ai = s.ai().json()
    s.send(
        "ai_accept",
        resolution(
            "ai_accept", ai, steps=[{"stepType": "replace"}], chars={"inserted": 1, "deleted": 0}
        ),
    )
    assert s.submit(doc_of([("최종 글", prov())])).status_code == 200
    pre = client.post(f"{s.url}/survey/pre", json={"self_pct": 70, "reason": "의도"})
    assert pre.status_code == 200
    return s, client.get(f"{s.url}/review").json()["adoption"]["targets"][0]


@pytest.mark.parametrize("protocol", ["keyword-adoption-v1", "keyword-adoption-v2"])
def test_stored_adoption_record(client, protocol):
    s, target = _adoption_session(client, protocol)
    body = {**ADOPTION, "seq": target["seq"], "event_id": target["event_id"]}
    if "end_seq" in target:
        body["end_seq"] = target["end_seq"]
    expected = {**body, "reason": "내가 고친 문장"}
    for _ in range(2):  # the retry compares the stored string
        saved = client.post(f"{s.url}/adoption-review", json=body)
        assert saved.status_code == 200, saved.text
        assert saved.json()["response"] == expected
        order = ["seq", "event_id", "rubric_version", "ratings", "ownership", "end_seq", "reason"]
        assert list(saved.json()["response"]) == [k for k in order if k in expected]
    item = get_item("member1", f"S#{s.sid}#ADOPTION#{target['seq']:08d}")
    assert (item["response"]["S"], item["response_sha256"]["S"]) == stored(expected)
    assert set(item) == {"PK", "SK", "response", "response_sha256", "created_at"}


def test_stored_chapter_record(client):
    sess, manifest = chapter_setup(client)
    frozen = client.post(f"{sess.url}/chapters", json=freeze_body(manifest))
    assert frozen.status_code == 200, frozen.text
    digest = frozen.json()["manifest_sha256"]
    body = {**CHAPTER, "chapter_id": "C01", "manifest_sha256": digest}
    expected = {**body, "reason": "직접 쓴 부분"}
    for _ in range(2):
        saved = client.post(f"{sess.url}/chapter-reviews", json=body)
        assert saved.status_code == 200, saved.text
        assert saved.json()["response"] == expected
        assert list(saved.json()["response"]) == [
            "chapter_id",
            "manifest_sha256",
            "rubric_version",
            "ratings",
            "ownership",
            "reason",
        ]
    item = get_item("member1", rating_sk(sess.sid, "C01"))
    assert (item["response"]["S"], item["response_sha256"]["S"]) == stored(expected)
    assert set(item) == {"PK", "SK", "response", "response_sha256", "created_at"}


INVALID = [
    ("rating", lambda b: {**b, "ratings": {**b["ratings"], "word": "6"}}),
    ("rating_int", lambda b: {**b, "ratings": {**b["ratings"], "word": 3}}),
    ("rating_missing", lambda b: {**b, "ratings": {k: "1" for k in DIMS[:3]}}),
    ("rating_extra", lambda b: {**b, "ratings": {**b["ratings"], "tone": "1"}}),
    ("ownership_0", lambda b: {**b, "ownership": 0}),
    ("ownership_6", lambda b: {**b, "ownership": 6}),
    ("ownership_str", lambda b: {**b, "ownership": "3"}),
    ("ownership_bool", lambda b: {**b, "ownership": True}),
    ("ownership_float", lambda b: {**b, "ownership": 3.0}),
    ("reason_blank", lambda b: {**b, "reason": "   "}),
    ("reason_empty", lambda b: {**b, "reason": ""}),
    ("reason_long", lambda b: {**b, "reason": "가" * 2001}),
    ("extra_key", lambda b: {**b, "note": "x"}),
    ("missing_reason", lambda b: {k: v for k, v in b.items() if k != "reason"}),
    ("rubric_version", lambda b: {**b, "rubric_version": "v2"}),
]


@pytest.mark.parametrize("name,change", INVALID, ids=[n for n, _ in INVALID])
@pytest.mark.parametrize("path,body", [("adoption-review", ADOPTION), ("chapter-reviews", CHAPTER)])
def test_invalid_answers_are_rejected_before_the_route(client, path, body, name, change):
    response = client.post(f"/api/v1/sessions/nosuch/{path}", json=change(body))
    assert response.status_code == 400, response.text
    assert response.json()["error"]["code"] == "invalid_request"
    assert response.json()["error"]["message"] == "request validation failed"


@pytest.mark.parametrize("model,body", [(AdoptionResponse, ADOPTION), (ChapterRating, CHAPTER)])
def test_boundary_answers_are_accepted(model, body):
    for ownership in (1, 5):
        for value in ("1", "5", "uncertain", "not_applicable"):
            ratings = {k: value for k in DIMS}
            ok = model.model_validate(
                {**body, "ownership": ownership, "ratings": ratings, "reason": "가" * 2000}
            )
            assert ok.reason == "가" * 2000
