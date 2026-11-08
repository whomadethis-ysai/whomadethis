"""Output "continue" (CoAuthor-style suggestions: Tab → up to N candidates at the cursor)."""

import uuid

import pytest

from app.buttons import parse_buttons
from app.continuation import build_candidates, first_sentence
from app.errors import ApiError
from app.store import ai_req_sk, aiactive_sk, get_item, meta_sk
from tests.conftest import BUTTONS_DIR
from tests.helpers import Session, make_event, session_body

VARIANT = "test-coauthor"
YAML = """version: 1
buttons:
  - id: cont
    label: AI 이어쓰기
    stage: sentence
    input: document
    output: continue
    candidates: 5
    prompt: "{{document}}"
"""
(BUTTONS_DIR / VARIANT).mkdir(exist_ok=True)
(BUTTONS_DIR / VARIANT / "buttons.yaml").write_text(YAML)

BEFORE = "오늘은 바닷가에 갔다."


@pytest.fixture()
def co(client):
    resp = client.post("/api/v1/sessions", json=session_body(variant=VARIANT))
    assert resp.status_code == 200, resp.text
    sess = Session(client, resp.json()["session_id"], str(uuid.uuid4()))
    assert sess.lease().status_code == 200
    return sess


def ask(sess: Session, before: str = BEFORE):
    body = {
        "request_id": str(uuid.uuid4()),
        "client_id": sess.client_id,
        "button_id": "cont",
        "base_seq": sess.last_seq,
        "document": before,
    }
    resp = sess.client.post(f"{sess.url}/ai", json=body)
    assert resp.status_code == 200, resp.text
    return resp.json()


def res(kind: str, sug: dict, index: int | None = None, **extra) -> dict:
    payload = {
        "suggestion_id": sug["suggestion_id"],
        "base_seq": sug["base_seq"],
        "proposed_sha256": sug["proposed_sha256"],
    }
    if kind == "ai_accept":
        i = 0 if index is None else index
        payload.update(
            candidate_index=i,
            candidate_sha256=sug["candidates"][i]["sha256"],
            applied_sha256=sug["candidates"][i]["sha256"],
            steps=[],
        )
    payload.update(extra)
    return payload


def status(sess, sug):
    return get_item("member1", ai_req_sk(sess.sid, sug["suggestion_id"]))["status"]["S"]


def flags(sess):
    return sorted(get_item("member1", meta_sk(sess.sid)).get("integrity_flags", {}).get("SS", []))


def test_buttons_rules():
    ok = parse_buttons(YAML.encode())
    assert ok[0]["candidates"] == 5
    for bad in (
        YAML.replace("input: document", "input: selection"),  # continue needs document
        YAML.replace("candidates: 5", "candidates: 6"),
        YAML.replace("candidates: 5", "candidates: 0"),
        YAML.replace("output: continue", "output: replace").replace(
            "input: document", "input: selection"
        ),
    ):
        with pytest.raises(ApiError):
            parse_buttons(bad.encode())


def test_candidates_postprocess():
    assert first_sentence("첫 문장이다. 둘째 문장이다.") == "첫 문장이다."
    assert first_sentence("Hi! there") == "Hi!"
    assert first_sentence("  끝없는  문장 ") == "끝없는 문장"
    # first sentence only, duplicates and empties dropped, a space when the text before has none
    assert build_candidates(["가. 나.", "가. 다.", "", "라."], "앞.") == [" 가.", " 라."]
    assert build_candidates(["가."], "앞 ") == ["가."]
    assert build_candidates(["가."], "") == ["가."]


def test_public_button_and_candidates(co):
    buttons = co.client.get(f"{co.url}/buttons").json()["buttons"]
    assert buttons == [
        {"id": "cont", "label": "AI 이어쓰기", "stage": "sentence", "input": "document",
         "output": "continue", "candidates": 5}
    ]  # fmt: skip
    sug = ask(co)
    assert sug["output"] == "continue"
    assert len(sug["candidates"]) == 5
    assert len({c["text"] for c in sug["candidates"]}) == 5
    assert all(c["text"].startswith(" ") for c in sug["candidates"])  # BEFORE ends with "."
    assert status(co, sug) == "pending"


def test_accept_after_more_typing_is_valid(co):
    sug = ask(co)
    co.send()  # the writer kept typing; the candidate is still inserted at the cursor
    co.send("ai_accept", res("ai_accept", sug, 2))
    assert status(co, sug) == "accepted"
    assert get_item("member1", aiactive_sk(co.sid)) is None
    assert flags(co) == []


def test_dismiss_reopen_accept(co):
    sug = ask(co)
    co.send("ai_reject", res("ai_reject", sug, reason="esc"))
    assert status(co, sug) == "dismissed"
    assert get_item("member1", aiactive_sk(co.sid)) is None  # a new Tab works again
    co.send()
    co.send("ai_reopen", res("ai_reopen", sug))
    co.send("ai_reject", res("ai_reject", sug, reason="typed"))  # closed again
    co.send("ai_reopen", res("ai_reopen", sug))
    co.send("ai_accept", res("ai_accept", sug, 1))
    assert status(co, sug) == "accepted"
    assert flags(co) == []


def test_dismiss_reopen_accept_in_one_batch(co):
    sug = ask(co)
    events = [
        make_event(co.sid, 1, "ai_reject", res("ai_reject", sug, reason="esc")),
        make_event(co.sid, 2, "ai_reopen", res("ai_reopen", sug)),
        make_event(co.sid, 3, "ai_accept", res("ai_accept", sug, 4)),
    ]
    assert co.post_events(0, events).status_code == 200
    assert status(co, sug) == "accepted"
    assert get_item("member1", aiactive_sk(co.sid)) is None
    assert flags(co) == []


def test_invalid_continue_resolutions_are_conflicts(co):
    sug = ask(co)
    co.send("ai_reopen", res("ai_reopen", sug))  # not dismissed yet
    assert flags(co) == ["ai_conflict"]
    bad = res("ai_accept", sug, 0)
    bad["candidate_sha256"] = sug["candidates"][1]["sha256"]  # hash of another candidate
    co.send("ai_accept", bad)
    out_of_range = res("ai_accept", sug, 0)
    out_of_range["candidate_index"] = 9
    co.send("ai_accept", out_of_range)
    assert status(co, sug) == "pending"
    co.send("ai_accept", res("ai_accept", sug, 0))
    co.send("ai_reopen", res("ai_reopen", sug))  # accepted sets cannot be reopened
    co.send("ai_accept", res("ai_accept", sug, 1))  # nor accepted twice
    assert status(co, sug) == "accepted"


def test_empty_result_frees_the_slot(co, monkeypatch):
    monkeypatch.setattr("app.routes.ai.mock_continuations", lambda doc, k: ["", "  "])
    sug = ask(co)
    assert sug["candidates"] == []
    assert status(co, sug) == "empty"
    assert get_item("member1", aiactive_sk(co.sid)) is None
