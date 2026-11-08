"""HaLLMark-style prompting (Hoque et al., CHI 2024): answers on cards (output "panel" at any
stage), the session's prompt history (GET /ai), and the writer's "AI-influenced" labels."""

import uuid

import pytest

from app.buttons import parse_buttons
from app.metrics import compute_metrics
from app.store import aiactive_sk, get_item, meta_sk
from tests.conftest import BUTTONS_DIR
from tests.helpers import Session, prov, session_body

VARIANT = "test-hallmark"
YAML = """version: 1
buttons:
  - id: elaborate
    label: 자세히 쓰기
    stage: sentence
    input: selection
    output: panel
    prompt: "{{selection}}"
  - id: conclude
    label: 마무리 쓰기
    stage: sentence
    input: document
    output: panel
    prompt: "{{document}}"
  - id: paraphrase
    label: 다르게 쓰기
    stage: revision
    input: selection
    output: panel
    prompt: "{{selection}}"
"""
(BUTTONS_DIR / VARIANT).mkdir(exist_ok=True)
(BUTTONS_DIR / VARIANT / "buttons.yaml").write_text(YAML)


@pytest.fixture()
def hm(client):
    resp = client.post("/api/v1/sessions", json=session_body(variant=VARIANT))
    assert resp.status_code == 200, resp.text
    sess = Session(client, resp.json()["session_id"], str(uuid.uuid4()))
    assert sess.lease().status_code == 200
    return sess


def ask(sess: Session, button: str, text: str = "바닷가에 갔다.") -> dict:
    body = {
        "request_id": str(uuid.uuid4()),
        "client_id": sess.client_id,
        "button_id": button,
        "base_seq": sess.last_seq,
        "document": text,
    }
    if button != "conclude":
        body["selection"] = {"from": 1, "to": 1 + len(text), "text": text}
    resp = sess.client.post(f"{sess.url}/ai", json=body)
    assert resp.status_code == 200, resp.text
    return resp.json()


def flags(sess):
    return sorted(get_item("member1", meta_sk(sess.sid)).get("integrity_flags", {}).get("SS", []))


def label(suggestion_id):
    return {
        "action": "add",
        "label": "ai_influenced",
        "suggestion_id": suggestion_id,
        "steps": [],
        "chars": {"inserted": 0, "deleted": 0},
    }


def test_panel_is_allowed_at_every_stage():
    assert [b["stage"] for b in parse_buttons(YAML.encode())] == [
        "sentence",
        "sentence",
        "revision",
    ]


def test_cards_and_history(hm):
    a = ask(hm, "elaborate")
    assert a["output"] == "panel"
    assert a["original"] == "바닷가에 갔다."  # the context, shown on the card
    assert a["proposed"]
    b = ask(hm, "conclude")  # a card frees the one-at-a-time slot at once
    assert get_item("member1", aiactive_sk(hm.sid)) is None
    c = ask(hm, "paraphrase")
    assert c["proposed"].startswith("[수정]")

    history = hm.client.get(f"{hm.url}/ai").json()["requests"]
    assert [r["suggestion_id"] for r in history] == [
        a["suggestion_id"],
        b["suggestion_id"],
        c["suggestion_id"],
    ]
    first = history[0]
    assert first["button_id"] == "elaborate"
    assert first["status"] == "panel"
    assert first["context"] == "바닷가에 갔다."
    assert first["suggestion"]["proposed"] == a["proposed"]
    assert history[1]["context"] == ""
    assert "rendered_prompt" not in first  # the editor never sees prompts


def test_history_is_private(hm, client):
    ask(hm, "elaborate")
    other = client.get(f"{hm.url}/ai", headers={"Authorization": "Bearer dev-member2"})
    assert other.status_code == 404


def test_label_mark_events(hm):
    a = ask(hm, "elaborate")
    hm.send(
        "outline_copy", {"suggestion_id": a["suggestion_id"], "text": a["proposed"], "steps": []}
    )
    hm.send("label_mark", label(a["suggestion_id"]))
    hm.send("label_mark", label(None))  # a label without a linked prompt
    assert flags(hm) == []
    hm.send("label_mark", label(str(uuid.uuid4())))  # names a request that does not exist
    assert flags(hm) == ["label_conflict"]


def test_outline_copy_must_name_a_panel_answer(hm):
    a = ask(hm, "elaborate")
    hm.send("outline_copy", {"suggestion_id": a["suggestion_id"], "text": "x", "steps": []})
    assert flags(hm) == []
    hm.send("outline_copy", {"suggestion_id": str(uuid.uuid4()), "text": "x", "steps": []})
    assert flags(hm) == ["ai_conflict"]


def test_self_label_metric():
    influenced = {"type": "influence", "attrs": {"suggestion_id": None}}
    doc = {
        "type": "doc",
        "content": [
            {
                "type": "paragraph",
                "content": [
                    {"type": "text", "text": "가나 ", "marks": [{"type": "prov", "attrs": prov()}]},
                    {
                        "type": "text",
                        "text": "다라",
                        "marks": [{"type": "prov", "attrs": prov()}, influenced],
                    },
                    {
                        "type": "text",
                        "text": "AI",
                        "marks": [{"type": "prov", "attrs": prov("ai", "s1", "sentence")}],
                    },
                ],
            }
        ],
    }
    m = compute_metrics(doc, [], [])
    assert m["self_label"] == {"ai_influenced_chars": 2}
    assert m["residual"] == {"human_chars": 4, "ai_chars": 2}  # the label never changes origin
