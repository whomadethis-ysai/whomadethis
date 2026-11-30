import json
from concurrent.futures import ThreadPoolExecutor
from types import SimpleNamespace
from uuid import uuid4

import pytest

from app.auth import token_hash
from app.chapter_study import (
    DEFAULTED_POST_UI_VERSION,
    INDEPENDENT_JUDGE_UI_VERSION,
    INDEPENDENT_POST_UI_VERSION,
    INVERSE_OWNERSHIP_RUBRIC,
    MAIN_JUDGE_UI_VERSION,
)
from app.config import get_settings
from app.hashing import json_sha256
from app.judge_disclosure import (
    AB_DISCLOSURE_VERSION,
    SLOT_DISCLOSURE_VERSION,
    SLOT_UI_VERSION,
    disclosure_meta,
)
from app.judge_job import METHOD, METHOD_B6
from app.store import get_client, get_item, key, meta_sk, opt_s, s, table
from scripts import publish_judge
from scripts.export import export
from scripts.judge_converse import converse
from scripts.publish_judge import approved_hashes, approved_pair, publish, validate_entry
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
        results_ui_version=SLOT_UI_VERSION,
        submit_min_chars=400,
        submit_max_chars=700,
        judge_disclosure_consent=True,
    )
    assert client.post("/api/v1/sessions", json=data).status_code == 400
    del data["judge_disclosure_consent"]
    assert client.post("/api/v1/sessions", json=data).status_code == 400
    data["results_ui_version"] = "results-test-v1"
    response = client.post("/api/v1/sessions", json=data)
    sid = response.json()["session_id"]
    assert client.get(f"/api/v1/sessions/{sid}/judge-results").json() == {"arm": None}


def test_consent_requires_the_same_ui_version_on_each_new_session(client, monkeypatch):
    monkeypatch.setattr(get_settings(), "judge_disclosure_enabled", True)
    data = session_body(
        variant="junhyun-review",
        review_enabled=True,
        keyword_seed=V2,
        results_ui_version=SLOT_UI_VERSION,
        submit_min_chars=400,
        submit_max_chars=700,
        judge_disclosure_consent=True,
    )
    accepted = client.post("/api/v1/sessions", json=data)
    assert accepted.status_code == 200
    assert opt_s(get_item("member1", meta_sk(accepted.json()["session_id"])), "judge_arm") in (
        "A",
        "B",
    )
    denied = {**data, "judge_disclosure_consent": False}
    changed = {**data, "results_ui_version": SLOT_UI_VERSION + "-changed"}
    for request in (denied, changed):
        assert client.post("/api/v1/sessions", json=request).status_code == 400
    legacy = client.post(
        "/api/v1/sessions",
        json={**denied, "results_ui_version": "results-test-v1"},
    )
    assert legacy.status_code == 200
    sid = legacy.json()["session_id"]
    assert client.get(f"/api/v1/sessions/{sid}/judge-results").json() == {"arm": None}


def test_study_cannot_start_pilot_judge_even_when_switch_is_enabled(monkeypatch):
    from app.errors import ApiError
    from app.routes.sessions import CreateSessionRequest, create_session

    monkeypatch.setattr(get_settings(), "app_env", "study")
    monkeypatch.setattr(get_settings(), "study_variants", ["junhyun-review"])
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


def test_legacy_disclosure_metadata_never_reopens_nonordinal_output(client, monkeypatch):
    monkeypatch.setattr(get_settings(), "judge_disclosure_enabled", True)
    session, manifest = chapter_setup(
        client, seed=V2, pre_claim="yes", judge_consent=True, ui_version=SLOT_UI_VERSION
    )
    frozen = client.post(f"{session.url}/chapters", json=freeze_body(manifest)).json()
    for chapter in manifest["chapters"]:
        assert (
            client.post(
                f"{session.url}/chapter-reviews",
                json=rating(chapter["chapter_id"], frozen["manifest_sha256"]),
            ).status_code
            == 200
        )
    assert client.get(f"{session.url}/metrics").status_code == 200
    get_client().update_item(
        TableName=table(),
        Key=key("member1", meta_sk(session.sid)),
        UpdateExpression="SET results_ui_version = :ui, judge_disclosure_version = :version",
        ExpressionAttributeValues={
            ":ui": s("junhyun-review-replay-judge-v1"),
            ":version": s("chapter-judge-disclosure-v1"),
        },
    )
    assert "judge_disclosure_active" not in client.get(f"{session.url}/baseline").json()
    assert client.get(f"{session.url}/judge-results").json() == {"arm": None}
    assert (
        client.post(
            f"{session.url}/judge-exposure",
            json={"status": "facts_only", "display_sha256": "0" * 64},
        ).status_code
        == 409
    )
    assert (
        client.post(
            f"{session.url}/survey/post",
            json={
                "new_pct": 45,
                "author_claim": "no",
                "changed": True,
                "reason": "다시 판단",
                "liked": "",
                "disliked": "",
            },
        ).status_code
        == 200
    )


def synthetic_publication(participant, sid, manifest, frozen, *, mode="mock"):
    prompt_hash, rubric_hash = approved_hashes()
    projection = {
        "schema": "chapter-judge-projection-v1",
        "mode": mode,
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
        "session": sid,
        "projection": projection,
        "projection_sha256": json_sha256(projection),
    }
    with pytest.raises(ValueError, match="at least one successful"):
        publish(entry, "a" * 64)
    chapter = projection["chapters"][0]
    slot = chapter["calls"][1]
    sealed = {
        "unit_id": "fixture:" + chapter["chapter_id"],
        "packet_sha256": "b" * 64,
        "repeat_index": slot["repeat_index"],
        "ratings": dict.fromkeys(("content", "structure", "expression", "word"), "uncertain"),
        "rationale": {
            axis: {"evidence_id": None, "quote": None, "explanation": "독립 감사용"}
            for axis in ("content", "structure", "expression", "word")
        },
    }
    slot.update(
        status="succeeded",
        judgment={**sealed, "response_sha256": json_sha256(sealed)},
        model_id="global.amazon.nova-2-lite-v1:0",
        region="ap-northeast-2",
        packet_sha256="b" * 64,
        attempt_id="attempt",
        independent_call_id="call",
    )
    entry["projection_sha256"] = json_sha256(projection)
    return entry


@pytest.mark.parametrize(
    ("arm", "publication"), [("A", "before"), ("B", "before"), ("B", "during"), ("B", "after")]
)
def test_results_and_post_are_gated(client, anon, monkeypatch, tmp_path, arm, publication):
    publish_before = publication == "before"
    ui_version = SLOT_UI_VERSION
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
    assert client.get(results, headers={"Authorization": "Bearer dev-member2"}).status_code == 404
    frozen = client.post(f"{session.url}/chapters", json=freeze_body(manifest)).json()
    entry = synthetic_publication(participant, session.sid, manifest, frozen)
    sealed = entry["projection"]["chapters"][0]["calls"][1]["judgment"]
    if arm == "A":
        publish(entry, "a" * 64)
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
    before = client.get(results).json()
    if arm == "B":
        assert before["status"] == "unavailable"
        assert len(before["display_sha256"]) == 64
        if publish_before:
            with ThreadPoolExecutor(max_workers=2) as pool:
                list(pool.map(lambda _: publish(entry, "a" * 64), range(2)))
    shown = client.get(results).json()
    assert shown["arm"] == arm
    if arm == "A":
        assert set(shown) == {"arm", "status", "display_sha256"}
        assert shown["status"] == "facts_only"
    elif publish_before:
        assert shown["status"] == "available"
        assert shown["presentation"] == "ordinal-v2" and shown["is_demo"] is True
        calls = shown["chapters"][0]["calls"]
        assert calls[0] == {"status": "missing", "ratings": None}
        assert calls[1] == {"status": "succeeded", "ratings": sealed["ratings"]}
        assert "독립 감사용" not in json.dumps(shown, ensure_ascii=False)
    else:
        assert shown == before
    ack = {key: shown[key] for key in ("display_sha256", "status")}
    assert client.post(exposure, json={**ack, "display_sha256": "0" * 64}).status_code == 409
    if publication == "during":
        publish(entry, "a" * 64)
    with ThreadPoolExecutor(max_workers=2) as pool:
        confirmed, duplicate = list(pool.map(lambda _: client.post(exposure, json=ack), range(2)))
    assert confirmed.status_code == duplicate.status_code == 200, confirmed.text
    receipt = confirmed.json()
    assert duplicate.json() == receipt
    assert client.post(exposure, json=ack).json() == receipt
    assert client.post(f"{session.url}/survey/post", json=post).status_code == 200
    if not publish_before:
        publish(entry, "a" * 64)
        assert client.get(results).json() == before
        assert client.post(exposure, json=ack).json() == receipt
    meta = get_item(participant, meta_sk(session.sid))
    assert opt_s(meta, "judge_arm") == arm
    assert (
        client.get(f"{session.url}?include_results_ui_version=true").json()["results_ui_version"]
        == ui_version
    )
    assert opt_s(meta, "judge_disclosure_version") == SLOT_DISCLOSURE_VERSION
    export(tmp_path)
    data = json.loads((tmp_path / participant / session.sid / "judge_disclosure.json").read_text())
    assert data["EXPOSURE"]["confirmed_at"] == receipt["confirmed_at"]
    assert data["EXPOSURE"]["status"] == shown["status"]
    assert data["RESULT"]["projection_sha256"] == entry["projection_sha256"]
    assert data["RESULT"]["run_id"] == "fixture"
    assert data["RESULT"]["published_at"] and data["RESULT"]["source_sha256"] == "a" * 64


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


def test_transport_preserves_safe_credential_failure(monkeypatch, capsys):
    from botocore.exceptions import NoCredentialsError

    from scripts import judge_converse

    def fail(_):
        raise NoCredentialsError()

    monkeypatch.setenv("COWRITE_JUDGE_BILLABLE_TRANSPORT", "explicitly-approved")
    monkeypatch.setattr(judge_converse.json, "load", lambda _: {})
    monkeypatch.setattr(judge_converse, "converse", fail)
    with pytest.raises(SystemExit) as exc:
        judge_converse.main()
    assert exc.value.code == 1
    captured = capsys.readouterr()
    assert captured.err == "judge_converse_error:NoCredentialsError\n" and not captured.out


@pytest.mark.parametrize(
    ("arm", "published"),
    [
        ("A", True),
        ("B", False),
        ("B", True),
    ],
)
def test_main_pilot_pins_new_rubric_and_uses_randomized_ab_only_with_consent(
    client, monkeypatch, arm, published
):
    monkeypatch.setattr(get_settings(), "app_env", "pilot")
    monkeypatch.setattr(get_settings(), "origin_verify_header", "isolated-test-origin")
    client.headers["x-origin-verify"] = "isolated-test-origin"
    monkeypatch.setattr(get_settings(), "judge_disclosure_enabled", True)
    participant = f"pilot-{uuid4().hex[:12]}"
    monkeypatch.setattr(
        "app.auth._static_map",
        lambda: {
            token_hash("dev-member1"): participant,
            token_hash("dev-member2"): "other-test-member",
        },
    )
    monkeypatch.setattr("app.judge_disclosure.secrets.choice", lambda _: arm)
    base = session_body(
        variant="junhyun-review",
        review_enabled=True,
        keyword_seed=V2,
        submit_min_chars=400,
        submit_max_chars=700,
        results_ui_version=INDEPENDENT_POST_UI_VERSION,
        rubric_version=INVERSE_OWNERSHIP_RUBRIC,
    )
    for extra in (
        {"rubric_version": None},
        {"judge_disclosure_consent": True},
        {"results_ui_version": MAIN_JUDGE_UI_VERSION},
    ):
        assert client.post("/api/v1/sessions", json={**base, **extra}).status_code == 400

    capability = "/api/v1/sessions/judge-consent"
    assert client.get(capability).json() == {"enabled": False, "chapter_v6": True}
    preview = {"Referer": "https://pilot.example/p/junhyun-review/test/"}
    assert client.get(capability, headers=preview).json() == {"enabled": True, "chapter_v6": True}
    request = {
        **base,
        "results_ui_version": INDEPENDENT_JUDGE_UI_VERSION,
        "judge_disclosure_consent": True,
    }
    blocked = client.post("/api/v1/sessions", json=request)
    assert (
        blocked.status_code == 400
        and blocked.json()["error"]["details"]["rule"] == "judge_disabled"
    )
    monkeypatch.setattr(get_settings(), "judge_standard_pilot_enabled", True)
    assert client.get(capability).json() == {"enabled": True, "chapter_v6": True}
    monkeypatch.setattr(get_settings(), "judge_disclosure_enabled", False)
    assert client.get("/api/v1/sessions/judge-consent").json() == {
        "enabled": False,
        "chapter_v6": True,
    }
    disabled = client.post(
        "/api/v1/sessions",
        json={
            **base,
            "results_ui_version": INDEPENDENT_JUDGE_UI_VERSION,
            "judge_disclosure_consent": True,
        },
    )
    assert disabled.status_code == 400
    monkeypatch.setattr(get_settings(), "judge_disclosure_enabled", True)
    ordinary = client.post("/api/v1/sessions", json=base)
    assert ordinary.status_code == 200, ordinary.text
    sid = ordinary.json()["session_id"]
    assert client.get(f"/api/v1/sessions/{sid}/judge-results").json() == {"arm": None}

    session, manifest = chapter_setup(
        client,
        seed=V2,
        pre_claim="yes",
        judge_consent=True,
        ui_version=INDEPENDENT_JUDGE_UI_VERSION,
        rubric_version=INVERSE_OWNERSHIP_RUBRIC,
    )
    meta = get_item(participant, meta_sk(session.sid))
    assert opt_s(meta, "judge_arm") == arm
    assert opt_s(meta, "judge_disclosure_scope") == f"{AB_DISCLOSURE_VERSION}#pilot#main"
    monkeypatch.setattr("app.judge_disclosure.secrets.choice", lambda _: "B" if arm == "A" else "A")
    another = client.post(
        "/api/v1/sessions",
        json={
            **base,
            "results_ui_version": INDEPENDENT_JUDGE_UI_VERSION,
            "judge_disclosure_consent": True,
        },
    )
    assert another.status_code == 200, another.text
    another_meta = get_item(participant, meta_sk(another.json()["session_id"]))
    assert opt_s(another_meta, "judge_arm") == arm
    assert opt_s(another_meta, "judge_assigned_at") == opt_s(meta, "judge_assigned_at")
    assert opt_s(meta, "rubric_version") == INVERSE_OWNERSHIP_RUBRIC
    frozen = client.post(f"{session.url}/chapters", json=freeze_body(manifest)).json()
    for chapter in manifest["chapters"]:
        body = rating(chapter["chapter_id"], frozen["manifest_sha256"])
        assert client.post(f"{session.url}/chapter-reviews", json=body).status_code == 400
        body.update(rubric_version=INVERSE_OWNERSHIP_RUBRIC, ownership=1)
        saved = client.post(f"{session.url}/chapter-reviews", json=body)
        assert saved.status_code == 200, saved.text
    state = client.get(f"{session.url}/chapters").json()
    assert all(row["ownership"] == 1 for row in state["responses"])
    assert client.get(f"{session.url}/metrics").status_code == 200
    result_url = f"{session.url}/judge-results"
    if published:
        # A synthetic projection exercises pilot publication without calling a model.
        entry = synthetic_publication(participant, session.sid, manifest, frozen, mode="bedrock")
        mock = {**entry["projection"], "mode": "mock"}
        with pytest.raises(ValueError, match="mock"):
            publish({**entry, "projection": mock, "projection_sha256": json_sha256(mock)}, "a" * 64)
        publish(entry, "a" * 64)
    result = client.get(result_url)
    shown = result.json()
    assert shown["status"] == (
        "facts_only" if arm == "A" else "available" if published else "unavailable"
    )
    assert shown["arm"] == arm
    if arm == "A":
        assert set(shown) == {"arm", "status", "display_sha256"}
    if published and arm == "B":
        assert shown["presentation"] == "bar-dots-v1"
        assert shown["is_demo"] is False
        assert "model_key" not in json.dumps(shown)
    ack = {field: shown[field] for field in ("display_sha256", "status")}
    saved = client.post(f"{session.url}/judge-exposure", json=ack)
    assert saved.status_code == 200, saved.text
    assert client.post(f"{session.url}/judge-exposure", json=ack).json() == saved.json()
    assert client.get(f"{session.url}/survey/pre").status_code == 409
    assert client.get(f"{session.url}/survey/post").status_code == 409
    post = {
        "new_pct": 45 if published and arm == "B" else 50,
        "author_claim": "no",
        "reason": "사후 독립 응답",
        "liked": "",
        "disliked": "",
    }
    assert (
        client.post(f"{session.url}/survey/post", json={**post, "new_pct": 46}).status_code == 400
    )
    assert (
        client.post(f"{session.url}/survey/post", json={**post, "reason": " "}).status_code == 400
    )
    assert client.post(f"{session.url}/survey/post", json=post).status_code == 200
    assert client.post(f"{session.url}/survey/post", json=post).status_code == 409
    pre = client.get(f"{session.url}/survey/pre").json()
    stored = client.get(f"{session.url}/survey/post").json()
    assert pre == {"self_pct": 50, "author_claim": "yes", "reason": "처음 판단"}
    assert "changed" not in stored
    assert stored["changed_computed"] is (post["new_pct"] != 50)
    assert "comparison" not in stored
    comparison = client.get(f"{session.url}/survey/comparison").json()
    assert comparison["pre"] == pre
    assert comparison["post"]["changed_computed"] == stored["changed_computed"]
    assert comparison["difference_pp"] == post["new_pct"] - 50
    receipt = client.post(f"{session.url}/survey/comparison-view")
    assert receipt.status_code == 200, receipt.text
    assert client.post(f"{session.url}/survey/comparison-view").json() == receipt.json()
    assert (
        opt_s(get_item(participant, meta_sk(session.sid)), "survey_comparison_first_viewed_at")
        == receipt.json()["first_viewed_at"]
    )
    assert stored["author_claim_changed_computed"] is True
    assert stored["reason"] == post["reason"]
    foreign = {"Authorization": "Bearer dev-member2"}
    assert client.get(f"{session.url}/survey/pre", headers=foreign).status_code == 404
    assert client.get(f"{session.url}/survey/comparison", headers=foreign).status_code == 404
    assert client.post(f"{session.url}/survey/comparison-view", headers=foreign).status_code == 404
    assert client.get(f"{session.url}/survey/pre").json() == pre


def test_archived_v5_can_complete_on_its_original_contract(client):
    session, manifest = chapter_setup(
        client,
        seed=V2,
        pre_claim="yes",
        ui_version=INDEPENDENT_POST_UI_VERSION,
        rubric_version=INVERSE_OWNERSHIP_RUBRIC,
    )
    # Seed an existing v5 record directly. New v5 creation is now blocked.
    get_client().update_item(
        TableName=table(),
        Key=key("member1", meta_sk(session.sid)),
        UpdateExpression="SET results_ui_version = :archived",
        ExpressionAttributeValues={":archived": s(DEFAULTED_POST_UI_VERSION)},
    )
    frozen = client.post(f"{session.url}/chapters", json=freeze_body(manifest)).json()
    for chapter in manifest["chapters"]:
        body = rating(chapter["chapter_id"], frozen["manifest_sha256"])
        body.update(rubric_version=INVERSE_OWNERSHIP_RUBRIC)
        assert client.post(f"{session.url}/chapter-reviews", json=body).status_code == 200
    assert client.get(f"{session.url}/metrics").status_code == 200
    pre = client.get(f"{session.url}/survey/pre").json()
    post = {
        "new_pct": pre["self_pct"],
        "author_claim": pre["author_claim"],
        "changed": True,
        "reason": pre["reason"],
        "liked": "",
        "disliked": "",
    }
    assert client.post(f"{session.url}/survey/post", json=post).status_code == 200
    stored = client.get(f"{session.url}/survey/post").json()
    assert stored["changed"] is stored["changed_computed"] is False
    assert stored["reason"] == pre["reason"]
    assert client.get(f"{session.url}/survey/comparison").status_code == 404


@pytest.mark.parametrize(
    "archived_ui", ["junhyun-review-pilot-chapter-v4", DEFAULTED_POST_UI_VERSION]
)
def test_existing_ui_alias_keeps_its_stored_legacy_rubric(client, archived_ui, tmp_path):
    from app.chapter_study import LEGACY_CHAPTER_RUBRIC

    session, manifest = chapter_setup(client, seed=V2, pre_claim="yes")
    get_client().update_item(
        TableName=table(),
        Key=key("member1", meta_sk(session.sid)),
        UpdateExpression="SET results_ui_version = :ui, rubric_version = :rubric",
        ExpressionAttributeValues={":ui": s(archived_ui), ":rubric": s(LEGACY_CHAPTER_RUBRIC)},
    )
    frozen = client.post(f"{session.url}/chapters", json=freeze_body(manifest))
    assert frozen.status_code == 200, frozen.text
    for chapter in manifest["chapters"]:
        answer = rating(chapter["chapter_id"], frozen.json()["manifest_sha256"])
        saved = client.post(f"{session.url}/chapter-reviews", json=answer)
        assert saved.status_code == 200, saved.text
    resumed = client.get(f"{session.url}/chapters").json()
    assert resumed["rubric_version"] == LEGACY_CHAPTER_RUBRIC and resumed["complete"]
    assert client.get(f"{session.url}/metrics").status_code == 200

    output = tmp_path / "archived"
    export(output)
    folder = output / "member1" / session.sid
    meta = json.loads((folder / "meta.json").read_text())
    assert meta["rubric_version"] == LEGACY_CHAPTER_RUBRIC
    assert meta["results_ui_version"] == archived_ui
    reviews = json.loads((folder / "chapter_reviews.json").read_text())
    assert len(reviews) == len(manifest["chapters"])
    assert all(
        json.loads(row["response"])["rubric_version"] == LEGACY_CHAPTER_RUBRIC for row in reviews
    )


def test_study_advertises_chapter_v6_and_still_accepts_the_legacy_stimulus(client, monkeypatch):
    settings = get_settings()
    monkeypatch.setattr(settings, "app_env", "study")
    monkeypatch.setattr(settings, "study_variants", ["junhyun-review"])
    monkeypatch.setattr(settings, "origin_verify_header", "isolated-test-origin")
    monkeypatch.setattr(settings, "judge_disclosure_enabled", False)
    monkeypatch.setattr(settings, "judge_standard_pilot_enabled", True)  # pilot only: ignored
    client.headers["x-origin-verify"] = "isolated-test-origin"
    monkeypatch.setattr("app.auth._static_map", lambda: {token_hash("dev-member1"): "member1"})
    capability = "/api/v1/sessions/judge-consent"
    assert client.get(capability).json() == {"enabled": False, "chapter_v6": True}
    monkeypatch.setattr(settings, "judge_disclosure_enabled", True)
    assert client.get(capability).json() == {"enabled": True, "chapter_v6": True}
    legacy = session_body(
        variant="junhyun-review",
        review_enabled=True,
        keyword_seed=V2,
        submit_min_chars=400,
        submit_max_chars=700,
        results_ui_version="junhyun-review-cowrite-chapter-v3",
    )
    mismatched = client.post(
        "/api/v1/sessions",
        json={
            **legacy,
            "results_ui_version": INDEPENDENT_JUDGE_UI_VERSION,
            "rubric_version": "chapter-contribution-v1",
        },
    )
    assert mismatched.status_code == 400
    assert mismatched.json()["error"]["details"]["rule"] == "chapter_rubric"
    assert client.post("/api/v1/sessions", json=legacy).status_code == 200


def test_v6_missing_rubric_is_visible_and_cannot_accept_inferred_rating(client):
    session, manifest = chapter_setup(
        client,
        seed=V2,
        pre_claim="yes",
        ui_version=INDEPENDENT_POST_UI_VERSION,
        rubric_version=INVERSE_OWNERSHIP_RUBRIC,
    )
    get_client().update_item(
        TableName=table(),
        Key=key("member1", meta_sk(session.sid)),
        UpdateExpression="REMOVE rubric_version",
    )
    frozen = client.post(f"{session.url}/chapters", json=freeze_body(manifest))
    assert frozen.status_code == 200
    assert frozen.json()["rubric_version"] is None
    answer = rating(manifest["chapters"][0]["chapter_id"], frozen.json()["manifest_sha256"])
    for rubric in ("chapter-contribution-v1", INVERSE_OWNERSHIP_RUBRIC):
        response = client.post(
            f"{session.url}/chapter-reviews", json={**answer, "rubric_version": rubric}
        )
        assert response.status_code == 400


# --- the Judge method a projection is published under (V1 / B6) -----------------------------


def _bare_entry(method: str | None, pair: tuple[str, str]) -> dict:
    """An entry that reaches the method and prompt checks (they come before any table read)."""
    projection = {
        "schema": "chapter-judge-projection-v1",
        "prompt_sha256": pair[0],
        "rubric_sha256": pair[1],
        **({} if method is None else {"method": method}),
    }
    return {
        "member": "member1",
        "session": "sid",
        "projection": projection,
        "projection_sha256": json_sha256(projection),
    }


def test_approved_pair_per_method():
    v1 = approved_pair(METHOD)
    assert v1 == approved_pair() == approved_hashes()
    assert v1 == (
        "6580e43f563832257c3fade3d4accc2f21e978352ddcf563d8b298ee02ebe246",
        "1bda0dd248ed6e7cd5449140e459b4eb1fbab465784e4aa5cfe73e56664aae0e",
    )
    # B6: the whole P-noexample file is the system text; the rubric text is V1's.
    assert approved_pair(METHOD_B6) == (
        "f07f7bdc02adf30bb16aaf4943463dd8190a27349af123acd8fa499aa1ff07b7",
        v1[1],
    )
    with pytest.raises(ValueError, match="unknown Judge method"):
        approved_pair("judge-b7-2x2")


def test_approved_pair_refuses_a_changed_b6_prompt(tmp_path, monkeypatch):
    changed = tmp_path / "P-noexample.system.txt"
    changed.write_bytes(publish_judge.B6_PROMPT.read_bytes() + b"\n")
    monkeypatch.setattr(publish_judge, "B6_PROMPT", changed)
    with pytest.raises(ValueError, match="approved Judge instructions changed"):
        approved_pair(METHOD_B6)


@pytest.mark.parametrize(
    ("named", "method", "error"),
    [
        (None, METHOD_B6, "Judge method differs"),
        (METHOD_B6, METHOD, "Judge method differs"),
        (METHOD, METHOD_B6, "Judge method differs"),
        # The right method with the other method's prompt pair.
        (METHOD_B6, METHOD_B6, "instructions or rubric hash mismatch"),
    ],
    ids=["v1-projection-b6-job", "b6-projection-v1-job", "named-v1-b6-job", "b6-with-v1-pair"],
)
def test_validate_entry_binds_the_projection_to_the_job_method(named, method, error):
    entry = _bare_entry(named, approved_pair(METHOD))
    with pytest.raises(ValueError, match=error):
        validate_entry(entry, "a" * 64, method=method)


def test_a_v1_projection_names_no_method_and_passes_the_method_check(monkeypatch):
    """V1 bytes stay as they were: no `method` key, accepted under the default (V1) method; the
    next check (environment) is the first to refuse here."""
    monkeypatch.setattr(get_settings(), "judge_disclosure_enabled", False)
    entry = _bare_entry(None, approved_pair(METHOD))
    entry["projection"]["run_id"] = "fixture"
    entry["projection_sha256"] = json_sha256(entry["projection"])
    for kwargs in ({}, {"method": METHOD}):
        with pytest.raises(ValueError, match="disabled in this environment"):
            validate_entry(entry, "a" * 64, **kwargs)
    b6 = _bare_entry(METHOD_B6, approved_pair(METHOD_B6))
    b6["projection"]["run_id"] = "fixture"
    b6["projection_sha256"] = json_sha256(b6["projection"])
    with pytest.raises(ValueError, match="disabled in this environment"):
        validate_entry(b6, "a" * 64, method=METHOD_B6)
