"""export: AI texts over 64 KB come back from the blob store into ai.jsonl (SPEC 5.11, 6.2)."""

import json
import re
import uuid

import pytest

from app import blobs
from app.store import ai_res_sk, get_client, key, n, s, table
from scripts import export as export_mod
from scripts.export import export
from tests.helpers import Session, doc_of, prov, resolution, session_body

BIG = "가" * 30_000  # 90 KB in UTF-8, over blobs.AI_TEXT_LIMIT


def _put_big_res(sid: str) -> str:
    rid = str(uuid.uuid4())
    get_client().put_item(
        TableName=table(),
        Item={
            **key("member1", ai_res_sk(sid, rid, 1)),
            **blobs.text_attr("member1", sid, rid, "res-1", "raw", BIG),
            "model_id": s("mock"),
            "latency_ms": n(0),
            "created_at": s("2026-11-15T00:00:00.000Z"),
        },
    )
    return rid


@pytest.fixture
def broken_res(sess):
    """A big RES whose blob the test breaks; removed afterwards, because every later export
    in this test run scans the same table."""
    rid = _put_big_res(sess.sid)
    yield rid
    get_client().delete_item(TableName=table(), Key=key("member1", ai_res_sk(sess.sid, rid, 1)))


def _ai_lines(out, sid):
    return [
        json.loads(line) for line in (out / "member1" / sid / "ai.jsonl").read_text().splitlines()
    ]


def test_large_ai_text_is_restored_in_the_export(sess, tmp_path):
    rid = _put_big_res(sess.sid)
    export(tmp_path)
    res = next(r for r in _ai_lines(tmp_path, sess.sid) if r["SK"].endswith(f"{rid}#RES#1"))
    assert res["raw"] == BIG
    assert res["raw_s3_key"] and res["raw_sha256"]  # references stay


def test_a_changed_ai_blob_stops_the_export(sess, broken_res, tmp_path):
    rid = broken_res
    blob_key = blobs.ai_text_key("member1", sess.sid, rid, "res-1")
    blobs.put_json(blob_key, {"raw": BIG + "!"})
    with pytest.raises(RuntimeError, match="does not match its hash"):
        export(tmp_path / "out")
    assert not (tmp_path / "out").exists()  # staged beside --out, never half written


def test_a_missing_ai_blob_stops_the_export(sess, broken_res, tmp_path):
    rid = broken_res
    (blobs.root() / blobs.ai_text_key("member1", sess.sid, rid, "res-1")).unlink()
    with pytest.raises(FileNotFoundError):
        export(tmp_path / "out")


# --- Per-protocol export files (item 6a): golden against the frozen pre-refactor export ---


def _adoption_reviewed(client, protocol: str) -> Session:
    """A keyword adoption session with one accepted AI answer, submitted, PRE done, reviewed."""
    from tests.test_adoption import SEED

    created = client.post(
        "/api/v1/sessions",
        json=session_body(review_enabled=True, keyword_seed={**SEED, "protocol": protocol}),
    )
    assert created.status_code == 200, created.text
    s = Session(client, created.json()["session_id"], str(uuid.uuid4()))
    assert s.lease().status_code == 200
    ai = s.ai().json()
    s.send(
        "ai_accept",
        resolution(
            "ai_accept", ai, steps=[{"stepType": "replace"}], chars={"inserted": 1, "deleted": 0}
        ),
    )
    assert s.submit(doc_of([("최종 글", prov())])).status_code == 200
    pre = client.post(f"{s.url}/survey/pre", json={"self_pct": 70, "reason": "의도"})
    assert pre.status_code == 200
    targets = client.get(f"{s.url}/review").json()["adoption"]["targets"]
    for target in targets:
        body = {
            "seq": target["seq"],
            "event_id": target["event_id"],
            "rubric_version": "adoption-v1",
            "ratings": {"content": "1", "structure": "5", "expression": "2", "word": "3"},
            "ownership": 3,
            "reason": "내 뜻",
        }
        if "end_seq" in target:
            body["end_seq"] = target["end_seq"]
        response = client.post(f"{s.url}/adoption-review", json=body)
        assert response.status_code == 200, response.text
    return s


def _review_only(client) -> Session:
    from tests.helpers import make_event
    from tests.test_review import baseline_body, response_body, reveal, review_session

    s = review_session(client)
    assert client.post(f"{s.url}/baseline", json=baseline_body(s)).status_code == 200
    ev = make_event(s.sid, 2, payload={"steps": [], "chars": {"inserted": 1, "deleted": 0}})
    assert s.post_events(1, [ev]).status_code == 200
    s.last_seq = 2
    reveal(s)
    assert client.post(f"{s.url}/review", json=response_body(2, ev["event_id"])).status_code == 200
    return s


def _chapter(client, schema: str | None, *, v2: bool = False) -> Session:
    from tests.test_chapter_review import SEED, chapter_setup, freeze_body, rating

    seed = {**SEED, "protocol": "keyword-chapter-v2", "study_role": "free"} if v2 else SEED
    s, manifest = chapter_setup(client, seed=seed, pre_claim="yes" if v2 else None)
    if schema is not None:
        frozen = client.post(f"{s.url}/chapters", json=freeze_body(manifest, schema=schema))
        assert frozen.status_code == 200, frozen.text
        body = rating("C01", frozen.json()["manifest_sha256"])
        assert client.post(f"{s.url}/chapter-reviews", json=body).status_code == 200
    return s


# event_times.jsonl and display.json (contract 2.27.0) are in every session folder.
COMMON = {
    "meta.json",
    "events.jsonl",
    "ai.jsonl",
    "surveys.json",
    "metrics.json",
    "event_times.jsonl",
    "display.json",
}
REVIEW = {"baseline.json", "reviews.json"}
SEEDED = REVIEW | {"seed.json", "adoption_reviews.json"}
CHAPTER = SEEDED | {"chapter_manifest.json", "chapter_reviews.json"}


@pytest.fixture
def protocol_sessions(client, buttons_dir) -> dict[str, Session]:
    folder = buttons_dir / "junhyun-review"
    folder.mkdir(exist_ok=True)
    (folder / "buttons.yaml").write_bytes((buttons_dir / "_template" / "buttons.yaml").read_bytes())
    plain = Session.create(client)
    plain.send(payload={"steps": [], "chars": {"inserted": 1, "deleted": 0}})
    return {
        "plain": plain,
        "review-only": _review_only(client),
        "adoption-v1": _adoption_reviewed(client, "keyword-adoption-v1"),
        "adoption-v2": _adoption_reviewed(client, "keyword-adoption-v2"),
        "chapter-unfrozen": _chapter(client, None),
        "chapter-v1": _chapter(client, "chapter-evidence-v1"),
        "chapter-v2": _chapter(client, "chapter-evidence-v2"),
        "chapter-protocol-v2": _chapter(client, "chapter-evidence-v2", v2=True),
    }


def _session_files(out, sid: str) -> set[str]:
    base = out / "member1" / sid
    return {p.relative_to(base).as_posix() for p in base.rglob("*") if p.is_file()} - {
        p.relative_to(base).as_posix() for p in (base / "snapshots").rglob("*")
    }


def test_protocol_files_are_byte_identical_to_the_frozen_export(protocol_sessions, tmp_path):
    from tests.export_legacy import export as legacy_export

    old, new = tmp_path / "old", tmp_path / "new"
    legacy_files = legacy_export(old)
    files = export(new)
    added = set(files) - set(legacy_files)
    v2_dirs = {
        str(path.parent.relative_to(new))
        for path in new.glob("*/*/seed.json")
        if json.loads(path.read_text())["protocol"] == "keyword-chapter-v2"
    }
    judge_files = {
        str(path.parent.relative_to(new) / "judge_disclosure.json")
        for path in new.glob("*/*/meta.json")
        if json.loads(path.read_text()).get("judge_arm")
    }
    # Member-level consent files (contract 2.26.0) of members other tests in this run made.
    participant_files = {str(path.relative_to(new)) for path in new.glob("*/participant.json")}
    # Every session's server receive times and recorded displays (contract 2.27.0).
    session_files = {
        str(path.parent.relative_to(new) / name)
        for path in new.glob("*/*/meta.json")
        for name in ("event_times.jsonl", "display.json")
    }
    # The Judge worker file of -judge-ab-v7 consenters (contract 2.28.0) other tests made.
    worker_files = {
        str(path.parent.relative_to(new) / "judge_worker.json")
        for path in new.glob("*/*/meta.json")
        if (meta := json.loads(path.read_text())).get("judge_arm")
        and meta.get("results_ui_version") == "junhyun-review-pilot-chapter-judge-ab-v7"
    }
    assert (
        added
        == {
            f"{directory}/{name}"
            for directory in v2_dirs
            for name in ("chapter_manifest.json", "chapter_reviews.json")
        }
        | judge_files
        | participant_files
        | session_files
        | worker_files
    )
    assert {rel: digest for rel, digest in files.items() if rel not in added} == legacy_files
    assert json.loads((new / "manifest.json").read_text())["files"] == files
    for rel in legacy_files:
        assert (new / rel).read_bytes() == (old / rel).read_bytes(), rel


def test_protocol_file_sets_keep_todays_quirks(protocol_sessions, tmp_path):
    export(tmp_path)
    expected = {
        "plain": COMMON,
        "review-only": COMMON | REVIEW,
        "adoption-v1": COMMON | SEEDED,
        "adoption-v2": COMMON | SEEDED,
        "chapter-unfrozen": COMMON | CHAPTER,
        "chapter-v1": COMMON | CHAPTER,
        "chapter-v2": COMMON | CHAPTER,
        "chapter-protocol-v2": COMMON | CHAPTER,
    }
    for name, session in protocol_sessions.items():
        assert _session_files(tmp_path, session.sid) == expected[name], name
    base = tmp_path / "member1"
    # Quirk (a): a Chapter session also has an empty adoption_reviews.json.
    chapter = base / protocol_sessions["chapter-v2"].sid
    assert (chapter / "adoption_reviews.json").read_text() == "[]\n"
    # Quirk (b): an unfrozen Chapter session has chapter_manifest.json with null.
    unfrozen = base / protocol_sessions["chapter-unfrozen"].sid
    assert (unfrozen / "chapter_manifest.json").read_text() == "null\n"
    assert (unfrozen / "chapter_reviews.json").read_text() == "[]\n"
    frozen = json.loads((chapter / "chapter_manifest.json").read_text())
    assert isinstance(frozen["manifest"], dict) and isinstance(frozen["coverage"], dict)
    for name in ("adoption-v1", "adoption-v2"):
        path = base / protocol_sessions[name].sid / "adoption_reviews.json"
        rows = json.loads(path.read_text())
        assert rows and all(json.loads(r["response"]) for r in rows), name


def assert_scoped_export(whole, whole_files, out, member, sid, monkeypatch):
    from scripts.export import export_session

    client = get_client()
    query, read_blob = client.query, blobs.get_json
    queries, reads = [], []
    base = f"{member}/{sid}/"

    def scoped_query(**kwargs):
        values = kwargs["ExpressionAttributeValues"]
        assert kwargs["ConsistentRead"] is True
        assert values[":pk"]["S"] in (f"M#{member}", f"JW#{member}#{sid}")
        if values[":pk"]["S"] == f"M#{member}":
            assert values[":p"]["S"] == f"S#{sid}#"
        queries.append(kwargs)
        return query(**kwargs, Limit=2)

    def scoped_blob(blob_key):
        assert any(
            blob_key.startswith(root + "/" + base)
            for root in ("snapshots", "blobs/events", "events", "blobs/ai")
        )
        reads.append(blob_key)
        return read_blob(blob_key)

    with monkeypatch.context() as guard:
        guard.setattr(client, "query", scoped_query)
        guard.setattr(client, "scan", lambda **_: pytest.fail("scoped export scanned the table"))
        guard.setattr(blobs, "get_json", scoped_blob)
        files = export_session(out, member, sid)
    assert files == {name: digest for name, digest in whole_files.items() if name.startswith(base)}
    assert set(files) | {"manifest.json"} == {
        p.relative_to(out).as_posix() for p in out.rglob("*") if p.is_file()
    }
    assert json.loads((out / "manifest.json").read_text())["files"] == files
    for rel in files:
        assert (out / rel).read_bytes() == (whole / rel).read_bytes(), rel
    assert any("ExclusiveStartKey" in q for q in queries)
    return queries, reads


def test_scoped_exports_match_full_export(protocol_sessions, tmp_path, monkeypatch):
    plain = protocol_sessions["plain"]
    _put_big_res(plain.sid)
    whole = tmp_path / "whole"
    whole_files = export(whole)
    for name, session in protocol_sessions.items():
        queries, reads = assert_scoped_export(
            whole, whole_files, tmp_path / name, "member1", session.sid, monkeypatch
        )
        assert all(q["ExpressionAttributeValues"][":pk"]["S"] == "M#member1" for q in queries)
        if name == "plain":
            assert any(read.startswith("blobs/ai/") for read in reads)


def test_scoped_export_rejects_missing_or_unsafe_data_without_publishing(sess, tmp_path):
    from scripts.export import export_session

    out = tmp_path / "output"
    with pytest.raises(ValueError, match="META not found"):
        export_session(out, "member1", str(uuid.uuid4()))
    with pytest.raises(ValueError, match="identifier"):
        export_session(out, "../member1", sess.sid)
    with pytest.raises(ValueError):
        export_session(out, "member1", f"{sess.sid}/other")
    assert not out.exists()
    out.mkdir()
    keep = out / "old"
    keep.write_text("keep")
    with pytest.raises(ValueError, match="new or empty"):
        export_session(out, "member1", sess.sid)
    assert keep.read_text() == "keep"


def test_scoped_export_missing_blob_leaves_destination_empty(sess, broken_res, tmp_path):
    from scripts.export import export_session

    name = blobs.ai_text_key("member1", sess.sid, broken_res, "res-1")
    (blobs.root() / name).unlink()
    with pytest.raises(FileNotFoundError):
        export_session(tmp_path, "member1", sess.sid)
    assert not list(tmp_path.iterdir())


@pytest.mark.parametrize("recovered", [True, False], ids=["paged-read-recovered", "stable-gap"])
def test_scoped_export_rechecks_an_incomplete_read(sess, tmp_path, monkeypatch, recovered):
    from scripts import export as export_mod

    sess.send(payload={"steps": [], "chars": {"inserted": 1, "deleted": 0}})
    member = "member1"
    prefix = f"S#{sess.sid}#"
    complete = export_mod.query_prefix(member, prefix)
    without_events = [row for row in complete if not row["SK"]["S"].startswith(prefix + "EV#")]
    assert len(complete) == len(without_events) + 1
    reads = []

    def query(request_member, request_prefix):
        assert (request_member, request_prefix) == (member, prefix)
        reads.append(request_prefix)
        return complete if recovered and len(reads) > 1 else without_events

    monkeypatch.setattr(export_mod, "query_prefix", query)
    out = tmp_path / "scoped"
    if recovered:
        files = export_mod.export_session(out, member, sess.sid)
        assert f"{member}/{sess.sid}/events.jsonl" in files
        assert len((out / member / sess.sid / "events.jsonl").read_text().splitlines()) == 1
    else:
        with pytest.raises(ValueError, match="incomplete session events"):
            export_mod.export_session(out, member, sess.sid)
        assert not out.exists()
    assert len(reads) == 2


# --- One export, one manifest (check S8): where/when, per-session event counts, empty --out ---


def test_manifest_records_origin_and_session_event_counts(sess, tmp_path):
    sess.send(payload={"steps": [], "chars": {"inserted": 1, "deleted": 0}})
    out = tmp_path / "export"
    files = export(out)
    manifest = json.loads((out / "manifest.json").read_text())
    assert manifest["files"] == files
    assert manifest["table"] == table()  # cowrite-<env> -> <env> (tests: cowrite-test-<id>)
    assert manifest["env"] == table().removeprefix("cowrite-") != table()
    assert re.fullmatch(r"\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z", manifest["exported_at"])
    assert manifest["git_sha"] is None or re.fullmatch(r"[0-9a-f]{40}", manifest["git_sha"])
    assert manifest["git_dirty"] in (None, True, False)
    # Every exported session folder, and only those, with the lines of its events.jsonl.
    folders = {str(p.parent.relative_to(out)) for p in out.glob("*/*/meta.json")}
    assert set(manifest["sessions"]) == folders
    for base, entry in manifest["sessions"].items():
        lines = (out / base / "events.jsonl").read_text().splitlines()
        assert entry == {"event_count": len(lines)}, base
    assert manifest["sessions"][f"member1/{sess.sid}"]["event_count"] == sess.last_seq >= 1

    scoped = tmp_path / "scoped"
    export_mod.export_session(scoped, "member1", sess.sid)
    one = json.loads((scoped / "manifest.json").read_text())
    assert one["sessions"] == {f"member1/{sess.sid}": manifest["sessions"][f"member1/{sess.sid}"]}
    assert one["env"] == manifest["env"] and one["exported_at"] >= manifest["exported_at"]


def test_full_export_refuses_a_nonempty_out(sess, tmp_path, capsys):
    out = tmp_path / "export"
    out.mkdir()
    (out / "old").write_text("keep")
    with pytest.raises(ValueError, match="new or empty"):
        export(out)
    with pytest.raises(SystemExit) as stopped:
        export_mod.main(["--out", str(out)])
    assert stopped.value.code == 2 and "new or empty" in capsys.readouterr().err
    assert [p.name for p in out.iterdir()] == ["old"]
    # A file in place of the folder is refused too; an existing empty folder is filled.
    (tmp_path / "file").write_text("x")
    with pytest.raises(ValueError, match="new or empty"):
        export(tmp_path / "file")
    empty = tmp_path / "empty"
    empty.mkdir()
    assert export(empty) and (empty / "manifest.json").exists()


# --- --members: export only the listed members (study handover: user11-user30) ---


def test_parse_members_ranges_and_lists():
    assert export_mod.parse_members("user11-user13,user20, lead") == [
        "lead",
        "user11",
        "user12",
        "user13",
        "user20",
    ]
    assert export_mod.parse_members("user11-user30") == [f"user{i}" for i in range(11, 31)]
    for bad in ("", "user5-user3", "user1-member4", "User1", "user1,,user2", "a b"):
        with pytest.raises(ValueError):
            export_mod.parse_members(bad)


def test_members_export_leaves_everyone_else_out(sess, tmp_path, capsys):
    from fastapi.testclient import TestClient

    from app.main import app

    other = Session.create(TestClient(app, headers={"Authorization": "Bearer dev-member2"}))
    sess.send(payload={"steps": [], "chars": {"inserted": 1, "deleted": 0}})
    other.send(payload={"steps": [], "chars": {"inserted": 1, "deleted": 0}})

    full = tmp_path / "full"
    export(full)
    assert "members" not in json.loads((full / "manifest.json").read_text())  # unchanged shape

    out = tmp_path / "only"
    assert export_mod.main(["--out", str(out), "--members", "member2"]) == 0
    manifest = json.loads((out / "manifest.json").read_text())
    assert manifest["members"] == ["member2"]
    # The table is shared across the test run, so member2 may have sessions from other tests.
    assert f"member2/{other.sid}" in manifest["sessions"]
    assert all(base.startswith("member2/") for base in manifest["sessions"])
    full_sessions = json.loads((full / "manifest.json").read_text())["sessions"]
    assert set(manifest["sessions"]) == {b for b in full_sessions if b.startswith("member2/")}
    assert not (out / "member1").exists()
    assert {p.split("/")[0] for p in manifest["files"]} == {"member2"}
    # The kept session is byte for byte what the full export wrote.
    for rel in manifest["files"]:
        assert (out / rel).read_bytes() == (full / rel).read_bytes(), rel

    with pytest.raises(SystemExit) as stopped:
        export_mod.main(
            [
                "--out",
                str(tmp_path / "x"),
                "--members",
                "member2",
                "--session",
                f"member2/{other.sid}",
            ]
        )
    assert stopped.value.code == 2 and "together" in capsys.readouterr().err
