"""The shared mock <-> server contract table (contract/cases.json) against the real API.

editor/packages/editor-sdk/test/contract.test.ts runs the same table against src/mock.ts.
Only the status, error.code and a details subset are compared. Scenarios are named code on
each side (below), so the table itself stays plain data.
"""

import copy
import json
import re
import uuid
from pathlib import Path

import pytest

from app.chapter_study import (
    INDEPENDENT_JUDGE_UI_VERSION_V7,
    INDEPENDENT_POST_UI_VERSION,
    INVERSE_OWNERSHIP_RUBRIC,
)
from app.hashing import json_sha256
from app.protocols import COPYRIGHT_VARIANTS
from tests.helpers import Session, doc_of, prov, resolution, session_body
from tests.test_chapter_review import SEED as CHAPTER_SEED
from tests.test_chapter_review import chapter_setup, freeze_body, rating
from tests.test_chapter_segment import shifted_manifest
from tests.test_judge_disclosure import synthetic_publication

CASES_FILE = Path(__file__).resolve().parents[3] / "contract" / "cases.json"
TABLE = json.loads(CASES_FILE.read_text(encoding="utf-8"))
SERVER_CASES = [c for c in TABLE["cases"] if "server" in c["targets"]]
JR = "junhyun-review"
# Template buttons + instruction buttons (ask: panel, polish: replace). The mock side sets the
# same public buttons (contract.test.ts INSTRUCTION_BUTTONS).
INSTRUCTION_VARIANT = "contract-instruction"
INSTRUCTION_YAML = Path(__file__).parent / "fixtures" / "buttons_instruction.yaml"
ADOPTION_SEED = {**CHAPTER_SEED, "protocol": "keyword-adoption-v1"}

# Every case uses the real 120-200 submit range, like the mock (conftest otherwise widens it).
pytestmark = pytest.mark.real_submit_length


@pytest.fixture(autouse=True)
def junhyun_buttons(buttons_dir):
    folder = buttons_dir / JR
    folder.mkdir(exist_ok=True)
    (folder / "buttons.yaml").write_bytes((buttons_dir / "_template" / "buttons.yaml").read_bytes())
    folder = buttons_dir / INSTRUCTION_VARIANT
    folder.mkdir(exist_ok=True)
    (folder / "buttons.yaml").write_bytes(INSTRUCTION_YAML.read_bytes())
    # The copyright variants: their own 120–700 submit range at creation (NO_SEED_SUBMIT).
    for variant in sorted(COPYRIGHT_VARIANTS):
        folder = buttons_dir / variant
        folder.mkdir(exist_ok=True)
        template = (buttons_dir / "_template" / "buttons.yaml").read_bytes()
        (folder / "buttons.yaml").write_bytes(template)


def text_doc(n: int) -> dict:
    return doc_of([("가" * n, prov())])


def _start(client, **body) -> Session:
    r = client.post("/api/v1/sessions", json=session_body(**body))
    assert r.status_code == 200, r.text
    s = Session(client, r.json()["session_id"], str(uuid.uuid4()))
    assert s.lease().status_code == 200
    s.send()  # one event, so final_seq is not the initial snapshot's seq 0
    return s


def _submit(s: Session, doc: dict) -> None:
    assert s.submit(doc).status_code == 200


def _pre(client, s: Session) -> None:
    r = client.post(f"{s.url}/survey/pre", json={"self_pct": 50, "reason": "판단"})
    assert r.status_code == 200, r.text


# pre_done_reasons / post_done_reasons (contract 2.21.0): the new items with whitespace that Python
# and JS trim differently around reason_other. Keep in step with contract.test.ts REASON_PRE/POST.
REASON_PRE = {
    "self_pct": 60,
    "reason": "",
    "registration_guess": "partial",
    "ai_pct": 40,
    "coauthor": 3,
    "reason_tags": ["wrote_most", "other"],
    "reason_other": "\ufeff 내 경험\x85 ",
}
REASON_POST = {
    "changed": True,
    "new_pct": 55,
    "reason": "",
    "liked": "",
    "disliked": "",
    "ai_pct": 45,
    "coauthor": 3,
    "reason_tags": ["other"],
    "reason_other": " 다시 보니\u3000\x1c",
}


def _chapter_values(manifest: dict) -> dict:
    tampered = copy.deepcopy(manifest)
    tampered["chapters"][0]["text"] = "변조"
    coverage = freeze_body(manifest)["coverage"]
    return {
        "$manifest": manifest,
        "$manifest_sha256": json_sha256(manifest),
        "$tampered_manifest": tampered,
        "$shifted_manifest": shifted_manifest(manifest),
        "$chapter_id": manifest["chapters"][0]["chapter_id"],
        "$coverage": coverage,
        "$short_coverage": {**coverage, "events_accounted": coverage["events_accounted"] - 1},
    }


CONSENT = {"consent_version": "study-consent-v1", "consent_text_sha256": "a" * 64, "agreed": True}
ONBOARDING = {
    "consent_version": "study-consent-v1",
    "display_order": ["rubric-copyright", "junhyun-review"],
    "chosen_variant": "junhyun-review",
}
CONSENT_V2 = {**CONSENT, "consent_version": "study-consent-v2", "consent_text_sha256": "b" * 64}
# cases.json $approved_consent_sha256: the approved study-consent-v1 hash in study cases (put in
# APPROVED_CONSENTS per case, so the cases never depend on contract/consent/). contract.test.ts too.
APPROVED_CONSENT_SHA256 = "e" * 64
ONBOARDING_COPYRIGHT = {
    **ONBOARDING,
    "display_order": ["junhyun-review", "rubric-copyright"],
    "chosen_variant": "rubric-copyright",
}
PARTICIPANT = (
    "participant_consented",
    "participant_onboarded",
    "participant_reconsented",
    "participant_chose_copyright",
)
# revealed_displayed (contract 2.27.0): the first results_shown record. contract.test.ts too.
DISPLAYED = {
    "kind": "results_shown",
    "results_ui_version": "contract-display-v1",
    "summary": {"range_min": 10, "range_max": 30},
}
# Scenarios without a session: their cases call paths without $sid.
NO_SESSION = ("none", *PARTICIPANT)


def build(scenario: str, client) -> dict:
    """Scenario state as placeholder values. Keep in step with contract.test.ts."""
    if scenario == "none":
        return {}
    if scenario in PARTICIPANT:
        from app.config import get_settings

        consent = CONSENT
        if get_settings().app_env == "study":
            # The study stores only the approved text of the version (test_contract_case).
            consent = {**CONSENT, "consent_text_sha256": APPROVED_CONSENT_SHA256}
        saved = client.put("/api/v1/participant/consent", json=consent)
        assert saved.status_code == 200, saved.text
        if scenario != "participant_consented":
            choice = (
                ONBOARDING_COPYRIGHT if scenario == "participant_chose_copyright" else ONBOARDING
            )
            chosen = client.put("/api/v1/participant/onboarding", json=choice)
            assert chosen.status_code == 200, chosen.text
        if scenario == "participant_reconsented":
            again = client.put("/api/v1/participant/consent", json=CONSENT_V2)
            assert again.status_code == 200, again.text
        return {}
    final_doc = text_doc(150)
    extra: dict = {}
    if scenario in ("writing", "submitted", "revealed", "revealed_displayed"):
        s = _start(client)
        if scenario != "writing":
            _submit(s, final_doc)
        if scenario.startswith("revealed"):
            _pre(client, s)
            assert client.get(f"{s.url}/metrics").status_code == 200
        if scenario == "revealed_displayed":
            shown = client.post(f"{s.url}/display", json=DISPLAYED)
            assert shown.status_code == 200, shown.text
    elif scenario in ("pre_done_reasons", "post_done_reasons"):
        s = _start(client)
        _submit(s, final_doc)
        assert client.post(f"{s.url}/survey/pre", json=REASON_PRE).status_code == 200
        if scenario == "post_done_reasons":
            assert client.get(f"{s.url}/metrics").status_code == 200
            assert client.post(f"{s.url}/survey/post", json=REASON_POST).status_code == 200
    elif scenario == "writing_instruction":
        s = _start(client, variant=INSTRUCTION_VARIANT)
    elif scenario.endswith("_instruction"):
        s = _start(client, variant=INSTRUCTION_VARIANT)
        _submit(s, final_doc)
        if scenario != "submitted_instruction":
            _pre(client, s)
        if scenario in ("revealed_instruction", "post_done_instruction"):
            assert client.get(f"{s.url}/metrics").status_code == 200
        if scenario == "post_done_instruction":
            post = {"changed": False, "new_pct": 50, "reason": "", "liked": "", "disliked": ""}
            assert client.post(f"{s.url}/survey/post", json=post).status_code == 200
    elif scenario == "writing_review_no_baseline":
        s = _start(client, review_enabled=True)
    elif scenario == "pre_done_adoption":
        s = _start(client, variant=JR, review_enabled=True, keyword_seed=ADOPTION_SEED)
        ai = s.ai().json()
        s.send(
            "ai_accept",
            resolution(
                "ai_accept",
                ai,
                steps=[{"stepType": "replace"}],
                chars={"inserted": 1, "deleted": 0},
            ),
        )
        _submit(s, final_doc)
        _pre(client, s)
    elif scenario.startswith("independent_"):
        seed = {**CHAPTER_SEED, "protocol": "keyword-chapter-v2"}
        if scenario == "independent_submitted":
            s = _start(
                client,
                variant=JR,
                review_enabled=True,
                keyword_seed=seed,
                results_ui_version=INDEPENDENT_POST_UI_VERSION,
                rubric_version=INVERSE_OWNERSHIP_RUBRIC,
                submit_min_chars=400,
                submit_max_chars=700,
            )
            final_doc = text_doc(420)
            _submit(s, final_doc)
        else:
            s, manifest = chapter_setup(
                client,
                seed=seed,
                pre_claim="yes",
                ui_version=INDEPENDENT_POST_UI_VERSION,
                rubric_version=INVERSE_OWNERSHIP_RUBRIC,
            )
            final_doc = _chapter_final_doc(manifest)
            frozen = client.post(f"{s.url}/chapters", json=freeze_body(manifest))
            assert frozen.status_code == 200, frozen.text
            for chapter in manifest["chapters"]:
                answer = rating(chapter["chapter_id"], frozen.json()["manifest_sha256"])
                answer["rubric_version"] = INVERSE_OWNERSHIP_RUBRIC
                review = client.post(f"{s.url}/chapter-reviews", json=answer)
                assert review.status_code == 200, review.text
            assert client.get(f"{s.url}/metrics").status_code == 200
            if scenario == "independent_post_done":
                post = client.post(
                    f"{s.url}/survey/post",
                    json={
                        "new_pct": 65,
                        "author_claim": "no",
                        "reason": "사후 판단",
                        "liked": "",
                        "disliked": "",
                    },
                )
                assert post.status_code == 200, post.text
    elif scenario.startswith("wait_v7_"):
        # -judge-ab-v7 (contract 2.28.0); test_contract_case turned the Judge switch on and set
        # JUDGE_DEADLINE_SEC (0 for wait_v7_done). Keep in step with contract.test.ts.
        s, manifest = chapter_setup(
            client,
            seed={**CHAPTER_SEED, "protocol": "keyword-chapter-v2"},
            pre_claim="yes",
            judge_consent=True,
            ui_version=INDEPENDENT_JUDGE_UI_VERSION_V7,
            rubric_version=INVERSE_OWNERSHIP_RUBRIC,
        )
        final_doc = _chapter_final_doc(manifest)
        frozen = client.post(f"{s.url}/chapters", json=freeze_body(manifest))
        assert frozen.status_code == 200, frozen.text
        if scenario != "wait_v7_frozen":
            for chapter in manifest["chapters"]:
                answer = rating(chapter["chapter_id"], frozen.json()["manifest_sha256"])
                answer["rubric_version"] = INVERSE_OWNERSHIP_RUBRIC
                review = client.post(f"{s.url}/chapter-reviews", json=answer)
                assert review.status_code == 200, review.text
        if scenario == "wait_v7_progress":
            _validate_first_chapter(s.sid, manifest)
    elif scenario.endswith("_chapter_v2"):
        seed = {**CHAPTER_SEED, "protocol": "keyword-chapter-v2", "study_role": "free"}
        if scenario == "submitted_chapter_v2":
            s = _start(
                client,
                variant=JR,
                review_enabled=True,
                keyword_seed=seed,
                results_ui_version="results-test-v1",
                submit_min_chars=400,
                submit_max_chars=700,
            )
            final_doc = text_doc(420)
            _submit(s, final_doc)
        else:
            s, manifest = chapter_setup(client, seed=seed, pre_claim="yes")
            extra = _chapter_values(manifest)
            final_doc = _chapter_final_doc(manifest)
            if scenario in ("rated_chapter_v2", "revealed_chapter_v2"):
                frozen = client.post(f"{s.url}/chapters", json=freeze_body(manifest))
                assert frozen.status_code == 200, frozen.text
                for chapter in manifest["chapters"]:
                    response = rating(chapter["chapter_id"], frozen.json()["manifest_sha256"])
                    r = client.post(f"{s.url}/chapter-reviews", json=response)
                    assert r.status_code == 200, r.text
                if scenario == "revealed_chapter_v2":
                    assert client.get(f"{s.url}/metrics").status_code == 200
    elif scenario in ("pre_done_chapter", "pre_done_chapter_frozen"):
        s, manifest = chapter_setup(client)
        extra = _chapter_values(manifest)
        final_doc = _chapter_final_doc(manifest)
        if scenario == "pre_done_chapter_frozen":
            r = client.post(f"{s.url}/chapters", json=freeze_body(manifest))
            assert r.status_code == 200, r.text
    else:
        raise AssertionError(f"unknown scenario {scenario}")
    last_seq = client.get(s.url).json()["last_seq"]
    return {
        "$sid": s.sid,
        "$client_id": s.client_id,
        "$other_client_id": str(uuid.uuid4()),
        "$last_seq": last_seq,
        "$final_doc": final_doc,
        "$final_doc_sha256": json_sha256(final_doc),
        **extra,
    }


def _validate_first_chapter(sid: str, manifest: dict) -> None:
    """Stand-in for the worker's validated CALL of the first Chapter (mock:
    markMockJudgeChapterValidated): the CALL item in "succeeded" and the unit in the JOB's
    validated_units, as call_finish_items writes them in one transaction."""
    from app.auth import _static_map, token_hash
    from app.judge_job import VALIDATED_STATUS, call_item_key, job_item_key
    from app.store import get_client, table
    from app.store import s as ddb_s

    member = _static_map()[token_hash("dev-member1")]
    unit = f"U:{'e' * 64}:{manifest['chapters'][0]['chapter_id']}"
    get_client().transact_write_items(
        TransactItems=[
            {
                "Update": {
                    "TableName": table(),
                    "Key": job_item_key(member, sid),
                    "UpdateExpression": "ADD validated_units :unit",
                    "ExpressionAttributeValues": {":unit": {"SS": [unit]}},
                }
            },
            {
                "Put": {
                    "TableName": table(),
                    "Item": {
                        **call_item_key(member, sid, unit, "nova", 1, 1),
                        "status": ddb_s(VALIDATED_STATUS),
                        "round": ddb_s("initial"),
                    },
                }
            },
        ]
    )


def _chapter_final_doc(manifest: dict) -> dict:
    """chapter_setup submits one paragraph made of the chapters' texts."""
    return doc_of([("".join(c["text"] for c in manifest["chapters"]), prov())])


DOC_N = re.compile(r"^\$doc:(\d+)$")


def resolve(value, values: dict):
    if isinstance(value, dict):
        out = {k: resolve(v, values) for k, v in value.items()}
        if out.get("doc_sha256") == "$doc_sha256":
            out["doc_sha256"] = json_sha256(out["doc"])
        return out
    if isinstance(value, list):
        return [resolve(v, values) for v in value]
    if isinstance(value, str) and value.startswith("$"):
        if m := DOC_N.match(value):
            return text_doc(int(m.group(1)))
        if value == "$doc_sha256":
            return value  # filled by the enclosing body
        assert value in values, f"placeholder {value} is not available"
        return values[value]
    return value


def is_subset(sub, full) -> bool:
    if isinstance(sub, dict):
        return isinstance(full, dict) and all(
            k in full and is_subset(v, full[k]) for k, v in sub.items()
        )
    return sub == full


@pytest.mark.parametrize("case", SERVER_CASES, ids=[c["id"] for c in SERVER_CASES])
def test_contract_case(client, case, monkeypatch):
    scenario = case["scenario"]
    if case.get("environment") == "study":
        from app.auth import token_hash
        from app.config import get_settings

        monkeypatch.setattr(get_settings(), "app_env", "study")
        monkeypatch.setattr(get_settings(), "study_variants", case.get("study_variants", []))
        monkeypatch.setattr(
            get_settings(), "required_consent_version", case.get("required_consent_version", "")
        )
        monkeypatch.setattr(get_settings(), "origin_verify_header", "isolated-test-origin")
        monkeypatch.setattr(get_settings(), "study_test_members", [])
        monkeypatch.setattr("app.auth._static_map", lambda: {token_hash("dev-member1"): "member1"})
        from app.consent_version import APPROVED_CONSENTS

        monkeypatch.setitem(APPROVED_CONSENTS, CONSENT["consent_version"], APPROVED_CONSENT_SHA256)
        client.headers["x-origin-verify"] = "isolated-test-origin"
    if (
        "required_consent_version" in case
        or case["request"]["path"].startswith("/participant/")
        or scenario in PARTICIPANT
    ):
        # Consent records are per member and outlive a case: start each from a fresh member.
        from app.auth import token_hash
        from app.config import get_settings

        fresh = f"contract-{uuid.uuid4().hex[:12]}"
        monkeypatch.setattr("app.auth._static_map", lambda: {token_hash("dev-member1"): fresh})
        if case.get("caller_is_test_member"):
            monkeypatch.setattr(get_settings(), "study_test_members", [fresh])
    if scenario.startswith("wait_v7_"):
        from app.config import get_settings

        monkeypatch.setattr(get_settings(), "judge_disclosure_enabled", True)
        monkeypatch.setattr(get_settings(), "judge_enqueue_enabled", False)
        deadline = 0 if scenario == "wait_v7_done" else 300
        monkeypatch.setattr(get_settings(), "judge_deadline_sec", deadline)
    if scenario.startswith("judge_"):
        from app.config import get_settings
        from app.judge_disclosure import SLOT_UI_VERSION
        from scripts.publish_judge import publish

        monkeypatch.setattr(get_settings(), "judge_disclosure_enabled", True)
        arm = "A" if scenario == "judge_facts_only" else "B"
        client.headers["Referer"] = (
            f"http://localhost:3000/p/junhyun-review/judge-contract-{arm.lower()}/"
        )
        monkeypatch.setattr("app.judge_disclosure.secrets.choice", lambda _: arm)
        seed = {**CHAPTER_SEED, "protocol": "keyword-chapter-v2"}
        if scenario == "judge_writing":
            session = _start(
                client,
                variant=JR,
                review_enabled=True,
                keyword_seed=seed,
                results_ui_version=SLOT_UI_VERSION,
                judge_disclosure_consent=True,
                submit_min_chars=400,
                submit_max_chars=700,
            )
            values = {"$sid": session.sid}
        else:
            session, manifest = chapter_setup(
                client, seed=seed, pre_claim="yes", judge_consent=True, ui_version=SLOT_UI_VERSION
            )
            frozen = client.post(f"{session.url}/chapters", json=freeze_body(manifest))
            assert frozen.status_code == 200, frozen.text
            for chapter in manifest["chapters"]:
                response = client.post(
                    f"{session.url}/chapter-reviews",
                    json=rating(chapter["chapter_id"], frozen.json()["manifest_sha256"]),
                )
                assert response.status_code == 200, response.text
            assert client.get(f"{session.url}/metrics").status_code == 200
            shown = client.get(f"{session.url}/judge-results").json()
            assert shown["status"] == ("facts_only" if arm == "A" else "unavailable")
            if scenario == "judge_acknowledged":
                ack = {k: shown[k] for k in ("display_sha256", "status")}
                assert client.post(f"{session.url}/judge-exposure", json=ack).status_code == 200
            values = {"$sid": session.sid, "$judge_digest": shown["display_sha256"]}
            if scenario in ("judge_published", "judge_frozen_unavailable"):
                publish(
                    synthetic_publication("member1", session.sid, manifest, frozen.json()),
                    "a" * 64,
                )
                available = client.get(f"{session.url}/judge-results").json()
                assert available["status"] == "available"
                values["$judge_available_digest"] = available["display_sha256"]
                if scenario == "judge_frozen_unavailable":
                    ack = {k: shown[k] for k in ("display_sha256", "status")}
                    assert client.post(f"{session.url}/judge-exposure", json=ack).status_code == 200
    else:
        values = build(scenario, client)
    values = {**values, "$approved_consent_sha256": APPROVED_CONSENT_SHA256}
    req = case["request"]
    path = "/api/v1" + req["path"].replace("$sid", values.get("$sid", "$sid"))
    body = resolve(req.get("body"), values) if "body" in req else None
    resp = client.request(req["method"], path, json=body, headers=req.get("headers"))
    expect = case["expect"]
    data = resp.json()
    error = data.get("error") if isinstance(data, dict) else None
    assert (resp.status_code, error and error["code"]) == (expect["status"], expect["code"]), (
        resp.text
    )
    if "body_subset" in expect:
        assert is_subset(resolve(expect["body_subset"], values), data), data
    assert all(field not in data for field in expect.get("body_absent", [])), data
    if expect.get("details_subset"):
        assert is_subset(expect["details_subset"], error["details"]), error


PLACEHOLDER = re.compile(r"^\$[a-z_0-9]+(:\d+)?$")
KNOWN = set(TABLE["placeholders"]) | {"$doc"}


def _strings(value):
    if isinstance(value, dict):
        for v in value.values():
            yield from _strings(v)
    elif isinstance(value, list):
        for v in value:
            yield from _strings(v)
    elif isinstance(value, str):
        yield value


def test_contract_table_is_well_formed():
    ids = [c["id"] for c in TABLE["cases"]]
    assert len(ids) == len(set(ids)), "case ids must be unique"
    for c in TABLE["cases"]:
        assert c["scenario"] in TABLE["scenarios"], c["id"]
        assert set(c["targets"]) <= {"mock", "server"} and c["targets"], c["id"]
        if len(c["targets"]) == 1:
            assert c.get("reason", "").strip(), f"{c['id']}: a one-sided case needs a reason"
        assert set(c["expect"]) <= {
            "status",
            "code",
            "details_subset",
            "body_subset",
            "body_absent",
        }, c["id"]
        for s in _strings(c["request"].get("body")):
            if s.startswith("$"):
                assert PLACEHOLDER.match(s), (c["id"], s)
                assert s.split(":")[0] in KNOWN or s in KNOWN, (c["id"], s)
        assert "$sid" in c["request"]["path"] or c["scenario"] in NO_SESSION, c["id"]
