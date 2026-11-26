"""Server-recorded display (contract 2.27.0, SPEC 5.16) and the code versions stored with a
session (server_git_sha, client build info), plus their export files."""

import hashlib
import json
import uuid

import pytest
from fastapi.testclient import TestClient

from app.hashing import jcs_bytes
from app.main import app
from app.routes.display import SUMMARY_MAX_BYTES
from app.store import display_sk, get_item, item_json, meta_sk, metrics_sk
from scripts.export import export
from tests.helpers import Session, doc_of, prov, session_body

SUMMARY = {"range_min": 10, "range_max": 30, "conclusion": "partial", "analysis_version": "v5"}
SUMMARY_SHA = hashlib.sha256(jcs_bytes(SUMMARY)).hexdigest()
UI = "results-v9"
GIT = "a" * 40


def _revealed(client) -> Session:
    s = Session.create(client)
    s.send()
    assert s.submit(doc_of([("글", prov())])).status_code == 200
    pre = client.post(f"{s.url}/survey/pre", json={"self_pct": 50, "reason": "판단"})
    assert pre.status_code == 200
    assert client.get(f"{s.url}/metrics").status_code == 200
    return s


def _post_done(client, s: Session) -> None:
    post = {"changed": False, "new_pct": 50, "reason": "", "liked": "", "disliked": ""}
    assert client.post(f"{s.url}/survey/post", json=post).status_code == 200


def _display(client, s: Session, kind="results_shown", **body):
    return client.post(f"{s.url}/display", json={"kind": kind, "results_ui_version": UI, **body})


def _error(resp) -> dict:
    return resp.json()["error"]


def test_results_shown_is_recorded_with_server_time_and_summary(client):
    s = _revealed(client)
    meta_before = get_item("member1", meta_sk(s.sid))
    r = _display(client, s, summary=SUMMARY)
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["kind"] == "results_shown" and body["results_ui_version"] == UI
    assert body["summary"] == SUMMARY and body["summary_sha256"] == SUMMARY_SHA
    assert body["repeat"] is False and body["differs"] is False
    assert body["shown_at"].endswith("Z")
    stored = item_json(get_item("member1", display_sk(s.sid, "results_shown")))
    assert stored["shown_at"] == body["shown_at"]
    assert stored["summary"] == jcs_bytes(SUMMARY).decode()
    # Nothing else of the session changes.
    assert get_item("member1", meta_sk(s.sid)) == meta_before


def test_client_hash_must_match_the_canonical_summary(client):
    s = _revealed(client)
    ok = _display(client, s, summary=SUMMARY, summary_sha256=SUMMARY_SHA)
    assert ok.status_code == 200, ok.text
    s2 = _revealed(client)
    bad = _display(client, s2, summary=SUMMARY, summary_sha256="0" * 64)
    assert bad.status_code == 400
    assert _error(bad)["details"] == {
        "rule": "summary_sha256_mismatch",
        "summary_sha256": SUMMARY_SHA,
    }
    assert get_item("member1", display_sk(s2.sid, "results_shown")) is None
    alone = _display(client, s2, summary_sha256=SUMMARY_SHA)
    assert _error(alone)["details"]["rule"] == "summary_sha256_without_summary"


def test_first_write_wins_and_a_differing_repeat_is_counted_not_stored(client):
    s = _revealed(client)
    first = _display(client, s, summary=SUMMARY).json()
    same = _display(client, s, summary=SUMMARY)
    assert same.status_code == 200
    assert same.json() == {**first, "repeat": True, "differs": False}
    other = {**SUMMARY, "range_max": 40}
    differs = _display(client, s, summary=other)
    assert differs.status_code == 200
    assert differs.json() == {**first, "repeat": True, "differs": True}
    newer_ui = client.post(
        f"{s.url}/display",
        json={"kind": "results_shown", "results_ui_version": "results-v10", "summary": SUMMARY},
    )
    assert newer_ui.json() == {**first, "repeat": True, "differs": True}
    stored = item_json(get_item("member1", display_sk(s.sid, "results_shown")))
    assert stored["shown_at"] == first["shown_at"]
    assert stored["summary_sha256"] == SUMMARY_SHA
    assert stored["repeat_count"] == 3 and stored["differs_count"] == 2
    assert stored["differing_summary_sha256s"] == [hashlib.sha256(jcs_bytes(other)).hexdigest()]
    assert stored["differing_results_ui_versions"] == ["results-v10"]
    # Every repeat is appended with its own server time; nothing is overwritten.
    repeats = stored["repeats"]
    assert [r["differs"] for r in repeats] == [False, True, True]
    assert [r["results_ui_version"] for r in repeats] == [UI, UI, "results-v10"]
    assert [r["at"] for r in repeats] == sorted(r["at"] for r in repeats)
    assert repeats[0]["at"] >= first["shown_at"]
    assert "last_repeat_at" not in stored


def test_differing_summaries_are_kept_up_to_the_cap(client, monkeypatch):
    from app.routes import display

    monkeypatch.setattr(display, "DIFFERING_SUMMARIES_KEPT", 2)
    s = _revealed(client)
    _display(client, s, summary=SUMMARY)
    later = [{**SUMMARY, "range_max": v} for v in (40, 50, 60)]
    for summary in (*later, later[0]):
        assert _display(client, s, summary=summary).json()["differs"] is True
    exported = display.export_record(get_item("member1", display_sk(s.sid, "results_shown")))
    hashes = [hashlib.sha256(jcs_bytes(x)).hexdigest() for x in later]
    assert exported["differing_summary_sha256s"] == sorted(hashes)
    kept = exported["differing_summaries"]
    # The first two differing summaries in full (the repeat of the first is not kept twice).
    assert [k["summary"] for k in kept] == later[:2]
    assert [k["summary_sha256"] for k in kept] == hashes[:2]
    for k in kept:
        assert hashlib.sha256(jcs_bytes(k["summary"])).hexdigest() == k["summary_sha256"]
    assert exported["differs_count"] == 4 and exported["repeat_count"] == 4


def test_repeats_are_kept_up_to_the_cap_and_counted_past_it(client, monkeypatch):
    from app.routes import display

    monkeypatch.setattr(display, "REPEATS_KEPT", 2)
    s = _revealed(client)
    _display(client, s, "post_opened")
    for _ in range(3):
        _display(client, s, "post_opened")
    exported = display.export_record(get_item("member1", display_sk(s.sid, "post_opened")))
    assert exported["repeat_count"] == 3 and len(exported["repeats"]) == 2


def test_rendering_build_is_stored_on_the_first_record_and_each_repeat(client, monkeypatch):
    from app.config import get_settings
    from app.routes import display

    monkeypatch.setattr(get_settings(), "git_sha", "e" * 40)
    s = _revealed(client)
    build = {"build_git_sha": GIT, "variant_tree_sha256": "c" * 64, "sdk_tree_sha256": "f" * 64}
    first = _display(client, s, summary=SUMMARY, **build)
    assert first.status_code == 200, first.text
    # The API answer stays the first-write fields; the builds are in the item and the export.
    assert "build_git_sha" not in first.json()
    newer = {**build, "build_git_sha": "1" * 40}
    again = _display(client, s, summary=SUMMARY, **newer)
    assert again.json()["differs"] is False  # same values shown, by another build
    plain = _display(client, s, summary=SUMMARY)
    assert plain.status_code == 200
    exported = display.export_record(get_item("member1", display_sk(s.sid, "results_shown")))
    assert exported["server_git_sha"] == "e" * 40
    assert {f: exported[f] for f in build} == build
    assert [r.get("build_git_sha") for r in exported["repeats"]] == ["1" * 40, None]
    assert exported["repeats"][0]["sdk_tree_sha256"] == "f" * 64
    unbuilt = _revealed(client)
    _display(client, unbuilt, "post_opened")
    exported = display.export_record(get_item("member1", display_sk(unbuilt.sid, "post_opened")))
    assert {f: exported[f] for f in build} == dict.fromkeys(build)


@pytest.mark.parametrize(
    "fields",
    [
        {"build_git_sha": "abc1234"},
        {"build_git_sha": "A" * 40},
        {"variant_tree_sha256": "dev"},
        {"sdk_tree_sha256": ""},
        {"sdk_tree_sha256": "x" * 101},
    ],
)
def test_display_build_formats(client, fields):
    s = _revealed(client)
    r = _display(client, s, **fields)
    assert (r.status_code, _error(r)["code"]) == (400, "invalid_request"), fields
    assert get_item("member1", display_sk(s.sid, "results_shown")) is None


@pytest.mark.parametrize(
    ("kind", "status_ok", "status_refused"),
    [
        ("results_shown", ("revealed", "post_done"), ("writing", "submitted", "pre_done")),
        ("post_opened", ("revealed", "post_done"), ("writing", "submitted", "pre_done")),
        ("comparison_shown", ("post_done",), ("writing", "submitted", "pre_done", "revealed")),
    ],
)
def test_allowed_statuses(client, kind, status_ok, status_refused):
    sessions: dict[str, Session] = {}
    s = Session.create(client)
    s.send()
    sessions["writing"] = s
    sub = Session.create(client)
    sub.send()
    assert sub.submit(doc_of([("글", prov())])).status_code == 200
    sessions["submitted"] = sub
    pre = Session.create(client)
    pre.send()
    assert pre.submit(doc_of([("글", prov())])).status_code == 200
    assert (
        client.post(f"{pre.url}/survey/pre", json={"self_pct": 5, "reason": "r"}).status_code == 200
    )
    sessions["pre_done"] = pre
    sessions["revealed"] = _revealed(client)
    done = _revealed(client)
    _post_done(client, done)
    sessions["post_done"] = done
    for status in status_ok:
        r = _display(client, sessions[status], kind)
        assert r.status_code == 200, (status, r.text)
        assert r.json()["summary"] is None and r.json()["summary_sha256"] is None
    for status in status_refused:
        r = _display(client, sessions[status], kind)
        assert (r.status_code, _error(r)["code"]) == (409, "conflict"), status
        assert _error(r)["details"] == {"status": status, "kind": kind}


def test_post_opened_before_post_stays_after_post(client):
    s = _revealed(client)
    opened = _display(client, s, "post_opened").json()
    _post_done(client, s)
    again = _display(client, s, "post_opened").json()
    assert again["shown_at"] == opened["shown_at"] and again["repeat"] is True


def test_summary_rules(client):
    s = _revealed(client)
    not_allowed = _display(client, s, "post_opened", summary=SUMMARY)
    assert (not_allowed.status_code, _error(not_allowed)["details"]) == (
        400,
        {"rule": "summary_not_allowed", "kind": "post_opened"},
    )
    # Exactly 8 KB of canonical JSON passes, one byte more is refused.
    pad = SUMMARY_MAX_BYTES - len(jcs_bytes({"x": ""}))
    big = _display(client, s, summary={"x": "y" * (pad + 1)})
    assert big.status_code == 400
    assert _error(big)["details"] == {
        "rule": "summary_too_large",
        "max_bytes": SUMMARY_MAX_BYTES,
        "bytes": SUMMARY_MAX_BYTES + 1,
    }
    assert _display(client, s, summary={"x": "y" * pad}).status_code == 200
    # Shape errors are 400 before the session is read.
    for body in (
        {"kind": "results_seen", "results_ui_version": UI},
        {"kind": "results_shown"},
        {"kind": "results_shown", "results_ui_version": "Results V9"},
        {"kind": "results_shown", "results_ui_version": UI, "summary": [1, 2]},
        {"kind": "results_shown", "results_ui_version": UI, "shown_at": "2026-11-25T00:00:00Z"},
    ):
        r = client.post(f"/api/v1/sessions/{uuid.uuid4()}/display", json=body)
        assert (r.status_code, _error(r)["code"]) == (400, "invalid_request"), body


def test_big_integers_are_not_canonical_json(client):
    s = _revealed(client)
    r = _display(client, s, summary={"n": 2**60})
    assert _error(r)["details"] == {"rule": "summary_not_canonical"}


def test_only_the_owner_can_record(client):
    s = _revealed(client)
    other = TestClient(app, headers={"Authorization": "Bearer dev-member2"})
    r = other.post(f"{s.url}/display", json={"kind": "results_shown", "results_ui_version": UI})
    assert (r.status_code, _error(r)["code"]) == (404, "not_found")
    assert get_item("member1", display_sk(s.sid, "results_shown")) is None


# --- code versions (S1) ---


def test_session_stores_server_git_sha_and_client_build(client, monkeypatch):
    from app.config import get_settings

    plain = client.post("/api/v1/sessions", json=session_body()).json()["session_id"]
    meta = item_json(get_item("member1", meta_sk(plain)))
    assert meta["server_git_sha"] == ""  # local: GIT_SHA unset
    assert "client_build_git_sha" not in meta and "variant_tree_sha256" not in meta

    monkeypatch.setattr(get_settings(), "git_sha", "b" * 40)
    built = client.post(
        "/api/v1/sessions",
        json=session_body(build_git_sha=GIT, variant_tree_sha256="c" * 64),
    )
    assert built.status_code == 200, built.text
    meta = item_json(get_item("member1", meta_sk(built.json()["session_id"])))
    assert meta["server_git_sha"] == "b" * 40
    assert meta["client_build_git_sha"] == GIT
    assert meta["variant_tree_sha256"] == "c" * 64


@pytest.mark.parametrize(
    "fields",
    [
        {"build_git_sha": "abc1234"},
        {"build_git_sha": "A" * 40},
        {"build_git_sha": "dev"},
        {"variant_tree_sha256": "dev"},
        {"variant_tree_sha256": "c" * 63},
        {"build_git_sha": None, "variant_tree_sha256": "c" * 64, "build_info": {}},
    ],
)
def test_client_build_formats(client, fields):
    r = client.post("/api/v1/sessions", json=session_body(**fields))
    assert (r.status_code, _error(r)["code"]) == (400, "invalid_request"), fields


def test_ai_requests_and_metrics_store_server_git_sha(client, monkeypatch):
    from app.config import get_settings

    monkeypatch.setattr(get_settings(), "git_sha", "d" * 40)
    s = Session.create(client)
    s.send()
    ai = s.ai()
    assert ai.status_code == 200, ai.text
    req = item_json(get_item("member1", f"S#{s.sid}#AI#{ai.json()['suggestion_id']}#REQ"))
    assert req["server_git_sha"] == "d" * 40
    assert s.submit(doc_of([("글", prov())])).status_code == 200
    assert (
        client.post(f"{s.url}/survey/pre", json={"self_pct": 5, "reason": "r"}).status_code == 200
    )
    metrics = client.get(f"{s.url}/metrics")
    assert metrics.status_code == 200 and "server_git_sha" not in metrics.json()
    stored = item_json(get_item("member1", metrics_sk(s.sid)))
    assert stored["server_git_sha"] == "d" * 40


# --- export (S2, S3) ---


def test_export_writes_event_times_and_display(client, tmp_path):
    s = _revealed(client)
    first = _display(client, s, summary=SUMMARY).json()
    _display(client, s, summary={**SUMMARY, "range_min": 0})
    opened = _display(client, s, "post_opened").json()
    files = export(tmp_path)
    base = tmp_path / "member1" / s.sid
    events = [json.loads(line) for line in (base / "events.jsonl").read_text().splitlines()]
    times = [json.loads(line) for line in (base / "event_times.jsonl").read_text().splitlines()]
    assert [t["seq"] for t in times] == [e["seq"] for e in events] == [1]
    stored = item_json(get_item("member1", f"S#{s.sid}#EV#{1:08d}"))
    assert times == [{"received_at": stored["received_at"], "seq": 1}]
    display = json.loads((base / "display.json").read_text())
    assert set(display) == {"results_shown", "post_opened"}
    shown = display["results_shown"]
    assert {k: shown[k] for k in first if k not in ("repeat", "differs")} == {
        k: v for k, v in first.items() if k not in ("repeat", "differs")
    }
    assert shown["repeat_count"] == 1 and shown["differs_count"] == 1
    later = {**SUMMARY, "range_min": 0}
    assert [r["summary_sha256"] for r in shown["repeats"]] == shown["differing_summary_sha256s"]
    assert [d["summary"] for d in shown["differing_summaries"]] == [later]
    assert shown["server_git_sha"] == "" and shown["build_git_sha"] is None
    assert display["post_opened"]["shown_at"] == opened["shown_at"]
    assert display["post_opened"]["repeat_count"] == 0
    for name in ("event_times.jsonl", "display.json"):
        assert f"member1/{s.sid}/{name}" in files
    # A session without displays gets an empty object.
    plain = Session.create(client)
    export(tmp_path / "again")
    assert (tmp_path / "again" / "member1" / plain.sid / "display.json").read_text() == "{}\n"
    assert (tmp_path / "again" / "member1" / plain.sid / "event_times.jsonl").read_text() == ""
