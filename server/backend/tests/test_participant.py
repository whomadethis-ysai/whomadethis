"""Participant consent and onboarding (contract 2.26.0): PUT/GET /participant/consent,
PUT /participant/onboarding, the study's approved consent texts, the study's
REQUIRED_CONSENT_VERSION gate on POST /sessions (consent, onboarding, chosen variant), the
STUDY_TEST_MEMBERS exemption and is_test mark, the META copy, the export's participant.json and
the study task definition flags."""

import hashlib
import json
from uuid import uuid4

import pytest
from pydantic import ValidationError

from app.auth import token_hash
from app.config import REPO_ROOT, Settings, get_settings
from app.consent_version import APPROVED_CONSENTS
from app.store import get_client, get_item, key, meta_sk, table
from scripts import render_taskdef
from scripts.export import export
from tests.helpers import session_body
from tests.test_aws import RENDER_OUTPUTS

SHA = "a" * 64
OTHER_SHA = "b" * 64
VERSION = "study-consent-v1"
# The synthetic approved hash for contract cases. The approved_wording tests use the real table.
APPROVED = "e" * 64
ORDER = ["rubric-copyright", "junhyun-review"]
COPYRIGHT = session_body(variant="rubric-copyright", submit_min_chars=120, submit_max_chars=700)
IMAGE = RENDER_OUTPUTS["task_settings"]["ecr_repository_url"] + ":abc123"


@pytest.fixture(autouse=True)
def buttons(buttons_dir):
    for variant in ORDER:
        folder = buttons_dir / variant
        folder.mkdir(exist_ok=True)
        template = (buttons_dir / "_template" / "buttons.yaml").read_bytes()
        (folder / "buttons.yaml").write_bytes(template)


@pytest.fixture(autouse=True)
def approved_consent(monkeypatch, request):
    """Use a synthetic approval except in the real approved-wording cases."""
    if request.function is not test_approved_wording_enforces_study_entry:
        monkeypatch.setitem(APPROVED_CONSENTS, VERSION, APPROVED)


@pytest.fixture
def participant(client, monkeypatch) -> str:
    """dev-member1 logs in as a fresh participant id, so consent records start empty."""
    member = f"user{uuid4().int}"
    monkeypatch.setattr("app.auth._static_map", lambda: {token_hash("dev-member1"): member})
    return member


@pytest.fixture
def study(client, participant, monkeypatch) -> str:
    settings = get_settings()
    monkeypatch.setattr(settings, "app_env", "study")
    monkeypatch.setattr(settings, "study_variants", list(ORDER))
    monkeypatch.setattr(settings, "origin_verify_header", "isolated-test-origin")
    client.headers["x-origin-verify"] = "isolated-test-origin"
    return participant


def consent(client, version=VERSION, sha=SHA, agreed=True):
    body = {"consent_version": version, "consent_text_sha256": sha, "agreed": agreed}
    return client.put("/api/v1/participant/consent", json=body)


def onboarding(client, order=ORDER, chosen="junhyun-review", version=VERSION, **extra):
    body = {"consent_version": version, "display_order": order, "chosen_variant": chosen, **extra}
    return client.put("/api/v1/participant/onboarding", json=body)


def error(response) -> tuple[int, str]:
    return response.status_code, response.json()["error"]["code"]


# --- consent ---------------------------------------------------------------------------------


def test_consent_is_stored_once_per_version(client, participant):
    assert client.get("/api/v1/participant/consent").json() == {
        "consent": None,
        "onboarding": None,
    }
    first = consent(client)
    assert first.status_code == 200, first.text
    record = first.json()
    assert set(record) == {"consent_version", "consent_text_sha256", "agreed_at"}
    assert record["consent_version"] == VERSION and record["consent_text_sha256"] == SHA
    # Same version and text again (a retry): the stored record, first agreed_at kept.
    assert consent(client).json() == record
    # Same version, another text: refused, the stored one stays.
    assert error(consent(client, sha=OTHER_SHA)) == (409, "conflict")
    assert consent(client, sha=OTHER_SHA).json()["error"]["details"] == {"consent_version": VERSION}
    assert client.get("/api/v1/participant/consent").json() == {
        "consent": record,
        "onboarding": None,
    }
    item = get_item(participant, f"CONSENT#{VERSION}")
    assert item["agreed_at"]["S"] == record["agreed_at"]


@pytest.mark.parametrize(
    "body",
    [
        {"consent_version": VERSION, "consent_text_sha256": SHA, "agreed": False},
        {"consent_version": VERSION, "consent_text_sha256": SHA, "agreed": "true"},
        {"consent_version": VERSION, "consent_text_sha256": SHA, "agreed": 1},
        {"consent_version": VERSION, "consent_text_sha256": SHA},
        {"consent_version": VERSION, "consent_text_sha256": "A" * 64, "agreed": True},
        {"consent_version": VERSION, "consent_text_sha256": "a" * 63, "agreed": True},
        {"consent_version": "Study_Consent", "consent_text_sha256": SHA, "agreed": True},
        {"consent_version": "a" * 65, "consent_text_sha256": SHA, "agreed": True},
        {"consent_version": VERSION, "consent_text_sha256": SHA, "agreed": True, "x": 1},
    ],
)
def test_consent_request_shape(client, participant, body):
    response = client.put("/api/v1/participant/consent", json=body)
    assert error(response) == (400, "invalid_request")
    # A decline (or any refused body) records nothing.
    assert client.get("/api/v1/participant/consent").json()["consent"] is None


def test_get_reads_a_version_or_the_latest(client, participant):
    old = consent(client, version="study-consent-v1").json()
    new = consent(client, version="study-consent-v2").json()
    assert client.get("/api/v1/participant/consent").json()["consent"] == new
    picked = client.get(
        "/api/v1/participant/consent", params={"consent_version": "study-consent-v1"}
    )
    assert picked.json()["consent"] == old
    missing = client.get("/api/v1/participant/consent", params={"consent_version": "other-v1"})
    assert missing.json() == {"consent": None, "onboarding": None}
    bad = client.get("/api/v1/participant/consent", params={"consent_version": "Bad Version"})
    assert error(bad) == (400, "invalid_request")


def test_records_belong_to_the_caller(client, anon, monkeypatch):
    a, b = (f"user-{uuid4().hex[:12]}" for _ in range(2))
    tokens = {token_hash("dev-member1"): a, token_hash("dev-member2"): b}
    monkeypatch.setattr("app.auth._static_map", lambda: tokens)
    assert consent(client).status_code == 200
    other = {"Authorization": "Bearer dev-member2"}
    assert anon.get("/api/v1/participant/consent", headers=other).json()["consent"] is None
    assert error(anon.put("/api/v1/participant/consent", json={})) == (401, "unauthorized")
    assert error(anon.get("/api/v1/participant/consent")) == (401, "unauthorized")


# --- onboarding ------------------------------------------------------------------------------


def test_onboarding_needs_the_consent_and_keeps_the_first_choice(client, participant):
    refused = onboarding(client)
    assert error(refused) == (409, "consent_required")
    assert refused.json()["error"]["details"] == {"consent_version": VERSION}
    assert get_item(participant, f"ONBOARDING#{VERSION}") is None

    agreed = consent(client).json()
    first = onboarding(
        client, shown_at="2026-11-25T10:00:00.000+09:00", chosen_at="2026-11-25T01:00:05Z"
    )
    assert first.status_code == 200, first.text
    record = first.json()
    assert record["display_order"] == ORDER and record["chosen_variant"] == "junhyun-review"
    assert record["shown_at"] == "2026-11-25T10:00:00.000+09:00"
    assert record["chosen_at"] == "2026-11-25T01:00:05Z"
    assert set(record) == {
        "consent_version",
        "display_order",
        "chosen_variant",
        "shown_at",
        "chosen_at",
        "received_at",
    }
    # The identical choice again (a retry, even with other client times): the first record.
    assert onboarding(client, shown_at="2026-11-25T10:09:00.000+09:00").json() == record
    # Another choice or another order: refused, analysis keeps the first.
    for again in (onboarding(client, chosen="rubric-copyright"), onboarding(client, ORDER[::-1])):
        assert error(again) == (409, "conflict")
        assert again.json()["error"]["details"] == {
            "display_order": ORDER,
            "chosen_variant": "junhyun-review",
        }
    assert client.get("/api/v1/participant/consent").json() == {
        "consent": agreed,
        "onboarding": record,
    }


def test_onboarding_without_client_times(client, participant):
    consent(client)
    record = onboarding(client, ORDER[::-1], "rubric-copyright").json()
    assert record["shown_at"] is None and record["chosen_at"] is None
    assert record["display_order"] == ORDER[::-1]


@pytest.mark.parametrize(
    "order,chosen",
    [
        (["rubric-copyright", "rubric-copyright"], "rubric-copyright"),
        (["rubric-copyright"], "rubric-copyright"),
        (["rubric-copyright", "junhyun-review", "_template"], "rubric-copyright"),
        (["rubric-copyright", "_template"], "rubric-copyright"),
        (ORDER, "_template"),
    ],
)
def test_onboarding_request_shape(client, participant, order, chosen):
    consent(client)
    assert error(onboarding(client, order, chosen)) == (400, "invalid_request")
    assert error(onboarding(client, chosen_at="x" * 65)) == (400, "invalid_request")


@pytest.mark.parametrize(
    "value",
    [
        "",
        "later",
        "2026-11-25",
        "2026-11-25T10:00:00",  # no offset
        "2026-11-25 10:00:00Z",
        "2026-11-25T10:00:00.1234567Z",
        "\uff12026-11-25T10:00:00Z",  # a non-ASCII digit
    ],
)
def test_onboarding_client_times_are_iso_times_only(client, participant, value):
    # The member-level record holds times, never free text (root AGENTS ch.2).
    consent(client)
    for field in ("shown_at", "chosen_at"):
        assert error(onboarding(client, **{field: value})) == (400, "invalid_request")
    assert client.get("/api/v1/participant/consent").json()["onboarding"] is None


def test_onboarding_is_kept_per_consent_version(client, participant):
    # One first choice per consent version: re-consent to a new text asks for the method again.
    consent(client)
    first = onboarding(client).json()
    v2 = "study-consent-v2"
    consent(client, version=v2)
    # The latest consent has no onboarding yet.
    assert client.get("/api/v1/participant/consent").json()["onboarding"] is None
    second = onboarding(client, chosen="rubric-copyright", version=v2)
    assert second.status_code == 200, second.text
    assert second.json()["chosen_variant"] == "rubric-copyright"
    assert client.get("/api/v1/participant/consent").json()["onboarding"] == second.json()
    picked = client.get("/api/v1/participant/consent", params={"consent_version": VERSION})
    assert picked.json()["onboarding"] == first


def test_study_offers_only_listed_methods(client, study, monkeypatch):
    consent(client, sha=APPROVED)
    monkeypatch.setattr(get_settings(), "study_variants", ["junhyun-review"])
    refused = onboarding(client)
    assert error(refused) == (403, "variant_not_allowed")
    assert refused.json()["error"]["details"] == {"variant": "rubric-copyright"}
    monkeypatch.setattr(get_settings(), "study_variants", list(ORDER))
    assert onboarding(client).status_code == 200


# --- POST /sessions: META copy and the study gate --------------------------------------------


def _meta(member: str, response) -> dict:
    assert response.status_code == 200, response.text
    return get_item(member, meta_sk(response.json()["session_id"]))


def _finish(member: str, sid: str) -> None:
    """Mark a session post_done (the end of its flow) without running the whole flow."""
    get_client().update_item(
        TableName=table(),
        Key=key(member, meta_sk(sid)),
        UpdateExpression="SET #st = :d",
        ExpressionAttributeNames={"#st": "status"},
        ExpressionAttributeValues={":d": {"S": "post_done"}},
    )


def test_session_meta_links_the_consent_and_choice(client, participant):
    meta = _meta(participant, client.post("/api/v1/sessions", json=session_body()))
    assert not {k for k in meta if k.startswith(("consent_", "onboarding_"))}

    agreed = consent(client).json()
    meta = _meta(participant, client.post("/api/v1/sessions", json=session_body()))
    assert meta["consent_version"]["S"] == VERSION
    assert meta["consent_agreed_at"]["S"] == agreed["agreed_at"]
    assert "onboarding_chosen_variant" not in meta

    onboarding(client, chosen="rubric-copyright")
    meta = _meta(participant, client.post("/api/v1/sessions", json=COPYRIGHT))
    assert meta["onboarding_chosen_variant"]["S"] == "rubric-copyright"
    assert [v["S"] for v in meta["onboarding_display_order"]["L"]] == ORDER


def test_study_takes_only_approved_consent_texts(client, study):
    # In the study a consent is stored only for an approved version with exactly its hash.
    unknown = consent(client, version="study-consent-v9", sha=APPROVED)
    assert error(unknown) == (400, "invalid_request")
    assert unknown.json()["error"]["details"] == {
        "consent_version": "study-consent-v9",
        "rule": "consent_not_approved",
    }
    other = consent(client, sha=SHA)
    assert error(other) == (400, "invalid_request")
    assert other.json()["error"]["details"] == {
        "consent_version": VERSION,
        "rule": "consent_text_mismatch",
    }
    assert client.get("/api/v1/participant/consent").json()["consent"] is None
    # The request shape is still checked first.
    assert error(consent(client, sha="A" * 64)) == (400, "invalid_request")
    assert consent(client, sha=APPROVED).status_code == 200


@pytest.mark.parametrize("env", ["local", "pilot"])
def test_any_well_formed_consent_outside_the_study(client, study, monkeypatch, env):
    monkeypatch.setattr(get_settings(), "app_env", env)
    assert consent(client, version="study-consent-v9", sha=SHA).status_code == 200
    assert consent(client, sha=OTHER_SHA).status_code == 200


def _gate(response, rule: str) -> None:
    assert error(response) == (403, "consent_required")
    assert response.json()["error"]["details"] == {"consent_version": VERSION, "rule": rule}


def test_study_requires_the_configured_consent(client, study, monkeypatch):
    # Empty (the default): not enforced, current study keeps working.
    before = client.post("/api/v1/sessions", json=COPYRIGHT)
    assert before.status_code == 200

    monkeypatch.setattr(get_settings(), "required_consent_version", VERSION)
    _gate(client.post("/api/v1/sessions", json=COPYRIGHT), "consent_missing")
    # Request shape first, then the variant list, then the consent.
    assert error(client.post("/api/v1/sessions", json={**COPYRIGHT, "topic": " "})) == (
        400,
        "invalid_request",
    )
    template = client.post("/api/v1/sessions", json=session_body())
    assert error(template) == (403, "variant_not_allowed")
    assert template.json()["error"]["details"] == {"variant": "_template"}
    # Another version's consent does not count.
    monkeypatch.setattr(get_settings(), "app_env", "pilot")
    consent(client, version="study-consent-v0")
    monkeypatch.setattr(get_settings(), "app_env", "study")
    _gate(client.post("/api/v1/sessions", json=COPYRIGHT), "consent_missing")

    agreed = consent(client, sha=APPROVED).json()
    # Consent alone is not enough: the writing method must be chosen under that version.
    _gate(client.post("/api/v1/sessions", json=COPYRIGHT), "onboarding_missing")
    onboarding(client, chosen="rubric-copyright")
    monkeypatch.setattr(get_settings(), "app_env", "pilot")
    consent(client, version="study-consent-v2")
    monkeypatch.setattr(get_settings(), "app_env", "study")
    # A session started before the gate is still unfinished: it comes first.
    busy = client.post("/api/v1/sessions", json=COPYRIGHT)
    assert error(busy) == (409, "session_in_progress")
    assert busy.json()["error"]["details"]["session_id"] == before.json()["session_id"]
    _finish(study, before.json()["session_id"])
    meta = _meta(study, client.post("/api/v1/sessions", json=COPYRIGHT))
    # The required version is linked, not the latest one agreed (v2).
    assert meta["consent_version"]["S"] == VERSION
    assert meta["consent_agreed_at"]["S"] == agreed["agreed_at"]
    assert meta["onboarding_chosen_variant"]["S"] == "rubric-copyright"
    assert "is_test" not in meta


def test_study_reconsent_only_gates_new_sessions(client, study, monkeypatch):
    second = "study-consent-v2"
    monkeypatch.setitem(APPROVED_CONSENTS, second, OTHER_SHA)
    monkeypatch.setattr(get_settings(), "required_consent_version", VERSION)
    agreed = consent(client, sha=APPROVED).json()
    chosen = onboarding(client, chosen="rubric-copyright").json()
    started = client.post("/api/v1/sessions", json=COPYRIGHT)
    old_meta = _meta(study, started)
    sid = started.json()["session_id"]

    monkeypatch.setattr(get_settings(), "required_consent_version", second)
    refused = client.post("/api/v1/sessions", json=COPYRIGHT)
    assert error(refused) == (403, "consent_required")
    assert refused.json()["error"]["details"] == {
        "consent_version": second,
        "rule": "consent_missing",
    }
    assert client.get(f"/api/v1/sessions/{sid}").json()["status"] == "writing"
    _finish(study, sid)
    assert consent(client, version=second, sha=OTHER_SHA).status_code == 200
    assert onboarding(client, version=second, chosen="rubric-copyright").status_code == 200
    new_meta = _meta(study, client.post("/api/v1/sessions", json=COPYRIGHT))
    assert new_meta["consent_version"]["S"] == second
    assert old_meta["consent_version"]["S"] == VERSION
    original = client.get("/api/v1/participant/consent", params={"consent_version": VERSION})
    assert original.json() == {"consent": agreed, "onboarding": chosen}


def test_study_sessions_either_method_one_at_a_time(client, study, monkeypatch):
    # Lead decision 2026-11-30 (contract 2.31.0): either method, any number of sessions, but the
    # previous one must reach post_done first. The onboarding record keeps the first choice.
    monkeypatch.setattr(get_settings(), "required_consent_version", VERSION)
    consent(client, sha=APPROVED)
    onboarding(client, chosen="junhyun-review")
    first = client.post("/api/v1/sessions", json=COPYRIGHT)
    meta = _meta(study, first)
    assert meta["variant"]["S"] == "rubric-copyright"
    assert meta["onboarding_chosen_variant"]["S"] == "junhyun-review"
    sid = first.json()["session_id"]
    for body in (COPYRIGHT, session_body(variant="junhyun-review")):
        refused = client.post("/api/v1/sessions", json=body)
        assert error(refused) == (409, "session_in_progress")
        assert refused.json()["error"]["details"] == {
            "session_id": sid,
            "variant": "rubric-copyright",
            "status": "writing",
        }
    _finish(study, sid)
    again = _meta(study, client.post("/api/v1/sessions", json=COPYRIGHT))
    assert again["onboarding_chosen_variant"]["S"] == "junhyun-review"
    # STUDY_VARIANTS still comes first.
    monkeypatch.setattr(get_settings(), "study_variants", ["junhyun-review"])
    unlisted = client.post("/api/v1/sessions", json=COPYRIGHT)
    assert unlisted.json()["error"]["details"] == {"variant": "rubric-copyright"}


def test_study_gate_wants_the_approved_hash(client, study, monkeypatch):
    # A record stored under another hash (e.g. before the text was approved) does not open it.
    monkeypatch.setattr(get_settings(), "app_env", "pilot")
    consent(client, sha=SHA)
    onboarding(client, chosen="rubric-copyright")
    monkeypatch.setattr(get_settings(), "app_env", "study")
    monkeypatch.setattr(get_settings(), "required_consent_version", VERSION)
    _gate(client.post("/api/v1/sessions", json=COPYRIGHT), "consent_text_mismatch")
    monkeypatch.setitem(APPROVED_CONSENTS, VERSION, SHA)
    assert client.post("/api/v1/sessions", json=COPYRIGHT).status_code == 200


def test_study_never_takes_an_unapproved_text(client, study, monkeypatch):
    # A version with no entry (e.g. a file still holding the placeholder) is refused in the study
    # for every hash, including its file's own: no participant record can ever name it.
    monkeypatch.delitem(APPROVED_CONSENTS, VERSION)
    for sha in (SHA, APPROVED):
        refused = consent(client, sha=sha)
        assert error(refused) == (400, "invalid_request")
        assert refused.json()["error"]["details"]["rule"] == "consent_not_approved"
    assert client.get("/api/v1/participant/consent").json()["consent"] is None


def test_outside_the_study_the_choice_is_not_enforced(client, participant, monkeypatch):
    # Local and pilot keep the 2.26.0 behaviour: any session, the choice is only copied.
    monkeypatch.setattr(get_settings(), "required_consent_version", VERSION)
    consent(client)
    onboarding(client, chosen="junhyun-review")
    meta = _meta(participant, client.post("/api/v1/sessions", json=COPYRIGHT))
    assert meta["onboarding_chosen_variant"]["S"] == "junhyun-review"
    assert meta["variant"]["S"] == "rubric-copyright"
    assert "is_test" not in meta


def test_study_test_members_skip_the_gate_and_are_marked(client, study, monkeypatch):
    monkeypatch.setattr(get_settings(), "required_consent_version", VERSION)
    _gate(client.post("/api/v1/sessions", json=COPYRIGHT), "consent_missing")
    monkeypatch.setattr(get_settings(), "study_test_members", [study])
    meta = _meta(study, client.post("/api/v1/sessions", json=COPYRIGHT))
    assert meta["is_test"] == {"BOOL": True}
    assert not {k for k in meta if k.startswith(("consent_", "onboarding_"))}
    # Their consent and choice are still linked when present, and any chosen method may start.
    consent(client, sha=APPROVED)
    onboarding(client, chosen="junhyun-review")
    meta = _meta(study, client.post("/api/v1/sessions", json=COPYRIGHT))
    assert meta["is_test"] == {"BOOL": True}
    assert meta["consent_version"]["S"] == VERSION
    assert meta["onboarding_chosen_variant"]["S"] == "junhyun-review"
    # STUDY_VARIANTS still applies to them.
    assert error(client.post("/api/v1/sessions", json=session_body())) == (
        403,
        "variant_not_allowed",
    )
    # Not enforced: still marked in the study.
    monkeypatch.setattr(get_settings(), "required_consent_version", "")
    assert _meta(study, client.post("/api/v1/sessions", json=COPYRIGHT))["is_test"]["BOOL"]


@pytest.mark.parametrize("env", ["local", "pilot"])
def test_test_members_are_not_marked_outside_the_study(client, participant, monkeypatch, env):
    monkeypatch.setattr(get_settings(), "app_env", env)
    if env == "pilot":
        monkeypatch.setattr(get_settings(), "origin_verify_header", "isolated-test-origin")
        client.headers["x-origin-verify"] = "isolated-test-origin"
    monkeypatch.setattr(get_settings(), "study_test_members", [participant])
    meta = _meta(participant, client.post("/api/v1/sessions", json=session_body()))
    assert "is_test" not in meta


@pytest.mark.parametrize("env", ["local", "pilot"])
def test_the_gate_is_study_only(client, study, monkeypatch, env):
    monkeypatch.setattr(get_settings(), "app_env", env)
    monkeypatch.setattr(get_settings(), "required_consent_version", VERSION)
    assert client.post("/api/v1/sessions", json=session_body()).status_code == 200


def test_required_consent_version_is_checked_at_startup(monkeypatch):
    assert Settings(_env_file=None).required_consent_version == ""
    monkeypatch.setenv("REQUIRED_CONSENT_VERSION", VERSION)
    assert Settings(_env_file=None).required_consent_version == VERSION
    for bad in ("Study", "study consent", "a" * 65, "-v1"):
        monkeypatch.setenv("REQUIRED_CONSENT_VERSION", bad)
        with pytest.raises(ValidationError):
            Settings(_env_file=None)


def test_study_needs_an_approved_required_version(monkeypatch):
    # Outside the study any version id is accepted (not read there).
    monkeypatch.setenv("REQUIRED_CONSENT_VERSION", "study-consent-v9")
    assert Settings(_env_file=None).required_consent_version == "study-consent-v9"
    monkeypatch.setenv("APP_ENV", "study")
    monkeypatch.setenv("BEDROCK_MODEL_ID", "deepseek.v3.2")
    with pytest.raises(ValidationError, match="not an approved consent version"):
        Settings(_env_file=None)
    monkeypatch.setenv("REQUIRED_CONSENT_VERSION", VERSION)
    assert Settings(_env_file=None).required_consent_version == VERSION
    monkeypatch.setenv("REQUIRED_CONSENT_VERSION", "")
    assert Settings(_env_file=None).required_consent_version == ""
    # A version without an entry (a placeholder file) cannot be required either.
    monkeypatch.delitem(APPROVED_CONSENTS, VERSION)
    monkeypatch.setenv("REQUIRED_CONSENT_VERSION", VERSION)
    with pytest.raises(ValidationError, match="not an approved consent version"):
        Settings(_env_file=None)


def test_study_test_members_setting(monkeypatch):
    assert Settings(_env_file=None).study_test_members == [
        "lead",
        "member1",
        "member2",
        "member3",
        "member4",
    ]
    monkeypatch.setenv("STUDY_TEST_MEMBERS", '["lead"]')
    assert Settings(_env_file=None).study_test_members == ["lead"]
    monkeypatch.setenv("STUDY_TEST_MEMBERS", "[]")
    assert Settings(_env_file=None).study_test_members == []
    for bad in ('"lead"', '[""]', '[" lead"]', '["lead","lead"]', "[1]"):
        monkeypatch.setenv("STUDY_TEST_MEMBERS", bad)
        with pytest.raises(ValidationError):
            Settings(_env_file=None)
    # A participant id would skip the gate and drop out of the analysis as is_test: refused.
    for participant_id in ('["lead","user3"]', '["user10"]'):
        monkeypatch.setenv("STUDY_TEST_MEMBERS", participant_id)
        with pytest.raises(ValidationError, match="participant id"):
            Settings(_env_file=None)


# --- export ----------------------------------------------------------------------------------


def test_export_writes_one_participant_file_per_member(client, participant, tmp_path):
    consent(client, version="study-consent-v1")
    consent(client, version="study-consent-v2", sha=OTHER_SHA)
    onboarding(client, version="study-consent-v1")
    started = client.post("/api/v1/sessions", json=session_body())
    files = export(tmp_path)
    rel = f"{participant}/participant.json"
    assert rel in files
    assert json.loads((tmp_path / "manifest.json").read_text())["files"][rel] == files[rel]
    data = json.loads((tmp_path / rel).read_text())
    assert data["member_id"] == participant
    assert [c["consent_version"] for c in data["consent"]] == [
        "study-consent-v1",
        "study-consent-v2",
    ]
    assert [o["chosen_variant"] for o in data["onboarding"]] == ["junhyun-review"]
    assert data["onboarding"][0]["consent_version"] == "study-consent-v1"
    # The session folder beside it is as before, with the link in meta.json.
    sid = started.json()["session_id"]
    meta = json.loads((tmp_path / participant / sid / "meta.json").read_text())
    assert meta["consent_version"] == "study-consent-v2"
    assert not (tmp_path / participant / sid / "participant.json").exists()


# --- study task definition -------------------------------------------------------------------


def test_study_taskdef_carries_the_consent_gate(monkeypatch):
    def env_of(**extra) -> dict:
        values = render_taskdef.values_from(
            "study", RENDER_OUTPUTS, IMAGE, "abc123", "deepseek.v3.2", **extra
        )
        return {
            e["name"]: e["value"]
            for e in render_taskdef.render(values)["containerDefinitions"][0]["environment"]
        }

    assert env_of()["REQUIRED_CONSENT_VERSION"] == ""
    assert env_of(required_consent_version=VERSION)["REQUIRED_CONSENT_VERSION"] == VERSION
    with pytest.raises(SystemExit, match="--required-consent-version"):
        env_of(required_consent_version="Bad Version")
    # Same as the server's startup check: only an approved consent version.
    with pytest.raises(SystemExit, match="not an approved consent version"):
        env_of(required_consent_version="study-consent-v9")
    monkeypatch.delitem(APPROVED_CONSENTS, VERSION)  # e.g. still the placeholder file
    with pytest.raises(SystemExit, match="not an approved consent version"):
        env_of(required_consent_version=VERSION)
    with pytest.raises(SystemExit, match="study only"):
        render_taskdef.values_from(
            "pilot", RENDER_OUTPUTS, IMAGE, "abc123", "", required_consent_version=""
        )


def test_study_taskdef_carries_the_test_members(monkeypatch):
    def env_of(**extra) -> dict:
        values = render_taskdef.values_from(
            "study", RENDER_OUTPUTS, IMAGE, "abc123", "deepseek.v3.2", **extra
        )
        return {
            e["name"]: e["value"]
            for e in render_taskdef.render(values)["containerDefinitions"][0]["environment"]
        }

    default = '["lead","member1","member2","member3","member4"]'
    assert env_of()["STUDY_TEST_MEMBERS"] == default
    assert env_of(study_test_members='[ "lead" ]')["STUDY_TEST_MEMBERS"] == '["lead"]'
    assert env_of(study_test_members="[]")["STUDY_TEST_MEMBERS"] == "[]"
    for bad in ('"lead"', '["lead","lead"]', '[""]', "not json", '["lead","user3"]'):
        with pytest.raises(SystemExit, match="--study-test-members"):
            env_of(study_test_members=bad)
    with pytest.raises(SystemExit, match="study only"):
        render_taskdef.values_from(
            "pilot", RENDER_OUTPUTS, IMAGE, "abc123", "", study_test_members="[]"
        )
    # What the task definition carries is what the server reads.
    monkeypatch.setenv("STUDY_TEST_MEMBERS", env_of()["STUDY_TEST_MEMBERS"])
    assert Settings(_env_file=None).study_test_members[0] == "lead"


@pytest.mark.parametrize("variant", ORDER)
def test_approved_wording_enforces_study_entry(client, study, monkeypatch, variant):
    from tests.test_study import V6

    monkeypatch.setattr(get_settings(), "required_consent_version", VERSION)
    payload = COPYRIGHT if variant == "rubric-copyright" else V6
    path = "/api/v1/sessions"
    text = (REPO_ROOT / "contract" / "consent" / f"{VERSION}.txt").read_bytes()
    digest = hashlib.sha256(text).hexdigest()
    assert APPROVED_CONSENTS[VERSION] == digest
    _gate(client.post(path, json=payload), "consent_missing")
    assert error(consent(client, sha=digest, agreed=False)) == (400, "invalid_request")
    assert error(consent(client, version="study-consent-v9", sha=digest)) == (
        400,
        "invalid_request",
    )
    for altered in (text[:-2] + b"!\n", text.replace(b"\n", b"\r\n"), b"\xef\xbb\xbf" + text):
        refused = consent(client, sha=hashlib.sha256(altered).hexdigest())
        assert error(refused) == (400, "invalid_request")
        assert refused.json()["error"]["details"]["rule"] == "consent_text_mismatch"
    accepted = consent(client, sha=digest)
    assert accepted.status_code == 200, accepted.text
    agreed = accepted.json()
    assert consent(client, sha=digest).json() == agreed
    _gate(client.post(path, json=payload), "onboarding_missing")
    picked = onboarding(client, chosen=variant)
    assert picked.status_code == 200, picked.text
    assert error(
        onboarding(client, chosen=next(method for method in ORDER if method != variant))
    ) == (409, "conflict")
    meta = _meta(study, client.post(path, json=payload))
    assert meta["consent_agreed_at"]["S"] == agreed["agreed_at"]
    assert meta["onboarding_chosen_variant"]["S"] == variant
    assert "is_test" not in meta and "judge_arm" not in meta
