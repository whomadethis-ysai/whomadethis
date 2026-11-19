"""Pilot-only model picker: catalog, BEDROCK_MODEL_CHOICES, GET /models, the AI request's
"model" field and the Bedrock call for a picked model. Nothing here reaches AWS."""

import uuid

import boto3
import pytest
from botocore.stub import Stubber
from pydantic import ValidationError

from app import aws, llm
from app.config import Settings, get_settings
from app.model_catalog import BY_ID, CATALOG, default_of, parse_choices
from app.store import ai_req_sk, ai_res_sk, get_item

KIMI = "global.moonshotai.kimi-k3.1"  # Seoul, no temperature, reasoning
GPT_OSS = "openai.gpt-oss-120b-1:0"  # us-east-1, reasoning
QWEN = "qwen.qwen3-32b-v1:0"  # us-east-1, plain
NOVA2 = "global.amazon.nova-2-lite-v1:0"


@pytest.fixture
def picker_on(monkeypatch):
    monkeypatch.setattr(get_settings(), "bedrock_model_choices", "*")


# --- catalog and BEDROCK_MODEL_CHOICES --------------------------------------------------


def test_catalog_order_and_flags():
    assert len(CATALOG) == 31 and len(BY_ID) == 31
    assert CATALOG[0].id == NOVA2 and CATALOG[-1].id == "google.gemma-3-4b-it"
    assert not BY_ID[KIMI].temperature and BY_ID[KIMI].reasoning
    assert BY_ID[KIMI].region == "ap-northeast-2"
    assert BY_ID[GPT_OSS].temperature and BY_ID[GPT_OSS].reasoning
    assert BY_ID[QWEN].region == "us-east-1" and not BY_ID[QWEN].reasoning
    assert {m.region for m in CATALOG} == {"ap-northeast-2", "us-east-1"}


@pytest.mark.parametrize("raw", [None, "", "  "])
def test_unset_choices_are_off(raw):
    assert parse_choices(raw) == ()


def test_choices_star_and_list():
    assert parse_choices("*") == CATALOG
    assert [m.id for m in parse_choices(f" {QWEN}, {KIMI} ,{QWEN},")] == [QWEN, KIMI]


def test_unknown_choice_stops_startup():
    with pytest.raises(ValueError, match="not-a-model"):
        parse_choices(f"{QWEN},not-a-model")
    with pytest.raises(ValidationError):
        Settings(bedrock_model_choices="not-a-model")


def test_default_is_the_model_id_when_chosen_else_first():
    chosen = parse_choices(f"{QWEN},{KIMI}")
    assert default_of(chosen, KIMI).id == KIMI
    assert default_of(chosen, NOVA2).id == QWEN
    assert default_of(chosen, None).id == QWEN
    assert default_of((), NOVA2) is None


def test_deployed_choices_need_bedrock_on(monkeypatch):
    s = get_settings()
    monkeypatch.setattr(s, "app_env", "pilot")
    monkeypatch.setattr(s, "bedrock_model_choices", f"{QWEN},{KIMI}")
    monkeypatch.setattr(s, "bedrock_model_id", None)
    assert llm.choices() == () and llm.default_choice() is None
    monkeypatch.setattr(s, "bedrock_model_id", KIMI)
    assert [m.id for m in llm.choices()] == [QWEN, KIMI]
    assert llm.default_choice().id == KIMI


# --- GET /models ------------------------------------------------------------------------


def test_models_off_by_default(client):
    r = client.get("/api/v1/models")
    assert r.status_code == 200
    assert r.json() == {"models": [], "default": None}


def test_models_need_auth(anon):
    assert anon.get("/api/v1/models").status_code == 401


def test_models_listed_locally_when_configured(client, monkeypatch):
    monkeypatch.setattr(get_settings(), "bedrock_model_choices", f"{KIMI},{QWEN}")
    r = client.get("/api/v1/models")
    assert r.json() == {
        "models": [
            {
                "id": KIMI,
                "label": "Kimi K3.1",
                "provider": "Moonshot",
                "region": "ap-northeast-2",
                "expensive": True,
            },
            {
                "id": QWEN,
                "label": "Qwen3 32B",
                "provider": "Qwen",
                "region": "us-east-1",
                "expensive": False,
            },
        ],
        "default": KIMI,
    }


# --- AI request "model" (mock model locally) -------------------------------------------


def test_ai_without_model_records_as_before(sess, picker_on):
    data = sess.ai().json()
    req = get_item("member1", ai_req_sk(sess.sid, data["suggestion_id"]))
    assert req["model_id"]["S"] == "mock"
    assert not {"model_choice", "temperature_sent", "max_tokens_sent"} & set(req)


def test_ai_with_model_records_the_choice(sess, picker_on):
    r = sess.ai(model=QWEN)
    assert r.status_code == 200, r.text
    data = r.json()
    assert data["proposed"] == "[수정]오늘은 날씨가 좋다"  # the mock still answers locally
    req = get_item("member1", ai_req_sk(sess.sid, data["suggestion_id"]))
    assert req["model_id"]["S"] == "mock" and req["model_choice"]["S"] == QWEN
    # Nothing was sent to a model locally, so no sent parameters are claimed.
    assert not {"temperature_sent", "max_tokens_sent"} & set(req)
    assert req["temperature"]["N"] == "0.2" and req["max_tokens"]["N"] == "600"


def test_reasoning_model_without_temperature_is_recorded(sess, bedrock_on):
    bedrock_on("bedrock-runtime", "ap-northeast-2").add_response(
        "converse", _converse([{"text": "답"}]), _expected(KIMI, {"maxTokens": 2048})
    )
    data = sess.ai(model=KIMI).json()
    req = get_item("member1", ai_req_sk(sess.sid, data["suggestion_id"]))
    assert req["model_choice"]["S"] == KIMI
    assert req["temperature_sent"]["BOOL"] is False and req["max_tokens_sent"]["N"] == "2048"


def test_unknown_model_is_400(sess, picker_on):
    rid = str(uuid.uuid4())
    r = sess.ai(request_id=rid, model="not-a-model")
    assert r.status_code == 400 and r.json()["error"]["code"] == "invalid_request"
    assert get_item("member1", ai_req_sk(sess.sid, rid)) is None


def test_model_not_in_choices_is_400(sess, monkeypatch):
    monkeypatch.setattr(get_settings(), "bedrock_model_choices", QWEN)
    assert sess.ai(model=KIMI).status_code == 400


def test_model_while_picker_off_is_400(sess):
    r = sess.ai(model=QWEN)
    assert r.status_code == 400 and r.json()["error"]["code"] == "invalid_request"


def test_model_field_is_limited(sess, picker_on):
    assert sess.ai(model="x" * 201).status_code == 400


def test_retry_returns_the_stored_result(sess, picker_on):
    rid = str(uuid.uuid4())
    first = sess.ai(request_id=rid, model=QWEN).json()
    assert sess.ai(request_id=rid, model=KIMI).json() == first
    assert sess.ai(request_id=rid).json() == first


# --- Bedrock call for a picked model -----------------------------------------------------


def _converse(content: list[dict], stop: str = "end_turn") -> dict:
    return {
        "output": {"message": {"role": "assistant", "content": content}},
        "stopReason": stop,
        "usage": {"inputTokens": 10, "outputTokens": 5, "totalTokens": 15},
        "metrics": {"latencyMs": 100},
    }


class _Anything:
    def __eq__(self, other):
        return True


@pytest.fixture
def regional(monkeypatch):
    """aws.client(service, region) -> one stubbed client per (service, region)."""
    made: dict[tuple, tuple] = {}

    def get(service: str, region: str | None = None):
        k = (service, region)
        if k not in made:
            c = boto3.client(
                service,
                region_name=region or "ap-northeast-2",
                aws_access_key_id="test",
                aws_secret_access_key="test",
            )
            st = Stubber(c)
            st.activate()
            made[k] = (c, st)
        return made[k]

    monkeypatch.setattr(aws, "client", lambda service, region=None: get(service, region)[0])
    yield lambda service, region=None: get(service, region)[1]
    for _, st in made.values():
        st.assert_no_pending_responses()


def _expected(model: str, config: dict, output: str = "replace") -> dict:
    system = llm.SYSTEM + (llm.SYSTEM_REPLACE if output == "replace" else "")
    return {
        "modelId": model,
        "system": [{"text": system}],
        "messages": [{"role": "user", "content": [{"text": _Anything()}]}],
        "inferenceConfig": config,
    }


def test_client_is_cached_per_region(monkeypatch):
    made: list[tuple] = []
    monkeypatch.setattr(
        aws.boto3, "client", lambda service, **kw: made.append((service, kw)) or object()
    )
    aws._client.cache_clear()
    try:
        east = aws.client("bedrock-runtime", "us-east-1")
        assert aws.client("bedrock-runtime", "us-east-1") is east
        aws.client("bedrock-runtime")
        assert [(m[0], m[1]["region_name"]) for m in made] == [
            ("bedrock-runtime", "us-east-1"),
            ("bedrock-runtime", get_settings().aws_region),
        ]
        assert made[0][1]["config"].retries == {"max_attempts": 1, "mode": "standard"}
    finally:
        aws._client.cache_clear()


def test_spec_without_temperature_uses_its_region(regional):
    regional("bedrock-runtime", "ap-northeast-2").add_response(
        "converse",
        _converse([{"text": "  답  \n"}]),
        _expected(KIMI, {"maxTokens": 2048}),
    )
    reply = llm.complete("p", "replace", 0.7, 80, BY_ID[KIMI])
    assert reply.text == "답"


def test_reasoning_spec_keeps_only_text(regional):
    regional("bedrock-runtime", "us-east-1").add_response(
        "converse",
        _converse(
            [
                {"reasoningContent": {"reasoningText": {"text": "생각 중"}}},
                {"text": "\n결과 문장"},
            ]
        ),
        _expected(GPT_OSS, {"maxTokens": 2048, "temperature": 0.7}, "panel"),
    )
    assert llm.complete("p", "panel", 0.7, 80, BY_ID[GPT_OSS]).text == "결과 문장"


def test_plain_spec_keeps_temperature_and_max_tokens(regional):
    regional("bedrock-runtime", "us-east-1").add_response(
        "converse",
        _converse([{"text": "답"}]),
        _expected(QWEN, {"maxTokens": 600, "temperature": 0.2}),
    )
    assert llm.complete("p", "replace", 0.2, 600, BY_ID[QWEN]).text == "답"


def test_complete_many_passes_the_spec(regional):
    st = regional("bedrock-runtime", "us-east-1")
    for _ in range(2):
        st.add_response(
            "converse",
            _converse([{"text": "답"}]),
            _expected(QWEN, {"maxTokens": 80, "temperature": 0.7}, "continue"),
        )
    replies = llm.complete_many("p", "continue", 0.7, 80, 2, BY_ID[QWEN])
    assert [r.text for r in replies] == ["답", "답"]


@pytest.fixture
def bedrock_on(monkeypatch, regional):
    """Bedrock on for the AI route (as deployed); auth and headers stay local."""
    monkeypatch.setattr(llm, "enabled", lambda: True)
    monkeypatch.setattr(get_settings(), "bedrock_model_choices", "*")
    return regional


def test_picked_model_is_invoked_and_recorded(sess, bedrock_on):
    bedrock_on("bedrock-runtime", "us-east-1").add_response(
        "converse",
        _converse([{"text": " 바뀐 글 "}]),
        _expected(GPT_OSS, {"maxTokens": 2048, "temperature": 0.2}),
    )
    r = sess.ai(model=GPT_OSS)
    assert r.status_code == 200, r.text
    data = r.json()
    assert data["proposed"] == "바뀐 글"
    req = get_item("member1", ai_req_sk(sess.sid, data["suggestion_id"]))
    assert req["model_id"]["S"] == GPT_OSS and req["model_choice"]["S"] == GPT_OSS
    assert req["temperature_sent"]["BOOL"] is True and req["max_tokens_sent"]["N"] == "2048"
    res = get_item("member1", ai_res_sk(sess.sid, data["suggestion_id"], 1))
    assert res["model_id"]["S"] == GPT_OSS


def test_picked_model_failure_records_that_model(sess, bedrock_on):
    bedrock_on("bedrock-runtime", "ap-northeast-2").add_client_error(
        "converse", service_error_code="ValidationException", http_status_code=400
    )
    rid = str(uuid.uuid4())
    r = sess.ai(request_id=rid, model=KIMI)
    assert r.status_code == 502
    res = get_item("member1", ai_res_sk(sess.sid, rid, 1))
    assert res["model_id"]["S"] == KIMI and res["error_code"]["S"] == "model_error"


def test_picked_model_raw_is_stored_unstripped(sess, bedrock_on, tmp_path):
    bedrock_on("bedrock-runtime", "us-east-1").add_response(
        "converse",
        _converse([{"text": " 바뀐 글 \n"}]),
        _expected(QWEN, {"maxTokens": 600, "temperature": 0.2}),
    )
    data = sess.ai(model=QWEN).json()
    assert data["proposed"] == "바뀐 글"
    res = get_item("member1", ai_res_sk(sess.sid, data["suggestion_id"], 1))
    assert res["raw"]["S"] == " 바뀐 글 \n"  # the AI original as returned (AGENTS 2)


def test_reasoning_only_answer_fails(regional):
    regional("bedrock-runtime", "us-east-1").add_response(
        "converse",
        _converse([{"reasoningContent": {"reasoningText": {"text": "생각만 함"}}}], "max_tokens"),
        _expected(GPT_OSS, {"maxTokens": 2048, "temperature": 0.2}),
    )
    with pytest.raises(llm.LlmError) as e:
        llm.complete("p", "replace", 0.2, 80, BY_ID[GPT_OSS])
    assert e.value.code == "model_error"


def test_reasoning_only_answer_is_a_recorded_failure(sess, bedrock_on):
    bedrock_on("bedrock-runtime", "us-east-1").add_response(
        "converse",
        _converse([{"reasoningContent": {"reasoningText": {"text": "생각만 함"}}}], "max_tokens"),
        _expected(GPT_OSS, {"maxTokens": 2048, "temperature": 0.2}),
    )
    rid = str(uuid.uuid4())
    r = sess.ai(request_id=rid, model=GPT_OSS)
    assert r.status_code == 502 and r.json()["error"]["code"] == "llm_error"
    res = get_item("member1", ai_res_sk(sess.sid, rid, 1))
    assert res["error_code"]["S"] == "model_error" and res["model_id"]["S"] == GPT_OSS


def test_delisted_model_fails_the_attempt_without_a_call(sess, bedrock_on, monkeypatch):
    from app.routes import ai as ai_routes

    req = {"model_choice": {"S": "gone.model"}, "model_id": {"S": "gone.model"}}
    seen: list[tuple] = []
    monkeypatch.setattr(ai_routes, "_fail", lambda *a: seen.append(a) or {"failed": True})
    assert ai_routes._call_model("member1", sess.sid, "r", req, 2, 1) == {"failed": True}
    assert seen == [("member1", sess.sid, "r", 2, "model_error", 0, "gone.model")]
    monkeypatch.setattr(get_settings(), "bedrock_model_choices", QWEN)
    req = {"model_choice": {"S": KIMI}, "model_id": {"S": KIMI}}
    assert ai_routes._call_model("member1", sess.sid, "r", req, 2, 1) == {"failed": True}
    assert seen[-1][-1] == KIMI


def test_client_creation_is_serialized(monkeypatch):
    import threading
    import time

    inside, peak = [0], [0]
    guard = threading.Lock()

    def slow(service, **kw):
        with guard:
            inside[0] += 1
            peak[0] = max(peak[0], inside[0])
        time.sleep(0.02)
        with guard:
            inside[0] -= 1
        return object()

    monkeypatch.setattr(aws.boto3, "client", slow)
    aws._client.cache_clear()
    try:
        threads = [
            threading.Thread(target=aws.client, args=("bedrock-runtime", "us-east-1"))
            for _ in range(4)
        ]
        for t in threads:
            t.start()
        for t in threads:
            t.join()
        assert peak[0] == 1
    finally:
        aws._client.cache_clear()


def test_model_choices_refused_in_study():
    with pytest.raises(ValidationError, match="pilot only"):
        Settings(app_env="study", bedrock_model_choices="*")
    assert Settings(app_env="study", bedrock_model_choices="").bedrock_model_choices == ""
    assert Settings(app_env="pilot", bedrock_model_choices="*").bedrock_model_choices == "*"


def test_expensive_models_are_marked():
    from app.model_catalog import CATALOG

    assert {m.id for m in CATALOG if m.expensive} == {
        "global.moonshotai.kimi-k3.1",
        "global.moonshotai.kimi-k3",
        "mistral.mistral-large-2402-v1:0",
    }
