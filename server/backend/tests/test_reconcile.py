import json
import uuid

from app import blobs
from app.store import ai_req_sk, get_client, get_item, key, table
from scripts.reconcile import report
from tests.test_ai import _crash


def test_report_only_by_default_then_apply(sess, capsys):
    rid = str(uuid.uuid4())
    sess.ai(request_id=rid)
    _crash(sess, rid)

    assert report() == 0
    assert f"{rid} (would become failed)" in capsys.readouterr().out
    assert get_item("member1", ai_req_sk(sess.sid, rid))["status"]["S"] == "processing"

    assert report(apply=True) == 0
    assert f"{rid} -> failed" in capsys.readouterr().out
    assert get_item("member1", ai_req_sk(sess.sid, rid))["status"]["S"] == "failed"


def test_large_ai_text_blob_is_not_an_orphan(sess, capsys):
    rid = str(uuid.uuid4())
    sess.ai(request_id=rid)
    attrs = blobs.text_attr("member1", sess.sid, rid, "req", "rendered_prompt", "가" * 30_000)
    blob_key = attrs["rendered_prompt_s3_key"]["S"]
    get_client().update_item(
        TableName=table(),
        Key=key("member1", ai_req_sk(sess.sid, rid)),
        # As a real offloaded REQ: blob reference and its hash, no inline text.
        UpdateExpression="SET rendered_prompt_s3_key = :k, rendered_prompt_sha256 = :h "
        "REMOVE rendered_prompt",
        ExpressionAttributeValues={
            ":k": attrs["rendered_prompt_s3_key"],
            ":h": attrs["rendered_prompt_sha256"],
        },
    )
    stray = blobs.ai_text_key("member1", sess.sid, str(uuid.uuid4()), "req")
    blobs.put_json(stray, {"rendered_prompt": "nobody points here"})

    report()
    out = capsys.readouterr().out
    assert blob_key not in out
    assert stray in out


ANCHOR = "a" * 64


def _submitted(sess) -> dict:
    """Submit a short document; return the session state as export's meta.json has it."""
    from app.store import item_json, meta_sk
    from tests.helpers import doc_of

    sess.send()
    assert sess.submit(doc_of([("글", None)])).status_code == 200
    meta = item_json(get_item("member1", meta_sk(sess.sid)))
    return {f: meta.get(f) for f in ("status", "final_seq", "last_seq", "final_doc_sha256")}


def _result(sess, status: str = "verified", session: dict | None = None) -> dict:
    return {
        "session_id": sess.sid,
        "member_id": "member1",
        "status": status,
        "first_mismatch_seq": None if status == "verified" else 3,
        "checked_snapshots": [0, 2],
        "reason": None if status == "verified" else "final document hash differs",
        "provenance": {
            "export_manifest_sha256": ANCHOR,
            "session": session or _submitted(sess),
            "verifier": {
                "tool": "verify-sessions",
                "version": 2,
                "sdk_version": "0.1.0",
                "git_sha": "0" * 40,
                "git_dirty": False,
            },
        },
    }


def _write(tmp_path, *results: dict):
    import json

    folder = tmp_path / "results"
    folder.mkdir(parents=True, exist_ok=True)
    for result in results:
        (folder / f"{result['session_id']}.json").write_text(json.dumps(result, indent=2))
    return folder


def _apply(tmp_path, result: dict, **kwargs) -> tuple[dict, dict]:
    from app.store import meta_sk
    from scripts.reconcile import apply_verification

    counts = apply_verification(_write(tmp_path, result), **kwargs)
    return counts, get_item("member1", meta_sk(result["session_id"]))


def test_apply_verification_is_a_dry_run_without_yes(sess, tmp_path, capsys):
    counts, meta = _apply(tmp_path, _result(sess))
    out = capsys.readouterr().out
    assert counts["write"] == 1 and counts["verified"] == 1
    assert f"member1 {sess.sid}: would write unverified -> verified" in out
    assert "dry run: nothing was written" in out
    assert meta["replay_status"]["S"] == "unverified"
    assert "replay_checked" not in meta


def test_apply_verification_stores_the_result_as_replay_checked(sess, tmp_path):
    """--yes writes replay_checked in its old shape and the provenance next to it."""
    import json

    result = _result(sess, "failed")
    counts, meta = _apply(tmp_path, result, yes=True)
    assert counts["write"] == 1 and counts["failed"] == 1
    assert meta["replay_status"]["S"] == "failed"
    old_shape = {k: v for k, v in result.items() if k != "provenance"}
    assert meta["replay_checked"]["S"] == json.dumps(old_shape, ensure_ascii=False)
    assert json.loads(meta["replay_provenance"]["S"]) == result["provenance"]
    assert meta["integrity_flags"]["SS"] == ["replay_failed"]


def test_apply_verification_skips_a_session_that_changed_since_the_export(sess, tmp_path, capsys):
    session = _submitted(sess)
    for field, value in (
        ("last_seq", session["last_seq"] - 1),
        ("final_doc_sha256", "b" * 64),
        ("status", "writing"),
    ):
        counts, meta = _apply(tmp_path, _result(sess, session={**session, field: value}), yes=True)
        assert counts["stale"] == 1 and counts["write"] == 0
        assert f"stale, skipped ({field} changed since the export)" in capsys.readouterr().out
        assert meta["replay_status"]["S"] == "unverified"


def test_apply_verification_condition_catches_a_change_after_the_read(sess, tmp_path, monkeypatch):
    """The DynamoDB condition, not only the read, guards the write: a reopen that lands
    between the read and the update is reported stale and nothing is written."""
    from app.store import meta_sk
    from scripts import reconcile

    result = _result(sess)
    real_get = reconcile.get_item

    def get_then_change(member, sk):
        item = real_get(member, sk)
        get_client().update_item(
            TableName=table(),
            Key=key(member, sk),
            UpdateExpression="SET last_seq = last_seq + :one",
            ExpressionAttributeValues={":one": {"N": "1"}},
        )
        return item

    monkeypatch.setattr(reconcile, "get_item", get_then_change)
    counts = reconcile.apply_verification(_write(tmp_path, result), yes=True)
    assert counts["stale"] == 1 and counts["write"] == 0
    assert get_item("member1", meta_sk(sess.sid))["replay_status"]["S"] == "unverified"


def test_apply_verification_never_replaces_a_different_status_without_overwrite(sess, tmp_path):
    session = _submitted(sess)
    _apply(tmp_path, _result(sess, "failed", session), yes=True)

    counts, meta = _apply(tmp_path, _result(sess, "failed", session), yes=True)
    assert counts["already_set"] == 1 and counts["write"] == 0

    counts, meta = _apply(tmp_path, _result(sess, "verified", session), yes=True)
    assert counts["conflict"] == 1
    assert meta["replay_status"]["S"] == "failed"

    counts, meta = _apply(tmp_path, _result(sess, "verified", session), overwrite=True)
    assert counts["overwrite"] == 1 and meta["replay_status"]["S"] == "failed"  # dry run

    counts, meta = _apply(tmp_path, _result(sess, "verified", session), yes=True, overwrite=True)
    assert counts["overwrite"] == 1
    assert meta["replay_status"]["S"] == "verified"
    assert meta["integrity_flags"]["SS"] == ["replay_failed"]  # evidence is not cleared


def test_apply_verification_refuses_results_without_provenance_or_from_two_exports(
    sess, client, tmp_path, capsys
):
    import pytest

    from scripts.reconcile import apply_verification
    from tests.helpers import Session

    first = _result(sess)
    old = {k: v for k, v in first.items() if k != "provenance"}
    counts = apply_verification(_write(tmp_path, old), yes=True)
    assert counts["invalid"] == 1 and counts["write"] == 0
    assert "no provenance" in capsys.readouterr().out

    other = Session.create(client)
    second = _result(other)
    second["provenance"]["export_manifest_sha256"] = "c" * 64
    with pytest.raises(SystemExit) as exc:
        apply_verification(_write(tmp_path / "two", first, second), yes=True)
    assert exc.value.code == 2


def test_apply_verification_rejects_weak_provenance(sess, tmp_path, capsys):
    """Every provenance field reconcile relies on is checked: a malformed anchor, a missing
    or foreign verifier, or non-integer seqs make the result invalid; nothing is written."""
    from app.store import meta_sk
    from scripts.reconcile import apply_verification

    good = _result(sess)
    breaks = {
        "anchor not a sha256": lambda p: p.update(export_manifest_sha256="x"),
        "no verifier": lambda p: p.pop("verifier"),
        "other tool": lambda p: p["verifier"].update(tool="something-else"),
        "old version": lambda p: p["verifier"].update(version=1),
        "no git_sha": lambda p: p["verifier"].pop("git_sha"),
        "no sdk_version": lambda p: p["verifier"].pop("sdk_version"),
        "final_seq not int": lambda p: p["session"].update(final_seq="3"),
        "last_seq missing": lambda p: p["session"].pop("last_seq"),
        "hash not a sha256": lambda p: p["session"].update(final_doc_sha256="d"),
    }
    for i, (name, change) in enumerate(breaks.items()):
        bad = json.loads(json.dumps(good))
        change(bad["provenance"])
        counts = apply_verification(_write(tmp_path / str(i), bad), yes=True)
        assert counts["invalid"] == 1 and counts["write"] == 0, name
    assert get_item("member1", meta_sk(sess.sid))["replay_status"]["S"] == "unverified"

    dirty = json.loads(json.dumps(good))
    dirty["provenance"]["verifier"]["git_dirty"] = True
    capsys.readouterr()
    counts = apply_verification(_write(tmp_path / "dirty", dirty))
    assert counts["write"] == 1
    assert "uncommitted editor changes" in capsys.readouterr().out


def test_apply_verification_exit_code_counts_unrecorded_results_with_yes(sess, tmp_path):
    from scripts.reconcile import main

    session = _submitted(sess)
    stale = _write(tmp_path, _result(sess, session={**session, "last_seq": 0}))
    assert main(["--apply-verification", str(stale)]) == 0  # dry run: report only
    assert main(["--apply-verification", str(stale), "--yes"]) == 1
    good = _write(tmp_path / "good", _result(sess, session=session))
    assert main(["--apply-verification", str(good), "--yes"]) == 0
    # A conflict is policy (--overwrite), not a failure.
    other = _write(tmp_path / "other", _result(sess, "failed", session))
    assert main(["--apply-verification", str(other), "--yes"]) == 0


def test_apply_verification_checks_the_anchor_against_the_export(sess, tmp_path):
    import hashlib

    import pytest

    from scripts.reconcile import apply_verification

    export_dir = tmp_path / "export"
    export_dir.mkdir()
    (export_dir / "manifest.json").write_text('{"files": {}}\n')
    result = _result(sess)
    with pytest.raises(SystemExit):
        apply_verification(_write(tmp_path, result), export_dir=export_dir)
    result["provenance"]["export_manifest_sha256"] = hashlib.sha256(
        (export_dir / "manifest.json").read_bytes()
    ).hexdigest()
    counts = apply_verification(_write(tmp_path, result), export_dir=export_dir)
    assert counts["write"] == 1


def test_apply_verification_reports_a_missing_session(tmp_path, capsys):
    from scripts.reconcile import apply_verification

    class Ghost:
        sid = "00000000-0000-4000-8000-000000000000"

    session = {"status": "submitted", "final_seq": 1, "last_seq": 1, "final_doc_sha256": "d" * 64}
    counts = apply_verification(_write(tmp_path, _result(Ghost, session=session)), yes=True)
    assert counts["not_found"] == 1
    assert "session not found" in capsys.readouterr().out


def test_apply_verification_keeps_protocol_audit_out_of_replay_checked(sess, tmp_path):
    """verify-sessions adds protocol_audit (item 6b), ai_audit (check S9) and input_audit
    (check S11); replay_checked
    keeps its old shape and nothing new is stored until reconcile records audits on purpose
    (item 6c)."""
    import json

    audit = {
        "protocol": "keyword-chapter-v1",
        "status": "failed",
        "reason": "duplicate ratings",
        "evidence_schema": "chapter-evidence-v2",
        "checks": {
            "manifest": True,
            "evidence_sha256": True,
            "coverage": True,
            "ratings": False,
            "blob": None,
        },
    }
    result = _result(sess)
    ai_audit = {"version": 1, "status": "failed", "reason": "pairing: x", "problems": ["x"]}
    input_audit = {"version": 1, "is_test": True, "automatic_suspect": True, "burst_list": []}
    _, meta = _apply(
        tmp_path,
        {**result, "protocol_audit": audit, "ai_audit": ai_audit, "input_audit": input_audit},
        yes=True,
    )
    old_shape = {k: v for k, v in result.items() if k != "provenance"}
    assert meta["replay_checked"]["S"] == json.dumps(old_shape, ensure_ascii=False)
    assert "integrity_flags" not in meta
    assert not any(k.startswith(("protocol_audit", "ai_audit", "input_audit")) for k in meta)


def _submitted_refs(sess) -> list[str]:
    """Submit a short document; return every blob key the session's items refer to."""
    from app.store import query_prefix
    from tests.helpers import doc_of

    sess.send()
    assert sess.submit(doc_of([("글", None)])).status_code == 200
    refs = [
        v["S"]
        for item in query_prefix("member1", f"S#{sess.sid}#")
        for a, v in item.items()
        if a == "s3_key" or a.endswith("_s3_key")
    ]
    assert refs, "a submitted session refers to its snapshot and final document blobs"
    return refs


def test_report_lists_local_orphans_under_every_blob_prefix(sess, capsys):
    """Pinned on the unchanged report: unreferenced files under snapshots/, blobs/ and the
    legacy events/ prefix are orphans; a referenced snapshot is not."""
    refs = _submitted_refs(sess)
    strays = [
        f"snapshots/member1/{sess.sid}/999-aaaaaaaaaaaa.json",
        f"blobs/events/member1/{sess.sid}/999-bbbbbbbbbbbb.json",
        f"events/member1/{sess.sid}/999-cccccccccccc.json",
    ]
    for stray in strays:
        blobs.put_json(stray, {"stray": stray})

    assert report() == 0
    out = capsys.readouterr().out
    for stray in strays:
        assert f"  {stray}\n" in out
    for ref in refs:
        assert ref not in out


def test_report_skips_verification_and_lists_missing_referenced_blobs(sess, capsys):
    refs = _submitted_refs(sess)
    blobs.put_json(f"verification/member1/{sess.sid}.json", {"status": "verified"})
    gone = refs[0]
    path = blobs.root() / gone
    data = path.read_bytes()
    path.unlink()
    try:
        assert report() == 0  # report only: findings never change the exit code
        assert blobs.exists(gone) is False  # nothing was written back
    finally:
        path.write_bytes(data)  # later tests export the whole shared table
    out = capsys.readouterr().out
    assert f"blob store: local {blobs.root()}\n" in out
    assert "verification/" not in out
    assert _section(out, "referenced blobs missing", sess.sid) == [gone]
    assert _section(out, "orphan local blob files", sess.sid) == []


def _section(out: str, title: str, sid: str) -> list[str]:
    """Keys listed under one report heading that belong to this session (the table is shared
    by the whole test run, so other sessions' blobs appear too)."""
    body = out.split(f"{title}: ")[1].split("\n")[1:]
    keys = []
    for line in body:
        if not line.startswith("  "):
            break
        keys.append(line.strip())
    return [k for k in keys if sid in k]


class _FakeS3:
    """In-memory bucket with the calls app.blobs makes (put/get/head, list paginator)."""

    class exceptions:  # noqa: N801 - mirrors boto3's client.exceptions
        from botocore.exceptions import ClientError

    def __init__(self):
        self.objects: dict[str, bytes] = {}
        self.writes = 0

    def put_object(self, Bucket, Key, Body, ContentType):  # noqa: N803
        self.writes += 1
        self.objects[Key] = Body

    def get_object(self, Bucket, Key):  # noqa: N803
        import io

        return {"Body": io.BytesIO(self.objects[Key])}

    def head_object(self, Bucket, Key):  # noqa: N803
        if Key not in self.objects:
            raise self.exceptions.ClientError({"Error": {"Code": "404"}}, "HeadObject")
        return {}

    def get_paginator(self, name):
        assert name == "list_objects_v2"
        fake = self

        class Pages:
            def paginate(self, Bucket, Prefix):  # noqa: N803
                keys = sorted(k for k in fake.objects if k.startswith(Prefix))
                for i in range(0, max(len(keys), 1), 2):  # two keys a page
                    yield {"Contents": [{"Key": k} for k in keys[i : i + 2]]} if keys else {}

        return Pages()


def test_report_lists_the_bucket_not_local_files_when_data_bucket_is_set(sess, capsys, monkeypatch):
    """Regression: with DATA_BUCKET set the report used to walk the local folder."""
    refs = _submitted_refs(sess)
    fake = _FakeS3()
    for ref in refs:
        fake.objects[ref] = (blobs.root() / ref).read_bytes()
    stray_s3 = f"blobs/ai/member1/{sess.sid}/x-req.json"
    fake.objects[stray_s3] = b"{}"
    fake.objects[f"verification/member1/{sess.sid}.json"] = b"{}"
    fake.objects["blobs/readme.txt"] = b"not a blob"
    stray_local = f"snapshots/member1/{sess.sid}/999-dddddddddddd.json"
    blobs.put_json(stray_local, {"local": True})
    gone = refs[-1]
    del fake.objects[gone]

    monkeypatch.setattr(blobs, "_bucket", lambda: "data-bucket")
    monkeypatch.setattr(blobs, "_s3", lambda: fake)
    assert report() == 0
    out = capsys.readouterr().out
    assert "blob store: s3://data-bucket\n" in out
    assert f"orphan S3 blob objects: 1\n  {stray_s3}\n" in out
    assert _section(out, "referenced blobs missing", sess.sid) == [gone]
    assert stray_local not in out
    assert "verification/" not in out and "readme" not in out
    assert fake.writes == 0


def test_judge_worker_raw_response_blob_is_not_an_orphan(sess, capsys):
    # The worker keeps each raw answer under blobs/judge/<member>/<sid>/raw/ and points to it from
    # the CALL item in JW#<member>#<sid> (outside M#): referenced, not an orphan (M6, 11/28).
    raw = f"blobs/judge/member1/{sess.sid}/raw/{uuid.uuid4().hex}-1.json"
    blobs.put_json(raw, {"output": "kept raw answer"})
    stray = f"blobs/judge/member1/{sess.sid}/raw/{uuid.uuid4().hex}-1.json"
    blobs.put_json(stray, {"output": "nobody points here"})
    pk = f"JW#member1#{sess.sid}"
    get_client().put_item(
        TableName=table(),
        Item={
            "PK": {"S": pk},
            "SK": {"S": "CALL#U:x:C01#nova#1#1"},
            "raw_response_s3_key": {"S": raw},
        },
    )
    try:
        assert report() == 0
    finally:
        get_client().delete_item(
            TableName=table(), Key={"PK": {"S": pk}, "SK": {"S": "CALL#U:x:C01#nova#1#1"}}
        )
    out = capsys.readouterr().out
    assert raw not in out
    assert f"  {stray}\n" in out
