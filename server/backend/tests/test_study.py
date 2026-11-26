"""The study environment (APP_ENV=study, contract 2.25.0): the variant allow-list
(STUDY_VARIANTS), Chapter v6 with the Judge A/B disclosure, the model guard, the study model's
region and the hand-rendered study task definition. The consent gate (2.26.0) is in
tests/test_participant.py."""

import json
import subprocess
import sys
from pathlib import Path
from uuid import uuid4

import pytest
from pydantic import ValidationError

from app import llm
from app.auth import token_hash
from app.chapter_study import (
    INDEPENDENT_JUDGE_UI_VERSION,
    INDEPENDENT_POST_UI_VERSION,
    INVERSE_OWNERSHIP_RUBRIC,
)
from app.config import Settings, get_settings
from app.judge_disclosure import AB_DISCLOSURE_VERSION, SLOT_UI_VERSION
from app.store import get_item, meta_sk, opt_s
from scripts import render_taskdef
from scripts.publish_judge import publish
from tests.helpers import session_body
from tests.test_aws import RENDER_OUTPUTS
from tests.test_chapter_review import SEED, chapter_setup, freeze_body, rating
from tests.test_judge_disclosure import synthetic_publication

V2 = {**SEED, "protocol": "keyword-chapter-v2"}
STUDY_MODEL = "deepseek.v3.2"
BACKEND = Path(__file__).resolve().parents[1]
IMAGE = RENDER_OUTPUTS["task_settings"]["ecr_repository_url"] + ":abc123"
V6 = session_body(
    variant="junhyun-review",
    review_enabled=True,
    keyword_seed=V2,
    submit_min_chars=400,
    submit_max_chars=700,
    results_ui_version=INDEPENDENT_POST_UI_VERSION,
    rubric_version=INVERSE_OWNERSHIP_RUBRIC,
)


@pytest.fixture(autouse=True)
def buttons(buttons_dir):
    for variant in ("junhyun-review", "rubric-copyright"):
        folder = buttons_dir / variant
        folder.mkdir(exist_ok=True)
        template = (buttons_dir / "_template" / "buttons.yaml").read_bytes()
        (folder / "buttons.yaml").write_bytes(template)


@pytest.fixture
def study(client, monkeypatch) -> str:
    """The API as the study serves it: behind the site, deployed tokens, nothing listed yet.
    Returns the participant id dev-member1 maps to (fresh, so assignments start empty)."""
    settings = get_settings()
    monkeypatch.setattr(settings, "app_env", "study")
    monkeypatch.setattr(settings, "study_variants", [])
    monkeypatch.setattr(settings, "judge_disclosure_enabled", False)
    monkeypatch.setattr(settings, "origin_verify_header", "isolated-test-origin")
    client.headers["x-origin-verify"] = "isolated-test-origin"
    participant = f"study-{uuid4().hex[:12]}"
    monkeypatch.setattr("app.auth._static_map", lambda: {token_hash("dev-member1"): participant})
    return participant


def _refused(response, variant: str) -> bool:
    error = response.json().get("error", {})
    return (
        response.status_code == 403
        and error.get("code") == "variant_not_allowed"
        and error.get("details") == {"variant": variant}
    )


# --- STUDY_VARIANTS ----------------------------------------------------------------------


def test_study_starts_only_the_listed_variants(client, study, monkeypatch):
    copyright = session_body(variant="rubric-copyright", submit_min_chars=120, submit_max_chars=700)
    # Default []: nobody can start, and the refusal comes before the Chapter rules.
    assert _refused(client.post("/api/v1/sessions", json=session_body()), "_template")
    assert _refused(client.post("/api/v1/sessions", json=V6), "junhyun-review")
    broken = {**V6, "rubric_version": None}
    assert _refused(client.post("/api/v1/sessions", json=broken), "junhyun-review")

    monkeypatch.setattr(get_settings(), "study_variants", ["junhyun-review", "rubric-copyright"])
    assert _refused(client.post("/api/v1/sessions", json=session_body()), "_template")
    started = client.post("/api/v1/sessions", json=copyright)
    assert started.status_code == 200, started.text
    assert client.post("/api/v1/sessions", json=V6).status_code == 200
    # Sessions already made keep working when the list changes; only creation is gated.
    monkeypatch.setattr(get_settings(), "study_variants", [])
    assert client.get(f"/api/v1/sessions/{started.json()['session_id']}").status_code == 200


@pytest.mark.parametrize("env", ["local", "pilot"])
def test_the_list_is_ignored_outside_the_study(client, study, monkeypatch, env):
    monkeypatch.setattr(get_settings(), "app_env", env)
    monkeypatch.setattr(get_settings(), "study_variants", ["junhyun-review"])
    assert client.post("/api/v1/sessions", json=session_body()).status_code == 200


def test_study_variants_setting_is_checked_at_startup(monkeypatch):
    monkeypatch.setenv("STUDY_VARIANTS", '["junhyun-review", "rubric-copyright"]')
    assert Settings(_env_file=None).study_variants == ["junhyun-review", "rubric-copyright"]
    monkeypatch.delenv("STUDY_VARIANTS")
    assert Settings(_env_file=None).study_variants == []
    for bad in ('["Junhyun"]', '["junhyun"]', '["a-b","a-b"]', '[""]', '"junhyun-review"'):
        monkeypatch.setenv("STUDY_VARIANTS", bad)
        with pytest.raises(ValidationError):
            Settings(_env_file=None)


# --- model guard ---------------------------------------------------------------------------


def test_study_refuses_to_start_without_a_catalog_model():
    for model in (None, "", "anthropic.unknown-v1"):
        with pytest.raises(ValidationError, match="APP_ENV=study needs BEDROCK_MODEL_ID"):
            Settings(app_env="study", bedrock_model_id=model)
    assert Settings(app_env="study", bedrock_model_id=STUDY_MODEL).bedrock_model_id == STUDY_MODEL
    # The pilot and local keep their rules (empty = mock answers).
    assert Settings(app_env="pilot").bedrock_model_id is None
    assert Settings(app_env="local", bedrock_model_id="m").bedrock_model_id == "m"


def test_study_model_is_called_in_its_catalog_region(monkeypatch):
    settings = get_settings()
    monkeypatch.setattr(settings, "app_env", "study")
    monkeypatch.setattr(settings, "bedrock_model_id", STUDY_MODEL)
    calls = []

    class Bedrock:
        def converse(self, **kw):
            calls.append(kw["modelId"])
            return {"output": {"message": {"content": [{"text": "답"}]}}, "stopReason": "end_turn"}

    def client(service, region=None):
        calls.append((service, region))
        return Bedrock()

    monkeypatch.setattr("app.aws.client", client)
    assert llm.complete("글", "replace", 0.2, 80).text == "답"
    assert calls == [("bedrock-runtime", "us-east-1"), STUDY_MODEL]
    # Seoul and unknown ids keep AWS_REGION, as before.
    for model in ("global.amazon.nova-2-lite-v1:0", "m"):
        monkeypatch.setattr(settings, "bedrock_model_id", model)
        assert llm.default_region() is None


# --- Chapter v6 and the Judge A/B disclosure -------------------------------------------------


def test_study_capability_and_judge_switch(client, study, monkeypatch):
    capability = "/api/v1/sessions/judge-consent"
    assert client.get(capability).json() == {"enabled": False, "chapter_v6": True}
    monkeypatch.setattr(get_settings(), "study_variants", ["junhyun-review"])
    consent = {
        **V6,
        "results_ui_version": INDEPENDENT_JUDGE_UI_VERSION,
        "judge_disclosure_consent": True,
    }
    off = client.post("/api/v1/sessions", json=consent)
    assert off.status_code == 400 and off.json()["error"]["details"]["rule"] == "judge_disabled"
    monkeypatch.setattr(get_settings(), "judge_disclosure_enabled", True)
    # The pilot-only switch plays no part in the study.
    monkeypatch.setattr(get_settings(), "judge_standard_pilot_enabled", False)
    assert client.get(capability).json() == {"enabled": True, "chapter_v6": True}
    assert client.post("/api/v1/sessions", json=consent).status_code == 200
    # The older ordinal Judge UI stays local / pilot Preview only.
    ordinal = {**consent, "results_ui_version": SLOT_UI_VERSION, "rubric_version": None}
    refused = client.post("/api/v1/sessions", json=ordinal)
    assert refused.status_code == 400
    assert refused.json()["error"]["details"]["rule"] == "judge_disabled"


@pytest.mark.parametrize(("arm", "published"), [("A", True), ("B", False), ("B", True)])
def test_study_runs_chapter_v6_with_the_judge_ab(client, study, monkeypatch, arm, published):
    participant = study
    monkeypatch.setattr(get_settings(), "study_variants", ["junhyun-review"])
    monkeypatch.setattr(get_settings(), "judge_disclosure_enabled", True)
    monkeypatch.setattr("app.judge_disclosure.secrets.choice", lambda _: arm)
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
    assert opt_s(meta, "judge_disclosure_scope") == f"{AB_DISCLOSURE_VERSION}#study#main"
    assert opt_s(meta, "experiment_id") == "chapter-v2-study-v1"
    assert opt_s(meta, "results_ui_version") == INDEPENDENT_JUDGE_UI_VERSION
    assert opt_s(meta, "rubric_version") == INVERSE_OWNERSHIP_RUBRIC
    # Like the ordinary pilot /v: the roles' own prompts, no pilot button prompts.
    assert opt_s(meta, "role_prompt_version") == "chapter-v2-prompt-v1"
    assert "pilot_button_prompts" not in meta
    frozen = client.post(f"{session.url}/chapters", json=freeze_body(manifest)).json()
    for chapter in manifest["chapters"]:
        body = rating(chapter["chapter_id"], frozen["manifest_sha256"])
        body.update(rubric_version=INVERSE_OWNERSHIP_RUBRIC)
        assert client.post(f"{session.url}/chapter-reviews", json=body).status_code == 200
    assert client.get(f"{session.url}/metrics").status_code == 200
    if published:
        entry = synthetic_publication(participant, session.sid, manifest, frozen, mode="bedrock")
        publish(entry, "a" * 64)
    shown = client.get(f"{session.url}/judge-results").json()
    assert shown["arm"] == arm
    assert shown["status"] == (
        "facts_only" if arm == "A" else "available" if published else "unavailable"
    )
    post = {"new_pct": 50, "author_claim": "no", "reason": "사후", "liked": "", "disliked": ""}
    blocked = client.post(f"{session.url}/survey/post", json=post)
    assert blocked.json()["error"]["code"] == "judge_exposure_required"
    ack = {field: shown[field] for field in ("display_sha256", "status")}
    assert client.post(f"{session.url}/judge-exposure", json=ack).status_code == 200
    assert client.post(f"{session.url}/survey/post", json=post).status_code == 200
    assert client.get(f"{session.url}/survey/comparison").status_code == 200


def test_study_publication_still_needs_the_switch(client, study, monkeypatch):
    participant = study
    monkeypatch.setattr(get_settings(), "study_variants", ["junhyun-review"])
    monkeypatch.setattr(get_settings(), "judge_disclosure_enabled", True)
    monkeypatch.setattr("app.judge_disclosure.secrets.choice", lambda _: "B")
    session, manifest = chapter_setup(
        client,
        seed=V2,
        pre_claim="yes",
        judge_consent=True,
        ui_version=INDEPENDENT_JUDGE_UI_VERSION,
        rubric_version=INVERSE_OWNERSHIP_RUBRIC,
    )
    frozen = client.post(f"{session.url}/chapters", json=freeze_body(manifest)).json()
    entry = synthetic_publication(participant, session.sid, manifest, frozen, mode="bedrock")
    monkeypatch.setattr(get_settings(), "judge_disclosure_enabled", False)
    with pytest.raises(ValueError, match="disabled in this environment"):
        publish(entry, "a" * 64)
    monkeypatch.setattr(get_settings(), "judge_disclosure_enabled", True)
    mock = {**entry["projection"], "mode": "mock"}
    from app.hashing import json_sha256

    with pytest.raises(ValueError, match="local only"):
        publish({**entry, "projection": mock, "projection_sha256": json_sha256(mock)}, "a" * 64)


# --- study task definition -----------------------------------------------------------------


def _env_of(taskdef: dict) -> list[tuple[str, str]]:
    return [(e["name"], e["value"]) for e in taskdef["containerDefinitions"][0]["environment"]]


def test_study_taskdef_needs_a_catalog_model_and_carries_the_study_settings(monkeypatch):
    for model in ("", "m"):
        with pytest.raises(SystemExit, match="--bedrock-model-id"):
            render_taskdef.values_from("study", RENDER_OUTPUTS, IMAGE, "abc123", model)
    values = render_taskdef.values_from(
        "study",
        RENDER_OUTPUTS,
        IMAGE,
        "abc123",
        STUDY_MODEL,
        study_variants='[ "junhyun-review",\n"rubric-copyright" ]',
        judge_disclosure_enabled="true",
    )
    td = render_taskdef.render(values)
    env = _env_of(td)
    assert td["family"] == "cowrite-study-api"
    assert env[-5:] == [
        ("STUDY_VARIANTS", '["junhyun-review","rubric-copyright"]'),
        ("JUDGE_DISCLOSURE_ENABLED", "true"),
        ("REQUIRED_CONSENT_VERSION", ""),
        ("STUDY_TEST_MEMBERS", '["lead","member1","member2","member3","member4"]'),
        ("GIT_SHA", "abc123"),
    ]
    # What the task definition carries is what the server accepts at startup.
    for name, value in env:
        if name not in ("DDB_ENDPOINT_URL",):
            monkeypatch.setenv(name, value)
    started = Settings(_env_file=None)
    assert started.app_env == "study" and started.bedrock_model_id == STUDY_MODEL
    assert started.study_variants == ["junhyun-review", "rubric-copyright"]
    assert started.judge_disclosure_enabled is True
    assert started.bedrock_model_choices == ""
    assert started.required_consent_version == ""
    assert started.study_test_members == ["lead", "member1", "member2", "member3", "member4"]

    defaults = dict(_env_of(render_taskdef.render(render_taskdef.values_from(
        "study", RENDER_OUTPUTS, IMAGE, "abc123", STUDY_MODEL
    ))))  # fmt: skip
    assert defaults["STUDY_VARIANTS"] == "[]" and defaults["JUDGE_DISCLOSURE_ENABLED"] == "false"
    assert defaults["REQUIRED_CONSENT_VERSION"] == ""
    for bad in ('["Junhyun"]', "junhyun-review", '["a-b","a-b"]'):
        with pytest.raises(SystemExit, match="--study-variants"):
            render_taskdef.values_from(
                "study", RENDER_OUTPUTS, IMAGE, "abc123", STUDY_MODEL, study_variants=bad
            )
    with pytest.raises(SystemExit, match="true or false"):
        render_taskdef.values_from(
            "study", RENDER_OUTPUTS, IMAGE, "abc123", STUDY_MODEL, judge_disclosure_enabled="1"
        )


def test_pilot_refuses_the_study_flags():
    for extra in (
        {"study_variants": "[]"},
        {"judge_disclosure_enabled": "false"},
        {"required_consent_version": ""},
        {"study_test_members": "[]"},
    ):
        with pytest.raises(SystemExit, match="study only"):
            render_taskdef.values_from("pilot", RENDER_OUTPUTS, IMAGE, "abc123", "", **extra)


def _cli(tmp_path, env: str, *extra: str) -> subprocess.CompletedProcess:
    """The documented call: plain python3 without the project's packages (-S)."""
    outputs = tmp_path / "outputs.json"
    outputs.write_text(json.dumps(RENDER_OUTPUTS))
    script = BACKEND / "scripts" / "render_taskdef.py"
    args = ["--env", env, "--outputs", str(outputs), "--image", IMAGE, "--git-sha", "abc123"]
    return subprocess.run(
        [sys.executable, "-S", str(script), *args, *extra], capture_output=True, text=True
    )


def test_pilot_rendering_is_byte_identical_to_before_the_study(tmp_path):
    # tests/fixtures/taskdef-pilot.json was rendered by the contract 2.24.0 script.
    done = _cli(
        tmp_path,
        "pilot",
        "--bedrock-model-id",
        "global.amazon.nova-2-lite-v1:0",
        "--bedrock-model-choices",
        "*",
        "--research-viewers",
        '["member2","member4"]',
    )
    assert done.returncode == 0, done.stderr
    assert done.stdout == (BACKEND / "tests/fixtures/taskdef-pilot.json").read_text()


def test_study_cli(tmp_path):
    done = _cli(tmp_path, "study")
    assert done.returncode != 0 and "--bedrock-model-id" in done.stderr and done.stdout == ""
    done = _cli(
        tmp_path,
        "study",
        "--bedrock-model-id",
        STUDY_MODEL,
        "--study-variants",
        '["junhyun-review","rubric-copyright"]',
        "--judge-disclosure-enabled",
        "true",
        "--study-test-members",
        '["lead"]',
    )
    assert done.returncode == 0, done.stderr
    env = dict(_env_of(json.loads(done.stdout)))
    assert env["APP_ENV"] == "study" and env["BEDROCK_MODEL_ID"] == STUDY_MODEL
    assert env["STUDY_VARIANTS"] == '["junhyun-review","rubric-copyright"]'
    assert env["JUDGE_DISCLOSURE_ENABLED"] == "true"
    assert env["REQUIRED_CONSENT_VERSION"] == ""
    assert env["STUDY_TEST_MEMBERS"] == '["lead"]'
    # Only an approved consent version (test_participant covers an approved one in-process).
    done = _cli(
        tmp_path,
        "study",
        "--bedrock-model-id",
        STUDY_MODEL,
        "--required-consent-version",
        "study-consent-v9",
    )
    assert done.returncode != 0 and "not an approved consent version" in done.stderr
    done = _cli(tmp_path, "pilot", "--judge-disclosure-enabled", "false")
    assert done.returncode != 0 and "study only" in done.stderr
