"""Protocol rules: the creation matrix, submit ranges and review modes stay as they were.

The expected values below were captured from the code before `app/protocols.py` existed
(hand-written checks in routes/sessions.py), so the table must reproduce them exactly.
"""

import itertools
import json
import uuid
from pathlib import Path

import pytest

from app import protocols
from app.errors import ApiError
from app.hashing import json_sha256
from app.store import get_client, key, meta_sk, table
from tests.helpers import Session, doc_of, prov, session_body

PROTOCOL_IDS = (
    "keyword-adoption-v1",
    "keyword-adoption-v2",
    "keyword-chapter-v1",
    "keyword-chapter-v2",
)
JR = "junhyun-review"
RC = "rubric-copyright"
SRC = "seungwoo-rubric-copyright"
CHAR_PAIRS = [(None, None), (180, None), (400, None), (None, 700), (180, 700), (400, 700)]

# (variant, protocol, review_enabled, submit_min_chars, submit_max_chars) that are accepted.
# Everything else in the matrix is `400 invalid_request`.
ACCEPTED = {
    ("_template", None, False, None, None),
    ("_template", None, True, None, None),
    (JR, None, False, None, None),
    (JR, None, True, None, None),
    ("_template", "keyword-adoption-v1", True, None, None),
    (JR, "keyword-adoption-v1", True, None, None),
    ("_template", "keyword-adoption-v2", True, None, None),
    (JR, "keyword-adoption-v2", True, None, None),
    (JR, "keyword-adoption-v2", True, 180, None),
    (JR, "keyword-chapter-v1", True, 400, 700),
    (JR, "keyword-chapter-v2", True, 400, 700),
}


@pytest.fixture(autouse=True)
def junhyun_buttons(buttons_dir):
    folder = buttons_dir / JR
    folder.mkdir(exist_ok=True)
    (folder / "buttons.yaml").write_bytes((buttons_dir / "_template" / "buttons.yaml").read_bytes())
    for variant in (RC, SRC):
        folder = buttons_dir / variant
        folder.mkdir(exist_ok=True)
        template = (buttons_dir / "_template" / "buttons.yaml").read_bytes()
        (folder / "buttons.yaml").write_bytes(template)


def seed(protocol: str) -> dict:
    body = {"protocol": protocol, "question": "경험?", "keywords": ["변화"], "intent": "작은 변화"}
    if protocol == "keyword-chapter-v2":
        body["study_role"] = "free"
    return body


def create_body(variant, protocol, review, low, high) -> dict:
    body = session_body(variant=variant)
    if review:
        body["review_enabled"] = True
    if protocol:
        body["keyword_seed"] = seed(protocol)
    if protocol == "keyword-chapter-v2":
        body["results_ui_version"] = "results-test-v1"
    if low is not None:
        body["submit_min_chars"] = low
    if high is not None:
        body["submit_max_chars"] = high
    return body


def test_creation_matrix(client):
    outcomes = {}
    for variant, protocol, review, (low, high) in itertools.product(
        ("_template", JR), (None, *PROTOCOL_IDS), (False, True), CHAR_PAIRS
    ):
        r = client.post("/api/v1/sessions", json=create_body(variant, protocol, review, low, high))
        case = (variant, protocol, review, low, high)
        outcomes[case] = r.status_code
        if r.status_code != 200:
            assert r.json()["error"]["code"] == "invalid_request", case
    assert {c for c, code in outcomes.items() if code == 200} == ACCEPTED
    assert {code for code in outcomes.values()} == {200, 400}


@pytest.mark.parametrize(
    "extra",
    [
        {"submit_min_chars": 175},
        {"submit_min_chars": 400, "submit_max_chars": 600},
        {"keyword_seed": {**seed("keyword-adoption-v2"), "protocol": "other"}},
    ],
)
def test_values_outside_the_schema_are_400(client, extra):
    body = {**create_body(JR, "keyword-adoption-v2", True, None, None), **extra}
    r = client.post("/api/v1/sessions", json=body)
    assert r.status_code == 400
    assert r.json()["error"]["code"] == "invalid_request"


def test_unknown_protocol_message_lists_the_protocols_in_order(client):
    body = create_body(JR, "keyword-adoption-v2", True, None, None)
    body["keyword_seed"]["protocol"] = "other"
    msgs = [
        e["msg"]
        for e in client.post("/api/v1/sessions", json=body).json()["error"]["details"]["errors"]
    ]
    assert msgs == [
        "Input should be 'keyword-adoption-v1', 'keyword-adoption-v2', "
        "'keyword-chapter-v1' or 'keyword-chapter-v2'"
    ]


def test_openapi_protocol_enum_keeps_existing_ids_and_adds_v2(client):
    schema = client.get("/openapi.json").json()["components"]["schemas"]["KeywordSeed"]
    assert schema["properties"]["protocol"]["enum"] == list(PROTOCOL_IDS)


def start(client, variant="_template", protocol=None, review=False, low=None, high=None):
    r = client.post("/api/v1/sessions", json=create_body(variant, protocol, review, low, high))
    assert r.status_code == 200, r.text
    s = Session(client, r.json()["session_id"], str(uuid.uuid4()))
    assert s.lease().status_code == 200
    return s


def submit_chars(s: Session, chars: int):
    text = "가" * chars
    step = {
        "stepType": "replace",
        "from": 1,
        "to": 1,
        "slice": {"content": [{"type": "text", "text": text}]},
    }
    s.send(payload={"steps": [step], "chars": {"inserted": chars, "deleted": 0}})
    return s.submit(doc_of([(text, prov())]), text=text)


@pytest.mark.real_submit_length
@pytest.mark.parametrize(
    ("args", "low", "high"),
    [
        ({}, 120, 200),
        ({"review": True, "protocol": "keyword-adoption-v1"}, 120, 200),
        ({"variant": JR, "review": True, "protocol": "keyword-adoption-v2"}, 120, 200),
        ({"variant": JR, "review": True, "protocol": "keyword-adoption-v2", "low": 180}, 180, 200),
        ({"variant": RC}, 120, 200),
        ({"variant": RC, "low": 120, "high": 700}, 120, 700),
    ],
)
def test_submit_range_per_stored_policy(client, args, low, high):
    for chars, ok in ((low - 1, False), (low, True), (high, True), (high + 1, False)):
        s = start(client, **args)
        r = submit_chars(s, chars)
        if ok:
            assert r.status_code == 200, (args, chars, r.text)
        else:
            assert r.status_code == 400
            assert r.json()["error"]["details"] == {"chars": chars, "min": low, "max": high}


ADOPTION_BODY = {
    "seq": 1,
    "event_id": str(uuid.uuid4()),
    "rubric_version": "adoption-v1",
    "ratings": {"content": "1", "structure": "1", "expression": "1", "word": "1"},
    "ownership": 3,
    "reason": "이유",
}


def mode_sessions(client):
    return {
        "none": start(client),
        "baseline-v1": start(client, review=True),
        "keyword-v1": start(client, review=True, protocol="keyword-adoption-v1"),
        "keyword-v2": start(client, variant=JR, review=True, protocol="keyword-adoption-v2"),
        "chapter": start(client, JR, "keyword-chapter-v1", True, 400, 700),
    }


def test_review_mode_gates_while_writing(client):
    """AI and submit wait for a baseline only in the seedless review mode; baseline rules."""
    sessions = mode_sessions(client)
    got = {}
    for name, s in sessions.items():
        s.send()
        base = client.get(f"{s.url}/baseline").json()
        doc = doc_of([("인간 초안", prov())])
        freeze = client.post(
            f"{s.url}/baseline",
            json={
                "client_id": s.client_id,
                "seq": s.last_seq,
                "doc": doc,
                "doc_sha256": json_sha256(doc),
                "intent": "의도",
            },
        )
        review = client.get(f"{s.url}/review")
        adoption = client.post(f"{s.url}/adoption-review", json=ADOPTION_BODY)
        got[name] = {
            "enabled": base["enabled"],
            "seed": "seed" in base,
            "freeze": (freeze.status_code, freeze.json().get("error", {}).get("code")),
            "review": (review.status_code, review.json()["error"]["code"]),
            "adoption": (adoption.status_code, adoption.json()["error"]["code"]),
        }
    assert got == {
        "none": {
            "enabled": False,
            "seed": False,
            "freeze": (409, "review_disabled"),
            "review": (409, "review_disabled"),
            "adoption": (409, "review_disabled"),
        },
        "baseline-v1": {
            "enabled": True,
            "seed": False,
            "freeze": (200, None),
            "review": (409, "conflict"),
            "adoption": (409, "conflict"),
        },
        "keyword-v1": {
            "enabled": True,
            "seed": True,
            "freeze": (409, "conflict"),
            "review": (409, "conflict"),
            "adoption": (409, "conflict"),
        },
        "keyword-v2": {
            "enabled": True,
            "seed": True,
            "freeze": (409, "conflict"),
            "review": (409, "conflict"),
            "adoption": (409, "conflict"),
        },
        "chapter": {
            "enabled": True,
            "seed": True,
            "freeze": (409, "conflict"),
            "review": (409, "conflict"),
            "adoption": (409, "conflict"),
        },
    }


def test_baseline_required_only_without_a_seed(client):
    got = {}
    for name, s in mode_sessions(client).items():
        s.send()
        ai = s.ai()
        sub = s.submit(doc_of([("글", prov())]))
        got[name] = (
            ai.json().get("error", {}).get("code"),
            sub.json().get("error", {}).get("code"),
        )
    # The Chapter session fails its document check first (one short paragraph is fine here,
    # so it reaches the length rule only with real lengths; tiny docs pass the patched range).
    assert got["baseline-v1"] == ("baseline_required", "baseline_required")
    for name in ("none", "keyword-v1", "keyword-v2"):
        assert got[name] == (None, None), name
    assert got["chapter"][0] is None


def test_review_statuses_per_mode(client):
    """GET /review opens at pre_done for seeded sessions and at revealed for the others."""
    got = {}
    for name, s in mode_sessions(client).items():
        s.send()
        if name == "baseline-v1":
            doc = doc_of([("인간 초안", prov())])
            client.post(
                f"{s.url}/baseline",
                json={
                    "client_id": s.client_id,
                    "seq": s.last_seq,
                    "doc": doc,
                    "doc_sha256": json_sha256(doc),
                    "intent": "의도",
                },
            )
            s.send()  # submit stores a new snapshot after the frozen one
        if name == "chapter":
            continue  # Chapter documents need the 400-char shape (tests/test_chapter_review.py).
        sub = s.submit(doc_of([("글", prov())]))
        assert sub.status_code == 200, (name, sub.text)
        statuses = []
        statuses.append(client.get(f"{s.url}/review").status_code)
        assert (
            client.post(f"{s.url}/survey/pre", json={"self_pct": 50, "reason": "판단"}).status_code
            == 200
        )
        statuses.append(client.get(f"{s.url}/review").status_code)
        statuses.append(client.get(f"{s.url}/metrics").status_code)
        got[name] = statuses
    assert got == {
        "none": [409, 409, 200],
        "baseline-v1": [409, 409, 200],
        # No AI acceptance: nothing to rate, so adoption is complete and results open.
        "keyword-v1": [409, 200, 200],
        "keyword-v2": [409, 200, 200],
    }


FIXTURES = Path(__file__).resolve().parents[3] / "editor/packages/editor-sdk/test/fixtures"


@pytest.mark.real_submit_length
def test_table_matches_the_shared_fixture():
    """The SDK checks src/protocols.ts against the same file (test/protocols.test.ts)."""
    fixture = json.loads((FIXTURES / "protocols.json").read_text(encoding="utf-8"))
    low, high = protocols.SUBMIT_CHARS
    assert fixture["default_submit"] == {"min": low, "max": high}
    rows = [
        {
            "id": p.id,
            "review_kind": p.review_kind,
            "selection_policy": p.selection_policy,
            "submit_policies": [
                {
                    "min_chars": s.min_chars,
                    "max_chars": s.max_chars,
                    "variants": sorted(s.variants) if s.variants is not None else None,
                }
                for s in p.submit_policies
            ],
            "creatable": p.creatable,
            "document_check": p.document_check is not None,
        }
        for p in protocols.PROTOCOLS.values()
    ]
    assert rows == fixture["protocols"]
    assert list(protocols.PROTOCOLS) == list(PROTOCOL_IDS)
    assert sorted(protocols.COPYRIGHT_VARIANTS) == fixture["copyright_variants"]
    assert [
        {
            "min_chars": s.min_chars,
            "max_chars": s.max_chars,
            "variants": sorted(s.variants) if s.variants is not None else None,
        }
        for s in protocols.NO_SEED_SUBMIT
    ] == fixture["no_seed_submit"]


def meta_of(**fields) -> dict:
    meta = {}
    if fields.get("review"):
        meta["review_enabled"] = {"BOOL": True}
    if fields.get("protocol"):
        meta["keyword_seed"] = {"S": json.dumps(seed(fields["protocol"]))}
    for name in ("submit_min_chars", "submit_max_chars"):
        if name in fields:
            meta[name] = {"N": str(fields[name])}
    return meta


def test_review_mode_of_each_meta_shape():
    assert protocols.review_mode(meta_of()) == "none"
    assert protocols.review_mode(meta_of(review=True)) == "baseline-v1"
    assert protocols.review_mode(meta_of(review=True, protocol="keyword-adoption-v2")) == "keyword"
    assert protocols.baseline_missing(meta_of(review=True))
    assert not protocols.baseline_missing({**meta_of(review=True), "baseline_seq": {"N": "1"}})
    assert not protocols.baseline_missing(meta_of(review=True, protocol="keyword-adoption-v1"))
    assert not protocols.baseline_missing(meta_of())


@pytest.mark.real_submit_length
def test_submit_range_reads_stored_fields_else_legacy():
    legacy_v2 = meta_of(review=True, protocol="keyword-adoption-v2")
    assert protocols.submit_range(legacy_v2) == (120, 200)
    assert protocols.submit_range({**legacy_v2, **meta_of(submit_min_chars=180)}) == (180, 200)
    chapter = meta_of(protocol="keyword-chapter-v1", submit_min_chars=400, submit_max_chars=700)
    assert protocols.submit_range(chapter) == (400, 700)


def test_protocol_of_refuses_an_unknown_stored_protocol():
    assert protocols.protocol_of(meta_of()) is None
    assert protocols.protocol_of(meta_of(protocol="keyword-adoption-v1")).review_kind == "adoption"
    with pytest.raises(ApiError) as err:
        protocols.protocol_of(meta_of(protocol="keyword-adoption-v9"))
    assert (err.value.status, err.value.code) == (500, "unknown_protocol")


def test_unknown_stored_protocol_is_500_not_a_normal_session(client):
    s = start(client, review=True, protocol="keyword-adoption-v1")
    get_client().update_item(
        TableName=table(),
        Key=key("member1", meta_sk(s.sid)),
        UpdateExpression="SET keyword_seed = :s",
        ExpressionAttributeValues={":s": {"S": json.dumps(seed("keyword-adoption-v9"))}},
    )
    s.send()
    r = s.submit(doc_of([("글", prov())]))
    assert r.status_code == 500
    assert r.json()["error"]["code"] == "unknown_protocol"


@pytest.mark.parametrize(
    ("variant", "low", "high", "ok"),
    [
        (RC, 120, 700, True),
        (RC, None, None, True),
        ("_template", 120, 700, False),
        (JR, 120, 700, False),
        (RC, 120, 699, False),
        (RC, 400, 700, False),
        (SRC, 120, 700, True),
        (SRC, None, None, True),
        (SRC, 120, 699, False),
    ],
)
def test_no_seed_submit_policies(client, variant, low, high, ok):
    """Only the copyright variants may store 120–700 without a seed; nothing else changes."""
    r = client.post("/api/v1/sessions", json=create_body(variant, None, False, low, high))
    assert r.status_code == (200 if ok else 400), r.text
