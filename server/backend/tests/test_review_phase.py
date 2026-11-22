"""Review-phase buttons (AI solo draft after PRE), the POST solo_difference item and the
study version fields at session creation (contract 2.15.0, rubric-copyright)."""

import json
import uuid
from pathlib import Path

import pytest
import yaml

from app.buttons import parse_buttons, public_buttons
from app.errors import ApiError
from app.hashing import str_sha256
from app.mock_ai import mock_review_panel
from app.store import ai_req_sk, get_client, get_item, key, meta_sk, survey_sk, table
from scripts.export import export
from tests.conftest import BUTTONS_DIR
from tests.helpers import Session, doc_of, make_event, prov, session_body

VARIANT = "test-review-phase"
YAML_PATH = Path(__file__).parent / "fixtures" / "buttons_instruction.yaml"
(BUTTONS_DIR / VARIANT).mkdir(exist_ok=True)
(BUTTONS_DIR / VARIANT / "buttons.yaml").write_bytes(YAML_PATH.read_bytes())

TOPIC = "비 오는 날"
SOLO_TEXT = (
    "[mock] 비 오는 날에 대한 짧은 이야기. 누군가와 이 이야기를 나누고 싶어졌다. "
    "결국 중요한 것은 끝까지 해 보는 마음이었다. 그 순간 마음 한쪽이 조용히 가벼워졌다."
)
FINAL = doc_of([("가" * 150, prov())])


def _yaml(**button) -> bytes:
    base = {
        "id": "solo",
        "label": "혼자 쓴 글",
        "stage": "idea",
        "input": "topic",
        "output": "panel",
        "phase": "review",
        "prompt": "{{topic}}",
    }
    base.update(button)
    return yaml.safe_dump({"version": 1, "buttons": [base]}, allow_unicode=True).encode()


@pytest.fixture()
def sess(client):
    resp = client.post("/api/v1/sessions", json=session_body(variant=VARIANT, topic=TOPIC))
    assert resp.status_code == 200, resp.text
    s = Session(client, resp.json()["session_id"], str(uuid.uuid4()))
    assert s.lease().status_code == 200
    s.send()
    return s


def solo(s: Session, **extra):
    body = {
        "request_id": str(uuid.uuid4()),
        "client_id": s.client_id,
        "button_id": "solo",
        "base_seq": s.last_seq,
        **extra,
    }
    return s.client.post(f"{s.url}/ai", json=body)


def submit_and_pre(client, s: Session, **pre) -> None:
    assert s.submit(FINAL).status_code == 200
    body = {"self_pct": 40, "reason": "r", **pre}
    assert client.post(f"{s.url}/survey/pre", json=body).status_code == 200


def status_of(s: Session) -> str:
    return get_item("member1", meta_sk(s.sid))["status"]["S"]


# --- buttons.yaml -------------------------------------------------------------------------


def test_review_button_is_valid_and_public():
    buttons = parse_buttons(_yaml())
    assert buttons[0]["phase"] == "review"
    assert public_buttons(buttons) == [
        {
            "id": "solo",
            "label": "혼자 쓴 글",
            "stage": "idea",
            "input": "topic",
            "output": "panel",
            "phase": "review",
        }
    ]


def test_writing_phase_is_the_default_and_stays_off_the_public_list():
    plain = parse_buttons(_yaml(phase="writing"))
    assert "phase" not in public_buttons(plain)[0]
    no_key = parse_buttons(_yaml(phase="writing"))
    no_key[0].pop("phase")
    assert "phase" not in public_buttons(no_key)[0]


@pytest.mark.parametrize(
    "bad",
    [
        {"phase": "later"},
        {"phase": 1},
        {"phase": True},
        {"input": "document"},
        {"input": "selection", "output": "replace"},
        {"output": "continue", "input": "document"},
        {"instruction": True},
        {"prompt": "{{topic}} {{document}}"},
        {"prompt": "{{selection}}"},
        {"prompt": "{{instruction}}"},
    ],
)
def test_review_button_rules(bad):
    with pytest.raises(ApiError) as e:
        parse_buttons(_yaml(**bad))
    assert e.value.status == 422


# --- requests -----------------------------------------------------------------------------


def test_refused_while_writing_and_nothing_recorded(sess):
    rid = str(uuid.uuid4())
    r = solo(sess, request_id=rid)
    assert r.status_code == 409
    assert r.json()["error"]["code"] == "conflict"
    assert r.json()["error"]["details"] == {"status": "writing"}
    assert get_item("member1", ai_req_sk(sess.sid, rid)) is None


def test_refused_after_submit_before_pre(sess):
    assert sess.submit(FINAL).status_code == 200
    r = solo(sess)
    assert r.status_code == 409
    assert r.json()["error"]["details"] == {"status": "submitted"}


def test_answers_after_pre_with_the_topic_only(client, sess):
    submit_and_pre(client, sess)
    rid = str(uuid.uuid4())
    r = solo(sess, request_id=rid)
    assert r.status_code == 200, r.text
    answer = r.json()
    assert answer["output"] == "panel"
    assert answer["proposed"] == mock_review_panel(TOPIC)
    # Pinned text: the SDK mock (test/review-mock.test.ts) gives the same.
    assert answer["proposed"] == SOLO_TEXT
    assert answer["proposed_sha256"] == str_sha256(answer["proposed"])
    assert answer["original"] == ""
    item = get_item("member1", ai_req_sk(sess.sid, rid))
    assert item["phase"]["S"] == "review"
    assert item["status"]["S"] == "panel"
    assert json.loads(item["selection"]["S"]) is None
    prompt = item["rendered_prompt"]["S"]
    assert TOPIC in prompt and "가" * 150 not in prompt
    assert "참가자 요청" not in prompt
    # The same request_id returns the stored answer, without a second request.
    assert solo(sess, request_id=rid).json() == answer
    records = client.get(f"{sess.url}/ai").json()["requests"]
    assert [r["phase"] for r in records if "phase" in r] == ["review"]
    assert records[-1]["suggestion"] == answer
    # Still pre_done: asking does not reveal the results.
    assert status_of(sess) == "pre_done"


def test_allowed_once_revealed_and_refused_after_post(client, sess):
    submit_and_pre(client, sess)
    assert client.get(f"{sess.url}/metrics").status_code == 200
    assert solo(sess).status_code == 200
    post = {"changed": False, "new_pct": 40, "reason": "", "liked": "", "disliked": ""}
    assert client.post(f"{sess.url}/survey/post", json=post).status_code == 200
    r = solo(sess)
    assert r.status_code == 409
    assert r.json()["error"]["details"] == {"status": "post_done"}


@pytest.mark.parametrize(
    "extra",
    [
        {"document": ""},
        {"document": "글"},
        {"selection": {"from": 1, "to": 2, "text": "가"}},
        {"selection_sha256": str_sha256("가")},
        {"instruction": "써 줘"},
    ],
)
def test_review_request_takes_no_text(client, sess, extra):
    submit_and_pre(client, sess)
    r = solo(sess, **extra)
    assert r.status_code == 400
    assert r.json()["error"]["code"] == "invalid_request"


def test_review_request_needs_the_final_seq(client, sess):
    submit_and_pre(client, sess)
    r = solo(sess, base_seq=sess.last_seq + 1)
    assert r.status_code == 400
    assert r.json()["error"]["details"]["last_seq"] == sess.last_seq


def test_writing_buttons_stay_closed_after_pre(client, sess):
    submit_and_pre(client, sess)
    body = {
        "request_id": str(uuid.uuid4()),
        "client_id": sess.client_id,
        "button_id": "ask",
        "base_seq": sess.last_seq,
        "document": "",
        "instruction": "이어 써 줘",
    }
    r = client.post(f"{sess.url}/ai", json=body)
    assert r.status_code == 409
    assert r.json()["error"]["code"] == "session_closed"
    unknown = {**body, "button_id": "nope"}
    assert client.post(f"{sess.url}/ai", json=unknown).json()["error"]["code"] == "session_closed"


def test_no_lease_needed_and_no_events_after_pre(client, sess):
    submit_and_pre(client, sess)
    assert solo(sess, client_id=str(uuid.uuid4())).status_code == 200
    # The answer can never go into the text: events are closed after submit.
    event = make_event(sess.sid, sess.last_seq + 1, "outline_copy", {})
    r = sess.post_events(sess.last_seq, [event])
    assert r.status_code == 409
    assert r.json()["error"]["code"] == "session_closed"


def test_metrics_leave_review_requests_out(client, sess):
    submit_and_pre(client, sess)
    assert solo(sess).status_code == 200
    metrics = client.get(f"{sess.url}/metrics").json()
    assert metrics["ai_suggestions"]["requested"] == 0
    assert metrics["ai_suggestions"]["panel"] == 0


def test_export_has_the_phase(client, sess, tmp_path):
    submit_and_pre(client, sess)
    rid = solo(sess).json()["suggestion_id"]
    export(tmp_path)
    rows = (tmp_path / "member1" / sess.sid / "ai.jsonl").read_text().splitlines()
    req = next(json.loads(x) for x in rows if json.loads(x)["SK"].endswith(f"{rid}#REQ"))
    assert req["phase"] == "review"


# --- POST solo_difference -----------------------------------------------------------------

POST = {"changed": False, "new_pct": 40, "reason": "", "liked": "", "disliked": ""}


def revealed(client, s: Session) -> None:
    submit_and_pre(client, s)
    assert client.get(f"{s.url}/metrics").status_code == 200


def test_solo_difference_is_stored(client, sess, tmp_path):
    revealed(client, sess)
    r = client.post(f"{sess.url}/survey/post", json={**POST, "solo_difference": 4})
    assert r.status_code == 200, r.text
    export(tmp_path)
    surveys = json.loads((tmp_path / "member1" / sess.sid / "surveys.json").read_text())
    assert surveys["post"]["solo_difference"] == 4
    assert "solo_difference_changed_computed" not in surveys["post"]


def test_solo_difference_absent_when_not_sent(client, sess, tmp_path):
    revealed(client, sess)
    assert client.post(f"{sess.url}/survey/post", json=POST).status_code == 200
    export(tmp_path)
    surveys = json.loads((tmp_path / "member1" / sess.sid / "surveys.json").read_text())
    assert "solo_difference" not in surveys["post"]


@pytest.mark.parametrize("bad", [0, 6, "3", True, 2.5])
def test_solo_difference_rules(client, sess, bad):
    revealed(client, sess)
    r = client.post(f"{sess.url}/survey/post", json={**POST, "solo_difference": bad})
    assert r.status_code == 400


def test_solo_difference_is_post_only(client, sess):
    assert sess.submit(FINAL).status_code == 200
    body = {"self_pct": 40, "reason": "r", "solo_difference": 3}
    assert client.post(f"{sess.url}/survey/pre", json=body).status_code == 400


# --- POST self_quadrant and GET survey/post (contract 2.16.0) ------------------------------

QUADRANTS = ("aligned_high", "over_attribution", "under_attribution", "aligned_low")


@pytest.mark.parametrize("cell", QUADRANTS)
def test_self_quadrant_is_stored_and_read_back(client, sess, cell):
    revealed(client, sess)
    r = client.post(f"{sess.url}/survey/post", json={**POST, "ownership": 3, "self_quadrant": cell})
    assert r.status_code == 200, r.text
    stored = json.loads(get_item("member1", survey_sk(sess.sid, "POST"))["survey"]["S"])
    assert stored["self_quadrant"] == cell
    assert "self_quadrant_changed_computed" not in stored
    got = client.get(f"{sess.url}/survey/post")
    assert got.status_code == 200, got.text
    assert got.json() == stored


@pytest.mark.parametrize("bad", ["over", "", "ALIGNED_HIGH", 1, True, ["aligned_high"]])
def test_self_quadrant_rules(client, sess, bad):
    revealed(client, sess)
    r = client.post(f"{sess.url}/survey/post", json={**POST, "self_quadrant": bad})
    assert r.status_code == 400
    assert r.json()["error"]["code"] == "invalid_request"
    assert status_of(sess) == "revealed"


def test_self_quadrant_is_post_only(client, sess):
    assert sess.submit(FINAL).status_code == 200
    body = {"self_pct": 40, "reason": "r", "self_quadrant": "aligned_low"}
    assert client.post(f"{sess.url}/survey/pre", json=body).status_code == 400


def test_post_without_self_quadrant_keeps_the_same_bytes(client):
    """Other variants (_template) send no self_quadrant: the stored JSON is as before 2.16.0."""
    resp = client.post("/api/v1/sessions", json=session_body())
    s = Session(client, resp.json()["session_id"], str(uuid.uuid4()))
    assert s.lease().status_code == 200
    s.send()
    assert s.submit(FINAL).status_code == 200
    pre = {"self_pct": 40, "reason": "r"}
    assert client.post(f"{s.url}/survey/pre", json=pre).status_code == 200
    assert client.get(f"{s.url}/metrics").status_code == 200
    assert client.post(f"{s.url}/survey/post", json=POST).status_code == 200
    raw = get_item("member1", survey_sk(s.sid, "POST"))["survey"]["S"]
    expected = {**POST, "results_shown_at": None, "post_opened_at": None, "changed_computed": False}
    assert raw == json.dumps(expected, ensure_ascii=False)
    assert client.get(f"{s.url}/survey/post").json() == expected


@pytest.mark.parametrize("stage", ["writing", "submitted", "pre_done", "revealed"])
def test_get_survey_post_before_post_done(client, sess, stage):
    if stage != "writing":
        assert sess.submit(FINAL).status_code == 200
    if stage in ("pre_done", "revealed"):
        pre = {"self_pct": 40, "reason": "r"}
        assert client.post(f"{sess.url}/survey/pre", json=pre).status_code == 200
    if stage == "revealed":
        assert client.get(f"{sess.url}/metrics").status_code == 200
    r = client.get(f"{sess.url}/survey/post")
    assert r.status_code == 409
    assert r.json()["error"]["code"] == "conflict"
    assert r.json()["error"]["details"] == {"status": stage}
    assert status_of(sess) == stage


def test_get_survey_post_never_writes_meta(client, sess):
    revealed(client, sess)
    body = {**POST, "self_quadrant": "aligned_low"}
    assert client.post(f"{sess.url}/survey/post", json=body).status_code == 200
    before = get_item("member1", meta_sk(sess.sid))
    assert client.get(f"{sess.url}/survey/post").status_code == 200
    assert get_item("member1", meta_sk(sess.sid)) == before


def test_get_survey_post_unknown_session(client):
    r = client.get(f"/api/v1/sessions/{uuid.uuid4()}/survey/post")
    assert r.status_code == 404
    assert r.json()["error"]["code"] == "not_found"


def test_get_survey_post_missing_item(client, sess):
    """post_done without a POST item cannot happen through the API; 404, not a made-up survey."""
    revealed(client, sess)
    assert client.post(f"{sess.url}/survey/post", json=POST).status_code == 200
    get_client().delete_item(TableName=table(), Key=key("member1", survey_sk(sess.sid, "POST")))
    r = client.get(f"{sess.url}/survey/post")
    assert r.status_code == 404
    assert r.json()["error"]["code"] == "not_found"


# --- study versions at creation -----------------------------------------------------------

TASK = "짧은 창작 이야기를 써 주세요. 인물·사건·전개·결말은 자유롭게 정해요."
VERSIONS = {
    "results_ui_version": "copyright-results-v1",
    "analysis_version": "copyright-analysis-v2",
    "rubric_version": "kr-guide-2025-06-rubric-2026-11-14",
    "task_version": "creative-free-v1",
    "task_text": f"  {TASK}  ",
}


def test_versions_are_stored_and_exported(client, tmp_path):
    r = client.post("/api/v1/sessions", json=session_body(variant=VARIANT, **VERSIONS))
    assert r.status_code == 200, r.text
    sid = r.json()["session_id"]
    meta = get_item("member1", meta_sk(sid))
    for name in ("results_ui_version", "analysis_version", "rubric_version", "task_version"):
        assert meta[name]["S"] == VERSIONS[name]
    assert meta["task_text"]["S"] == TASK
    assert meta["task_text_sha256"]["S"] == str_sha256(TASK)
    export(tmp_path)
    exported = json.loads((tmp_path / "member1" / sid / "meta.json").read_text())
    assert exported["task_text"] == TASK
    assert exported["rubric_version"] == VERSIONS["rubric_version"]


def test_versions_absent_when_not_sent(client):
    r = client.post("/api/v1/sessions", json=session_body(variant=VARIANT))
    meta = get_item("member1", meta_sk(r.json()["session_id"]))
    for name in (*VERSIONS, "task_text_sha256"):
        assert name not in meta


@pytest.mark.parametrize(
    "bad",
    [
        {"analysis_version": "Copyright"},
        {"rubric_version": "a_b"},
        {"rubric_version": "x" * 65},
        {"task_version": "creative-free-v1"},
        {"task_text": TASK},
        {"task_version": "v1", "task_text": "   "},
        {"task_version": "v1", "task_text": "가" * 501},
        {"task_version": "v1", "task_text": 5},
    ],
)
def test_version_rules(client, bad):
    r = client.post("/api/v1/sessions", json=session_body(variant=VARIANT, **bad))
    assert r.status_code == 400
    assert r.json()["error"]["code"] == "invalid_request"
