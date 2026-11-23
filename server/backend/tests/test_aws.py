"""Deployed-environment paths (SPEC 4.7, 5.1, 5.2, 5.7 step 6/10, 5.8, 6.2) with boto3's
Stubber: S3 blobs and buttons.yaml, SSM tokens, the secret-header check, Bedrock calls.
Nothing here reaches AWS."""

import io
import json
import uuid

import boto3
import pytest
from botocore.exceptions import ClientError, ReadTimeoutError
from botocore.response import StreamingBody
from botocore.stub import Stubber

from app import auth, aws, blobs, buttons, llm
from app.config import get_settings
from app.hashing import jcs_bytes
from app.store import ai_req_sk, ai_res_sk, aiactive_sk, get_item
from tests.conftest import BUTTONS_DIR
from tests.helpers import Session, session_body


def _client(service: str):
    return boto3.client(
        service,
        region_name="ap-northeast-2",
        aws_access_key_id="test",
        aws_secret_access_key="test",
    )


@pytest.fixture
def stubbed(monkeypatch):
    """aws.client(service) -> one stubbed client per service for this test."""
    made: dict[str, tuple] = {}

    def get(service: str):
        if service not in made:
            c = _client(service)
            st = Stubber(c)
            st.activate()
            made[service] = (c, st)
        return made[service]

    monkeypatch.setattr(aws, "client", lambda service: get(service)[0])
    yield lambda service: get(service)[1]
    for _, st in made.values():
        st.assert_no_pending_responses()


def _body(data: bytes) -> StreamingBody:
    return StreamingBody(io.BytesIO(data), len(data))


# --- S3 blobs (6.2) -----------------------------------------------------------------


def test_blobs_use_the_data_bucket(stubbed, monkeypatch):
    monkeypatch.setattr(get_settings(), "data_bucket", "data-b")
    value = {"b": 1, "a": "글"}
    key = "snapshots/member1/s/1-abc.json"
    s3 = stubbed("s3")
    s3.add_response(
        "put_object",
        {},
        {
            "Bucket": "data-b",
            "Key": key,
            "Body": jcs_bytes(value),
            "ContentType": "application/json",
        },
    )
    s3.add_response(
        "get_object", {"Body": _body(jcs_bytes(value))}, {"Bucket": "data-b", "Key": key}
    )
    assert blobs.put_json(key, value) == len(jcs_bytes(value))
    assert blobs.get_json(key) == value


def test_event_payload_blobs_live_under_blobs():
    # The task role may write snapshots/, blobs/ and verification/ only (infra iam.tf).
    assert blobs.event_payload_key("m", "s", 3, "f" * 64).startswith("blobs/events/m/s/3-")


# --- buttons.yaml from the config bucket (5.8) -----------------------------------


def test_buttons_come_from_the_config_bucket(stubbed, monkeypatch):
    monkeypatch.setattr(get_settings(), "config_bucket", "cfg-b")
    raw = (BUTTONS_DIR / "_template" / "buttons.yaml").read_bytes()
    s3 = stubbed("s3")
    s3.add_response(
        "get_object",
        {"Body": _body(raw)},
        {"Bucket": "cfg-b", "Key": "config/_template/buttons.yaml"},
    )
    assert buttons.load_variant_yaml("_template") == raw


@pytest.mark.parametrize("code", ["NoSuchKey", "AccessDenied"])
def test_missing_buttons_in_the_bucket_is_422(stubbed, monkeypatch, code):
    monkeypatch.setattr(get_settings(), "config_bucket", "cfg-b")
    stubbed("s3").add_client_error("get_object", service_error_code=code, http_status_code=404)
    with pytest.raises(Exception) as e:
        buttons.load_variant_yaml("nobody-here")
    assert e.value.status == 422 and e.value.code == "invalid_buttons_config"


def test_config_bucket_outage_is_503(stubbed, monkeypatch):
    monkeypatch.setattr(get_settings(), "config_bucket", "cfg-b")
    stubbed("s3").add_client_error(
        "get_object", service_error_code="InternalError", http_status_code=500
    )
    with pytest.raises(Exception) as e:
        buttons.load_variant_yaml("_template")
    assert e.value.status == 503 and e.value.code == "retry_later"


# --- SSM tokens (5.1) ------------------------------------------------------------------


@pytest.fixture
def deployed(monkeypatch):
    """APP_ENV=pilot for this test, with the token caches reset before and after."""
    monkeypatch.setattr(get_settings(), "app_env", "pilot")
    monkeypatch.setattr(get_settings(), "tokens_param_name", "/cowrite/pilot/member-tokens")
    auth.clear_token_cache()
    yield
    monkeypatch.undo()
    auth.clear_token_cache()


def _ssm_value(mapping: dict) -> dict:
    return {"Parameter": {"Name": "/cowrite/pilot/member-tokens", "Value": json.dumps(mapping)}}


SSM_ARGS = {"Name": "/cowrite/pilot/member-tokens", "WithDecryption": True}


def test_tokens_come_from_ssm_and_are_cached(stubbed, deployed):
    mapping = {auth.token_hash("real-token"): "member2"}
    stubbed("ssm").add_response("get_parameter", _ssm_value(mapping), SSM_ARGS)
    assert auth.token_map() == mapping
    assert auth.token_map() == mapping  # second read is the cache: one stubbed response only


def test_dev_tokens_do_not_work_when_deployed(stubbed, deployed):
    stubbed("ssm").add_response("get_parameter", _ssm_value({}), SSM_ARGS)
    assert auth.token_map() == {}


@pytest.mark.parametrize("value", ["not json", '["member1"]', '{"h": 1}'])
def test_bad_token_map_is_503(stubbed, deployed, value):
    stubbed("ssm").add_response(
        "get_parameter", {"Parameter": {"Name": "x", "Value": value}}, SSM_ARGS
    )
    with pytest.raises(Exception) as e:
        auth.token_map()
    assert e.value.status == 503


def test_ssm_outage_is_503_not_401(stubbed, deployed):
    stubbed("ssm").add_client_error("get_parameter", service_error_code="ThrottlingException")
    with pytest.raises(Exception) as e:
        auth.token_map()
    assert e.value.status == 503 and e.value.code == "retry_later"


# --- secret header (4.5, 5.2) -------------------------------------------------------


@pytest.fixture
def behind_cloudfront(monkeypatch, anon):
    monkeypatch.setattr(get_settings(), "app_env", "pilot")
    monkeypatch.setattr(get_settings(), "origin_verify_header", "s3cret")
    monkeypatch.setattr(
        get_settings(), "tokens_local_json", json.dumps({auth.token_hash("tok"): "member3"})
    )
    auth.clear_token_cache()
    yield anon
    monkeypatch.undo()
    auth.clear_token_cache()


def test_requests_without_the_secret_header_are_403(behind_cloudfront):
    r = behind_cloudfront.get("/api/v1/me", headers={"Authorization": "Bearer tok"})
    assert r.status_code == 403 and r.json()["error"]["code"] == "forbidden"
    assert r.headers["X-Contract-Version"]
    wrong = {"Authorization": "Bearer tok", "X-Origin-Verify": "nope"}
    assert behind_cloudfront.get("/api/v1/me", headers=wrong).status_code == 403


def test_secret_header_lets_requests_through(behind_cloudfront):
    ok = {"Authorization": "Bearer tok", "X-Origin-Verify": "s3cret"}
    r = behind_cloudfront.get("/api/v1/me", headers=ok)
    assert r.status_code == 200 and r.json()["member_id"] == "member3"


def test_health_stays_open_for_the_load_balancer(behind_cloudfront):
    assert behind_cloudfront.get("/api/v1/health").status_code == 200


def test_no_configured_secret_refuses_everything(behind_cloudfront, monkeypatch):
    monkeypatch.setattr(get_settings(), "origin_verify_header", None)
    ok = {"Authorization": "Bearer tok", "X-Origin-Verify": ""}
    assert behind_cloudfront.get("/api/v1/me", headers=ok).status_code == 403


def test_local_needs_no_secret_header(client):
    assert client.get("/api/v1/me").status_code == 200


# --- Bedrock (5.7 step 6, 10) -------------------------------------------------------------

MODEL = "apac.anthropic.test-model"


@pytest.fixture
def bedrock(monkeypatch, stubbed):
    """Bedrock on for the AI route (enabled outside local), auth and headers stay local."""
    monkeypatch.setattr(llm, "enabled", lambda: True)
    monkeypatch.setattr(llm, "model_id", lambda: MODEL)
    return stubbed("bedrock-runtime")


def _converse(text: str, stop: str = "end_turn") -> dict:
    return {
        "output": {"message": {"role": "assistant", "content": [{"text": text}]}},
        "stopReason": stop,
        "usage": {"inputTokens": 10, "outputTokens": 5, "totalTokens": 15},
        "metrics": {"latencyMs": 100},
    }


def test_bedrock_answer_is_recorded(sess, bedrock):
    bedrock.add_response(
        "converse",
        _converse("오늘은 하늘이 맑다"),
        {
            "modelId": MODEL,
            "system": [{"text": llm.SYSTEM + llm.SYSTEM_REPLACE}],
            "messages": [{"role": "user", "content": [{"text": _anything()}]}],
            "inferenceConfig": {"temperature": 0.2, "maxTokens": 600},
        },
    )
    r = sess.ai()
    assert r.status_code == 200, r.text
    data = r.json()
    assert data["proposed"] == "오늘은 하늘이 맑다"
    req = get_item("member1", ai_req_sk(sess.sid, data["suggestion_id"]))
    assert req["model_id"]["S"] == MODEL and req["status"]["S"] == "pending"
    assert req["temperature"]["N"] == "0.2" and req["max_tokens"]["N"] == "600"
    res = get_item("member1", ai_res_sk(sess.sid, data["suggestion_id"], 1))
    assert res["model_id"]["S"] == MODEL and res["raw"]["S"] == "오늘은 하늘이 맑다"


@pytest.mark.parametrize(
    ("error", "code"),
    [
        ("ThrottlingException", "throttled"),
        ("ModelTimeoutException", "timeout"),
        ("ValidationException", "model_error"),
    ],
)
def test_bedrock_failure_is_recorded_and_frees_the_session(sess, bedrock, error, code):
    bedrock.add_client_error("converse", service_error_code=error, http_status_code=400)
    rid = str(uuid.uuid4())
    r = sess.ai(request_id=rid)
    assert r.status_code == 502
    assert r.json()["error"]["code"] == "llm_error"
    assert r.json()["error"]["details"]["error_code"] == code
    req = get_item("member1", ai_req_sk(sess.sid, rid))
    assert req["status"]["S"] == "failed" and req["error_code"]["S"] == code
    res = get_item("member1", ai_res_sk(sess.sid, rid, 1))
    assert res["error_code"]["S"] == code and "raw" not in res
    assert get_item("member1", aiactive_sk(sess.sid)) is None
    # Same request again: the stored failure, no second model call (no stubbed response left).
    assert sess.ai(request_id=rid).status_code == 502
    # A new request (the writer presses again) may call the model.
    bedrock.add_response("converse", _converse("다시"), None)
    assert sess.ai().status_code == 200


def test_read_timeout_is_a_timeout():
    e = ReadTimeoutError(endpoint_url="https://bedrock")
    assert llm._classify(e) == "timeout"
    err = ClientError({"Error": {"Code": "ServiceUnavailableException"}}, "Converse")
    assert llm._classify(err) == "model_error"


def test_continue_asks_for_each_candidate(client, monkeypatch, buttons_dir):
    """output continue: one call per candidate, each kept to its first sentence (5.7.1)."""
    monkeypatch.setattr(llm, "enabled", lambda: True)
    monkeypatch.setattr(llm, "model_id", lambda: MODEL)
    answers = iter(["첫 문장이다. 버릴 문장.", "둘째 문장이다. 버릴 문장.", "첫 문장이다."])
    asked: list[tuple] = []

    def fake(prompt, output, temperature, max_tokens):
        asked.append((prompt, output, temperature, max_tokens))
        return llm.Reply(text=next(answers), latency_ms=7, stop_reason="end_turn")

    monkeypatch.setattr(llm, "complete", fake)
    variant = "p2-continue"
    (buttons_dir / variant).mkdir(exist_ok=True)
    (buttons_dir / variant / "buttons.yaml").write_text(
        "version: 1\nbuttons:\n  - id: next\n    label: 이어 쓰기\n    stage: sentence\n"
        "    input: document\n    output: continue\n    candidates: 3\n    temperature: 0.7\n"
        '    max_tokens: 80\n    prompt: "{{document}}"\n'
    )
    resp = client.post("/api/v1/sessions", json=session_body(variant=variant))
    assert resp.status_code == 200, resp.text
    s = Session(client, resp.json()["session_id"], str(uuid.uuid4()))
    assert s.lease().status_code == 200
    body = {
        "request_id": str(uuid.uuid4()),
        "client_id": s.client_id,
        "button_id": "next",
        "base_seq": s.last_seq,
        "document": "오늘은",
    }
    r = client.post(f"{s.url}/ai", json=body)
    assert r.status_code == 200, r.text
    assert [c["text"] for c in r.json()["candidates"]] == [" 첫 문장이다.", " 둘째 문장이다."]
    assert asked == [("오늘은", "continue", 0.7, 80)] * 3
    res = get_item("member1", ai_res_sk(s.sid, body["request_id"], 1))
    assert res["model_id"]["S"] == MODEL and res["latency_ms"]["N"] == "7"


class _Anything:
    def __eq__(self, other):
        return True


def _anything():
    return _Anything()


def test_large_prompt_is_read_back_from_its_blob(tmp_path, monkeypatch):
    from app.routes import ai as ai_routes

    monkeypatch.setattr(blobs, "root", lambda: tmp_path)
    attrs = blobs.text_attr("m", "s", "r", "req", "rendered_prompt", "가" * 30000)
    assert "rendered_prompt_s3_key" in attrs
    assert ai_routes._prompt_of(attrs) == "가" * 30000


# --- deploy files (SPEC 3.2) -----------------------------------------------------------


# A stand-in for `terraform output -json env` (also used by tests/test_research.py).
RENDER_OUTPUTS = {
    "task_settings": {
        "ecr_repository_url": "123.dkr.ecr.ap-northeast-2.amazonaws.com/cowrite-pilot-api",
        "ddb_table": "cowrite-pilot",
        "data_bucket": "d",
        "config_bucket": "c",
        "tokens_param_name": "/cowrite/pilot/member-tokens",
        "origin_verify_arn": "arn:secret",
        "log_group": "/ecs/cowrite-pilot-api",
    },
    "github_actions_backend": {"TASK_EXEC_ROLE_ARN": "arn:exec", "TASK_ROLE_ARN": "arn:task"},
}


def test_taskdef_template_renders_like_the_bootstrap_definition():
    from scripts import render_taskdef

    outputs = RENDER_OUTPUTS
    image = outputs["task_settings"]["ecr_repository_url"] + ":abc123"
    td = render_taskdef.render(render_taskdef.values_from("pilot", outputs, image, "abc123", ""))
    c = td["containerDefinitions"][0]
    env = {e["name"]: e["value"] for e in c["environment"]}
    assert td["family"] == "cowrite-pilot-api" and c["image"] == image
    assert env["APP_ENV"] == "pilot" and env["GIT_SHA"] == "abc123"
    assert env["DDB_ENDPOINT_URL"] == "" and env["BEDROCK_MODEL_ID"] == ""
    assert env["BEDROCK_MODEL_CHOICES"] == ""  # model picker off unless asked
    assert env["RESEARCH_VIEWERS"] == "[]"  # nobody reads the research dashboard unless asked
    assert c["secrets"] == [{"name": "ORIGIN_VERIFY_HEADER", "valueFrom": "arn:secret"}]
    assert "${" not in json.dumps(td)
    with pytest.raises(SystemExit):
        render_taskdef.values_from("pilot", outputs, "elsewhere/repo:abc123", "abc123", "")
    values = render_taskdef.values_from("pilot", outputs, image, "abc123", "m", "*")
    td = render_taskdef.render(values)
    env = {e["name"]: e["value"] for e in td["containerDefinitions"][0]["environment"]}
    assert env["BEDROCK_MODEL_ID"] == "m" and env["BEDROCK_MODEL_CHOICES"] == "*"
    with pytest.raises(SystemExit, match="pilot only"):
        render_taskdef.values_from("study", outputs, image, "abc123", "m", "*")
    with pytest.raises(SystemExit, match="not-a-model"):
        render_taskdef.values_from("pilot", outputs, image, "abc123", "m", "*,not-a-model")


def test_issued_token_map_matches_the_server(tmp_path, capsys, monkeypatch):
    from scripts import issue_tokens

    out = tmp_path / "map.json"
    monkeypatch.setattr("sys.argv", ["issue_tokens", "--out", str(out), "--members", "member1"])
    assert issue_tokens.main() == 0
    token = capsys.readouterr().out.split("member1: ")[1].split()[0]
    assert json.loads(out.read_text()) == {auth.token_hash(token): "member1"}
    assert oct(out.stat().st_mode & 0o777) == "0o600"
