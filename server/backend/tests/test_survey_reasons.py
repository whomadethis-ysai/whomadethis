"""PRE/POST items of contract 2.21.0 (made for seungwoo-rubric-copyright, used by rubric-copyright
from results v9 on): ai_pct, coauthor, reason_tags, reason_other, the empty PRE reason with
reason_tags, and GET /sessions/{sid}/survey/pre."""

import json
import uuid

import pytest

from app import protocols
from app.routes.surveys import REASON_OTHER_TRIM, REASON_TAGS
from app.store import get_item, meta_sk, survey_sk
from tests.helpers import Session, doc_of, prov, session_body

NEW_PRE = {
    "self_pct": 60,
    "reason": "",
    "ai_pct": 30,
    "coauthor": 2,
    "reason_tags": ["wrote_most", "other"],
    "reason_other": "  내 경험  ",
}
POST = {"changed": False, "new_pct": 60, "reason": "", "liked": "", "disliked": ""}


def _submitted(client) -> Session:
    sess = Session.create(client)
    sess.send()
    assert sess.submit(doc_of([("가" * 150, prov())])).status_code == 200
    return sess


def _survey(sess, kind):
    return json.loads(get_item("member1", survey_sk(sess.sid, kind))["survey"]["S"])


def _status(sess) -> str:
    return get_item("member1", meta_sk(sess.sid))["status"]["S"]


def test_reason_tag_codes():
    assert REASON_TAGS == (
        "idea_topic",
        "wrote_most",
        "selected_arranged",
        "edited_ai",
        "directed_by_prompts",
        "ai_wrote_most",
        "other",
    )


def test_copyright_variants_share_the_120_700_range():
    assert protocols.COPYRIGHT_VARIANTS == {"rubric-copyright", "seungwoo-rubric-copyright"}
    policy = protocols.NO_SEED_SUBMIT[1]
    for variant in protocols.COPYRIGHT_VARIANTS:
        assert policy.allows(variant, 120, 700)
    assert not policy.allows("_template", 120, 700)


def test_new_items_are_stored_and_compared(client):
    sess = _submitted(client)
    assert client.post(f"{sess.url}/survey/pre", json=NEW_PRE).status_code == 200
    stored_pre = _survey(sess, "PRE")
    # Sent order; reason_other trimmed.
    assert stored_pre == {**NEW_PRE, "reason_other": "내 경험"}
    assert list(stored_pre) == list(NEW_PRE)
    assert client.get(f"{sess.url}/metrics").status_code == 200
    post = {
        **POST,
        "ai_pct": 30,
        "coauthor": 4,
        "reason_tags": ["edited_ai"],
        "reason": "더 할 말",
    }
    assert client.post(f"{sess.url}/survey/post", json=post).status_code == 200
    stored = _survey(sess, "POST")
    assert stored["ai_pct"] == 30 and stored["coauthor"] == 4
    assert stored["reason_tags"] == ["edited_ai"] and "reason_other" not in stored
    assert stored["ai_pct_changed_computed"] is False
    assert stored["coauthor_changed_computed"] is True
    assert stored["changed_computed"] is False


def test_requests_without_the_new_items_are_unchanged(client):
    sess = _submitted(client)
    pre = {"self_pct": 60, "reason": "판단", "ownership": 3}
    assert client.post(f"{sess.url}/survey/pre", json=pre).status_code == 200
    assert _survey(sess, "PRE") == pre
    assert client.get(f"{sess.url}/metrics").status_code == 200
    assert client.post(f"{sess.url}/survey/post", json={**POST, "ai_pct": 10}).status_code == 200
    stored = _survey(sess, "POST")
    # No ai_pct_changed_computed without a PRE value; nothing else added.
    assert list(stored) == [
        "changed",
        "new_pct",
        "reason",
        "liked",
        "disliked",
        "results_shown_at",
        "post_opened_at",
        "ai_pct",
        "changed_computed",
    ]


@pytest.mark.parametrize(
    "extra",
    [
        {"reason": ""},  # empty reason without reason_tags (as before)
        {"reason": "", "reason_tags": []},
        {"reason": "", "reason_tags": None},
        {"ai_pct": -1},
        {"ai_pct": 101},
        {"ai_pct": "30"},
        {"ai_pct": 30.0},
        {"ai_pct": True},
        {"coauthor": 0},
        {"coauthor": 6},
        {"coauthor": "3"},
        {"reason_tags": ["unknown"]},
        {"reason_tags": ["wrote_most", "wrote_most"]},
        {"reason_tags": "wrote_most"},
        {"reason_tags": list(REASON_TAGS) + ["wrote_most"]},
        {"reason_tags": ["other"]},  # other without reason_other
        {"reason_tags": ["other"], "reason_other": "   "},
        # Blank in either language's whitespace (U+FEFF is JS-only, U+001C/U+0085 Python-only).
        {"reason_tags": ["other"], "reason_other": "\ufeff"},
        {"reason_tags": ["other"], "reason_other": "\x1c\x85\u3000"},
        {"reason_tags": ["other"], "reason_other": "가" * 201},
        {"reason_tags": ["other"], "reason_other": " " + "가" * 201 + " "},
        {"reason_tags": ["wrote_most"], "reason_other": "기타"},  # reason_other without other
        {"reason_other": "기타"},
    ],
)
def test_pre_items_are_validated(client, extra):
    sess = _submitted(client)
    body = {"self_pct": 1, "reason": "r", **extra}
    resp = client.post(f"{sess.url}/survey/pre", json=body)
    assert resp.status_code == 400, extra
    assert resp.json()["error"]["code"] == "invalid_request"
    assert _status(sess) == "submitted"


@pytest.mark.parametrize(
    "extra",
    [
        {"ai_pct": 100.5},
        {"coauthor": 5.5},
        {"reason_tags": []},
        {"reason_tags": ["other"]},
        {"reason_tags": ["idea_topic"], "reason_other": "x"},
    ],
)
def test_post_items_are_validated(client, extra):
    sess = _submitted(client)
    pre = client.post(f"{sess.url}/survey/pre", json={"self_pct": 1, "reason": "r"})
    assert pre.status_code == 200
    assert client.get(f"{sess.url}/metrics").status_code == 200
    resp = client.post(f"{sess.url}/survey/post", json={**POST, **extra})
    assert resp.status_code == 400, extra
    assert _status(sess) == "revealed"


def test_pre_accepts_all_tags_and_200_char_other(client):
    sess = _submitted(client)
    body = {
        "self_pct": 0,
        "reason": "",
        "ai_pct": 0,
        "coauthor": 5,
        "reason_tags": list(REASON_TAGS),
        "reason_other": "가" * 200,
    }
    assert client.post(f"{sess.url}/survey/pre", json=body).status_code == 200


def test_get_pre_by_status(client):
    sess = _submitted(client)
    resp = client.get(f"{sess.url}/survey/pre")
    assert resp.status_code == 409
    assert resp.json()["error"]["details"]["status"] == "submitted"
    assert client.post(f"{sess.url}/survey/pre", json=NEW_PRE).status_code == 200
    want = {**NEW_PRE, "reason_other": "내 경험"}
    assert client.get(f"{sess.url}/survey/pre").json() == want
    assert _status(sess) == "pre_done"  # read-only: does not reveal
    assert client.get(f"{sess.url}/metrics").status_code == 200
    assert client.get(f"{sess.url}/survey/pre").json() == want
    assert client.post(f"{sess.url}/survey/post", json=POST).status_code == 200
    assert client.get(f"{sess.url}/survey/pre").json() == want


def test_get_pre_while_writing_and_of_others(client):
    sess = Session.create(client)
    resp = client.get(f"{sess.url}/survey/pre")
    assert resp.status_code == 409
    assert resp.json()["error"]["details"]["status"] == "writing"
    other = client.get(f"{sess.url}/survey/pre", headers={"Authorization": "Bearer dev-member2"})
    assert other.status_code == 404


def test_reason_other_trim_set_and_length_after_trim(client):
    """The explicit trim set (shared with the mock) and the 200 limit counted after trimming."""
    sess = _submitted(client)
    body = {
        "self_pct": 10,
        "reason": "",
        "reason_tags": ["other"],
        "reason_other": "\ufeff\x85 " + "가" * 200 + "\u3000\x1f  ",
    }
    assert client.post(f"{sess.url}/survey/pre", json=body).status_code == 200
    assert client.get(f"{sess.url}/survey/pre").json()["reason_other"] == "가" * 200


def test_reason_other_trim_set_is_python_and_js_whitespace():
    """str.isspace() plus U+FEFF (JS-only); the SDK test checks the JS side."""
    want = {chr(c) for c in range(0x110000) if chr(c).isspace() or c == 0xFEFF}
    assert set(REASON_OTHER_TRIM) == want


@pytest.mark.parametrize(
    ("variant", "results_ui_version"),
    [
        # The official variant from results v9 on (made from the seungwoo preview, 2.25.0) ...
        ("rubric-copyright", "rubric-copyright-results-v9"),
        # ... the preview's own sessions, and the earlier official screens (v1-v8).
        ("seungwoo-rubric-copyright", "seungwoo-rubric-copyright-results-v1"),
        ("rubric-copyright", "rubric-copyright-results-v8"),
    ],
)
def test_items_and_pre_read_do_not_depend_on_the_variant_name(
    client, buttons_dir, variant, results_ui_version
):
    # The server never keys these rules on a variant name: every copyright cohort keeps them,
    # and the stored results_ui_version tells the cohorts apart in the export.
    folder = buttons_dir / variant
    folder.mkdir(exist_ok=True)
    (folder / "buttons.yaml").write_bytes((buttons_dir / "_template" / "buttons.yaml").read_bytes())
    body = session_body(
        variant=variant,
        submit_min_chars=120,
        submit_max_chars=700,
        results_ui_version=results_ui_version,
    )
    created = client.post("/api/v1/sessions", json=body)
    assert created.status_code == 200, created.text
    sess = Session(client, created.json()["session_id"], str(uuid.uuid4()))
    assert sess.lease().status_code == 200
    sess.send()
    assert sess.submit(doc_of([("가" * 150, prov())])).status_code == 200
    meta = get_item("member1", meta_sk(sess.sid))
    assert meta["variant"]["S"] == variant
    assert meta["results_ui_version"]["S"] == results_ui_version
    assert client.get(f"{sess.url}/survey/pre").status_code == 409
    assert client.post(f"{sess.url}/survey/pre", json=NEW_PRE).status_code == 200
    assert client.get(f"{sess.url}/survey/pre").json() == {**NEW_PRE, "reason_other": "내 경험"}
