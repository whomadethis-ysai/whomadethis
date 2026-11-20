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


def _result(sid: str, status: str = "verified") -> dict:
    return {
        "session_id": sid,
        "member_id": "member1",
        "status": status,
        "first_mismatch_seq": None if status == "verified" else 3,
        "checked_snapshots": [0, 2],
        "reason": None if status == "verified" else "final document hash differs",
    }


def _apply(tmp_path, result: dict) -> dict:
    import json

    from app.store import meta_sk
    from scripts.reconcile import apply_verification

    folder = tmp_path / "results"
    folder.mkdir(exist_ok=True)
    (folder / f"{result['session_id']}.json").write_text(json.dumps(result, indent=2))
    assert apply_verification(folder) == 0
    return get_item("member1", meta_sk(result["session_id"]))


def test_apply_verification_stores_the_result_as_replay_checked(sess, tmp_path):
    import json

    for status in ("verified", "failed"):
        result = _result(sess.sid, status)
        meta = _apply(tmp_path, result)
        assert meta["replay_status"]["S"] == status
        assert meta["replay_checked"]["S"] == json.dumps(result, ensure_ascii=False)
    assert meta["integrity_flags"]["SS"] == ["replay_failed"]


def test_apply_verification_keeps_protocol_audit_out_of_replay_checked(sess, tmp_path):
    """verify-sessions adds protocol_audit (item 6b); replay_checked keeps its old shape and
    nothing new is stored until reconcile records audits on purpose (item 6c)."""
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
    result = _result(sess.sid)
    meta = _apply(tmp_path, {**result, "protocol_audit": audit})
    assert meta["replay_checked"]["S"] == json.dumps(result, ensure_ascii=False)
    assert "integrity_flags" not in meta
    assert not any(k.startswith("protocol_audit") for k in meta)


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
