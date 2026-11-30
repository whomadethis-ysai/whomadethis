"""Automatic Judge JOB and wait gate (results UI -judge-ab-v7, contract 2.28.0; app/judge_job.py).

Covers the API side of the #83 design (2nd edition): v7 creation rules, the JOB written in the
POST /chapters freeze transaction, settle_job, POST /judge-preparation, the GET /metrics gate,
the WAIT record, export, and the worker-side conditional writes against DynamoDB Local.
"""

import hashlib
import json
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime, timedelta
from uuid import uuid4

import pytest
from botocore.exceptions import ClientError
from fastapi.testclient import TestClient

from app import judge_job
from app.auth import token_hash
from app.chapter_study import (
    INDEPENDENT_JUDGE_UI_VERSION,
    INDEPENDENT_JUDGE_UI_VERSION_V7,
    INVERSE_OWNERSHIP_RUBRIC,
)
from app.config import Settings, get_settings
from app.hashing import json_sha256
from app.judge_disclosure import AB_DISCLOSURE_VERSION, DISCLOSURE_BY_UI, result_sk
from app.judge_job import (
    CLOSE_REASONS,
    METHOD_B6,
    SLOT_MAX_TRIES,
    VALIDATED_STATUS,
    JobConflict,
    JobView,
    attempt_item_key,
    call_finish_items,
    call_item_key,
    call_late_request,
    call_start_items,
    claim_request,
    control_item_key,
    extra_round_slots,
    get_job,
    heartbeat_request,
    job_identity,
    job_item_key,
    participant_answer,
    progress_percent,
    publish_transaction,
    queue_item_key,
    record_wait,
    release_request,
    settle_job,
    validated_units,
    wait_sk,
)
from app.judge_methods import JUDGE_METHODS
from app.main import app
from app.store import cancel_codes, get_client, get_item, iso, key, meta_sk, opt_s, s, table
from scripts.export import export
from scripts.publish_judge import publish
from tests.helpers import session_body
from tests.test_chapter_review import SEED, chapter_setup, freeze_body, rating
from tests.test_judge_disclosure import synthetic_publication

V2 = {**SEED, "protocol": "keyword-chapter-v2"}
V7 = INDEPENDENT_JUDGE_UI_VERSION_V7


@pytest.fixture(autouse=True)
def judge_on(buttons_dir, monkeypatch):
    folder = buttons_dir / "junhyun-review"
    folder.mkdir(exist_ok=True)
    (folder / "buttons.yaml").write_bytes((buttons_dir / "_template" / "buttons.yaml").read_bytes())
    monkeypatch.setattr(get_settings(), "judge_disclosure_enabled", True)
    monkeypatch.setattr(get_settings(), "judge_enqueue_enabled", False)
    monkeypatch.setattr(get_settings(), "judge_deadline_sec", 300)


@pytest.fixture
def participants(monkeypatch):
    """Two fresh participants (dev-member1 -> a, dev-member2 -> b) so each gets its own arm."""
    a, b = f"wait-a-{uuid4().hex[:10]}", f"wait-b-{uuid4().hex[:10]}"
    monkeypatch.setattr(
        "app.auth._static_map",
        lambda: {token_hash("dev-member1"): a, token_hash("dev-member2"): b},
    )
    return a, b


def _client(token: str) -> TestClient:
    return TestClient(app, headers={"Authorization": f"Bearer {token}"})


def later(seconds: float) -> datetime:
    return datetime.now(UTC) + timedelta(seconds=seconds)


def create_body(ui=V7, consent=True) -> dict:
    return session_body(
        variant="junhyun-review",
        review_enabled=True,
        keyword_seed=V2,
        submit_min_chars=400,
        submit_max_chars=700,
        results_ui_version=ui,
        rubric_version=INVERSE_OWNERSHIP_RUBRIC,
        judge_disclosure_consent=consent,
    )


def v7_session(client, monkeypatch, arm="B", *, ui=V7):
    """A v7 (or v6) consenting session at pre_done, not yet frozen."""
    monkeypatch.setattr("app.judge_disclosure.secrets.choice", lambda _: arm)
    return chapter_setup(
        client,
        seed=V2,
        pre_claim="yes",
        judge_consent=True,
        ui_version=ui,
        rubric_version=INVERSE_OWNERSHIP_RUBRIC,
    )


def freeze(client, session, manifest):
    frozen = client.post(f"{session.url}/chapters", json=freeze_body(manifest))
    assert frozen.status_code == 200, frozen.text
    return frozen.json()


def review_all(client, session, manifest, frozen):
    for chapter in manifest["chapters"]:
        body = rating(chapter["chapter_id"], frozen["manifest_sha256"])
        body.update(rubric_version=INVERSE_OWNERSHIP_RUBRIC, ownership=2)
        saved = client.post(f"{session.url}/chapter-reviews", json=body)
        assert saved.status_code == 200, saved.text


def ready_to_wait(client, monkeypatch, arm="B"):
    session, manifest = v7_session(client, monkeypatch, arm)
    frozen = freeze(client, session, manifest)
    review_all(client, session, manifest, frozen)
    return session, manifest, frozen


def jw_items(member: str, sid: str) -> list[dict]:
    return get_client().query(
        TableName=table(),
        KeyConditionExpression="PK = :pk",
        ExpressionAttributeValues={":pk": s(judge_job.job_pk(member, sid))},
        ConsistentRead=True,
    )["Items"]


def queue_items(sid: str) -> list[dict]:
    rows = get_client().query(
        TableName=table(),
        KeyConditionExpression="PK = :pk",
        ExpressionAttributeValues={":pk": s(judge_job.QUEUE_PK)},
        ConsistentRead=True,
    )["Items"]
    return [r for r in rows if r["SK"]["S"].endswith(f"#{sid}")]


def at(monkeypatch, when: datetime) -> None:
    """settle_job / record_wait see `when` as now."""
    monkeypatch.setattr("app.judge_job.now_dt", lambda: when)


# --- creation ------------------------------------------------------------------------------


def test_v7_shares_the_v6_assignment_key_and_surveys():
    assert DISCLOSURE_BY_UI[V7] == DISCLOSURE_BY_UI[INDEPENDENT_JUDGE_UI_VERSION]
    assert DISCLOSURE_BY_UI[V7] == AB_DISCLOSURE_VERSION


@pytest.mark.parametrize("env", ["local", "study"])
def test_v7_starts_in_local_and_study_with_consent(client, monkeypatch, participants, env):
    if env == "study":
        monkeypatch.setattr(get_settings(), "judge_enqueue_enabled", True)
        monkeypatch.setattr(get_settings(), "judge_enqueue_test_only", False)
        monkeypatch.setattr(get_settings(), "app_env", "study")
        monkeypatch.setattr(get_settings(), "study_variants", ["junhyun-review"])
        monkeypatch.setattr(get_settings(), "origin_verify_header", "isolated-test-origin")
        monkeypatch.setattr(get_settings(), "study_test_members", [])
        client.headers["x-origin-verify"] = "isolated-test-origin"
    created = client.post("/api/v1/sessions", json=create_body())
    assert created.status_code == 200, created.text
    meta = get_item(participants[0], meta_sk(created.json()["session_id"]))
    assert opt_s(meta, "results_ui_version") == V7
    assert opt_s(meta, "judge_disclosure_scope") == f"{AB_DISCLOSURE_VERSION}#{env}#main"
    # v7 is a Judge UI: consent is required, like v6.
    refused = client.post("/api/v1/sessions", json=create_body(consent=False))
    assert refused.status_code == 400
    assert refused.json()["error"]["details"]["rule"] == "judge_consent"
    # v6 keeps working next to v7.
    assert (
        client.post("/api/v1/sessions", json=create_body(INDEPENDENT_JUDGE_UI_VERSION)).status_code
        == 200
    )


def test_v7_needs_the_worker_queue_in_the_study(client, monkeypatch, participants):
    """Review fix: without JUDGE_ENQUEUE_ENABLED no worker exists in the study, so v7 would make
    every participant wait out the deadline. It is refused there; v6 is unaffected."""
    monkeypatch.setattr(get_settings(), "judge_enqueue_enabled", False)
    monkeypatch.setattr(get_settings(), "app_env", "study")
    monkeypatch.setattr(get_settings(), "study_variants", ["junhyun-review"])
    monkeypatch.setattr(get_settings(), "origin_verify_header", "isolated-test-origin")
    monkeypatch.setattr(get_settings(), "study_test_members", [])
    client.headers["x-origin-verify"] = "isolated-test-origin"
    refused = client.post("/api/v1/sessions", json=create_body())
    assert refused.status_code == 400, refused.text
    assert refused.json()["error"]["details"]["rule"] == "judge_disabled"
    kept = client.post("/api/v1/sessions", json=create_body(INDEPENDENT_JUDGE_UI_VERSION))
    assert kept.status_code == 200, kept.text


def test_v7_is_test_only_while_the_study_queue_is_test_only(client, monkeypatch, participants):
    """#99 review P1 (M6 isolation): with JUDGE_ENQUEUE_ENABLED=true and the default
    JUDGE_ENQUEUE_TEST_ONLY=true, only the study's test accounts (META is_test) may start v7;
    a participant gets 400 judge_disabled (v6 unaffected). With test-only off, both may."""
    monkeypatch.setattr(get_settings(), "judge_enqueue_enabled", True)
    monkeypatch.setattr(get_settings(), "app_env", "study")
    monkeypatch.setattr(get_settings(), "study_variants", ["junhyun-review"])
    monkeypatch.setattr(get_settings(), "origin_verify_header", "isolated-test-origin")
    monkeypatch.setattr(get_settings(), "study_test_members", [])
    client.headers["x-origin-verify"] = "isolated-test-origin"
    assert get_settings().judge_enqueue_test_only is True  # the default
    refused = client.post("/api/v1/sessions", json=create_body())
    assert refused.status_code == 400, refused.text
    assert refused.json()["error"]["details"]["rule"] == "judge_disabled"
    kept = client.post("/api/v1/sessions", json=create_body(INDEPENDENT_JUDGE_UI_VERSION))
    assert kept.status_code == 200, kept.text
    monkeypatch.setattr(get_settings(), "study_test_members", [participants[0]])
    tester = client.post("/api/v1/sessions", json=create_body())
    assert tester.status_code == 200, tester.text
    meta = get_item(participants[0], meta_sk(tester.json()["session_id"]))
    assert meta["is_test"] == {"BOOL": True} and opt_s(meta, "results_ui_version") == V7
    monkeypatch.setattr(get_settings(), "study_test_members", [])
    monkeypatch.setattr(get_settings(), "judge_enqueue_test_only", False)
    opened = client.post("/api/v1/sessions", json=create_body())
    assert opened.status_code == 200, opened.text


@pytest.mark.parametrize("is_test", [False, True], ids=["participant", "test"])
def test_a_study_freeze_queues_only_test_sessions_while_test_only(
    client, monkeypatch, participants, is_test
):
    """The freeze side of the same gate: a v7 META without is_test (started before the switch
    went back on) gets worker_expected=false and no pointer, so the worker never takes it."""
    session, _manifest = v7_session(client, monkeypatch)
    meta = get_item(participants[0], meta_sk(session.sid))
    if is_test:
        meta["is_test"] = {"BOOL": True}
    monkeypatch.setattr(get_settings(), "judge_enqueue_enabled", True)
    monkeypatch.setattr(get_settings(), "app_env", "study")
    items = judge_job.freeze_items(
        participants[0],
        session.sid,
        meta,
        manifest_sha256="a" * 64,
        evidence_sha256="b" * 64,
        chapters=2,
        frozen_at=datetime.now(UTC),
    )
    job = items[0]["Put"]["Item"]
    assert job["worker_expected"] == {"BOOL": is_test}
    pointers = [
        i for i in items if i.get("Put", {}).get("Item", {}).get("PK") == s(judge_job.QUEUE_PK)
    ]
    assert len(pointers) == (1 if is_test else 0)
    monkeypatch.setattr(get_settings(), "judge_enqueue_test_only", False)
    opened = judge_job.freeze_items(
        participants[0],
        session.sid,
        meta,
        manifest_sha256="a" * 64,
        evidence_sha256="b" * 64,
        chapters=2,
        frozen_at=datetime.now(UTC),
    )
    assert opened[0]["Put"]["Item"]["worker_expected"] == {"BOOL": True}


def test_v7_is_refused_in_the_pilot_even_in_preview(client, monkeypatch, participants):
    monkeypatch.setattr(get_settings(), "app_env", "pilot")
    monkeypatch.setattr(get_settings(), "origin_verify_header", "isolated-test-origin")
    monkeypatch.setattr(get_settings(), "judge_standard_pilot_enabled", True)
    client.headers["x-origin-verify"] = "isolated-test-origin"
    preview = {"Referer": "https://pilot.example/p/junhyun-review/test/"}
    for headers in ({}, preview):
        refused = client.post("/api/v1/sessions", json=create_body(), headers=headers)
        assert refused.status_code == 400, refused.text
        assert refused.json()["error"]["details"]["rule"] == "judge_disabled"
        kept = client.post(
            "/api/v1/sessions", json=create_body(INDEPENDENT_JUDGE_UI_VERSION), headers=headers
        )
        assert kept.status_code == 200, kept.text


def test_v7_needs_the_disclosure_switch(client, monkeypatch, participants):
    monkeypatch.setattr(get_settings(), "judge_disclosure_enabled", False)
    refused = client.post("/api/v1/sessions", json=create_body())
    assert refused.json()["error"]["details"]["rule"] == "judge_disabled"


# --- the JOB in the freeze transaction ---------------------------------------------------


@pytest.mark.parametrize("enqueue", [False, True], ids=["worker-disabled", "worker-expected"])
def test_freeze_writes_one_job_and_a_pointer_only_when_enqueued(
    client, monkeypatch, participants, enqueue
):
    monkeypatch.setattr(get_settings(), "judge_enqueue_enabled", enqueue)
    monkeypatch.setattr(get_settings(), "judge_deadline_sec", 240)
    session, manifest = v7_session(client, monkeypatch)
    member = participants[0]
    before = datetime.now(UTC)
    frozen = freeze(client, session, manifest)
    job = get_job(member, session.sid)
    assert job is not None
    meta = get_item(member, meta_sk(session.sid))
    job_key, run_id = job_identity(
        member, session.sid, frozen["manifest_sha256"], "c" * 64, opt_s(meta, "final_doc_sha256")
    )
    assert {k: list(v.values())[0] for k, v in job.items()} == {
        "PK": f"JW#{member}#{session.sid}",
        "SK": "JOB",
        "member": member,
        "sid": session.sid,
        "state": "queued",
        "worker_expected": enqueue,
        "job_key": job_key,
        "run_id": run_id,
        "method": "judge-v1-2x2",
        "manifest_sha256": frozen["manifest_sha256"],
        "evidence_sha256": "c" * 64,
        "final_doc_sha256": opt_s(meta, "final_doc_sha256"),
        "frozen_at": job["frozen_at"]["S"],
        "deadline_at": job["deadline_at"]["S"],
        "deadline_sec": "240",
        "deadline_policy": "frozen-plus-fixed-v1",
        "chapters": str(len(manifest["chapters"])),
        "attempts": "0",
        "handoffs": "0",
        "lease_epoch": "0",
        "created_at": job["frozen_at"]["S"],
        "server_git_sha": "",
    }
    assert run_id == "jw-" + job_key[:24]
    frozen_at = datetime.fromisoformat(job["frozen_at"]["S"])
    assert before - timedelta(seconds=1) <= frozen_at <= datetime.now(UTC)
    assert job["deadline_at"]["S"] == iso(frozen_at + timedelta(seconds=240))
    # The manifest and the JOB come from one freeze time.
    manifest_item = get_item(member, f"S#{session.sid}#CHAPTER#MANIFEST")
    assert opt_s(manifest_item, "created_at") == job["frozen_at"]["S"]
    pointers = queue_items(session.sid)
    if enqueue:
        assert [p["SK"]["S"] for p in pointers] == [f"{job['deadline_at']['S']}#{session.sid}"]
        assert pointers[0]["member"]["S"] == member
    else:
        assert pointers == []
    assert [i["SK"]["S"] for i in jw_items(member, session.sid)] == ["JOB"]


def test_a_retried_freeze_keeps_the_first_job(client, monkeypatch, participants):
    monkeypatch.setattr(get_settings(), "judge_enqueue_enabled", True)
    session, manifest = v7_session(client, monkeypatch)
    first = freeze(client, session, manifest)
    job = get_job(participants[0], session.sid)
    assert freeze(client, session, manifest) == first
    assert get_job(participants[0], session.sid) == job
    assert len(queue_items(session.sid)) == 1


def test_concurrent_freezes_write_exactly_one_job(client, monkeypatch, participants):
    monkeypatch.setattr(get_settings(), "judge_enqueue_enabled", True)
    session, manifest = v7_session(client, monkeypatch)
    body = freeze_body(manifest)
    with ThreadPoolExecutor(max_workers=6) as pool:
        codes = list(
            pool.map(
                lambda _: client.post(f"{session.url}/chapters", json=body).status_code, range(6)
            )
        )
    assert set(codes) <= {200, 503} and 200 in codes, codes
    assert client.post(f"{session.url}/chapters", json=body).status_code == 200
    assert [i["SK"]["S"] for i in jw_items(participants[0], session.sid)] == ["JOB"]
    pointers = queue_items(session.sid)
    assert len(pointers) == 1
    assert pointers[0]["SK"]["S"].startswith(
        get_job(participants[0], session.sid)["deadline_at"]["S"]
    )


def test_no_job_for_v6_or_other_sessions(client, monkeypatch, participants):
    session, manifest = v7_session(client, monkeypatch, ui=INDEPENDENT_JUDGE_UI_VERSION)
    frozen = freeze(client, session, manifest)
    assert jw_items(participants[0], session.sid) == []
    assert queue_items(session.sid) == []
    review_all(client, session, manifest, frozen)
    assert client.get(f"{session.url}/metrics").status_code == 200
    gone = client.post(f"{session.url}/judge-preparation", json={})
    assert (gone.status_code, gone.json()["error"]["code"]) == (409, "wrong_protocol")


# --- POST /judge-preparation and the /metrics gate -----------------------------------------


def test_preparation_waits_then_done_and_metrics_follows(client, monkeypatch, participants):
    session, _manifest, _frozen = ready_to_wait(client, monkeypatch)
    member = participants[0]
    deadline = get_job(member, session.sid)["deadline_at"]["S"]
    url = f"{session.url}/judge-preparation"
    first = client.post(url, json={})
    assert first.status_code == 200
    assert first.json() == {"status": "waiting", "deadline_at": deadline, "progress_percent": 0}
    blocked = client.get(f"{session.url}/metrics")
    assert blocked.status_code == 409
    assert blocked.json()["error"] == {
        "code": "judge_preparing",
        "message": "the Judge preparation is still running",
        "details": {},
    }
    assert opt_s(get_item(member, meta_sk(session.sid)), "status") == "pre_done"
    # GET /sessions/{sid} keeps the unchanged gate: the reviews unlocked it.
    assert client.get(session.url).json()["results_locked_by"] == []
    wait = get_item(member, wait_sk(session.sid))
    started = opt_s(wait, "wait_started_at")
    assert opt_s(wait, "first_status") == "waiting" and "end_status" not in wait
    assert client.post(url, json={}).json() == first.json()
    assert opt_s(get_item(member, wait_sk(session.sid)), "wait_started_at") == started

    after = later(301)
    at(monkeypatch, after)
    done = client.post(url, json={})
    assert done.status_code == 200 and done.content == b'{"status":"done"}'
    job = get_job(member, session.sid)
    assert (job["state"]["S"], job["end_reason"]["S"]) == ("closed", "worker_disabled")
    wait = get_item(member, wait_sk(session.sid))
    assert {k: opt_s(wait, k) for k in wait if k not in ("PK", "SK")} == {
        "wait_started_at": started,
        "first_status": "waiting",
        "deadline_at": deadline,
        "wait_ended_at": iso(after),
        "end_status": "closed",
        "close_reason": "worker_disabled",
    }
    at(monkeypatch, later(900))
    assert client.post(url, json={}).json() == {"status": "done"}
    assert opt_s(get_item(member, wait_sk(session.sid)), "wait_ended_at") == iso(after)
    assert client.get(f"{session.url}/metrics").status_code == 200
    assert client.post(url, json={}).json() == {"status": "done"}  # revealed


def test_metrics_settles_the_deadline_itself(client, monkeypatch, participants):
    monkeypatch.setattr(get_settings(), "judge_enqueue_enabled", True)
    session, _manifest, _frozen = ready_to_wait(client, monkeypatch)
    assert len(queue_items(session.sid)) == 1
    at(monkeypatch, later(301))
    assert client.get(f"{session.url}/metrics").status_code == 200
    job = get_job(participants[0], session.sid)
    assert (job["state"]["S"], job["end_reason"]["S"]) == ("closed", "deadline")
    assert queue_items(session.sid) == []  # the close deletes the pointer
    assert get_item(participants[0], wait_sk(session.sid)) is None  # only the prep API writes it


def test_metrics_ends_a_wait_that_prep_started(client, monkeypatch, participants):
    """Review fix: a wait started by prep and revealed through GET /metrics (another tab) kept
    only wait_started_at; prep after the reveal answers done without writing."""
    session, _manifest, _frozen = ready_to_wait(client, monkeypatch)
    member = participants[0]
    assert client.post(f"{session.url}/judge-preparation", json={}).json()["status"] == "waiting"
    assert client.get(f"{session.url}/metrics").status_code == 409  # still waiting: no end
    assert "end_status" not in get_item(member, wait_sk(session.sid))
    after = later(301)
    at(monkeypatch, after)
    assert client.get(f"{session.url}/metrics").status_code == 200
    wait = get_item(member, wait_sk(session.sid))
    assert (opt_s(wait, "wait_ended_at"), opt_s(wait, "end_status")) == (iso(after), "closed")
    assert opt_s(wait, "close_reason") == "worker_disabled"
    at(monkeypatch, later(900))
    assert client.post(f"{session.url}/judge-preparation", json={}).json() == {"status": "done"}
    assert opt_s(get_item(member, wait_sk(session.sid)), "wait_ended_at") == iso(after)


def test_a_stale_waiting_write_never_follows_the_end(client, monkeypatch, participants):
    """Review fix: two prep requests race; the one that read "waiting" writes after the other
    recorded the end. The start must not land after the end."""
    session, _manifest, _frozen = ready_to_wait(client, monkeypatch)
    member, sid = participants[0], session.sid
    waiting = settle_job(member, sid)
    assert waiting.waiting
    end = later(301)
    at(monkeypatch, end)
    record_wait(member, sid, settle_job(member, sid), end)
    record_wait(member, sid, waiting, end + timedelta(seconds=1))
    wait = get_item(member, wait_sk(sid))
    assert "wait_started_at" not in wait
    assert (opt_s(wait, "first_status"), opt_s(wait, "wait_ended_at")) == ("done", iso(end))


def test_preparation_rules(client, monkeypatch, participants):
    session, manifest = v7_session(client, monkeypatch)
    url = f"{session.url}/judge-preparation"
    locked = client.post(url, json={})
    assert locked.status_code == 409
    assert locked.json()["error"]["code"] == "review_required"
    assert locked.json()["error"]["details"] == {"locked_by": ["chapter_review"]}
    frozen = freeze(client, session, manifest)
    assert client.post(url, json={}).json()["error"]["details"] == {"locked_by": ["chapter_review"]}
    review_all(client, session, manifest, frozen)
    assert client.post(url, json={"extra": 1}).status_code == 400
    foreign = _client("dev-member2").post(url, json={})
    assert foreign.status_code == 404
    assert client.post(url, json={}).json()["status"] == "waiting"


def test_preparation_before_pre_is_review_required(client, monkeypatch, participants):
    created = client.post("/api/v1/sessions", json=create_body())
    sid = created.json()["session_id"]
    early = client.post(f"/api/v1/sessions/{sid}/judge-preparation", json={})
    assert early.status_code == 409
    assert early.json()["error"]["details"] == {"locked_by": ["chapter_review"]}


def test_other_sessions_get_wrong_protocol(client, session_id):
    response = client.post(f"/api/v1/sessions/{session_id}/judge-preparation", json={})
    assert (response.status_code, response.json()["error"]["code"]) == (409, "wrong_protocol")


def test_a_and_b_get_the_same_bytes(monkeypatch, participants):
    fixed = datetime.now(UTC).replace(microsecond=0)
    monkeypatch.setattr("app.routes.chapters.now_dt", lambda: fixed)
    responses = {}
    for token, arm in (("dev-member1", "A"), ("dev-member2", "B")):
        client = _client(token)
        session, _manifest, _frozen = ready_to_wait(client, monkeypatch, arm)
        meta = get_item(participants[0 if arm == "A" else 1], meta_sk(session.sid))
        assert opt_s(meta, "judge_arm") == arm
        url = f"{session.url}/judge-preparation"
        at(monkeypatch, fixed + timedelta(seconds=10))
        waiting = client.post(url, json={})
        metrics = client.get(f"{session.url}/metrics")
        at(monkeypatch, fixed + timedelta(seconds=301))
        done = client.post(url, json={})
        responses[arm] = (waiting.content, metrics.status_code, metrics.content, done.content)
        at(monkeypatch, datetime.now(UTC))
    assert responses["A"] == responses["B"]
    assert (
        responses["A"][0]
        == json.dumps(
            {
                "status": "waiting",
                "deadline_at": iso(fixed + timedelta(seconds=300)),
                "progress_percent": 0,
            },
            separators=(",", ":"),
        ).encode()
    )


def test_a_settle_conflict_is_retry_later(client, monkeypatch, participants):
    session, _manifest, _frozen = ready_to_wait(client, monkeypatch)

    def busy(*_args, **_kwargs):
        raise JobConflict

    monkeypatch.setattr("app.judge_job.settle_job", busy)
    for response in (
        client.post(f"{session.url}/judge-preparation", json={}),
        client.get(f"{session.url}/metrics"),
    ):
        assert (response.status_code, response.json()["error"]["code"]) == (503, "retry_later")
    assert get_item(participants[0], wait_sk(session.sid)) is None


def test_a_transaction_conflict_in_the_close_raises_job_conflict(client, monkeypatch, participants):
    session, _manifest, _frozen = ready_to_wait(client, monkeypatch)
    real = get_client().transact_write_items

    def conflicted(**kwargs):
        raise ClientError(
            {
                "Error": {"Code": "TransactionCanceledException", "Message": "x"},
                "CancellationReasons": [{"Code": "TransactionConflict"}],
            },
            "TransactWriteItems",
        )

    monkeypatch.setattr(get_client(), "transact_write_items", conflicted)
    with pytest.raises(JobConflict):
        settle_job(participants[0], session.sid, later(400))
    monkeypatch.setattr(get_client(), "transact_write_items", real)
    assert get_job(participants[0], session.sid)["state"]["S"] == "queued"


# --- worker-side conditional writes (built in app/judge_job.py, sent by the worker) ---------


def _claim(member, sid, kind, me, now, **kw):
    return get_client().update_item(
        **claim_request(member, sid, kind, me=me, now=now, authorization_id="test-auth", **kw)
    )["Attributes"]


def _result_item(member, sid, manifest, frozen):
    entry = synthetic_publication(member, sid, manifest, frozen)
    projection = entry["projection"]
    return {
        **key(member, result_sk(sid)),
        "projection": s(json.dumps(projection, ensure_ascii=False)),
        "projection_sha256": s(json_sha256(projection)),
        "run_id": s("jw-test"),
        "published_at": s(iso(datetime.now(UTC))),
        "source_sha256": s("a" * 64),
    }, entry


def _cancelled(exc_info) -> list[str]:
    return cancel_codes(exc_info.value)


def test_publish_first_wins_over_a_later_settle(client, monkeypatch, participants):
    monkeypatch.setattr(get_settings(), "judge_enqueue_enabled", True)
    session, manifest, frozen = ready_to_wait(client, monkeypatch, "B")
    member, sid = participants[0], session.sid
    now = datetime.now(UTC)
    job = _claim(member, sid, "first", "task-1/p", now)
    assert (job["state"]["S"], job["attempts"]["N"], job["lease_epoch"]["N"]) == (
        "running",
        "1",
        "1",
    )
    result, _entry = _result_item(member, sid, manifest, frozen)
    get_client().transact_write_items(
        TransactItems=publish_transaction(
            job,
            me="task-1/p",
            epoch=1,
            now=now,
            result_item=result,
            result_sha256=result["projection_sha256"]["S"],
            end_reason="partial",
        )
    )
    assert queue_items(sid) == []
    view = settle_job(member, sid, later(400))
    assert view == JobView("published", job["deadline_at"]["S"], "partial")
    assert get_job(member, sid)["state"]["S"] == "published"
    at(monkeypatch, later(400))
    assert client.post(f"{session.url}/judge-preparation", json={}).json() == {"status": "done"}
    wait = get_item(member, wait_sk(sid))
    assert (opt_s(wait, "end_status"), "close_reason" in wait) == ("ready", False)
    assert client.get(f"{session.url}/metrics").status_code == 200
    shown = client.get(f"{session.url}/judge-results").json()
    assert (shown["arm"], shown["status"]) == ("B", "available")
    # The manual CLI never publishes a worker-managed session.
    _result, entry = _result_item(member, sid, manifest, frozen)
    with pytest.raises(ValueError, match="worker-managed"):
        publish(entry, "a" * 64)


def test_settle_first_wins_over_a_later_publish(client, monkeypatch, participants):
    monkeypatch.setattr(get_settings(), "judge_enqueue_enabled", True)
    session, manifest, frozen = ready_to_wait(client, monkeypatch, "B")
    member, sid = participants[0], session.sid
    now = datetime.now(UTC)
    job = _claim(member, sid, "first", "task-1/p", now)
    deadline = datetime.fromisoformat(job["deadline_at"]["S"])
    closed = settle_job(member, sid, deadline)  # exactly at the deadline: closed
    assert closed == JobView("closed", job["deadline_at"]["S"], "deadline")
    assert queue_items(sid) == []
    result, _entry = _result_item(member, sid, manifest, frozen)
    with pytest.raises(ClientError) as failed:
        get_client().transact_write_items(
            TransactItems=publish_transaction(
                job,
                me="task-1/p",
                epoch=1,
                now=now,  # even a worker whose clock says "before the deadline"
                result_item=result,
                result_sha256="r" * 64,
                end_reason="complete",
            )
        )
    assert _cancelled(failed)[0] == "ConditionalCheckFailed"
    assert get_item(member, result_sk(sid)) is None
    # A heartbeat or a new claim on a closed JOB fails too: no new paid call starts.
    with pytest.raises(get_client().exceptions.ConditionalCheckFailedException):
        get_client().update_item(**heartbeat_request(member, sid, me="task-1/p", epoch=1, now=now))
    with pytest.raises(get_client().exceptions.ConditionalCheckFailedException):
        _claim(member, sid, "expired", "task-2/p", now + timedelta(seconds=200))


def test_fencing_claims_and_handoffs(client, monkeypatch, participants):
    monkeypatch.setattr(get_settings(), "judge_enqueue_enabled", True)
    monkeypatch.setattr(get_settings(), "judge_deadline_sec", 1000)
    session, _manifest, _frozen = ready_to_wait(client, monkeypatch)
    member, sid = participants[0], session.sid
    t0 = datetime.now(UTC)
    db = get_client()
    ccf = db.exceptions.ConditionalCheckFailedException
    _claim(member, sid, "first", "w1", t0)
    with pytest.raises(ccf):  # only once
        _claim(member, sid, "first", "w2", t0)
    with pytest.raises(ccf):  # lease still valid
        _claim(member, sid, "expired", "w2", t0 + timedelta(seconds=60))
    with pytest.raises(ccf):  # wrong epoch
        db.update_item(**heartbeat_request(member, sid, me="w1", epoch=2, now=t0))
    db.update_item(**heartbeat_request(member, sid, me="w1", epoch=1, now=t0))
    # Clean release -> claim (b): handoffs + 1, attempts unchanged.
    db.update_item(**release_request(member, sid, me="w1", epoch=1, now=t0))
    job = _claim(member, sid, "released", "w2", t0 + timedelta(seconds=1))
    assert (job["attempts"]["N"], job["handoffs"]["N"], job["lease_epoch"]["N"]) == ("1", "1", "2")
    assert job["released"]["BOOL"] is False
    with pytest.raises(ccf):  # the old owner is fenced off
        db.update_item(**heartbeat_request(member, sid, me="w1", epoch=1, now=t0))
    # Lease expiry -> claim (c): attempts + 1.
    job = _claim(member, sid, "expired", "w3", t0 + timedelta(seconds=125))
    assert (job["attempts"]["N"], job["lease_epoch"]["N"], job["lease_owner"]["S"]) == (
        "2",
        "3",
        "w3",
    )
    # No claim once fewer than 80 s are left before the deadline.
    deadline = datetime.fromisoformat(job["deadline_at"]["S"])
    with pytest.raises(ccf):
        _claim(member, sid, "expired", "w4", deadline - timedelta(seconds=79))
    # MAX_ATTEMPTS: the third claim is the last.
    _claim(member, sid, "expired", "w4", t0 + timedelta(seconds=126 + 120))
    with pytest.raises(ccf):
        _claim(member, sid, "expired", "w5", t0 + timedelta(seconds=127 + 240))


def test_a_clean_release_is_claimed_only_by_a_handoff(client, monkeypatch, participants):
    """Review fix: lease_until=now after a release made (c) succeed and left released=true, so a
    third worker could take the lease over with (b) a second later."""
    monkeypatch.setattr(get_settings(), "judge_enqueue_enabled", True)
    monkeypatch.setattr(get_settings(), "judge_deadline_sec", 1000)
    session, _manifest, _frozen = ready_to_wait(client, monkeypatch)
    member, sid = participants[0], session.sid
    t0 = datetime.now(UTC)
    db = get_client()
    ccf = db.exceptions.ConditionalCheckFailedException
    job = _claim(member, sid, "first", "w1", t0)
    assert job["released"]["BOOL"] is False
    db.update_item(**release_request(member, sid, me="w1", epoch=1, now=t0))
    with pytest.raises(ccf):  # a released lease is not an expired one
        _claim(member, sid, "expired", "w2", t0 + timedelta(seconds=1))
    job = _claim(member, sid, "released", "w2", t0 + timedelta(seconds=1))
    assert (job["attempts"]["N"], job["handoffs"]["N"], job["lease_epoch"]["N"]) == ("1", "1", "2")
    with pytest.raises(ccf):  # the hand-off is taken once
        _claim(member, sid, "released", "w3", t0 + timedelta(seconds=2))
    # After the new lease expires, (c) leaves released=false: no (b) right behind it.
    job = _claim(member, sid, "expired", "w3", t0 + timedelta(seconds=200))
    assert (job["attempts"]["N"], job["lease_epoch"]["N"], job["released"]["BOOL"]) == (
        "2",
        "3",
        False,
    )
    with pytest.raises(ccf):
        _claim(member, sid, "released", "w4", t0 + timedelta(seconds=201))
    db.update_item(
        **heartbeat_request(member, sid, me="w3", epoch=3, now=t0 + timedelta(seconds=202))
    )


def test_a_disabled_worker_never_claims(client, monkeypatch, participants):
    session, _manifest, _frozen = ready_to_wait(client, monkeypatch)
    with pytest.raises(get_client().exceptions.ConditionalCheckFailedException):
        _claim(participants[0], session.sid, "first", "w1", datetime.now(UTC))


def test_worker_item_layout():
    assert job_item_key("user1", "sid-1") == {"PK": {"S": "JW#user1#sid-1"}, "SK": {"S": "JOB"}}
    assert attempt_item_key("user1", "sid-1", 7)["SK"] == {"S": "ATTEMPT#0007"}
    assert call_item_key("user1", "sid-1", "run:C01", "deepseek", 2, 1)["SK"] == {
        "S": "CALL#run:C01#deepseek#2#1"
    }
    assert queue_item_key("2026-12-01T00:00:00.000Z", "sid-1") == {
        "PK": {"S": "JUDGEQ#study"},
        "SK": {"S": "2026-12-01T00:00:00.000Z#sid-1"},
    }
    assert control_item_key() == {"PK": {"S": "JUDGECTL#study"}, "SK": {"S": "CONTROL"}}
    assert wait_sk("sid-1") == "S#sid-1#JUDGE#WAIT"
    for bad in (("nova", 3, 1), ("claude", 1, 1), ("nova", 1, 0), ("nova", 1, SLOT_MAX_TRIES + 1)):
        with pytest.raises(ValueError):
            call_item_key("user1", "sid-1", "run:C01", *bad)
    with pytest.raises(ValueError):
        call_item_key("user1", "sid-1", "a#b", "nova", 1, 1)
    with pytest.raises(ValueError):
        attempt_item_key("user1", "sid-1", 0)
    assert job_identity("m", "s", "a", "b", "c") == job_identity("m", "s", "a", "b", "c")
    assert job_identity("m", "s", "a", "b", "c") != job_identity("m", "s", "a", "b", "d")
    assert set(CLOSE_REASONS) <= set(judge_job.END_REASONS)


def test_settle_without_a_job_is_not_enqueued():
    assert settle_job("nobody", str(uuid4())) == JobView("not_enqueued")
    assert JobView("not_enqueued").participant() == {"status": "done"}
    assert JobView("closed", "x", "deadline").participant() == {"status": "done"}
    assert JobView("waiting", "x", chapters=3, validated=1).participant() == {
        "status": "waiting",
        "deadline_at": "x",
        "progress_percent": 25,
    }
    with pytest.raises(ValueError):  # a waiting answer always carries progress
        JobView("waiting", "x").participant()


# --- export -------------------------------------------------------------------------------


def test_export_adds_worker_file_and_wait_for_v7_only(client, monkeypatch, participants, tmp_path):
    session, _manifest, _frozen = ready_to_wait(client, monkeypatch)
    member = participants[0]
    client.post(f"{session.url}/judge-preparation", json={})
    other, other_manifest = v7_session(
        _client("dev-member2"), monkeypatch, ui=INDEPENDENT_JUDGE_UI_VERSION
    )
    freeze(_client("dev-member2"), other, other_manifest)
    files = export(tmp_path)
    worker = json.loads((tmp_path / member / session.sid / "judge_worker.json").read_text())
    assert worker["job"]["SK"] == "JOB" and worker["job"]["state"] == "queued"
    assert worker["attempts"] == [] and worker["calls"] == []
    disclosure = json.loads((tmp_path / member / session.sid / "judge_disclosure.json").read_text())
    assert disclosure["WAIT"]["first_status"] == "waiting"
    assert f"{member}/{session.sid}/judge_worker.json" in files
    v6 = tmp_path / participants[1] / other.sid
    assert not (v6 / "judge_worker.json").exists()
    assert "WAIT" not in json.loads((v6 / "judge_disclosure.json").read_text())


def test_export_leaves_out_a_raw_answer_on_worker_items(
    client, monkeypatch, participants, tmp_path
):
    session, _manifest, _frozen = ready_to_wait(client, monkeypatch)
    member, sid = participants[0], session.sid
    call = {
        **call_item_key(member, sid, "run:C01", "nova", 1, 1),
        "status": s("succeeded"),
        "raw_response_sha256": s("d" * 64),
        "raw_response": s("model text"),
    }
    get_client().put_item(TableName=table(), Item=call)
    get_client().put_item(
        TableName=table(),
        Item={**attempt_item_key(member, sid, 1), "outcome": s("published")},
    )
    export(tmp_path)
    worker = json.loads((tmp_path / member / sid / "judge_worker.json").read_text())
    assert [c["SK"] for c in worker["calls"]] == ["CALL#run:C01#nova#1#1"]
    assert "raw_response" not in worker["calls"][0]
    assert worker["calls"][0]["raw_response_sha256"] == "d" * 64
    assert [a["SK"] for a in worker["attempts"]] == ["ATTEMPT#0001"]
    for item in (call, attempt_item_key(member, sid, 1)):
        get_client().delete_item(TableName=table(), Key={"PK": item["PK"], "SK": item["SK"]})


# --- progress (D05) and the extra round (D02) --------------------------------------------------

# (C, N) -> round(100*C/(N+1)) with halves up, capped at 99. The SDK mock's judgeProgressPercent
# test (judge-wait.test.ts) checks the same table.
PROGRESS_TABLE = [
    (0, 1, 0),
    (1, 1, 50),
    (1, 2, 33),
    (2, 2, 67),
    (1, 3, 25),
    (3, 3, 75),
    (1, 7, 13),  # 12.5 -> 13 (Python round() would say 12)
    (5, 7, 63),  # 62.5 -> 63
    (9, 3, 75),  # C is clamped to N
    (199, 199, 99),  # 99.5 would round to 100: capped, 100 only with done
]


@pytest.mark.parametrize(("c", "n", "expected"), PROGRESS_TABLE)
def test_progress_percent_formula(c, n, expected):
    assert progress_percent(c, n) == expected


def test_progress_needs_a_chapter():
    with pytest.raises(ValueError):
        progress_percent(0, 0)


def _unit(manifest, i: int) -> str:
    return f"U:{'e' * 64}:{manifest['chapters'][i]['chapter_id']}"


def _start(member, sid, unit, model, repeat, try_, round_, *, me, epoch, now):
    get_client().transact_write_items(
        TransactItems=call_start_items(
            member,
            sid,
            unit,
            model,
            repeat,
            try_,
            round_,
            me=me,
            epoch=epoch,
            now=now,
            attempt_id=f"icid-{unit}-{model}-{repeat}:{try_}",
            independent_call_id=f"icid-{unit}-{model}-{repeat}",
            packet_sha256="f" * 64,
            reserved_usd="0.0123",
        )
    )


def _finish(member, sid, unit, model, repeat, try_, status, *, me, epoch, now, **fields):
    get_client().transact_write_items(
        TransactItems=call_finish_items(
            member,
            sid,
            unit,
            model,
            repeat,
            try_,
            me=me,
            epoch=epoch,
            now=now,
            status=status,
            fields={k: s(v) for k, v in fields.items()},
        )
    )


def _call_items(member, sid) -> list[dict]:
    return [i for i in jw_items(member, sid) if i["SK"]["S"].startswith("CALL#")]


def test_progress_counts_units_with_a_validated_call(client, monkeypatch, participants):
    monkeypatch.setattr(get_settings(), "judge_enqueue_enabled", True)
    monkeypatch.setattr(get_settings(), "judge_deadline_sec", 1000)
    session, manifest, _frozen = ready_to_wait(client, monkeypatch)
    member, sid = participants[0], session.sid
    chapters = len(manifest["chapters"])
    assert chapters >= 2
    url = f"{session.url}/judge-preparation"

    def progress():
        body = client.post(url, json={}).json()
        assert list(body) == ["status", "deadline_at", "progress_percent"]
        return body["progress_percent"]

    assert progress() == 0
    t0 = datetime.now(UTC)
    _claim(member, sid, "first", "w1", t0)
    u1, u2 = _unit(manifest, 0), _unit(manifest, 1)
    w = {"me": "w1", "epoch": 1, "now": t0}
    _start(member, sid, u1, "nova", 1, 1, "initial", **w)
    assert progress() == 0  # started is not validated
    _finish(member, sid, u1, "nova", 1, 1, "succeeded", judgment='{"sealed":1}', **w)
    assert progress() == progress_percent(1, chapters)
    _start(member, sid, u1, "deepseek", 1, 1, "initial", **w)
    _finish(member, sid, u1, "deepseek", 1, 1, "succeeded", judgment='{"sealed":2}', **w)
    assert progress() == progress_percent(1, chapters)  # a unit counts once
    _start(member, sid, u2, "nova", 1, 1, "initial", **w)
    _finish(member, sid, u2, "nova", 1, 1, "invalid_response", error="citation", **w)
    assert progress() == progress_percent(1, chapters)  # invalid answers never count
    # A finish after the lease was lost becomes late_after_lease_loss, never validated.
    _start(member, sid, u2, "deepseek", 1, 1, "initial", **w)
    _claim(member, sid, "expired", "w2", t0 + timedelta(seconds=125))
    with pytest.raises(ClientError) as lost:
        _finish(member, sid, u2, "deepseek", 1, 1, "succeeded", judgment="{}", **w)
    assert _cancelled(lost)[0] == "ConditionalCheckFailed"
    get_client().update_item(
        **call_late_request(member, sid, u2, "deepseek", 1, 1, epoch=1, now=t0, fields={})
    )
    late = get_item_by_key(call_item_key(member, sid, u2, "deepseek", 1, 1))
    assert late["status"] == s(judge_job.LATE_STATUS)
    assert progress() == progress_percent(1, chapters)
    # A late write never turns an ended (validated) CALL back: C never goes down.
    with pytest.raises(ClientError):
        get_client().update_item(
            **call_late_request(member, sid, u1, "nova", 1, 1, epoch=1, now=t0)
        )
    assert progress() == progress_percent(1, chapters)
    # The new owner validates the second unit with the slot's next try.
    w2 = {"me": "w2", "epoch": 2, "now": t0 + timedelta(seconds=126)}
    _start(member, sid, u2, "deepseek", 1, 2, "initial", **w2)
    _finish(member, sid, u2, "deepseek", 1, 2, "succeeded", judgment='{"sealed":3}', **w2)
    assert progress() == progress_percent(2, chapters)
    assert participant_answer(member, sid, settle_job(member, sid))["progress_percent"] == (
        progress_percent(2, chapters)
    )
    # C is JOB.validated_units, written with each validated CALL; the CALL audit Query agrees.
    assert set(get_job(member, sid)["validated_units"]["SS"]) == {u1, u2}
    assert validated_units(member, sid) == {u1, u2}
    # The WAIT start is written once, not on every poll.
    wait = get_item(member, wait_sk(sid))
    assert wait is not None and "wait_started_at" in wait
    db = get_client()
    writes: list[dict] = []
    real = db.update_item
    db.update_item = lambda **kwargs: writes.append(kwargs) or real(**kwargs)
    try:
        progress()
    finally:
        del db.update_item
    assert writes == []
    # done carries no progress (the client shows 100).
    at(monkeypatch, later(1001))
    assert client.post(url, json={}).content == b'{"status":"done"}'


def test_call_writes_keep_try_round_and_fencing(client, monkeypatch, participants):
    monkeypatch.setattr(get_settings(), "judge_enqueue_enabled", True)
    monkeypatch.setattr(get_settings(), "judge_deadline_sec", 1000)
    session, manifest, _frozen = ready_to_wait(client, monkeypatch)
    member, sid = participants[0], session.sid
    t0 = datetime.now(UTC)
    _claim(member, sid, "first", "w1", t0)
    unit = _unit(manifest, 0)
    w = {"me": "w1", "epoch": 1, "now": t0}
    _start(member, sid, unit, "nova", 2, 1, "initial", **w)
    with pytest.raises(ClientError) as twice:  # one CALL per (slot, try)
        _start(member, sid, unit, "nova", 2, 1, "initial", **w)
    assert _cancelled(twice)[1] == "ConditionalCheckFailed"
    with pytest.raises(ClientError) as stale:  # another epoch cannot finish it
        _finish(member, sid, unit, "nova", 2, 1, "failed", me="w1", epoch=2, now=t0)
    assert _cancelled(stale)[0] == "ConditionalCheckFailed"
    _finish(member, sid, unit, "nova", 2, 1, "invalid_response", error="schema", **w)
    with pytest.raises(ClientError):  # finished once
        _finish(member, sid, unit, "nova", 2, 1, "failed", **w)
    # Extra round: the slot's second try, recorded as round "extra".
    _start(member, sid, unit, "nova", 2, 2, "extra", **w)
    call = get_item_by_key(call_item_key(member, sid, unit, "nova", 2, 2))
    assert {k: call[k] for k in ("round", "status", "try", "unit_id", "attempt_epoch")} == {
        "round": s("extra"),
        "status": s("started"),
        "try": {"N": "2"},
        "unit_id": s(unit),
        "attempt_epoch": {"N": "1"},
    }
    first = get_item_by_key(call_item_key(member, sid, unit, "nova", 2, 1))
    assert first["round"] == s("initial") and first["status"] == s("invalid_response")
    # No new call once fewer than 80 s are left before the deadline.
    deadline = datetime.fromisoformat(get_job(member, sid)["deadline_at"]["S"])
    late = deadline - timedelta(seconds=79)
    get_client().update_item(**heartbeat_request(member, sid, me="w1", epoch=1, now=t0))
    with pytest.raises(ClientError) as cutoff:
        _start(member, sid, unit, "deepseek", 1, 1, "initial", me="w1", epoch=1, now=late)
    assert _cancelled(cutoff)[0] == "ConditionalCheckFailed"
    # Rules that never reach DynamoDB.
    for bad in (
        lambda: call_start_items(member, sid, unit, "nova", 1, 1, "extra", **_ids(w)),
        lambda: call_start_items(member, sid, unit, "nova", 1, 3, "initial", **_ids(w)),
        lambda: call_start_items(member, sid, unit, "nova", 1, 1, "bonus", **_ids(w)),  # type: ignore[arg-type]
        lambda: call_finish_items(member, sid, unit, "nova", 1, 1, status=VALIDATED_STATUS, **w),
        lambda: call_finish_items(member, sid, unit, "nova", 1, 1, status="started", **w),
        lambda: call_finish_items(
            member, sid, unit, "nova", 1, 1, status=judge_job.LATE_STATUS, **w
        ),
        lambda: call_finish_items(
            member, sid, unit, "nova", 1, 1, status="failed", fields={"round": s("x")}, **w
        ),
        *(
            lambda field=field: call_finish_items(
                member, sid, unit, "nova", 1, 1, status="failed", fields={field: s("x")}, **w
            )
            for field in judge_job.CALL_FIXED_FIELDS
        ),
        lambda: call_late_request(
            member, sid, unit, "nova", 1, 1, epoch=1, now=t0, fields={"unit_id": s("x")}
        ),
    ):
        with pytest.raises(ValueError):
            bad()


def _ids(w: dict) -> dict:
    return {
        **w,
        "attempt_id": "a:1",
        "independent_call_id": "a",
        "packet_sha256": "f" * 64,
        "reserved_usd": "0.01",
    }


def get_item_by_key(item_key: dict) -> dict:
    return get_client().get_item(TableName=table(), Key=item_key, ConsistentRead=True)["Item"]


def _call(unit, model, repeat, try_, status, round_="initial", epoch=1) -> dict:
    return {
        **call_item_key("m", "sid", unit, model, repeat, try_),
        "status": s(status),
        "round": s(round_),
        "attempt_epoch": {"N": str(epoch)},
    }


def test_extra_round_slots():
    a, b, c, d = "U:x:C01", "U:x:C02", "U:x:C03", "U:x:C04"
    calls = [
        # a: every initial slot ended without a validated answer. nova/1 used its technical
        # retry, so only the other three get the extra try (invalid answers included).
        _call(a, "nova", 1, 1, "timeout"),
        _call(a, "nova", 1, 2, "failed"),
        _call(a, "nova", 2, 1, "invalid_response"),
        _call(a, "deepseek", 1, 1, "invalid_response"),
        _call(a, "deepseek", 2, 1, "unknown_billing"),
        # b: one validated evaluation -> no extra round.
        _call(b, "nova", 1, 1, "succeeded"),
        _call(b, "nova", 2, 1, "invalid_response"),
        _call(b, "deepseek", 1, 1, "failed"),
        _call(b, "deepseek", 2, 1, "failed"),
        # c: one slot still running in this epoch -> the initial round has not ended.
        _call(c, "nova", 1, 1, "invalid_response"),
        _call(c, "nova", 2, 1, "invalid_response"),
        _call(c, "deepseek", 1, 1, "invalid_response"),
        _call(c, "deepseek", 2, 1, "started"),
        # d: one slot never started -> not yet.
        _call(d, "nova", 1, 1, "failed"),
        _call(d, "nova", 2, 1, "failed"),
        _call(d, "deepseek", 1, 1, "failed"),
    ]
    assert extra_round_slots(calls, [a, b, c, d], 1) == [
        (a, "nova", 2),
        (a, "deepseek", 1),
        (a, "deepseek", 2),
    ]
    # A slot that had its extra call is never called again, whatever it returned.
    after = [*calls, _call(a, "nova", 2, 2, "invalid_response", "extra")]
    assert extra_round_slots(after, [a], 1) == [(a, "deepseek", 1), (a, "deepseek", 2)]
    # An extra answer that validated ends the unit's extra round.
    won = [*calls, _call(a, "nova", 2, 2, VALIDATED_STATUS, "extra")]
    assert extra_round_slots(won, [a], 1) == []
    # Every slot used its technical retry: nothing left to call.
    spent = [
        _call(a, m, r, t, "failed") for m in ("nova", "deepseek") for r in (1, 2) for t in (1, 2)
    ]
    assert extra_round_slots(spent, [a], 1) == []


def test_extra_round_after_a_takeover():
    a = "U:x:C01"
    # Worker 1 died mid-call: nova/1 try 1 stays "started" (epoch 1); worker 2 retried it.
    calls = [
        _call(a, "nova", 1, 1, "started", epoch=1),
        _call(a, "nova", 1, 2, "failed", epoch=2),
        _call(a, "nova", 2, 1, "failed", epoch=1),
        _call(a, "deepseek", 1, 1, "invalid_response", epoch=1),
        _call(a, "deepseek", 2, 1, "timeout", epoch=1),
    ]
    rest = [(a, "nova", 2), (a, "deepseek", 1), (a, "deepseek", 2)]
    assert extra_round_slots(calls, [a], 2) == rest  # abandoned in epoch 1 counts as ended
    assert extra_round_slots(calls, [a], 1) == []  # still running for its own epoch
    # Worker 2 started one extra call and lost the lease: worker 3 finishes the other two.
    cut = [*calls, _call(a, "nova", 2, 2, judge_job.LATE_STATUS, "extra", epoch=2)]
    assert extra_round_slots(cut, [a], 3) == rest[1:]
    # The same, but the extra call is still "started" from epoch 2 when worker 3 asks.
    hung = [*calls, _call(a, "nova", 2, 2, "started", "extra", epoch=2)]
    assert extra_round_slots(hung, [a], 3) == rest[1:]


def test_export_marks_extra_round_calls(client, monkeypatch, participants, tmp_path):
    monkeypatch.setattr(get_settings(), "judge_enqueue_enabled", True)
    monkeypatch.setattr(get_settings(), "judge_deadline_sec", 1000)
    session, manifest, _frozen = ready_to_wait(client, monkeypatch)
    member, sid = participants[0], session.sid
    t0 = datetime.now(UTC)
    _claim(member, sid, "first", "w1", t0)
    unit = _unit(manifest, 0)
    w = {"me": "w1", "epoch": 1, "now": t0}
    _start(member, sid, unit, "deepseek", 1, 1, "initial", **w)
    _finish(member, sid, unit, "deepseek", 1, 1, "invalid_response", error="citation", **w)
    _start(member, sid, unit, "deepseek", 1, 2, "extra", **w)
    _finish(member, sid, unit, "deepseek", 1, 2, VALIDATED_STATUS, judgment='{"sealed":1}', **w)
    export(tmp_path)
    worker = json.loads((tmp_path / member / sid / "judge_worker.json").read_text())
    assert [(c["try"], c["round"], c["status"]) for c in worker["calls"]] == [
        (1, "initial", "invalid_response"),
        (2, "extra", "succeeded"),
    ]
    assert len(_call_items(member, sid)) == 2


def test_scoped_export_v6_v7_both_arms(client, monkeypatch, participants, tmp_path):
    from tests.test_export import assert_scoped_export

    targets = []
    for i, arm in enumerate(("A", "B")):
        member = participants[i]
        browser = client if i == 0 else _client("dev-member2")
        for version in (INDEPENDENT_JUDGE_UI_VERSION, V7):
            session, manifest = v7_session(browser, monkeypatch, arm, ui=version)
            frozen = freeze(browser, session, manifest)
            review_all(browser, session, manifest, frozen)
            if version == V7:
                assert browser.post(f"{session.url}/judge-preparation", json={}).status_code == 200
                db = get_client()
                db.put_item(
                    TableName=table(),
                    Item={**attempt_item_key(member, session.sid, 1), "outcome": s("released")},
                )
                for repeat, status in ((1, "succeeded"), (2, "failed")):
                    db.put_item(
                        TableName=table(),
                        Item={
                            **call_item_key(member, session.sid, "synthetic", "nova", repeat, 1),
                            "status": s(status),
                            "raw_response": s("excluded synthetic body"),
                        },
                    )
            targets.append((member, session.sid, version == V7))
    whole = tmp_path / "whole"
    files = export(whole)
    for member, sid, v7 in targets:
        queries, _ = assert_scoped_export(whole, files, tmp_path / sid, member, sid, monkeypatch)
        jw = [q for q in queries if q["ExpressionAttributeValues"][":pk"]["S"].startswith("JW#")]
        # DynamoDB Local returns LastEvaluatedKey when a page reaches Limit,
        # even after the fourth (last) item. A third Query proves exhaustion.
        assert len(jw) == (3 if v7 else 0)
        if v7:
            assert jw[-1]["ExclusiveStartKey"]["SK"]["S"] == "JOB"
            worker = json.loads((tmp_path / sid / member / sid / "judge_worker.json").read_text())
            assert len(worker["attempts"]) == 1 and len(worker["calls"]) == 2


def test_a_call_blob_reference_is_an_s3_key_under_the_session_prefix():
    """scripts.withdraw_member finds a CALL's blob by a *_s3_key name and deletes only under
    call_blob_prefix, so a CALL end never writes any other reference."""
    member, sid, t0 = "user1", "sid-1", datetime(2026, 1, 1, tzinfo=UTC)
    own = judge_job.call_blob_prefix(member, sid)
    w = {"me": "w1", "epoch": 1, "now": t0}

    def end(fields: dict) -> None:
        call_finish_items(member, sid, "u1", "nova", 1, 1, status="failed", fields=fields, **w)
        call_late_request(member, sid, "u1", "nova", 1, 1, epoch=1, now=t0, fields=fields)

    end({"raw_response_s3_key": s(f"{own}u1.json"), "error_kind": s("x")})
    for bad in (
        {"raw_answer_key": s(f"{own}u1.json")},  # not a *_s3_key name
        {"raw_response_s3_key": s(f"blobs/judge/{member}/other-sid/u1.json")},
        {"raw_response_s3_key": s(f"blobs/judge/{member}0/{sid}/u1.json")},  # user10
        {"raw_response_s3_key": s(f"snapshots/{member}/{sid}/u1.json")},
        {"raw_response_s3_key": s(f"{own}../x.json")},
        {"raw_response_s3_key": s(own)},
        {"raw_response_s3_key": {"N": "1"}},
    ):
        with pytest.raises(ValueError, match="blob reference"):
            end(bad)


# --- the Judge method of a JOB (V1 / B6) ---------------------------------------------------


def test_v1_job_identity_bytes_are_unchanged_and_b6_is_another_job():
    hashes = ("m" * 64, "e" * 64, "d" * 64)
    v1 = job_identity("user1", "sid-1", *hashes)
    # The V1 key as it was before the method switch (canonical JSON, method judge-v1-2x2).
    expected = hashlib.sha256(
        json.dumps(
            {
                "evidence_sha256": "e" * 64,
                "final_doc_sha256": "d" * 64,
                "manifest_sha256": "m" * 64,
                "member": "user1",
                "method": "judge-v1-2x2",
                "sid": "sid-1",
            },
            separators=(",", ":"),
            sort_keys=True,
        ).encode()
    ).hexdigest()
    assert v1 == (expected, "jw-" + expected[:24])
    assert job_identity("user1", "sid-1", *hashes, judge_job.METHOD) == v1
    b6 = job_identity("user1", "sid-1", *hashes, judge_job.METHOD_B6)
    assert b6[0] != v1[0] and b6[1] == "jw-" + b6[0][:24]
    assert judge_job.SUPPORTED_METHODS == JUDGE_METHODS == ("judge-v1-2x2", METHOD_B6)


def test_judge_method_setting_refuses_an_unknown_method(monkeypatch):
    monkeypatch.setenv("JUDGE_METHOD", "judge-b7-2x2")
    with pytest.raises(ValueError, match="JUDGE_METHOD"):
        Settings()
    monkeypatch.setenv("JUDGE_METHOD", METHOD_B6)
    assert Settings().judge_method == METHOD_B6
    monkeypatch.delenv("JUDGE_METHOD")
    assert Settings().judge_method == "judge-v1-2x2"


def test_a_b6_freeze_names_its_method_and_key(client, monkeypatch, participants):
    monkeypatch.setattr(get_settings(), "judge_enqueue_enabled", True)
    monkeypatch.setattr(get_settings(), "judge_method", METHOD_B6)
    session, manifest = v7_session(client, monkeypatch)
    member = participants[0]
    frozen = freeze(client, session, manifest)
    job = get_job(member, session.sid)
    meta = get_item(member, meta_sk(session.sid))
    job_key, run_id = job_identity(
        member,
        session.sid,
        frozen["manifest_sha256"],
        "c" * 64,
        opt_s(meta, "final_doc_sha256"),
        METHOD_B6,
    )
    assert (job["method"]["S"], job["job_key"]["S"], job["run_id"]["S"]) == (
        METHOD_B6,
        job_key,
        run_id,
    )


def test_only_a_b6_call_start_pins_its_wire():
    w = {"me": "w1", "epoch": 1, "now": datetime.now(UTC)}
    v1 = call_start_items("user1", "sid-1", "U:x:C01", "nova", 1, 1, "initial", **_ids(w))
    assert "wire_sha256" not in v1[1]["Put"]["Item"]
    b6 = call_start_items(
        "user1", "sid-1", "U:x:C01", "nova", 1, 1, "initial", **_ids(w), wire_sha256="9" * 64
    )
    assert b6[1]["Put"]["Item"]["wire_sha256"] == s("9" * 64)
    assert {k: v for k, v in b6[1]["Put"]["Item"].items() if k != "wire_sha256"} == v1[1]["Put"][
        "Item"
    ]
    # A finish never rewrites the pinned wire.
    assert "wire_sha256" in judge_job.CALL_FIXED_FIELDS
