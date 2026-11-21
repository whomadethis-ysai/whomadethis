import json
from concurrent.futures import ThreadPoolExecutor
from types import SimpleNamespace
from uuid import uuid4

import pytest

from app.config import get_settings
from app.hashing import json_sha256
from app.judge_disclosure import (
    ORDINAL_DISCLOSURE_VERSION,
    ORDINAL_UI_VERSION,
    SLOT_DISCLOSURE_VERSION,
    SLOT_UI_VERSION,
    disclosure_meta,
)
from app.store import get_item, meta_sk, opt_s
from scripts.export import export
from scripts.judge_converse import converse
from scripts.publish_judge import approved_hashes, publish
from tests.helpers import session_body
from tests.test_chapter_review import SEED, chapter_setup, freeze_body, rating

V2 = {**SEED, "protocol": "keyword-chapter-v2"}


@pytest.fixture(autouse=True)
def buttons(buttons_dir):
    folder = buttons_dir / "junhyun-review"
    folder.mkdir(exist_ok=True)
    (folder / "buttons.yaml").write_bytes((buttons_dir / "_template" / "buttons.yaml").read_bytes())


def test_participant_assignment_is_conditional_and_channel_scoped():
    channel = f"preview:junhyun-review/{uuid4().hex[:12]}"
    with ThreadPoolExecutor(max_workers=8) as pool:
        results = list(pool.map(lambda _: disclosure_meta("member1", channel), range(8)))
    assert len({opt_s(row, "judge_arm") for row in results}) == 1
    assert len({opt_s(row, "judge_assigned_at") for row in results}) == 1
    assert opt_s(results[0], "judge_disclosure_scope") != opt_s(
        disclosure_meta("member1", "main"), "judge_disclosure_scope"
    )


def test_default_off_and_legacy_read(client):
    data = session_body(
        variant="junhyun-review",
        review_enabled=True,
        keyword_seed=V2,
        results_ui_version="results-test-v1",
        submit_min_chars=400,
        submit_max_chars=700,
        judge_disclosure_consent=True,
    )
    assert client.post("/api/v1/sessions", json=data).status_code == 400
    del data["judge_disclosure_consent"]
    response = client.post("/api/v1/sessions", json=data)
    sid = response.json()["session_id"]
    assert client.get(f"/api/v1/sessions/{sid}/judge-results").json() == {"arm": None}


def test_study_cannot_start_pilot_judge_even_when_switch_is_enabled(monkeypatch):
    from app.errors import ApiError
    from app.routes.sessions import CreateSessionRequest, create_session

    monkeypatch.setattr(get_settings(), "app_env", "study")
    monkeypatch.setattr(get_settings(), "judge_disclosure_enabled", True)
    body = CreateSessionRequest(
        **session_body(
            variant="junhyun-review",
            review_enabled=True,
            keyword_seed=V2,
            results_ui_version=SLOT_UI_VERSION,
            judge_disclosure_consent=True,
            submit_min_chars=400,
            submit_max_chars=700,
        )
    )
    with pytest.raises(ApiError, match="Judge disclosure is disabled"):
        create_session(body, "member1")


@pytest.mark.parametrize(
    ("arm", "ui_version"),
    [
        ("A", ORDINAL_UI_VERSION),
        ("B", ORDINAL_UI_VERSION),
        ("B", "results-test-v1"),
        ("A", SLOT_UI_VERSION),
        ("B", SLOT_UI_VERSION),
    ],
)
def test_results_and_post_are_gated(client, anon, monkeypatch, tmp_path, arm, ui_version):
    participant = "member3" if arm == "A" else "member4"
    client.headers["Authorization"] = f"Bearer dev-{participant}"
    monkeypatch.setattr(get_settings(), "judge_disclosure_enabled", True)
    monkeypatch.setattr("app.judge_disclosure.secrets.choice", lambda _: arm)
    session, manifest = chapter_setup(
        client, seed=V2, pre_claim="yes", judge_consent=True, ui_version=ui_version
    )
    results = f"{session.url}/judge-results"
    exposure = f"{session.url}/judge-exposure"
    assert client.get(results).status_code == 409
    assert anon.get(results).status_code == 401
    frozen = client.post(f"{session.url}/chapters", json=freeze_body(manifest)).json()
    prompt_hash, rubric_hash = approved_hashes()
    projection = {
        "schema": "chapter-judge-projection-v1",
        "mode": "mock",
        "run_id": "fixture",
        "prompt_sha256": prompt_hash,
        "rubric_sha256": rubric_hash,
        "manifest_sha256": frozen["manifest_sha256"],
        "evidence_sha256": frozen["evidence_sha256"],
        "final_doc_sha256": manifest["final_doc_sha256"],
        "chapters": [
            {
                "chapter_id": ch["chapter_id"],
                "calls": [
                    {
                        "model_key": model,
                        "repeat_index": repeat,
                        "status": "missing",
                        "judgment": None,
                    }
                    for model in ("nova", "deepseek")
                    for repeat in (1, 2)
                ],
            }
            for ch in manifest["chapters"]
        ],
    }
    entry = {
        "member": participant,
        "session": session.sid,
        "projection": projection,
        "projection_sha256": json_sha256(projection),
    }
    if arm == "A":
        publish(entry)
    assert client.get(results).status_code == 409
    for ch in manifest["chapters"]:
        assert (
            client.post(
                f"{session.url}/chapter-reviews",
                json=rating(ch["chapter_id"], frozen["manifest_sha256"]),
            ).status_code
            == 200
        )
    assert client.get(results).status_code == 409
    assert client.get(f"{session.url}/metrics").status_code == 200
    post = {
        "new_pct": 45,
        "author_claim": "no",
        "changed": True,
        "reason": "다시 판단",
        "liked": "",
        "disliked": "",
    }
    assert client.post(f"{session.url}/survey/post", json=post).json()["error"]["code"] == (
        "judge_exposure_required"
    )
    if arm == "B":
        assert client.get(results).json() == {"arm": "B", "status": "unavailable"}
        publish(entry)
        publish(entry)
    shown = client.get(results).json()
    assert shown["arm"] == arm
    if arm == "A":
        assert shown["status"] == "facts_only" and "chapters" not in shown
    else:
        assert shown["status"] == "available"
        assert shown["chapters"][0]["calls"][0]["status"] == "missing"
        if ui_version in (ORDINAL_UI_VERSION, SLOT_UI_VERSION):
            assert shown["presentation"] == (
                "ordinal-v2" if ui_version == SLOT_UI_VERSION else "ordinal-v1"
            )
            assert shown["is_demo"] is True
            assert shown["chapters"][0]["calls"] == [{"status": "missing", "ratings": None}] * 4
        else:
            assert shown["chapters"][0]["calls"][0]["model_key"] == "nova"
    ack = {key: shown[key] for key in ("display_sha256", "status")}
    assert client.post(exposure, json={**ack, "display_sha256": "0" * 64}).status_code == 409
    receipt = client.post(exposure, json=ack).json()
    assert client.post(exposure, json=ack).json() == receipt
    assert client.post(f"{session.url}/survey/post", json=post).status_code == 200
    meta = get_item(participant, meta_sk(session.sid))
    assert opt_s(meta, "judge_arm") == arm
    assert (
        client.get(f"{session.url}?include_results_ui_version=true").json()["results_ui_version"]
        == ui_version
    )
    if ui_version == ORDINAL_UI_VERSION:
        assert opt_s(meta, "judge_disclosure_version") == ORDINAL_DISCLOSURE_VERSION
    if ui_version == SLOT_UI_VERSION:
        assert opt_s(meta, "judge_disclosure_version") == SLOT_DISCLOSURE_VERSION
    export(tmp_path)
    data = json.loads((tmp_path / participant / session.sid / "judge_disclosure.json").read_text())
    assert data["EXPOSURE"]["confirmed_at"] == receipt["confirmed_at"]
    assert data["RESULT"]["projection_sha256"] == entry["projection_sha256"]


def test_boto_converse_stub_enforces_models_regions_and_one_attempt():
    seen = []

    def factory(service, **options):
        seen.append((service, options))
        return SimpleNamespace(converse=lambda **body: body)

    body = {"modelId": "deepseek.v3.2", "messages": [{"role": "user"}]}
    assert converse({"region": "us-east-1", "body": body}, factory) == body
    assert seen[0][0] == "bedrock-runtime"
    assert seen[0][1]["config"].retries["total_max_attempts"] == 1
    with pytest.raises(ValueError):
        converse({"region": "ap-northeast-2", "body": body}, factory)
    assert len(seen) == 1
