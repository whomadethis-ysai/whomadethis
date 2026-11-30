import json
import subprocess
import sys
import uuid
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app.chapter_study import (
    GUIDANCE,
    PILOT_IDEA_PRIORITY,
    PILOT_REPLAY_UI_VERSION,
    assignment,
    study_meta,
)
from app.config import get_settings
from app.hashing import str_sha256
from app.main import app
from app.store import ai_req_sk, get_client, get_item, load_ai_item, meta_sk, s, table
from scripts.export import export
from tests.helpers import Session, resolution, session_body

BUTTONS = Path(__file__).resolve().parents[3] / "editor/variants/junhyun-review/buttons.yaml"
TEST_UI_VERSION = "variant-results-v42"
SEED = {
    "protocol": "keyword-chapter-v2",
    "question": "질문",
    "keywords": ["변화"],
    "intent": "의도",
}


@pytest.fixture
def create(buttons_dir):
    variant = buttons_dir / "junhyun-review"
    variant.mkdir(exist_ok=True)
    (variant / "buttons.yaml").write_bytes(BUTTONS.read_bytes())

    def start(member="member1", version=None, preview=None, seed=SEED, ui_version=TEST_UI_VERSION):
        headers = {"Authorization": f"Bearer dev-{member}"}
        if version:
            headers["X-Contract-Version"] = version
        if preview:
            headers["Referer"] = f"http://localhost/p/junhyun-review/{preview}/"
        client = TestClient(app, headers=headers)
        response = client.post(
            "/api/v1/sessions",
            json=session_body(
                variant="junhyun-review",
                review_enabled=True,
                keyword_seed=seed,
                results_ui_version=ui_version if seed["protocol"] == "keyword-chapter-v2" else None,
                **(
                    {"rubric_version": "chapter-contribution-ownership-inverse-v2"}
                    if ui_version == "junhyun-review-pilot-chapter-v6"
                    else {}
                ),
                submit_min_chars=400,
                submit_max_chars=700,
            ),
        )
        assert response.status_code == 200, response.text
        assert response.headers["X-Contract-Version"] == "2.30.0"
        return Session(client, response.json()["session_id"], str(uuid.uuid4()))

    return start


def test_concurrent_sessions_share_one_assignment_and_fill_one_block(create):
    preview = uuid.uuid4().hex[:12]
    members = ["member1", "member2", "member3"] * 4
    with ThreadPoolExecutor(max_workers=12) as pool:
        sessions = list(pool.map(lambda member: create(member, preview=preview), members))

    first = {}
    for member, session in zip(members, sessions, strict=True):
        meta = get_item(member, meta_sk(session.sid))
        pair = (meta["role_assignment_id"]["S"], meta["study_role"]["S"])
        assert first.setdefault(member, pair) == pair
    assert {role for _, role in first.values()} == set(GUIDANCE)
    assert {identity.rsplit("#", 1)[1] for identity, _ in first.values()} == {"0", "1", "2"}

    persisted = subprocess.check_output(
        [
            sys.executable,
            "-c",
            "import sys; from app.chapter_study import assignment; "
            "print(assignment('member1', sys.argv[1])['role_assignment_id']['S'])",
            f"preview:junhyun-review/{preview}",
        ],
        text=True,
    ).strip()
    assert persisted == first["member1"][0]
    restarted = create(preview=preview)
    main = create()
    assert (
        get_item("member1", meta_sk(restarted.sid))["role_assignment_id"]["S"]
        == first["member1"][0]
    )
    assert get_item("member1", meta_sk(main.sid))["role_assignment_id"]["S"] != first["member1"][0]
    assert main.client.get(restarted.url).status_code == 409


def test_legacy_requests_and_export_use_authoritative_metadata(create, tmp_path):
    session = create()
    first = get_item("member1", meta_sk(session.sid))
    baseline_state = session.client.get(session.url).json()
    assert "results_ui_version" not in baseline_state
    with_version = session.client.get(
        session.url, params={"include_results_ui_version": "true"}
    ).json()
    assert with_version == {**baseline_state, "results_ui_version": TEST_UI_VERSION}
    role = first["study_role"]["S"]
    other = next(option for option in GUIDANCE if option != role)
    for version in ("2.10.0", "2.11.0", "2.12.0"):
        legacy_seed = {**SEED, "study_role": other}
        missing = session.client.post(
            "/api/v1/sessions",
            headers={"X-Contract-Version": version},
            json=session_body(
                variant="junhyun-review",
                review_enabled=True,
                keyword_seed=legacy_seed,
                submit_min_chars=400,
                submit_max_chars=700,
            ),
        )
        assert missing.status_code == 400
        assert missing.json()["error"]["code"] == "invalid_request"
        legacy = create(version=version, seed=legacy_seed)
        baseline = legacy.client.get(f"{legacy.url}/baseline").json()
        assert baseline["seed"]["study_role"] == role
        assert baseline["role_guidance"]["text"] == GUIDANCE[role]
        assert (
            get_item("member1", meta_sk(legacy.sid))["role_assignment_id"]
            == first["role_assignment_id"]
        )

    export(tmp_path)
    meta = json.loads((tmp_path / "member1" / session.sid / "meta.json").read_text())
    assert meta["experiment_id"] == "chapter-v2-local-v1"
    assert first["results_ui_version"]["S"] == meta["results_ui_version"] == TEST_UI_VERSION
    for field in (
        "role_assignment_id",
        "role_assignment_policy_version",
        "role_guidance_version",
        "role_prompt_version",
        "results_ui_version",
    ):
        assert meta[field] == first[field]["S"]
    assert meta["role_prompt_sha256"] == str_sha256(meta["role_prompt"])
    assert meta["role_guidance_sha256"] == str_sha256(
        meta["role_guidance"] + "\n" + meta["role_guidance_footer"]
    )


@pytest.mark.parametrize("ui_version", [PILOT_REPLAY_UI_VERSION, "junhyun-review-pilot-chapter-v6"])
def test_rendered_prompt_snapshots(create, ui_version):
    preview = uuid.uuid4().hex[:12]
    prompts = {}
    for member in ("member1", "member2", "member3", "member4"):
        seed = {**SEED, "protocol": "keyword-chapter-v1"} if member == "member4" else SEED
        session = create(
            member,
            preview=preview,
            seed=seed,
            ui_version=PILOT_REPLAY_UI_VERSION if member == "member4" else ui_version,
        )
        assert session.lease().status_code == 200
        rid = str(uuid.uuid4())
        answer = session.ai(button_id="continue", request_id=rid, document="첫 문장입니다.")
        assert answer.status_code == 200, answer.text
        item = get_item(member, ai_req_sk(session.sid, rid))
        assigned = (
            assignment(member, f"preview:junhyun-review/{preview}") if member != "member4" else None
        )
        role = assigned["study_role"]["S"] if assigned else "chapter-v1"
        prompts[role] = load_ai_item(item)["rendered_prompt"]
        meta = get_item(member, meta_sk(session.sid))
        assert meta["pilot_button_prompts"]["BOOL"]
        if assigned:
            assert meta["role_prompt_sha256"]["S"] == str_sha256(meta["role_prompt"]["S"])
            assert prompts[role].startswith(meta["role_prompt"]["S"] + "\n\n")
            assert meta["role_prompt_version"]["S"] == (
                "chapter-v2-pilot-ideas-prompt-v1"
                if role == "ai_ideas_human_writes"
                else "chapter-v2-prompt-v1"
            )
        else:
            assert "role_prompt" not in meta
    common_parts = [prompt.split("아래는 ", 1)[1] for prompt in prompts.values()]
    assert len(set(common_parts)) == 1
    assert "최대 2개" in common_parts[0]
    assert all(
        phrase not in common_parts[0] for phrase in ("적극 탐색", "역할 지시", "논지·의도를 보존")
    )
    for role in ("chapter-v1", "free"):
        assert PILOT_IDEA_PRIORITY not in prompts[role]
        assert "논지·의도를 보존" not in prompts[role]
    assert prompts["ai_ideas_human_writes"].index(PILOT_IDEA_PRIORITY) < prompts[
        "ai_ideas_human_writes"
    ].index("최대 2개")
    assert prompts["human_ideas_ai_writes"].index("논지·의도를 보존") < prompts[
        "human_ideas_ai_writes"
    ].index("최대 2개")
    snapshot = Path(__file__).parent / "fixtures" / "chapter-study-prompts.json"
    assert prompts == json.loads(snapshot.read_text())


def test_continuation_uses_only_its_session_latest_context(create):
    preview = uuid.uuid4().hex[:12]
    first = create("member1", preview=preview, ui_version=PILOT_REPLAY_UI_VERSION)
    second = create("member2", preview=preview, ui_version=PILOT_REPLAY_UI_VERSION)
    contexts = [
        (first, "member1", "첫 참여자 문장: 보랏빛 돛단배."),
        (second, "member2", "두 번째 참여자 문장: 은빛 통나무."),
        (first, "member1", "첫 참여자의 최신 문장: 고요한 등대."),
    ]
    for session, member, phrase in contexts:
        assert session.lease().status_code == 200
        request_id = str(uuid.uuid4())
        response = session.ai(button_id="continue", request_id=request_id, document=phrase)
        assert response.status_code == 200
        prompt = load_ai_item(get_item(member, ai_req_sk(session.sid, request_id)))[
            "rendered_prompt"
        ]
        assert phrase in prompt
        assert all(other not in prompt for _, _, other in contexts if other != phrase)
        session.send("ai_reject", resolution("ai_reject", response.json(), reason="esc"))
    assert second.client.get(first.url + "/ai").status_code == 404


def test_previous_screen_keeps_its_original_prompt(create):
    session = create()
    assert session.lease().status_code == 200
    rid = str(uuid.uuid4())
    assert (
        session.ai(button_id="continue", request_id=rid, document="첫 문장입니다.").status_code
        == 200
    )
    meta = get_item("member1", meta_sk(session.sid))
    prompt = load_ai_item(get_item("member1", ai_req_sk(session.sid, rid)))["rendered_prompt"]
    assert "pilot_button_prompts" not in meta
    assert "초기 키워드와 의도는 출발점" in prompt
    assert "최대 2개만 참고" not in prompt


@pytest.mark.parametrize("environment", ["pilot", "study"])
def test_non_preview_deployment_rejects_pilot_replay_version(monkeypatch, environment):
    from app.errors import ApiError
    from app.routes.sessions import CreateSessionRequest, create_session

    monkeypatch.setattr(get_settings(), "app_env", environment)
    monkeypatch.setattr(get_settings(), "study_variants", ["junhyun-review"])
    body = CreateSessionRequest(
        **session_body(
            variant="junhyun-review",
            review_enabled=True,
            keyword_seed=SEED,
            results_ui_version=PILOT_REPLAY_UI_VERSION,
            submit_min_chars=400,
            submit_max_chars=700,
        )
    )
    with pytest.raises(ApiError, match="only available in pilot Preview"):
        create_session(body, "member1")


def test_saved_v2_pilot_uses_its_original_role_and_prompt(create, tmp_path):
    from app.store import key

    session = create()
    get_client().update_item(
        TableName=table(),
        Key=key("member1", meta_sk(session.sid)),
        UpdateExpression=(
            "SET contract_version = :version, keyword_seed = :seed "
            "REMOVE experiment_id, study_role, role_assignment_id, role_assignment_policy_version, "
            "role_guidance, role_guidance_footer, role_guidance_sha256, role_guidance_version, "
            "role_prompt, role_prompt_sha256, role_prompt_version, results_ui_version"
        ),
        ExpressionAttributeValues={
            ":version": s("2.12.0"),
            ":seed": s(
                json.dumps({**SEED, "study_role": "human_ideas_ai_writes"}, ensure_ascii=False)
            ),
        },
    )
    before = get_item("member1", meta_sk(session.sid))
    requested = session.client.get(f"{session.url}?include_results_ui_version=true")
    assert requested.status_code == 200
    assert "results_ui_version" not in requested.json()
    baseline = session.client.get(f"{session.url}/baseline").json()
    assert baseline["seed"]["study_role"] == "human_ideas_ai_writes"
    assert "role_guidance" not in baseline
    historical = session.client.get(
        session.url, params={"include_results_ui_version": "true"}
    ).json()
    assert "results_ui_version" not in historical
    export(tmp_path)
    meta = json.loads((tmp_path / "member1" / session.sid / "meta.json").read_text())
    assert "experiment_id" not in meta
    assert get_item("member1", meta_sk(session.sid)) == before

    assert session.lease().status_code == 200
    rid = str(uuid.uuid4())
    answer = session.ai(button_id="continue", request_id=rid, document="첫 문장입니다.")
    assert answer.status_code == 200, answer.text
    item = get_item("member1", ai_req_sk(session.sid, rid))
    assert load_ai_item(item)["rendered_prompt"].startswith(
        "연구용 AI 역할 강조 (선택과 수정의 자유는 참가자에게 있음):\n"
        "사람이 제공한 키워드와 의도를 우선 고려하되 "
        "그 내용을 표현하는 서로 다른 문장 후보를 제안하세요.\n\n"
    )


def test_experiment_and_block_cursor_are_scoped_to_environment(monkeypatch):
    site = f"preview:junhyun-review/{uuid.uuid4().hex[:12]}"
    settings = get_settings()
    for env in ("local", "pilot", "study"):
        monkeypatch.setattr(settings, "app_env", env)
        expected = f"chapter-v2-{env}-v1"
        first = study_meta("member1", site, TEST_UI_VERSION)
        assert first["experiment_id"]["S"] == expected
        assert first["role_assignment_id"]["S"] == f"{expected}#{site}#0#0"
        cursor = get_client().get_item(
            TableName=table(),
            Key={"PK": s(f"CHAPTER-BLOCK#{expected}#{site}"), "SK": s("CURSOR")},
            ConsistentRead=True,
        )["Item"]
        assert cursor["position"]["N"] == "1"
        assert study_meta("member1", site, TEST_UI_VERSION) == first
    monkeypatch.setattr(settings, "app_env", "local")
    assert study_meta("member1", site, TEST_UI_VERSION)["role_assignment_id"]["S"] == (
        f"chapter-v2-local-v1#{site}#0#0"
    )
