"""Chapter-review pilot: real FastAPI/DynamoDB Local integration (existing test fixtures)."""

import uuid

import pytest

from app.hashing import json_sha256, str_sha256
from tests.helpers import Session, doc_of, prov, session_body


@pytest.fixture(autouse=True)
def chapter_buttons(buttons_dir):
    folder = buttons_dir / "junhyun-review"
    folder.mkdir(exist_ok=True)
    (folder / "buttons.yaml").write_bytes((buttons_dir / "_template" / "buttons.yaml").read_bytes())


SEED = {
    "protocol": "keyword-chapter-v1",
    "question": "최근 내 생각을 바꾼 작은 순간은 무엇인가요?",
    "keywords": ["변화"],
    "intent": "경험을 정리합니다",
}


def chapter_setup(client, seed=SEED, pre_claim=None):
    created = client.post(
        "/api/v1/sessions",
        json=session_body(
            variant="junhyun-review",
            review_enabled=True,
            keyword_seed=seed,
            submit_min_chars=400,
            submit_max_chars=700,
        ),
    )
    assert created.status_code == 200, created.text
    sess = Session(client, created.json()["session_id"], str(uuid.uuid4()))
    assert sess.lease().status_code == 200
    sentences = [("가" * 137 + ". "), ("나" * 137 + ". "), ("다" * 138 + ".")]
    text = "".join(sentences)
    mark = {"type": "prov", "attrs": prov()}
    step = {
        "stepType": "replace",
        "from": 1,
        "to": 1,
        "slice": {"content": [{"type": "text", "text": text, "marks": [mark]}]},
    }
    assert (
        sess.send(
            payload={"steps": [step], "chars": {"inserted": len(text), "deleted": 0}}
        ).status_code
        == 200
    )
    doc = doc_of([(text, prov())])
    assert sess.submit(doc, text=text).status_code == 200
    if pre_claim is not None:
        absent = client.post(f"{sess.url}/survey/pre", json={"self_pct": 50, "reason": "처음 판단"})
        assert absent.status_code == 400
    pre_body = {"self_pct": 50, "reason": "처음 판단"}
    if pre_claim is not None:
        pre_body["author_claim"] = pre_claim
    assert client.post(f"{sess.url}/survey/pre", json=pre_body).status_code == 200
    spans = []
    pos = 0
    for segment in sentences:
        spans.append(
            {
                "paragraph_index": 0,
                "start_cp": pos,
                "end_cp": pos + len(segment),
                "from_pm": pos + 1,
                "to_pm": pos + len(segment) + 1,
            }
        )
        pos += len(segment)
    chapters = [
        {
            "chapter_id": f"C{i + 1:02d}",
            "spans": [span],
            "text": segment,
            "text_sha256": str_sha256(segment),
            "length_cp": len(segment),
        }
        for i, (span, segment) in enumerate(zip(spans, sentences, strict=True))
    ]
    manifest = {
        "schema": "chapter-manifest-v1",
        "segmentation_policy": "document-grounded-v1",
        "final_seq": 1,
        "final_doc_sha256": json_sha256(doc),
        "chapters": chapters,
        "covered_cp": len(text),
    }
    return sess, manifest


def rating(chapter_id: str, manifest_sha256: str):
    return {
        "chapter_id": chapter_id,
        "manifest_sha256": manifest_sha256,
        "rubric_version": "chapter-contribution-v1",
        "ratings": {
            "content": "3",
            "structure": "uncertain",
            "expression": "2",
            "word": "not_applicable",
        },
        "ownership": 4,
        "reason": "나의 직접 수정이 주요 근거입니다",
    }


def test_chapter_review_gate_and_immutability(client):
    sess, manifest = chapter_setup(client)
    assert client.get(f"{sess.url}/metrics").status_code == 409
    first = client.post(
        f"{sess.url}/chapters",
        json={
            "manifest": manifest,
            "evidence_sha256": "a" * 64,
            "coverage": {
                "events_expected": 1,
                "events_accounted": 1,
                "ai_requests_expected": 0,
                "ai_requests_accounted": 0,
                "missing_ids": [],
            },
        },
    )
    assert first.status_code == 200, first.text
    digest = first.json()["manifest_sha256"]
    assert digest == json_sha256(manifest)
    assert first.json()["evidence_verified"] is False
    assert client.get(f"{sess.url}/metrics").status_code == 409
    assert (
        client.post(
            f"{sess.url}/chapters",
            json={
                "manifest": manifest,
                "evidence_sha256": "a" * 64,
                "coverage": {
                    "events_expected": 1,
                    "events_accounted": 1,
                    "ai_requests_expected": 0,
                    "ai_requests_accounted": 0,
                    "missing_ids": [],
                },
            },
        ).status_code
        == 200
    )
    for i in range(3):
        body = rating(f"C{i + 1:02d}", digest)
        saved = client.post(f"{sess.url}/chapter-reviews", json=body)
        assert saved.status_code == 200, saved.text
        assert client.post(f"{sess.url}/chapter-reviews", json=body).status_code == 200
        if i < 2:
            assert client.get(f"{sess.url}/metrics").status_code == 409
    assert client.get(f"{sess.url}/chapters").json()["complete"] is True
    different = rating("C01", digest)
    different["ownership"] = 1
    assert client.post(f"{sess.url}/chapter-reviews", json=different).status_code == 409
    assert client.get(f"{sess.url}/metrics").status_code == 200
    assert client.get(f"{sess.url}/chapters").json()["revealed"] is True
    assert client.post(f"{sess.url}/chapter-reviews", json=rating("C03", digest)).status_code == 409


def test_chapter_invalid_manifest_and_coverage(client):
    sess, manifest = chapter_setup(client)
    body = {
        "manifest": manifest,
        "evidence_sha256": "b" * 64,
        "coverage": {
            "events_expected": 1,
            "events_accounted": 1,
            "ai_requests_expected": 0,
            "ai_requests_accounted": 0,
            "missing_ids": [],
        },
    }
    altered = {**body, "manifest": {**manifest, "chapters": [*manifest["chapters"]]}}
    altered["manifest"]["chapters"][0] = {**manifest["chapters"][0], "text": "변조"}
    assert client.post(f"{sess.url}/chapters", json=altered).status_code == 400
    bad_coverage = {**body, "coverage": {**body["coverage"], "events_accounted": 0}}
    assert client.post(f"{sess.url}/chapters", json=bad_coverage).status_code == 400
    assert client.get(f"{sess.url}/chapters").json()["manifest"] is None


def test_old_session_unchanged(client):
    created = client.post("/api/v1/sessions", json=session_body())
    assert created.status_code == 200
    sid = created.json()["session_id"]
    assert client.get(f"/api/v1/sessions/{sid}/chapters").status_code == 409


@pytest.mark.real_submit_length
@pytest.mark.parametrize("size,expected", [(399, 400), (400, 200), (700, 200), (701, 400)])
def test_chapter_submission_boundaries(client, size, expected):
    created = client.post(
        "/api/v1/sessions",
        json=session_body(
            variant="junhyun-review",
            review_enabled=True,
            keyword_seed=SEED,
            submit_min_chars=400,
            submit_max_chars=700,
        ),
    )
    assert created.status_code == 200
    sess = Session(client, created.json()["session_id"], str(uuid.uuid4()))
    assert sess.lease().status_code == 200
    state = client.get(sess.url).json()
    assert (state["submit_min_chars"], state["submit_max_chars"]) == (400, 700)
    # Emoji are a code point each, while paragraph boundaries do not count.
    text = "😄" * (size // 2)
    other = "가" * (size - len(text))
    assert sess.send().status_code == 200
    assert client.get(f"{sess.url}/chapters").status_code == 409
    result = sess.submit(doc_of([(text, prov())], [(other, prov())]))
    assert result.status_code == expected, result.text
    if expected == 400:
        assert result.json()["error"]["details"] == {"chars": size, "min": 400, "max": 700}
    else:
        assert client.get(f"{sess.url}/chapters").status_code == 409


@pytest.mark.parametrize(
    "policy", [{}, {"submit_min_chars": 400}, {"submit_max_chars": 700}, {"submit_min_chars": 180}]
)
def test_chapter_requires_complete_policy(client, policy):
    result = client.post(
        "/api/v1/sessions",
        json=session_body(
            variant="junhyun-review",
            review_enabled=True,
            keyword_seed=SEED,
            **policy,
        ),
    )
    assert result.status_code == 400, result.text


def test_model_metadata_is_recorded_not_guessed(client):
    from app.store import ai_req_sk, get_client, key, table

    sess = Session.create(client)
    suggestion = sess.ai().json()
    records = client.get(f"{sess.url}/ai").json()["requests"]
    assert records[0]["model_id"] == "mock"
    assert records[0]["suggestion_id"] == suggestion["suggestion_id"]
    get_client().update_item(
        TableName=table(),
        Key=key("member1", ai_req_sk(sess.sid, suggestion["suggestion_id"])),
        UpdateExpression="REMOVE model_id",
    )
    assert client.get(f"{sess.url}/ai").json()["requests"][0]["model_id"] is None


@pytest.mark.real_submit_length
def test_unsupported_chapter_structure_rejected_before_submission(client):
    created = client.post(
        "/api/v1/sessions",
        json=session_body(
            variant="junhyun-review",
            review_enabled=True,
            keyword_seed=SEED,
            submit_min_chars=400,
            submit_max_chars=700,
        ),
    )
    sess = Session(client, created.json()["session_id"], str(uuid.uuid4()))
    assert sess.lease().status_code == 200
    sess.send()
    doc = doc_of([("가" * 400, prov())])
    doc["content"][0]["content"].append({"type": "hardBreak"})
    response = sess.submit(doc)
    assert response.status_code == 400, response.text
    assert client.get(sess.url).json()["status"] == "writing"
    assert sess.submit(doc_of([("가" * 400, prov())])).status_code == 200


@pytest.mark.parametrize("post_claim", ["yes", "no"])
def test_chapter_v2_author_claim_required_and_recorded(client, post_claim):
    import json

    from app.store import get_item, survey_sk

    seed = {
        **SEED,
        "protocol": "keyword-chapter-v2",
        "study_role": "ai_ideas_human_writes",
    }
    sess, manifest = chapter_setup(client, seed=seed, pre_claim="yes")
    stored_seed = client.get(f"{sess.url}/baseline").json()["seed"]
    assert stored_seed["study_role"] == "ai_ideas_human_writes"
    missing = client.post(
        f"{sess.url}/survey/post",
        json={"changed": False, "new_pct": 50, "reason": "", "liked": "", "disliked": ""},
    )
    assert missing.status_code == 409  # Result reveal is still gated
    resp = client.post(
        f"{sess.url}/chapters",
        json={
            "manifest": manifest,
            "evidence_sha256": "a" * 64,
            "coverage": {
                "events_expected": 1,
                "events_accounted": 1,
                "ai_requests_expected": 0,
                "ai_requests_accounted": 0,
                "missing_ids": [],
            },
        },
    )
    assert resp.status_code == 200, resp.text
    for chapter in manifest["chapters"]:
        saved = client.post(
            f"{sess.url}/chapter-reviews",
            json=rating(chapter["chapter_id"], resp.json()["manifest_sha256"]),
        )
        assert saved.status_code == 200
    assert client.get(f"{sess.url}/metrics").status_code == 200
    body = {
        "changed": False,
        "new_pct": 50,
        "reason": "결과 확인",
        "liked": "",
        "disliked": "",
    }
    assert client.post(f"{sess.url}/survey/post", json=body).status_code == 400
    assert (
        client.post(
            f"{sess.url}/survey/post", json={**body, "author_claim": post_claim}
        ).status_code
        == 200
    )

    pre = json.loads(get_item("member1", survey_sk(sess.sid, "PRE"))["survey"]["S"])
    post = json.loads(get_item("member1", survey_sk(sess.sid, "POST"))["survey"]["S"])
    assert pre["author_claim"] == "yes"
    assert "author_claim_changed_computed" not in pre
    assert post["author_claim"] == post_claim
    assert post["author_claim_changed_computed"] is (post_claim != "yes")


def test_chapter_v2_role_assignment_is_required_and_versioned(client):
    for seed in (
        {**SEED, "protocol": "keyword-chapter-v2"},
        {**SEED, "study_role": "free"},
        {**SEED, "protocol": "keyword-chapter-v2", "study_role": "invented"},
    ):
        result = client.post(
            "/api/v1/sessions",
            json=session_body(
                variant="junhyun-review",
                review_enabled=True,
                keyword_seed=seed,
                submit_min_chars=400,
                submit_max_chars=700,
            ),
        )
        assert result.status_code == 400, result.text
        assert result.json()["error"]["code"] == "invalid_request"


def freeze_body(manifest, requests=0, schema="chapter-evidence-v2"):
    return {
        "manifest": manifest,
        "evidence_sha256": "c" * 64,
        "evidence_schema": schema,
        "coverage": {
            "events_expected": manifest["final_seq"],
            "events_accounted": manifest["final_seq"],
            "ai_requests_expected": requests,
            "ai_requests_accounted": requests,
            "missing_ids": [],
        },
    }


@pytest.mark.parametrize("expired", [True, False], ids=["expired", "still-processing"])
def test_processing_request_recovers_only_after_expiry(client, expired):
    from app.routes.chapters import manifest_sk
    from app.store import ai_req_sk, get_client, get_item, key, n, s, table

    sess, manifest = chapter_setup(client)
    request_sk = ai_req_sk(sess.sid, str(uuid.uuid4()))
    until = "2000-01-01T00:00:00.000Z" if expired else "2999-01-01T00:00:00.000Z"
    get_client().put_item(
        TableName=table(),
        Item={
            **key("member1", request_sk),
            "status": s("processing"),
            "base_seq": n(1),
            "attempt": n(1),
            "processing_until": s(until),
        },
    )
    body = freeze_body(manifest, requests=1)
    response = client.post(f"{sess.url}/chapters", json=body)
    request = get_item("member1", request_sk)
    if expired:
        assert response.status_code == 200
        assert request["status"]["S"] == "abandoned"
        assert client.get(f"{sess.url}/chapters").json()["evidence_schema"] == "chapter-evidence-v2"
    else:
        assert response.status_code == 409
        assert response.json()["error"]["code"] == "ai_in_progress"
        assert request["status"]["S"] == "processing"
        assert get_item("member1", manifest_sk(sess.sid)) is None


@pytest.mark.parametrize("operation", ["freeze", "rating"])
@pytest.mark.parametrize(
    "code,expected",
    [("TransactionConflict", 503), ("ConditionalCheckFailed", 409), ("single", 503)],
)
def test_chapter_write_conflict_is_retryable(client, monkeypatch, operation, code, expected):
    from botocore.exceptions import ClientError

    from app.routes import chapters

    sess, manifest = chapter_setup(client)
    body = freeze_body(manifest)
    if operation == "rating":
        response = client.post(f"{sess.url}/chapters", json=body)
        assert response.status_code == 200
        body = rating("C01", response.json()["manifest_sha256"])
    actual_client = chapters.get_client()

    class ConflictClient:
        def __getattr__(self, attr):
            return getattr(actual_client, attr)

        def transact_write_items(self, **kwargs):
            error = {
                "Error": {
                    "Code": "TransactionConflictException"
                    if code == "single"
                    else "TransactionCanceledException"
                },
                "CancellationReasons": [{"Code": code}],
            }
            raise ClientError(error, "TransactWriteItems")

    monkeypatch.setattr(chapters, "get_client", lambda: ConflictClient())
    endpoint = "chapters" if operation == "freeze" else "chapter-reviews"
    response = client.post(f"{sess.url}/{endpoint}", json=body)
    assert response.status_code == expected, response.text
    assert response.json()["error"]["code"] == (
        "retry_later"
        if expected == 503
        else "manifest_conflict"
        if operation == "freeze"
        else "review_conflict"
    )


@pytest.mark.parametrize(
    "doc",
    [
        {"type": "doc", "content": ["x"]},
        {"type": "doc", "content": [None]},
        {"type": "doc", "content": [{"type": "paragraph", "content": {}}]},
        {"type": "doc", "content": [{"type": "paragraph", "content": None}]},
        {"type": "doc", "content": [{"type": "paragraph", "content": ["x"]}]},
        {
            "type": "doc",
            "content": [{"type": "paragraph", "content": [{"type": "text", "text": 5}]}],
        },
        {"type": "doc", "content": 5},
    ],
)
def test_malformed_chapter_document_is_400(client, doc):
    created = client.post(
        "/api/v1/sessions",
        json=session_body(
            variant="junhyun-review",
            review_enabled=True,
            keyword_seed=SEED,
            submit_min_chars=400,
            submit_max_chars=700,
        ),
    )
    sess = Session(client, created.json()["session_id"], str(uuid.uuid4()))
    assert sess.lease().status_code == 200
    sess.send()
    response = sess.submit(doc, text="")
    assert response.status_code == 400, response.text
    assert response.json()["error"]["code"] == "invalid_request"
    assert client.get(sess.url).json()["status"] == "writing"


def test_v1_receipt_is_not_migrated_when_read_or_retried(client):
    from app.routes.chapters import manifest_sk
    from app.store import get_item

    sess, manifest = chapter_setup(client)
    body = freeze_body(manifest, schema="chapter-evidence-v1")
    assert client.post(f"{sess.url}/chapters", json=body).status_code == 200
    original = get_item("member1", manifest_sk(sess.sid))
    assert "evidence_schema" not in original
    assert client.get(f"{sess.url}/chapters").json()["evidence_schema"] == "chapter-evidence-v1"
    assert client.post(f"{sess.url}/chapters", json=body).status_code == 200
    assert (
        client.post(
            f"{sess.url}/chapters", json={**body, "evidence_schema": "chapter-evidence-v2"}
        ).status_code
        == 409
    )
    assert get_item("member1", manifest_sk(sess.sid)) == original


@pytest.mark.parametrize("protocol", ["keyword-chapter-v1", "keyword-chapter-v2"])
def test_export_keeps_chapter_metadata_and_omits_files_for_legacy(client, tmp_path, protocol):
    import json

    from app.routes.chapters import rating_sk
    from app.store import get_item, item_json
    from scripts.export import export

    seed = {**SEED, "protocol": protocol}
    if protocol == "keyword-chapter-v2":
        seed["study_role"] = "free"
    sess, manifest = chapter_setup(
        client, seed=seed, pre_claim="yes" if protocol == "keyword-chapter-v2" else None
    )
    frozen = client.post(f"{sess.url}/chapters", json=freeze_body(manifest))
    body = rating("C01", frozen.json()["manifest_sha256"])
    assert client.post(f"{sess.url}/chapter-reviews", json=body).status_code == 200
    legacy = Session.create(client)
    export(tmp_path)
    base = tmp_path / "member1" / sess.sid
    rows = json.loads((base / "chapter_reviews.json").read_text())
    assert rows == [item_json(get_item("member1", rating_sk(sess.sid, "C01")))]
    assert rows[0]["created_at"] and rows[0]["response_sha256"] == json_sha256(body)
    assert json.loads(rows[0]["response"]) == body
    assert not (tmp_path / "member1" / legacy.sid / "chapter_manifest.json").exists()
    assert not (tmp_path / "member1" / legacy.sid / "chapter_reviews.json").exists()


@pytest.mark.parametrize(
    "protocol,study_role",
    [
        ("keyword-adoption-v2", None),
        ("keyword-chapter-v1", None),
        ("keyword-chapter-v2", "free"),
        ("keyword-chapter-v2", "ai_ideas_human_writes"),
        ("keyword-chapter-v2", "human_ideas_ai_writes"),
    ],
)
def test_model_picker_preserves_both_review_protocols(client, monkeypatch, protocol, study_role):
    from app.config import get_settings
    from app.store import ai_req_sk, get_item, load_ai_item
    from tests.helpers import resolution

    chosen = "qwen.qwen3-32b-v1:0"
    monkeypatch.setattr(get_settings(), "bedrock_model_choices", chosen)
    chapter = protocol.startswith("keyword-chapter-")
    seed = {**SEED, "protocol": protocol}
    if protocol == "keyword-chapter-v2":
        seed["study_role"] = study_role
    policy = (
        {"submit_min_chars": 400, "submit_max_chars": 700} if chapter else {"submit_min_chars": 180}
    )
    response = client.post(
        "/api/v1/sessions",
        json=session_body(
            variant="junhyun-review",
            review_enabled=True,
            keyword_seed=seed,
            **policy,
        ),
    )
    assert response.status_code == 200, response.text
    sess = Session(client, response.json()["session_id"], str(uuid.uuid4()))
    assert client.get(f"{sess.url}/baseline").json()["seed"].get("study_role") == study_role
    assert sess.lease().status_code == 200
    text = "가" * (400 if chapter else 180)
    document = doc_of([(text, prov())])
    sess.send(
        payload={
            "steps": [
                {
                    "stepType": "replace",
                    "from": 1,
                    "to": 1,
                    "slice": {"content": document["content"][0]["content"]},
                }
            ],
            "chars": {"inserted": len(text), "deleted": 0},
        }
    )
    rid = str(uuid.uuid4())
    answer = sess.ai(text=text[:3], request_id=rid, model=chosen)
    assert answer.status_code == 200, answer.text
    # Retrying that request preserves its original selection rather than calling another model.
    assert sess.ai(text=text[:3], request_id=rid).json() == answer.json()
    item = get_item("member1", ai_req_sk(sess.sid, rid))
    assert item["model_choice"]["S"] == chosen
    assert item["model_id"]["S"] == "mock"
    prompt = load_ai_item(item)["rendered_prompt"]
    role_phrases = {
        "free": "충실한 이어쓰기와 새 관점·전개의 후보",
        "ai_ideas_human_writes": "새로운 아이디어, 관점, 전개를 적극 탐색",
        "human_ideas_ai_writes": "사람이 제공한 키워드와 의도를 우선 고려",
    }
    assert ("연구용 AI 역할 강조" in prompt) is (study_role is not None)
    for role, phrase in role_phrases.items():
        assert (phrase in prompt) is (study_role == role)
    assert client.get(sess.url).json()["submit_min_chars"] == (400 if chapter else 180)
    sess.send("ai_reject", resolution("ai_reject", answer.json()))
    assert sess.submit(document, text=text).status_code == 200
    assert client.get(sess.url).json()["status"] == "submitted"
