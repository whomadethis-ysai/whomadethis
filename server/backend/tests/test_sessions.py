import uuid

import pytest

from app.hashing import INITIAL_DOC, json_sha256
from tests.helpers import Session, doc_of, prov, session_body


def test_health_needs_no_auth(anon):
    resp = anon.get("/api/v1/health")
    assert resp.status_code == 200
    assert resp.json() == {"status": "ok", "git_sha": "local", "contract_version": "2.25.0"}
    assert resp.headers["X-Contract-Version"] == "2.25.0"


def test_auth_required(anon):
    assert anon.get("/api/v1/me").status_code == 401
    resp = anon.get("/api/v1/me", headers={"Authorization": "Bearer nope"})
    assert resp.status_code == 401
    assert resp.json()["error"]["code"] == "unauthorized"
    me = anon.get("/api/v1/me", headers={"Authorization": "Bearer dev-member2"})
    assert me.json() == {"member_id": "member2"}


def test_contract_major_mismatch(client):
    resp = client.get("/api/v1/me", headers={"X-Contract-Version": "1.0.0"})
    assert resp.status_code == 400
    assert resp.json()["error"]["code"] == "contract_mismatch"
    assert client.get("/api/v1/me", headers={"X-Contract-Version": "2.11.0"}).status_code == 200
    assert client.get("/api/v1/me", headers={"X-Contract-Version": "2.10.0"}).status_code == 200
    assert client.get("/api/v1/me", headers={"X-Contract-Version": "2.12.0"}).status_code == 200
    assert client.get("/api/v1/me", headers={"X-Contract-Version": "2.14.0"}).status_code == 200
    assert client.get("/api/v1/me", headers={"X-Contract-Version": "2.15.0"}).status_code == 200


def test_body_too_large(client):
    resp = client.post(
        "/api/v1/sessions",
        content=b"x" * (1024 * 1024 + 1),
        headers={"Content-Type": "application/json"},
    )
    assert resp.status_code == 413
    assert resp.json()["error"]["code"] == "payload_too_large"


def test_create_session_and_state(client):
    resp = client.post("/api/v1/sessions", json=session_body())
    data = resp.json()
    assert data["status"] == "writing" and data["last_seq"] == 0
    assert len(data["buttons_sha256"]) == 64
    state = client.get(f"/api/v1/sessions/{data['session_id']}").json()
    assert set(state) == {
        "session_id", "variant", "channel", "topic", "status", "last_seq", "lease_client",
        "lease_until", "buttons_sha256", "active_suggestion", "replay_status", "integrity_flags",
        "pre_submitted_at", "metrics_first_served_at", "post_submitted_at", "reopen_count",
        "can_reopen", "results_locked_by",
    }  # fmt: skip
    assert state["results_locked_by"] is None  # writing: not computed
    assert state["active_suggestion"] is None
    assert state["replay_status"] == "unverified"
    doc = client.get(f"/api/v1/sessions/{data['session_id']}/doc").json()
    assert doc == {
        "snapshot_seq": 0,
        "doc": INITIAL_DOC,
        "doc_sha256": json_sha256(INITIAL_DOC),
        "events": [],
    }


def test_replay_ui_version_cannot_opt_a_plain_session_into_pilot_prompts(client):
    from app.chapter_study import PILOT_REPLAY_UI_VERSION

    response = client.post(
        "/api/v1/sessions",
        json=session_body(results_ui_version=PILOT_REPLAY_UI_VERSION),
    )
    assert response.status_code == 400
    assert response.json()["error"]["code"] == "invalid_request"


def test_topic_rules(client):
    assert client.post("/api/v1/sessions", json=session_body(topic="   ")).status_code == 400
    assert client.post("/api/v1/sessions", json=session_body(topic="가" * 101)).status_code == 400


def test_variant_rules(client, buttons_dir):
    assert client.post("/api/v1/sessions", json=session_body(variant="Bad_Name")).status_code == 400
    assert client.post("/api/v1/sessions", json=session_body(variant="nohyphen")).status_code == 400
    assert client.post("/api/v1/sessions", json=session_body(variant="-x")).status_code == 400
    # Valid name but no folder.
    assert client.post("/api/v1/sessions", json=session_body(variant="other-x")).status_code == 422
    resp = client.post("/api/v1/sessions", json=session_body(variant="member2-nothing"))
    assert resp.status_code == 422
    assert resp.json()["error"]["code"] == "invalid_buttons_config"
    folder = buttons_dir / "member2-one"
    folder.mkdir(exist_ok=True)
    (folder / "buttons.yaml").write_text(
        "version: 1\nbuttons:\n  - id: only\n    label: 하나\n    stage: revision\n"
        "    input: selection\n    output: replace\n    prompt: '{{selection}}'\n"
    )
    resp = client.post("/api/v1/sessions", json=session_body(variant="member2-one"))
    assert resp.status_code == 200
    sid = resp.json()["session_id"]
    assert [b["id"] for b in client.get(f"/api/v1/sessions/{sid}/buttons").json()["buttons"]] == [
        "only"
    ]


def test_invalid_buttons_yaml(client, buttons_dir):
    cases = {
        "member1-panel": "output: panel\n    stage: revision\n    input: document\n"
        "    candidates: 2",  # candidates only with continue
        "member1-var": "output: replace\n    stage: revision\n    input: selection\n"
        "    prompt: '{{secret}}'",
        "member1-replace": "output: replace\n    stage: revision\n    input: topic",
    }
    for variant, body in cases.items():
        folder = buttons_dir / variant
        folder.mkdir(exist_ok=True)
        text = f"version: 1\nbuttons:\n  - id: a\n    label: 가\n    {body}\n"
        if "prompt" not in body:
            text += "    prompt: hi\n"
        (folder / "buttons.yaml").write_text(text)
        resp = client.post("/api/v1/sessions", json=session_body(variant=variant))
        assert resp.status_code == 422, variant
        assert resp.json()["error"]["code"] == "invalid_buttons_config"


def test_other_members_session_is_not_found(sess, anon):
    resp = anon.get(sess.url, headers={"Authorization": "Bearer dev-member2"})
    assert resp.status_code == 404


def test_lease_conflict(sess):
    other = str(uuid.uuid4())
    resp = sess.lease(other)
    assert resp.status_code == 409
    assert resp.json()["error"]["code"] == "lease_held"
    assert resp.json()["error"]["details"]["lease_until"]
    assert sess.lease().status_code == 200  # same client renews


def test_snapshot_hash_check(sess):
    sess.send()
    doc = doc_of([("가나", prov())])
    bad = sess.client.post(
        f"{sess.url}/snapshots",
        json={"client_id": sess.client_id, "seq": 1, "doc": doc, "doc_sha256": "0" * 64},
    )
    assert bad.status_code == 400
    body = {"client_id": sess.client_id, "seq": 1, "doc": doc, "doc_sha256": json_sha256(doc)}
    assert sess.client.post(f"{sess.url}/snapshots", json=body).json() == {"ok": True}
    assert sess.client.post(f"{sess.url}/snapshots", json=body).status_code == 200
    ahead = dict(body, seq=2)
    assert sess.client.post(f"{sess.url}/snapshots", json=ahead).status_code == 400
    sess.send()
    recovered = sess.client.get(f"{sess.url}/doc").json()
    assert recovered["snapshot_seq"] == 1
    assert recovered["doc"] == doc
    assert [e["seq"] for e in recovered["events"]] == [2]


@pytest.mark.real_submit_length
def test_submit_length_120_to_200(sess):
    """Counted like the editor: characters of text nodes, spaces in, paragraph breaks out."""
    sess.send()
    short = doc_of([("가" * 60, prov())], [("나" * 59, prov())])  # 119
    resp = sess.submit(short)
    assert resp.status_code == 400
    assert resp.json()["error"]["details"] == {"chars": 119, "min": 120, "max": 200}
    long = doc_of([("가 " * 100 + "나", prov())])  # 201
    assert sess.submit(long).json()["error"]["details"]["chars"] == 201
    ok = doc_of([("가" * 60, prov())], [("나" * 60, prov())])  # 120
    assert sess.submit(ok).json() == {"status": "submitted"}


@pytest.mark.real_submit_length
def test_opt_in_180_to_200_is_pinned_per_new_session(client, buttons_dir):
    """The new v2 writing policy is opt-in; old sessions and other variants remain 120-200."""
    folder = buttons_dir / "junhyun-review"
    folder.mkdir(exist_ok=True)
    (folder / "buttons.yaml").write_bytes((buttons_dir / "_template" / "buttons.yaml").read_bytes())
    seed = {
        "protocol": "keyword-adoption-v2",
        "question": "최근 생각을 바꾼 순간은?",
        "keywords": ["선택"],
        "intent": "퇴고의 의미",
    }

    def start(opt_in):
        body = session_body(variant="junhyun-review", review_enabled=True, keyword_seed=seed)
        if opt_in:
            body["submit_min_chars"] = 180
        created = client.post("/api/v1/sessions", json=body)
        assert created.status_code == 200, created.text
        s = Session(client, created.json()["session_id"], str(uuid.uuid4()))
        assert s.lease().status_code == 200
        s.send()
        state = client.get(s.url).json()
        assert state.get("submit_min_chars") == (180 if opt_in else None)
        return s

    assert (
        client.post(
            "/api/v1/sessions",
            json=session_body(submit_min_chars=180),
        ).status_code
        == 400
    )
    assert (
        client.post(
            "/api/v1/sessions",
            json=session_body(
                variant="junhyun-review",
                review_enabled=True,
                keyword_seed=seed,
                submit_min_chars=175,
            ),
        ).status_code
        == 400
    )

    new = start(True)
    response = new.submit(doc_of([("가" * 179, prov())]))
    assert response.status_code == 400
    assert response.json()["error"]["details"] == {"chars": 179, "min": 180, "max": 200}
    assert new.submit(doc_of([("가" * 180, prov())])).json() == {"status": "submitted"}

    exact_max = start(True)
    assert exact_max.submit(doc_of([("나" * 200, prov())])).json() == {"status": "submitted"}
    over_max = start(True)
    response = over_max.submit(doc_of([("다" * 201, prov())]))
    assert response.status_code == 400
    assert response.json()["error"]["details"] == {"chars": 201, "min": 180, "max": 200}

    old = start(False)
    assert old.submit(doc_of([("라" * 120, prov())])).json() == {"status": "submitted"}


def test_submit_unsynced_then_success(sess):
    sess.send()
    doc = doc_of([("가나", prov())])
    resp = sess.submit(doc, final_seq=0)
    assert resp.status_code == 409
    assert resp.json()["error"]["code"] == "unsynced_events"
    assert resp.json()["error"]["details"] == {"last_seq": 1}
    assert sess.submit(doc).json() == {"status": "submitted"}
    assert sess.submit(doc).status_code == 200  # retry
    other = doc_of([("다른", prov())])
    assert sess.submit(other).json()["error"]["code"] == "conflict"
    # Writing is closed now.
    resp = sess.post_events(1, [])
    assert resp.status_code == 400  # empty batch
    from tests.helpers import make_event

    resp = sess.post_events(1, [make_event(sess.sid, 2)])
    assert resp.json()["error"]["code"] == "session_closed"
    assert sess.lease().json()["error"]["code"] == "session_closed"


def test_submit_abandons_pending_suggestion(sess):
    sess.send()
    sug = sess.ai().json()
    assert sess.submit(doc_of([("가", prov())])).status_code == 200
    from app.store import ai_req_sk, get_item

    req = get_item("member1", ai_req_sk(sess.sid, sug["suggestion_id"]))
    assert req["status"]["S"] == "abandoned"
    assert sess.client.get(sess.url).json()["active_suggestion"] is None


def test_state_order_conflicts(client):
    s = Session.create(client)
    pre = {"self_pct": 50, "reason": "이유"}
    post = {"changed": False, "new_pct": 50, "reason": "", "liked": "", "disliked": ""}
    assert client.post(f"{s.url}/survey/pre", json=pre).json()["error"]["code"] == "conflict"
    assert client.get(f"{s.url}/metrics").status_code == 409
    assert client.post(f"{s.url}/survey/post", json=post).status_code == 409
    s.send()
    assert s.submit(doc_of([("가", prov())])).status_code == 200
    assert client.get(f"{s.url}/metrics").status_code == 409
    assert client.post(f"{s.url}/survey/post", json=post).status_code == 409
    assert client.post(f"{s.url}/survey/pre", json=pre).json() == {"status": "pre_done"}
    assert client.post(f"{s.url}/survey/pre", json=pre).status_code == 409
    assert client.post(f"{s.url}/survey/post", json=post).status_code == 409


def _conflict(operation: str = "UpdateItem"):
    from botocore.exceptions import ClientError

    return ClientError(
        {"Error": {"Code": "TransactionConflictException", "Message": "Transaction is ongoing"}},
        operation,
    )


def _failing_update_item(monkeypatch, times: int):
    """The next `times` update_item calls fail as if an event batch's transaction were
    writing the META item at that moment; later calls go through."""
    from app import store
    from app.routes import sessions as sessions_route

    client = store.get_client()
    real = client.update_item
    calls = {"n": 0}

    def update_item(**kw):
        calls["n"] += 1
        if calls["n"] <= times:
            raise _conflict()
        return real(**kw)

    monkeypatch.setattr(client, "update_item", update_item)
    monkeypatch.setattr(sessions_route, "LEASE_CONFLICT_WAIT_SEC", 0)
    return calls


def test_lease_retries_a_transaction_conflict(sess, monkeypatch):
    calls = _failing_update_item(monkeypatch, times=2)
    resp = sess.lease()
    assert resp.status_code == 200 and resp.json()["lease_until"]
    assert calls["n"] == 3


def test_lease_gives_retry_later_when_the_conflict_lasts(sess, monkeypatch):
    calls = _failing_update_item(monkeypatch, times=10)
    resp = sess.lease()
    assert resp.status_code == 503
    assert resp.json()["error"]["code"] == "retry_later"
    assert calls["n"] == 3


def _raw_get(sess, monkeypatch, error):
    """GET the session with the client's get_item raising `error`, as the deployed app would
    answer it (server exceptions become responses instead of failing the test)."""
    from fastapi.testclient import TestClient

    from app import store
    from app.main import app

    def get_item(**kw):
        raise error

    monkeypatch.setattr(store.get_client(), "get_item", get_item)
    raw = TestClient(app, raise_server_exceptions=False)
    return raw.get(sess.url, headers={"Authorization": "Bearer dev-member1"})


def test_any_route_turns_a_transaction_conflict_into_retry_later(sess, monkeypatch):
    resp = _raw_get(sess, monkeypatch, _conflict("GetItem"))
    assert resp.status_code == 503
    assert resp.json()["error"]["code"] == "retry_later"


def test_other_aws_errors_stay_500(sess, monkeypatch):
    from botocore.exceptions import ClientError

    error = ClientError({"Error": {"Code": "InternalServerError", "Message": "x"}}, "GetItem")
    assert _raw_get(sess, monkeypatch, error).status_code == 500


def test_reopen_goes_back_to_writing_and_submits_again(sess):
    """PRE back to writing (SPEC 5.3): events continue from the old final_seq, the next
    submit writes a new final document, and every reopen stays in `reopens`."""
    sess.send()
    first = doc_of([("가나", prov())])
    assert sess.submit(first).status_code == 200
    state = sess.client.get(sess.url).json()
    assert state["can_reopen"] is True and state["reopen_count"] == 0

    resp = sess.client.post(f"{sess.url}/reopen", json={"via": "button"})
    assert resp.json() == {"status": "writing"}
    retry = sess.client.post(f"{sess.url}/reopen", json={"via": "button"})
    assert retry.status_code == 200
    state = sess.client.get(sess.url).json()
    assert state["status"] == "writing" and state["can_reopen"] is False
    assert state["reopen_count"] == 1

    assert sess.lease().status_code == 200
    sess.send()  # seq 2 continues after the old final_seq 1
    second = doc_of([("가나다", prov())])
    assert sess.submit(second).json() == {"status": "submitted"}

    from app.hashing import json_sha256
    from app.store import get_item, item_json, meta_sk

    meta = item_json(get_item("member1", meta_sk(sess.sid)))
    assert meta["final_seq"] == 2
    assert meta["final_doc_sha256"] == json_sha256(second)
    assert [(r["final_seq"], r["final_doc_sha256"], r["via"]) for r in meta["reopens"]] == [
        (1, json_sha256(first), "button")
    ]


def test_reopen_only_from_submitted(client, sess):
    assert (
        sess.client.post(f"{sess.url}/reopen", json={"via": "button"}).json()["error"]["code"]
        == "conflict"
    )  # still writing, never reopened
    sess.send()
    assert sess.submit(doc_of([("가", prov())])).status_code == 200
    pre = {"self_pct": 50, "reason": "이유"}
    assert client.post(f"{sess.url}/survey/pre", json=pre).status_code == 200
    resp = client.post(f"{sess.url}/reopen", json={"via": "browser"})
    assert resp.status_code == 409 and resp.json()["error"]["code"] == "conflict"
    assert client.get(sess.url).json()["can_reopen"] is False
    assert client.post(f"{sess.url}/reopen", json={"via": "elsewhere"}).status_code == 400


def test_reopen_off_in_the_study(sess, monkeypatch):
    from app.config import Settings, get_settings

    study = {"app_env": "study", "bedrock_model_id": "deepseek.v3.2"}
    assert Settings(**study).reopen_allowed is False
    assert Settings(app_env="pilot").reopen_allowed is True
    assert Settings(**study, allow_reopen=True).reopen_allowed is True

    sess.send()
    assert sess.submit(doc_of([("가", prov())])).status_code == 200
    monkeypatch.setattr(get_settings(), "allow_reopen", False)  # as in the study
    assert sess.client.get(sess.url).json()["can_reopen"] is False
    resp = sess.client.post(f"{sess.url}/reopen", json={"via": "button"})
    assert resp.status_code == 403 and resp.json()["error"]["code"] == "reopen_disabled"
    monkeypatch.setattr(get_settings(), "allow_reopen", True)
    assert sess.client.post(f"{sess.url}/reopen", json={"via": "button"}).status_code == 200
